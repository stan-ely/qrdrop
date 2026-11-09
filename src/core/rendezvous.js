/**
 * The offline rendezvous: two devices with no route to the relays, one of
 * them listening at the address in its QR (docs/notes/offline-pairing.md).
 *
 * WHY THE CODE IS PROVED BEFORE ANYTHING LATCHES:
 * in the relay room a stranger cannot even find the room without the code --
 * the topic and the password both derive from it. A listening socket has no
 * such property: anyone on the Wi-Fi can port-scan it and connect first. A
 * listener that latched onto the first public key to arrive would let that
 * stranger force a SAS mismatch, which ends the session and spends its one
 * roll, from someone who never held the code. The relay path has no such
 * denial of service, so this must not add one. Each message here therefore
 * carries an HMAC under a key only a holder of the code has, and a listener
 * answers nothing it has not checked.
 *
 * WHY THE DIALLER COMMITS BEFORE IT REVEALS:
 * the MACs keep out anyone without the code, and nothing else. Someone who
 * holds the code (off a shared screen, over a shoulder) and sits on the path
 * can run one rendezvous with each device, and wins if the two SASes match.
 * The first version of this handshake sent the dialler's key D in message 2
 * and the listener's key in message 3, after seeing D. That let such a
 * man in the middle fix one SAS by dialling the real listener first, then
 * play the listener to the real dialler and, holding D, try listener key
 * after listener key until the SAS matched: 2^24 tries is a few core-seconds,
 * inside the dialler's three-second timeout. So message 2 now carries only
 * C, the dialler's commitment to D (session.js `commitment`), and D itself
 * comes in message 4. A listener has to send L before D is on the wire, and
 * a dialler is bound to D before it sees L, so each SAS is one draw. That
 * cost no round trip: message 4 was an `ok` that carried nothing.
 *
 * The four messages, each one WebSocket binary message of fixed length:
 *
 *   1. listener -> dialler  hello   n                                  16 bytes
 *   2. dialler -> listener  commit  C || HMAC("commit"  || n || C)        64
 *   3. listener -> dialler  listen  L || HMAC("listen2" || n || C || L)   97
 *   4. dialler -> listener  reveal  D || HMAC("reveal"  || n || D || L)   97
 *
 * n is a fresh nonce, D and L the two ephemeral P-256 public keys (raw,
 * uncompressed), C = commitment(D), and the HMAC is SHA-256 keyed by
 * deriveRendezvousKey. After the reveal, both ends call the same
 * establishSession the room path calls, with the listener as host, so the
 * keys and the SAS come out of exactly the derivation test/vectors/
 * session.json already pins. A listener checks that the revealed D hashes to
 * C as well as its MAC, and latches on nothing else.
 *
 * This is version 2, and the locator's version byte says so
 * (secret.js LOCATOR_V2). The first version is gone from both ends rather
 * than kept beside it: a new dialler that still spoke it to an old listener
 * would be sitting in exactly the seat the attack grinds against. Every label
 * changed, so no first-version message verifies as a second-version one, and
 * the commit is 64 bytes where the first version's dial was 97, so a
 * first-version dialler is refused before a MAC is computed.
 *
 * - The nonce stops a hello sniffed from an earlier connection being
 *   replayed to latch: a MAC is only good for the connection whose nonce it
 *   covers.
 * - The MACs cover both public keys, so someone on the path without the code
 *   cannot substitute either. That is stronger than the relay path, where a
 *   substitution is something only the SAS catches.
 * - The labels differ per message, so no message can be reflected back as
 *   another. Every field is fixed-length, so the concatenations cannot be
 *   re-split into a different reading.
 *
 * The open* functions answer `null` for anything that does not verify, never
 * throw: a listener drops a stranger and keeps waiting, and a stranger is the
 * expected case on a shared network rather than an error. The comparison is
 * crypto.subtle.verify's, which is constant-time; a hand-written byte
 * compare is the tempting shortcut and leaks how much of a guessed MAC was
 * right. The commitment check is a plain compare, which is fine: it compares
 * two hashes of public values.
 */

import { deriveRendezvousKey } from './secret.js'
import { COMMITMENT_BYTES, commitment } from './session.js'

export const NONCE_BYTES = 16
export const PUBLIC_KEY_BYTES = 65
export const MAC_BYTES = 32
/** Message 2: the dialler's commitment and its MAC. */
export const COMMIT_BYTES = COMMITMENT_BYTES + MAC_BYTES
/** Messages 3 and 4: a public key and its MAC. */
export const KEYED_BYTES = PUBLIC_KEY_BYTES + MAC_BYTES

const enc = new TextEncoder()
const COMMIT = enc.encode('commit')
const LISTEN = enc.encode('listen2')
const REVEAL = enc.encode('reveal')

/** @returns {Bytes} */
export function createNonce() {
  return crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
}

/**
 * The HMAC key, non-extractable.
 * @param {Bytes} secret
 * @returns {Promise<CryptoKey>}
 */
export async function rendezvousKey(secret) {
  return crypto.subtle.importKey('raw', await deriveRendezvousKey(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

/**
 * @param {...Bytes} parts
 * @returns {Bytes}
 */
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

/**
 * @param {CryptoKey} key
 * @param {Bytes} data
 * @returns {Promise<Bytes>}
 */
async function mac(key, data) {
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, data))
}

/**
 * @param {Bytes} bytes
 * @param {number} length
 */
function checkLength(bytes, length) {
  if (bytes.length !== length) throw new RangeError(`expected ${length} bytes, got ${bytes.length}`)
}

/**
 * @param {Bytes} a
 * @param {Bytes} b
 */
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * Message 2: the dialler's commitment to its key, and its proof of the code.
 * The key itself goes out only in message 4.
 * @param {CryptoKey} key
 * @param {Bytes} nonce
 * @param {Bytes} dialPublic
 * @returns {Promise<Bytes>}
 */
export async function sealCommit(key, nonce, dialPublic) {
  checkLength(nonce, NONCE_BYTES)
  checkLength(dialPublic, PUBLIC_KEY_BYTES)
  const c = await commitment(dialPublic)
  return concat(c, await mac(key, concat(COMMIT, nonce, c)))
}

/**
 * The listener's check of message 2: the dialler's commitment, or `null`
 * for anyone who does not hold the code.
 * @param {CryptoKey} key
 * @param {Bytes} nonce
 * @param {Bytes} message
 * @returns {Promise<Bytes | null>}
 */
export async function openCommit(key, nonce, message) {
  if (message.length !== COMMIT_BYTES) return null
  const c = message.slice(0, COMMITMENT_BYTES)
  const tag = message.slice(COMMITMENT_BYTES)
  const ok = await crypto.subtle.verify('HMAC', key, tag, concat(COMMIT, nonce, c))
  return ok ? c : null
}

/**
 * Message 3, the listener's key, bound to the dialler's commitment. Sent
 * before the dialler's key exists on the wire, which is the point.
 * @param {CryptoKey} key
 * @param {Bytes} nonce
 * @param {Bytes} dialCommitment
 * @param {Bytes} listenPublic
 * @returns {Promise<Bytes>}
 */
export async function sealListen(key, nonce, dialCommitment, listenPublic) {
  checkLength(nonce, NONCE_BYTES)
  checkLength(dialCommitment, COMMITMENT_BYTES)
  checkLength(listenPublic, PUBLIC_KEY_BYTES)
  return concat(listenPublic, await mac(key, concat(LISTEN, nonce, dialCommitment, listenPublic)))
}

/**
 * The dialler's check of message 3: the listener's public key, or `null`.
 * @param {CryptoKey} key
 * @param {Bytes} nonce
 * @param {Bytes} dialCommitment
 * @param {Bytes} message
 * @returns {Promise<Bytes | null>}
 */
export async function openListen(key, nonce, dialCommitment, message) {
  if (message.length !== KEYED_BYTES) return null
  const listenPublic = message.slice(0, PUBLIC_KEY_BYTES)
  const tag = message.slice(PUBLIC_KEY_BYTES)
  const ok = await crypto.subtle.verify('HMAC', key, tag, concat(LISTEN, nonce, dialCommitment, listenPublic))
  return ok ? listenPublic : null
}

/**
 * Message 4: the dialler's key, now that the listener is bound to its own,
 * and its agreement on both.
 * @param {CryptoKey} key
 * @param {Bytes} nonce
 * @param {Bytes} dialPublic
 * @param {Bytes} listenPublic
 * @returns {Promise<Bytes>}
 */
export async function sealReveal(key, nonce, dialPublic, listenPublic) {
  checkLength(nonce, NONCE_BYTES)
  checkLength(dialPublic, PUBLIC_KEY_BYTES)
  checkLength(listenPublic, PUBLIC_KEY_BYTES)
  return concat(dialPublic, await mac(key, concat(REVEAL, nonce, dialPublic, listenPublic)))
}

/**
 * The listener's check of message 4: the dialler's key if it is the one it
 * committed to and the MAC holds, or `null`. Only after this may a listener
 * show a SAS.
 * @param {CryptoKey} key
 * @param {Bytes} nonce
 * @param {Bytes} dialCommitment
 * @param {Bytes} listenPublic
 * @param {Bytes} message
 * @returns {Promise<Bytes | null>}
 */
export async function openReveal(key, nonce, dialCommitment, listenPublic, message) {
  if (message.length !== KEYED_BYTES) return null
  const dialPublic = message.slice(0, PUBLIC_KEY_BYTES)
  const tag = message.slice(PUBLIC_KEY_BYTES)
  const ok = await crypto.subtle.verify('HMAC', key, tag, concat(REVEAL, nonce, dialPublic, listenPublic))
  if (!ok || !same(await commitment(dialPublic), dialCommitment)) return null
  return dialPublic
}
