/**
 * Forward secrecy, checked where it can actually break.
 *
 * test/crypto.test.mjs already proves establishSession() derives different keys
 * from different keypairs. That is the derivation, not the plumbing: it builds
 * both keypairs by hand, so it would keep passing if room.js generated one
 * keypair at module load and reused it for the rest of the process. Nothing
 * else covers src/transport/room.js at all, because importing it drags Trystero
 * in and the pairing path looks like it needs a relay and a peer connection.
 *
 * It does not. openRoom takes its strategy list as an argument, and the only
 * things joinVia touches on a Trystero room are makeAction, onPeerJoin,
 * onPeerLeave, getPeers and leave -- none of which have to involve WebRTC. So
 * the fake below is a loopback network keyed by topic: two joins on the same
 * topic find each other and route messages between them, in memory, offline, in
 * about a millisecond.
 *
 * What that buys is the assertion this file exists for -- pair twice over the
 * SAME secret and get keys that cannot open each other's traffic. Hoist the
 * keypair out of joinVia and this file fails; the rest of the suite does not.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { openRoom } from '../src/transport/room.js'
import { generateSecret, deriveTopic, derivePassword, encodeSecret, toBase64url } from '../src/core/secret.js'
import { fakeNetwork } from './helpers/fake-network.mjs'
import { MAX_FRAME_BYTES } from '../src/core/frame.js'

/**
 * One full pairing over the fake network. Both halves have to be in flight at
 * once: openRoom does not resolve until a peer arrives.
 *
 * @param {SignalingStrategy} strategy
 * @param {{ topic: string, password: string, secret: Bytes }} args
 * @returns {Promise<{ host: PairedRoom, guest: PairedRoom }>}
 */
async function pair(strategy, { topic, password, secret }) {
  const open = (/** @type {'host' | 'guest'} */ role) =>
    openRoom({ topic, password, secret, role, strategies: [strategy], iceServers: [], timeoutMs: 5000 })

  const [host, guest] = await Promise.all([open('host'), open('guest')])
  return { host, guest }
}

/**
 * @param {CryptoKey} key
 * @param {Bytes} iv
 * @param {BufferSource} ct
 */
const decrypts = async (key, iv, ct) => {
  try { await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct); return true } catch { return false }
}

const IV = new Uint8Array(12).fill(1)

test('openRoom pairs two peers and both derive the same session', async () => {
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy } = fakeNetwork()

  const { host, guest } = await pair(strategy, { topic, password, secret })
  try {
    // Without this the freshness tests below would pass vacuously against a
    // fake that silently failed to pair anyone with anyone.
    assert.equal(host.session.sas, guest.session.sas)
    assert.deepEqual(host.session.sasWords, guest.session.sasWords)

    const pt = new TextEncoder().encode('secret file bytes')
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: IV }, host.session.sendKey, pt)
    assert.equal(
      new TextDecoder().decode(
        await crypto.subtle.decrypt({ name: 'AES-GCM', iv: IV }, guest.session.recvKey, ct)),
      'secret file bytes',
    )
  } finally {
    host.close()
    guest.close()
  }
})

test('a second pairing on the same secret cannot open the first one', async () => {
  // THE forward-secrecy test. The secret, the topic and the room password are
  // all identical across the two pairings; the ephemeral keypair is the only
  // thing that differs, and it only differs because joinVia generates one per
  // call. Cache it anywhere and this assertion is what breaks.
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy } = fakeNetwork()

  const first = await pair(strategy, { topic, password, secret })
  const firstSession = first.host.session
  first.host.close()
  first.guest.close()

  const second = await pair(strategy, { topic, password, secret })
  const secondSession = second.host.session
  second.host.close()
  second.guest.close()

  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: IV }, firstSession.sendKey, new Uint8Array([9]))

  assert.equal(
    await decrypts(secondSession.recvKey, IV, ct), false,
    'holding the QR secret must not be enough to read an earlier session',
  )
  assert.notEqual(
    firstSession.sas, secondSession.sas,
    'and the SAS is what would show a user the two sessions are not the same',
  )
})

test('the host says which network it kept, with a pick only that session can make', async () => {
  // Each side keeps its own first winner, so two networks finishing together
  // can leave the sides on different ones (docs/notes/pairing-race.md). The
  // pick is what a guest will follow; this pins that the host sends exactly
  // one, the guest none, and that it is the value the guest derives itself.
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy, sent } = fakeNetwork()
  const { host, guest } = await pair(strategy, { topic, password, secret })
  try {
    const picks = sent.filter(s => s.namespace === 'pick')
    assert.equal(picks.length, 1, 'the host picks once and the guest never does')
    assert.equal(picks[0].data, guest.session.pick)
    assert.equal(host.session.pick, guest.session.pick)
    assert.equal(typeof picks[0].target, 'string', 'sent to the paired peer, not the room')
  } finally {
    host.close()
    guest.close()
  }
})

test('close() settles only once the peer has been told', async () => {
  // Trystero's leave() sends a leave message and waits 99 ms for it to go out.
  // close() used to drop that promise, and the CLI's Ctrl-C handler exited
  // straight after: a sender went on for 11 s before the connection timed out.
  // The slow leave here stands in for that wait.
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy: fast } = fakeNetwork()
  /** @type {SignalingStrategy} */
  const strategy = {
    ...fast,
    join: /** @type {SignalingStrategy['join']} */ ((config, joinTopic) => {
      const room = fast.join(config, joinTopic)
      const leave = room.leave.bind(room)
      room.leave = async () => {
        await new Promise(resolve => setTimeout(resolve, 50))
        await leave()
      }
      return room
    }),
  }

  const { host, guest } = await pair(strategy, { topic, password, secret })
  let told = false
  guest.onPeerLeave(() => { told = true })

  await host.close()
  assert.equal(told, true, 'the guest heard the leave before close() settled')
  await guest.close()
})

test('every pairing announces a public key it has never announced before', async () => {
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy, announced } = fakeNetwork()

  for (let i = 0; i < 3; i++) {
    const { host, guest } = await pair(strategy, { topic, password, secret })
    host.close()
    guest.close()
  }

  // Two peers per pairing, and each announces once to the one peer it found.
  assert.equal(announced.length, 6)
  assert.equal(new Set(announced).size, 6, 'a repeated key here means one was reused')
})

// reconnect.js keeps Trystero's reconnection lock held so a relay socket can
// never retire. Trystero's own online/offline watcher would release it on the
// first `online` event and leave it released, and test/reconnect.test.mjs cannot
// see that, because it drives makeSocket directly. Dropping this flag looks like
// tidying a default.
test('every join turns off trystero\'s own reconnection, which reconnect.js owns', async () => {
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy, joins } = fakeNetwork()

  const { host, guest } = await pair(strategy, { topic, password, secret })
  host.close()
  guest.close()

  assert.equal(joins.length, 2)
  for (const { config } of joins) {
    assert.equal(/** @type {any} */ (config).relayConfig.manualReconnection, true)
  }
})

test('frames from a third peer in the room never reach the receiver', async () => {
  // The send side has always been targeted at the paired peer, and
  // channel.js says why in as many words: a third party holding the code can
  // be sitting in this room. The receive side took frames from anyone, which
  // made that targeting a courtesy rather than a boundary -- and paired with
  // core/frame.js reading a cleartext header before authenticating it, one
  // stray frame was enough to end a live transfer.
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy } = fakeNetwork()
  const { host, guest } = await pair(strategy, { topic, password, secret })

  /** @type {Bytes[]} */
  const seen = []
  host.onFrame(bytes => seen.push(bytes))

  // A third member on the same topic, broadcasting untargeted. It never sends
  // on 'ecdh', so it does not disturb a pairing that has already settled.
  const intruder = strategy.join(
    /** @type {any} */ ({ appId: 'x', password, relayConfig: { urls: [] }, rtcConfig: {} }),
    topic,
  )
  await intruder.makeAction('frame').send(new Uint8Array([1, 2, 3]))
  await new Promise(resolve => setTimeout(resolve, 0))

  assert.deepEqual(seen, [], 'a stranger in the room must not reach the frame handler')

  // And the filter is not simply dropping everything: the peer we paired with
  // still gets through.
  await guest.channel.send(new Uint8Array([9, 9, 9]))
  await new Promise(resolve => setTimeout(resolve, 0))

  assert.equal(seen.length, 1, 'the paired peer is still delivered')
  assert.deepEqual([...seen[0]], [9, 9, 9])

  host.close()
  guest.close()
})

test('frames the paired peer sends before onFrame is registered are delivered, in order', async () => {
  // The other device does not wait for this one. The CLI registers its frame
  // handler only after its own SAS prompt returns, while the peer starts
  // sending the moment ITS person confirms: a CLI receiver sends its path
  // verdict at once, and the website's sender sends one before its verify
  // screen is even drawn. Dropped here, that verdict was control index 0, and
  // the next frame to arrive -- index 1 -- was fatal: "Out-of-order frame:
  // expected 0, got 1", seen live between two CLIs on 2026-09-12.
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy } = fakeNetwork()
  const { host, guest } = await pair(strategy, { topic, password, secret })

  await guest.channel.send(new Uint8Array([0]))
  await guest.channel.send(new Uint8Array([1]))
  await new Promise(resolve => setTimeout(resolve, 0))

  /** @type {number[]} */
  const seen = []
  host.onFrame(bytes => seen.push(bytes[0]))
  await guest.channel.send(new Uint8Array([2]))
  await new Promise(resolve => setTimeout(resolve, 0))

  assert.deepEqual(seen, [0, 1, 2], 'nothing the paired peer sent early is lost or reordered')

  host.close()
  guest.close()
})

test('an early frame past the frame bound is held as just enough of itself to be refused', async () => {
  // Sixteen held frames used to mean sixteen buffers of whatever size the
  // peer chose, since the transport reassembles a message of any length. Each
  // is now cut to one byte over MAX_FRAME_BYTES, which open() refuses on
  // length exactly as it would have refused the whole one.
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy } = fakeNetwork()
  const { host, guest } = await pair(strategy, { topic, password, secret })

  const big = new Uint8Array(MAX_FRAME_BYTES * 4).fill(5)
  for (let i = 0; i < 20; i++) await guest.channel.send(big)
  await guest.channel.send(new Uint8Array([1]))
  await new Promise(resolve => setTimeout(resolve, 0))

  /** @type {number[]} */
  const lengths = []
  host.onFrame(bytes => lengths.push(bytes.length))
  assert.deepEqual(lengths, Array(16).fill(MAX_FRAME_BYTES + 1), 'sixteen held, each cut to one byte over')

  // Once a handler is registered nothing is cut: frames go straight to it.
  await guest.channel.send(big)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(lengths.at(-1), big.length)

  host.close()
  guest.close()
})

/**
 * A flat negative, and it passes trivially today. That is the point.
 *
 * The two tests above are the shape a test usually takes: a feature works, and
 * here is the thing that breaks if it stops. Neither would have noticed the
 * bug this one guards, because that bug broke nothing a demo could see -- the
 * transfer completed, the file arrived, and the only casualty was a claim in
 * the README. Features have tests; promises usually do not.
 *
 * So this is the promise, written down where it can fail: the secret is the
 * whole credential, and it must never be a value any relay operator can read
 * off the wire. It exists for whoever later reads deriveTopic, notices it is
 * hashing 32 bytes that were already random, and concludes the hash is
 * ceremony. It is not: the topic is public and the secret is not.
 *
 * Checked against every encoding it could plausibly leak as rather than the
 * one it happens to use, since the failure mode being guarded is somebody
 * passing the secret somewhere it gets re-encoded on the way out.
 */
test('the secret never appears on the wire, in any encoding it could leak as', async () => {
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy, sent, joins } = fakeNetwork()
  const { host, guest } = await pair(strategy, { topic, password, secret })

  // One frame each way, so `sent` is not just the two ecdh announcements: the
  // frame namespace carries the payloads, and a leak there would be the worse
  // one of the two.
  await host.channel.send(new Uint8Array([1, 2, 3]))
  await guest.channel.send(new Uint8Array([4, 5, 6]))
  await new Promise(resolve => setTimeout(resolve, 0))

  host.close()
  guest.close()

  const raw = String.fromCharCode(...secret)
  /** Every text form the 32 bytes could arrive in. */
  const forms = {
    'base64url': toBase64url(secret),
    'the qrdrop: code form': encodeSecret(secret),
    'standard base64': btoa(raw),
    'lowercase hex': [...secret].map(b => b.toString(16).padStart(2, '0')).join(''),
    'uppercase hex': [...secret].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase(),
  }

  // Everything textual this process put on the wire, in one string: the topic
  // and Trystero config per join (appId, password, relayConfig, rtcConfig --
  // the one place a derived value could be swapped for the secret with no
  // payload changing), plus every string payload.
  const text = JSON.stringify({
    joins,
    strings: sent.map(m => m.data).filter(d => typeof d === 'string'),
  })

  for (const [name, form] of Object.entries(forms)) {
    assert.ok(!text.includes(form), `the secret must not reach the wire as ${name}`)
  }

  // The topic specifically, stated as its own equality rather than left to the
  // substring scan above -- this is the exact bug, and a failure here should
  // read as the bug rather than as a haystack miss.
  for (const { topic: joined } of joins) {
    assert.notEqual(joined, forms['base64url'], 'the rendezvous topic must not be the secret')
    assert.notEqual(joined, forms['the qrdrop: code form'], 'the rendezvous topic must not be the code')
  }

  // And the binary payloads, which no string scan reaches. A sealed frame is
  // ciphertext, so the 32 bytes appearing as a contiguous run in one is either
  // a spectacular coincidence or the secret being sent in the clear.
  const bytes = sent.map(m => m.data).filter(d => ArrayBuffer.isView(d) || d instanceof ArrayBuffer)
  assert.ok(bytes.length >= 2, 'expected the two frames above, or this checks nothing')

  for (const payload of bytes) {
    const view = ArrayBuffer.isView(payload)
      ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
      : new Uint8Array(payload)
    assert.ok(!containsBytes(view, secret), 'the secret must not reach the wire as raw bytes')
  }
})

/**
 * A hand-driven member of the fake topic, for the tests below that need a
 * peer which does not behave like joinVia: one that never commits, one from
 * before commitments existed, one that reveals a key it did not commit to.
 *
 * @param {SignalingStrategy} strategy
 * @param {string} topic
 * @param {string} password
 */
function member(strategy, topic, password) {
  const room = /** @type {any} */ (strategy.join(
    /** @type {any} */ ({ appId: 'x', password, relayConfig: { urls: [] }, rtcConfig: {} }),
    topic,
  ))
  /** @type {{ ecdh: { data: unknown, from: string }[], commit: { data: unknown, from: string }[], joined: string[] }} */
  const heard = { ecdh: [], commit: [], joined: [] }
  const ecdh = room.makeAction('ecdh')
  const commit = room.makeAction('ecdh-commit')
  ecdh.onMessage = (/** @type {unknown} */ data, /** @type {{ peerId: string }} */ { peerId }) => heard.ecdh.push({ data, from: peerId })
  commit.onMessage = (/** @type {unknown} */ data, /** @type {{ peerId: string }} */ { peerId }) => heard.commit.push({ data, from: peerId })
  room.onPeerJoin = (/** @type {string} */ id) => heard.joined.push(id)
  return { room, ecdh, commit, heard }
}

const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))

test('a member who has not committed never receives our key, so it cannot grind against it', async () => {
  // The attack this guards against: someone who holds the code sees one
  // device's key, then tries keys of its own offline until the SAS it shows
  // that device equals the one it already fixed with the other. Seeing the
  // key before committing is the whole of it.
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy } = fakeNetwork()
  const host = openRoom({ topic, password, secret, role: 'host', strategies: [strategy], iceServers: [], timeoutMs: 2000 })
  host.catch(() => {})

  const grinder = member(strategy, topic, password)
  await tick()
  assert.equal(grinder.heard.commit.length, 1, 'the host committed to the newcomer')
  assert.deepEqual(grinder.heard.ecdh, [], 'the host revealed its key to a member that had committed to nothing')

  // Once it commits, it is the latched peer, and only now gets the key.
  const { createEphemeralKeypair, exportPublicKey, commitment } = await import('../src/core/session.js')
  const mine = await exportPublicKey(await createEphemeralKeypair())
  await grinder.commit.send(toBase64url(await commitment(mine)))
  await tick()
  assert.equal(grinder.heard.ecdh.length, 1)
  await grinder.room.leave()
})

test('a peer that reveals a key other than the one it committed to is refused before any SAS', async () => {
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy } = fakeNetwork()
  const host = openRoom({ topic, password, secret, role: 'host', strategies: [strategy], iceServers: [], timeoutMs: 2000 })

  const grinder = member(strategy, topic, password)
  const { createEphemeralKeypair, exportPublicKey, commitment } = await import('../src/core/session.js')
  const committed = await exportPublicKey(await createEphemeralKeypair())
  const ground = await exportPublicKey(await createEphemeralKeypair())
  await tick()
  await grinder.commit.send(toBase64url(await commitment(committed)))
  await tick()
  // It has the host's key now, "ground" a new one of its own, and reveals that.
  await grinder.ecdh.send(toBase64url(ground))
  await assert.rejects(host, /pair/i, 'the host paired on a key nobody committed to')
  await grinder.room.leave()
})

test('a peer from before commitments, which sends its key on join, still pairs with the same SAS', async () => {
  // npm 0.7.0 and app 1.4.0 send their key the moment a peer joins and pair
  // on the first key they get. A new device accepts that key as its own
  // commitment, since it was fixed before ours was seen, and answers it.
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy } = fakeNetwork()
  const host = openRoom({ topic, password, secret, role: 'host', strategies: [strategy], iceServers: [], timeoutMs: 2000 })

  const { createEphemeralKeypair, exportPublicKey, establishSession } = await import('../src/core/session.js')
  const keypair = await createEphemeralKeypair()
  const old = member(strategy, topic, password)
  await tick()
  // What the old joinVia did on join.
  for (const id of old.heard.joined) await old.ecdh.send(toBase64url(await exportPublicKey(keypair)), { target: id })
  const paired = await host
  await tick()
  assert.equal(old.heard.ecdh.length, 1, 'the new host answered with its key')
  const { fromBase64url } = await import('../src/core/secret.js')
  const session = await establishSession({
    keypair, peerPublicRaw: fromBase64url(/** @type {string} */ (old.heard.ecdh[0].data)), secret, role: 'guest',
  })
  assert.equal(session.sas, paired.session.sas)
  paired.close()
  await old.room.leave()
})

/**
 * A strategy whose peers' keys reach this side `ms` late, so a test can decide
 * which network finishes first on which side.
 *
 * @param {SignalingStrategy} strategy
 * @param {number} ms
 * @returns {SignalingStrategy}
 */
function slowKeys(strategy, ms) {
  return {
    ...strategy,
    join: /** @type {any} */ ((/** @type {any} */ config, /** @type {string} */ topic) => {
      const room = /** @type {any} */ (strategy.join(config, topic))
      const make = room.makeAction.bind(room)
      room.makeAction = (/** @type {string} */ namespace) => {
        const action = make(namespace)
        if (namespace !== 'ecdh') return action
        /** @type {Function | null} */
        let handler = null
        Object.defineProperty(action, 'onMessage', {
          get: () => handler && ((/** @type {unknown[]} */ ...args) => setTimeout(() => handler?.(...args), ms)),
          set: fn => { handler = fn },
        })
        return action
      }
      return room
    }),
  }
}

test('when two networks finish in opposite orders on the two sides, the guest follows the host', async () => {
  // The race in docs/notes/pairing-race.md, forced: the host finishes on A
  // first and the guest on B. Each keeping its own first winner gave two
  // SASes that disagree with nobody attacking. The guest now waits on B for
  // a pick the host never sends there, and takes A when the pick lands.
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const a = fakeNetwork().strategy
  const b = fakeNetwork().strategy
  const named = (/** @type {SignalingStrategy} */ s, /** @type {string} */ name) => ({ ...s, name })
  /** @type {Record<string, string>} */
  const via = {}
  const open = (/** @type {'host' | 'guest'} */ role, /** @type {SignalingStrategy[]} */ strategies) =>
    openRoom({
      topic, password, secret, role, strategies, iceServers: [], timeoutMs: 5000,
      onStatus: line => { const m = /^Paired over (\w+)$/.exec(line); if (m) via[role] = m[1] },
    })

  const [host, guest] = await Promise.all([
    open('host', [named(a, 'A'), named(slowKeys(b, 150), 'B')]),
    open('guest', [named(slowKeys(a, 150), 'A'), named(b, 'B')]),
  ])
  try {
    assert.equal(via.host, 'A', 'the host should have finished on A first, or this forces nothing')
    assert.equal(via.guest, 'A', 'the guest kept the network the host did not')
    assert.equal(guest.session.sas, host.session.sas)
  } finally {
    host.close()
    guest.close()
  }
})

test('a guest paired with a host that committed waits for its pick, and a wrong one changes nothing', async () => {
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy } = fakeNetwork()
  let resolved = false
  const guest = openRoom({ topic, password, secret, role: 'guest', strategies: [strategy], iceServers: [], timeoutMs: 3000 })
  guest.then(() => { resolved = true }, () => {})

  const { createEphemeralKeypair, exportPublicKey, commitment, establishSession } = await import('../src/core/session.js')
  const { fromBase64url } = await import('../src/core/secret.js')
  const keypair = await createEphemeralKeypair()
  const mine = await exportPublicKey(keypair)
  const host = member(strategy, topic, password)
  const pick = host.room.makeAction('pick')
  await tick()
  await host.commit.send(toBase64url(await commitment(mine)))
  await tick()
  assert.equal(host.heard.ecdh.length, 1, 'the guest latched and revealed its key')
  await host.ecdh.send(toBase64url(mine))
  await tick(100)
  assert.equal(resolved, false, 'the guest resolved on a network the host had not picked')

  await pick.send('not-the-pick')
  await tick()
  assert.equal(resolved, false, 'a pick that does not match moved the guest')

  const session = await establishSession({
    keypair, peerPublicRaw: fromBase64url(/** @type {string} */ (host.heard.ecdh[0].data)), secret, role: 'host',
  })
  await pick.send(session.pick)
  const paired = await guest
  assert.equal(paired.session.sas, session.sas)
  paired.close()
  await host.room.leave()
})

test('a guest paired with a host from before commitments does not wait for a pick it will never get', async () => {
  const secret = generateSecret()
  const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
  const { strategy } = fakeNetwork()
  const guest = openRoom({ topic, password, secret, role: 'guest', strategies: [strategy], iceServers: [], timeoutMs: 2000 })

  const { createEphemeralKeypair, exportPublicKey } = await import('../src/core/session.js')
  const old = member(strategy, topic, password)
  await tick()
  for (const id of old.heard.joined) await old.ecdh.send(toBase64url(await exportPublicKey(await createEphemeralKeypair())), { target: id })
  const paired = await guest
  assert.equal(typeof paired.session.sas, 'string')
  paired.close()
  await old.room.leave()
})

/**
 * Whether `needle` appears as a contiguous run in `haystack`. Naive on
 * purpose: the inputs here are a handful of 16 KiB frames, and a real
 * substring search would be more code than the test it serves.
 *
 * @param {Uint8Array} haystack
 * @param {Uint8Array} needle
 */
function containsBytes(haystack, needle) {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer
    return true
  }
  return false
}
