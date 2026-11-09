/**
 * The offline rendezvous's four messages (src/core/rendezvous.js). Every
 * refusal here is one a listener on a shared network meets in ordinary use --
 * a stranger with no code, a replayed hello, a key swapped on the path -- so
 * each must come back as a quiet `null`, never a throw and never a latch.
 *
 * Two more pin the order that version 2 exists for: the dialler's first keyed
 * message carries no key, and a reveal of any key but the committed one is
 * refused. Before it, a man in the middle holding the code could see the
 * dialler's key in message 2 and grind its own message 3 until the two SASes
 * matched.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { generateSecret } from '../src/core/secret.js'
import { COMMITMENT_BYTES, commitment } from '../src/core/session.js'
import {
  COMMIT_BYTES, KEYED_BYTES, MAC_BYTES, NONCE_BYTES, createNonce, openCommit, openListen, openReveal,
  rendezvousKey, sealCommit, sealListen, sealReveal,
} from '../src/core/rendezvous.js'

const fromHex = (/** @type {string} */ s) => Uint8Array.from(s.match(/../g) ?? [], b => parseInt(b, 16))

/** Any 65 bytes do for a MAC; a real key is not needed until establishSession. */
const fakePublic = (/** @type {number} */ fill) => new Uint8Array(65).fill(fill)

async function handshake() {
  const secret = generateSecret()
  const key = await rendezvousKey(secret)
  const nonce = createNonce()
  const D = fakePublic(1)
  const L = fakePublic(2)
  const C = await commitment(D)
  return { secret, key, nonce, D, L, C }
}

test('the four messages go round, and each side ends holding the other key', async () => {
  const { key, nonce, D, L, C } = await handshake()
  assert.equal(nonce.length, NONCE_BYTES)
  const commit = await sealCommit(key, nonce, D)
  assert.equal(commit.length, COMMIT_BYTES)
  assert.deepEqual(await openCommit(key, nonce, commit), C)
  const listen = await sealListen(key, nonce, C, L)
  assert.equal(listen.length, KEYED_BYTES)
  assert.deepEqual(await openListen(key, nonce, C, listen), L)
  const reveal = await sealReveal(key, nonce, D, L)
  assert.equal(reveal.length, KEYED_BYTES)
  assert.deepEqual(await openReveal(key, nonce, C, L, reveal), D)
})

test('the dialler commits without revealing: its first keyed message holds no key', async () => {
  const { key, nonce, D } = await handshake()
  const commit = await sealCommit(key, nonce, D)
  // Shorter than a key, so it cannot hold one; and its first 32 bytes are
  // the commitment, which is all the listener has when it must send L.
  assert.ok(commit.length < D.length)
  assert.deepEqual(commit.slice(0, COMMITMENT_BYTES), await commitment(D))
})

test('a reveal of any key but the committed one is refused, even with a MAC that holds', async () => {
  // What a grinding man in the middle would send: a key chosen after seeing
  // L, sealed correctly under the code it holds.
  const { key, nonce, L, C } = await handshake()
  const ground = fakePublic(7)
  assert.equal(await openReveal(key, nonce, C, L, await sealReveal(key, nonce, ground, L)), null)
})

test('a dialler without the code is refused at the first message, before the listener has said anything keyed', async () => {
  const { key, nonce, D } = await handshake()
  const stranger = await rendezvousKey(generateSecret())
  assert.equal(await openCommit(key, nonce, await sealCommit(stranger, nonce, D)), null)
})

test("a commit replayed from another connection does not latch: it covers that connection's nonce", async () => {
  const { key, nonce, D } = await handshake()
  const sniffed = await sealCommit(key, nonce, D)
  assert.equal(await openCommit(key, createNonce(), sniffed), null)
})

test('a value swapped on the path fails its MAC, in either direction', async () => {
  const { key, nonce, D, L, C } = await handshake()
  const commit = await sealCommit(key, nonce, D)
  commit[0] ^= 1
  assert.equal(await openCommit(key, nonce, commit), null)

  const listen = await sealListen(key, nonce, C, L)
  listen.set(fakePublic(9))
  assert.equal(await openListen(key, nonce, C, listen), null)
  // The listener's MAC covers the commitment too: a dialler answered for a
  // different one has been talking to somebody else's listener.
  assert.equal(await openListen(key, nonce, await commitment(fakePublic(9)), await sealListen(key, nonce, C, L)), null)
  assert.equal(await openReveal(key, nonce, C, fakePublic(9), await sealReveal(key, nonce, D, L)), null)
})

test('no message can be reflected back as another', async () => {
  const { key, nonce, D, L, C } = await handshake()
  // A listen and a reveal are the same shape; the labels keep them apart.
  assert.equal(await openReveal(key, nonce, C, L, await sealListen(key, nonce, C, D)), null)
  assert.equal(await openListen(key, nonce, C, await sealReveal(key, nonce, D, L)), null)
})

test('a message of the wrong length is refused rather than read short', async () => {
  const { key, nonce, D, L, C } = await handshake()
  const commit = await sealCommit(key, nonce, D)
  assert.equal(await openCommit(key, nonce, commit.slice(0, -1)), null)
  assert.equal(await openCommit(key, nonce, new Uint8Array(0)), null)
  // A first-version dial was 97 bytes, and is refused on its length alone.
  assert.equal(await openCommit(key, nonce, new Uint8Array(KEYED_BYTES)), null)
  assert.equal(await openListen(key, nonce, C, new Uint8Array(KEYED_BYTES + 1)), null)
  assert.equal(await openReveal(key, nonce, C, L, new Uint8Array(MAC_BYTES)), null)
})

test('our own side refuses to seal a field of the wrong size', async () => {
  const { key, nonce, D, C } = await handshake()
  await assert.rejects(sealCommit(key, nonce.slice(1), D), RangeError)
  await assert.rejects(sealCommit(key, nonce, D.slice(1)), RangeError)
  await assert.rejects(sealListen(key, nonce, C.slice(1), D), RangeError)
  await assert.rejects(sealReveal(key, nonce, D, D.slice(1)), RangeError)
})

test('the committed vectors open with the shipped code', async () => {
  const v = JSON.parse(await readFile(new URL('./vectors/rendezvous.json', import.meta.url), 'utf8'))
  for (const c of v.cases) {
    const key = await rendezvousKey(fromHex(c.secret))
    const nonce = fromHex(c.hello)
    const D = fromHex(c.dial_public)
    const L = fromHex(c.listen_public)
    const C = fromHex(c.dial_commitment)
    assert.deepEqual(await commitment(D), C)
    assert.deepEqual(await openCommit(key, nonce, fromHex(c.commit)), C)
    assert.deepEqual(await openListen(key, nonce, C, fromHex(c.listen)), L)
    assert.deepEqual(await openReveal(key, nonce, C, L, fromHex(c.reveal)), D)
  }
})
