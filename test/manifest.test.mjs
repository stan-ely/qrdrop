/**
 * What a receiver does with an offer it cannot act on. Every check after the
 * offer used to assume `size` was a number: without one the relay cap and the
 * over-size check both compared against NaN, came out false, and a paired
 * sender could stream without limit. These drive core/receiver.js with sealed
 * control frames from a real session, as a hostile peer would send them.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { createEphemeralKeypair, exportPublicKey, establishSession } from '../src/core/session.js'
import { seal, sealControl, TYPE_CHUNK, CHUNK_SIZE } from '../src/core/frame.js'
import { createReceiver, manifestProblem } from '../src/core/receiver.js'
import { createControlStream } from '../src/core/control.js'

async function harness() {
  const secret = crypto.getRandomValues(new Uint8Array(32))
  const a = await createEphemeralKeypair()
  const b = await createEphemeralKeypair()
  const host = await establishSession({ keypair: a, peerPublicRaw: await exportPublicKey(b), secret, role: 'host' })
  const guest = await establishSession({ keypair: b, peerPublicRaw: await exportPublicKey(a), secret, role: 'guest' })
  /** @type {{ manifest: Manifest, accept: () => Promise<Sink | null> }[]} */
  const offers = []
  /** @type {string[]} */
  const errors = []
  let written = 0
  let ours = 0
  let theirs = 0
  const receiver = createReceiver({
    channel: /** @type {Channel} */ (/** @type {unknown} */ ({ send() {} })),
    sendKey: guest.sendKey,
    recvKey: guest.recvKey,
    control: createControlStream(),
    nextControlIndex: () => ours++,
    onOffer: offer => { offers.push(offer) },
    onError: e => { errors.push(/** @type {Error} */ (e).message) },
    createSink: async () => /** @type {Sink} */ ({
      streaming: true,
      name: 'x',
      write: async c => { written += c.length },
      close: async () => {},
      abort: async () => {},
    }),
  })
  // Deliberately untyped: these are the malformed offers a hostile peer sends.
  /** @param {object} obj */
  const offer = async obj => receiver.handleFrame(
    await sealControl(host.sendKey, theirs++, /** @type {ControlMessage} */ (/** @type {unknown} */ (obj))))
  /** @param {number} index */
  const chunk = async index => receiver.handleFrame(
    await seal(host.sendKey, { type: TYPE_CHUNK, fileSeq: 0, index, last: false }, new Uint8Array(CHUNK_SIZE)))
  return { receiver, offers, errors, offer, chunk, written: () => written }
}

const good = { t: 'manifest', seq: 0, name: 'a.bin', size: 10, mime: 'application/octet-stream', chunks: 1 }

test('an offer with no size is refused, never shown, and nothing is written', async () => {
  const h = await harness()
  const { size: _, ...noSize } = good
  await h.offer(noSize)
  await h.receiver.settled()
  assert.equal(h.offers.length, 0, 'an offer without a size reached the screen')
  assert.match(h.errors.join(), /unusable offer: size/)
  // And the stream that used to follow goes nowhere.
  for (let i = 0; i < 4; i++) await h.chunk(i)
  assert.equal(h.written(), 0)
})

test('manifestProblem names each field a sender can get wrong', () => {
  assert.equal(manifestProblem(/** @type {Manifest} */ (good)), null)
  const bad = (/** @type {Record<string, unknown>} */ patch) => manifestProblem(/** @type {Manifest} */ ({ ...good, ...patch }))
  assert.equal(bad({ size: {} }), 'size')
  assert.equal(bad({ size: -1 }), 'size')
  assert.equal(bad({ size: 2 ** 53 }), 'size')
  assert.equal(bad({ size: 1.5 }), 'size')
  assert.equal(bad({ chunks: 2 }), 'chunks')
  assert.equal(bad({ size: CHUNK_SIZE + 1, chunks: 2 }), null)
  assert.equal(bad({ size: 0, chunks: 1 }), null, 'an empty file is one empty chunk')
  assert.equal(bad({ seq: 0xffffffff }), 'seq', 'the control frames\' fileSeq')
  assert.equal(bad({ seq: '0' }), 'seq')
  assert.equal(bad({ name: 7 }), 'name')
  assert.equal(bad({ mime: 7 }), 'mime')
  assert.equal(bad({ mime: undefined }), null, 'mime is optional, as in Rust')
})

test('a second offer before the first is answered is refused, so the one on screen cannot be swapped', async () => {
  const h = await harness()
  await h.offer(good)
  await h.offer({ ...good, name: 'other.exe', size: 20 })
  await h.receiver.settled()
  assert.equal(h.offers.length, 1)
  assert.equal(h.offers[0].manifest.name, 'a.bin')
  assert.match(h.errors.join(), /second file before the first was answered/)
})

test('a well-formed offer is still offered, accepted and received', async () => {
  const h = await harness()
  await h.offer(good)
  await h.receiver.settled()
  assert.equal(h.offers.length, 1)
  assert.ok(await h.offers[0].accept())
  assert.deepEqual(h.errors, [])
})
