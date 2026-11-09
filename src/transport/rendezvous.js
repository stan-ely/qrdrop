/**
 * Pairing with no relay: the dialler and listener ends of the offline
 * rendezvous (core/rendezvous.js has the four messages and why each is
 * there), and the PairedRoom a socket becomes once they have run.
 *
 * WHY A SECOND PAIREDROOM. On the relay path the room carries everything
 * after pairing -- the path verdict, the manifest, Accept and every frame --
 * and the LAN socket takes over only the sender's frames, at Accept. An
 * offline pairing has no room, so the socket carries the whole session from
 * the first frame. Nothing in core/ can tell: it is handed a PairedRoom and
 * a channel, which is the transport seam doing its job.
 *
 * ONE ROLL PER SECRET. The dialler counts itself paired once it has sent
 * its reveal; the listener only once it has checked one. Before that point either
 * may give up and go to the relays, and nothing was shown to anyone. After
 * it, a failure is terminal like a mismatch, because a SAS may be on a
 * screen. That is why the dialler races only the connect and the nonce and
 * keys a single connection: keying every address that answered would give
 * each its own keypair, and a listener reachable at two addresses could
 * finish on one while the dialler kept the other -- two SASes that disagree
 * with nobody attacking (docs/notes/pairing-race.md).
 *
 * Isomorphic. No DOM, no fs, no socket of its own: the dial is a
 * LanPlatform's, and a listener is node/lan-server.js's, which runs
 * answerRendezvous on each connection it takes, or the app's, which runs
 * acceptRendezvous over the connections its shell's relay hands the page.
 */

import { COMMITMENT_BYTES, createEphemeralKeypair, exportPublicKey, establishSession } from '../core/session.js'
import {
  NONCE_BYTES, createNonce, rendezvousKey,
  sealCommit, openCommit, sealListen, openListen, sealReveal, openReveal,
} from '../core/rendezvous.js'
import { createLanChannel } from './channel.js'
import { isPrivateAddress } from './room.js'

/** @typedef {import('../core/secret.js').Locator} Locator */

/**
 * How long a scanner tries the locator before going to the relays, from the
 * first connect to the listener's key. Longer than lan.js's per-address
 * dial, because here there is nothing else to fall back on yet: every second
 * of it is a second the person on an offline network waits, and every second
 * cut is a phone on a slow Wi-Fi sent to relays it cannot reach.
 * The Rust session's DIAL_TIMEOUT, and the two move together.
 */
export const DIAL_TIMEOUT_MS = 3000

/** Per connection on the listener, from the upgrade to a checked reveal. */
export const HANDSHAKE_TIMEOUT_MS = 5000

/**
 * Connections a listener runs the handshake on at once. A stranger costs a
 * slot for at most HANDSHAKE_TIMEOUT_MS and never a key. Past this the
 * OLDEST handshake is cut to make room, and the newcomer is never the one
 * turned away. Refusing the newcomer was the first design, and it handed the
 * port to anyone who kept 32 silent connections open and reopened each as it
 * timed out: the real dialler, arriving into a full house, was refused every
 * time, and on a network with no internet nothing else could pair. Evicting
 * the oldest makes a stranger churn the whole table within the few
 * milliseconds an honest handshake takes, and PER_SOURCE_HANDSHAKES makes
 * that need many addresses.
 */
export const MAX_HANDSHAKES = 32

/**
 * Handshakes one source address may hold at once; past it a newcomer from
 * that address is refused. Eight because an honest lan.js dialler opens one
 * connection per offered address, up to its MAX_ADDRS of 8, and every one of
 * them can route to the same listener from the same source.
 */
export const PER_SOURCE_HANDSHAKES = 8

/** What a locator carries, and so what a listener offers. */
export const LOCATOR_ADDRESSES = 4

/**
 * How many arrivals acceptRendezvous keeps asked for ahead of need. One is
 * not enough, and that was measured: the app's page answers each ask by
 * opening a WebSocket to its own relay, and on an Android emulator mid-pairing
 * that open took 1.6 to 2.2 s. With one ask outstanding, the replacement for
 * a socket just handed a connection was still opening when the next one
 * arrived, so every connection after the first waited out a whole open
 * before it heard a nonce, and a dialler's DIAL_TIMEOUT_MS ran out on it --
 * three of four runs, with a stranger connecting first. Two keeps one ready
 * while the other is replaced.
 */
export const SPARE_ARRIVALS = 2

// Messages a socket room holds for a caller that has not registered onFrame
// yet, as room.js's EARLY_FRAME_LIMIT and for its reason: the peer does not
// wait for this side's SAS prompt, and its path verdict is control index 0.
const EARLY_FRAME_LIMIT = 16

/**
 * The next message on a socket, or null once it has closed.
 *
 * Takes exactly one and clears its handler, so whatever arrived behind it
 * stays held in the socket (createLanSocket) for the next reader.
 *
 * @param {LanSocket} socket
 * @returns {Promise<Bytes | null>}
 */
export function nextMessage(socket) {
  return new Promise(resolve => {
    let done = false
    /** @param {Bytes | null} bytes */
    const finish = bytes => {
      if (done) return
      done = true
      socket.onmessage = null
      socket.onclose = null
      resolve(bytes)
    }
    socket.onclose = () => finish(null)
    // Assigning the handler hands over a held message synchronously, so the
    // closed check after it cannot miss one that arrived before the close.
    socket.onmessage = finish
    if (!done && !socket.open) finish(null)
  })
}

/**
 * The listener's end, on one connection. Resolves with the session once the
 * dialler's reveal has checked against its commitment, and with null for anything else: a stranger,
 * a wrong code, a dialler that went away before its reveal, or one whose
 * revealed key is not the one it committed to. The caller closes
 * the socket on null, and keeps listening.
 *
 * The keypair is generated only after the dial message verifies, and per
 * connection: a stranger never costs a key, and no two sessions share one,
 * which is the forward-secrecy rule room.js's joinVia states.
 *
 * @param {LanSocket} socket
 * @param {Bytes} secret
 * @param {CryptoKey} key rendezvousKey(secret), derived once per listener.
 * @returns {Promise<SessionKeys | null>}
 */
export async function answerRendezvous(socket, secret, key) {
  const nonce = createNonce()
  socket.send(nonce)
  const dialMessage = await nextMessage(socket)
  if (!dialMessage) return null
  const dialCommitment = await openCommit(key, nonce, dialMessage)
  if (!dialCommitment) return null

  // L goes out holding only the dialler's commitment. That order is the
  // defence against a key-grinding man in the middle (core/rendezvous.js).
  const keypair = await createEphemeralKeypair()
  const listenPublic = await exportPublicKey(keypair)
  socket.send(await sealListen(key, nonce, dialCommitment, listenPublic))
  const reveal = await nextMessage(socket)
  const dialPublic = reveal && await openReveal(key, nonce, dialCommitment, listenPublic, reveal)
  if (!dialPublic) return null

  return establishSession({ keypair, peerPublicRaw: dialPublic, secret, role: 'host' })
}

/**
 * The addresses in a locator this side will dial: private ones that are not
 * this machine. The QR is untrusted input, and a locator naming loopback or
 * a public address is either damaged or aimed at something other than the
 * other device; dialling it would make a scanned picture choose where this
 * device connects.
 *
 * @param {Locator} locator
 * @returns {string[]}
 */
export function dialableAddresses(locator) {
  return locator.addresses.filter(a => !a.startsWith('127.') && isPrivateAddress(a))
}

/**
 * The dialler's end: every address in the locator at once for the nonce, then
 * the handshake on the first to answer. Resolves with a room once the
 * reveal has gone out, or null within DIAL_TIMEOUT_MS when nobody holding the code
 * answered -- the cue to try the relays.
 *
 * @param {object} args
 * @param {Locator} args.locator
 * @param {Bytes} args.secret
 * @param {(url: string, timeoutMs: number) => Promise<LanSocket>} args.dial
 *   A LanPlatform's dial.
 * @param {number} [args.timeoutMs]
 * @param {string[]} [args.addresses] What to dial in place of the locator's
 *   filtered list. For tests on loopback, which dialableAddresses refuses.
 * @returns {Promise<PairedRoom | null>}
 */
export async function dialRendezvous({ locator, secret, dial, timeoutMs = DIAL_TIMEOUT_MS, addresses }) {
  const addrs = addresses ?? dialableAddresses(locator)
  if (!addrs.length) return null
  const key = await rendezvousKey(secret)

  /** @type {Set<LanSocket>} */
  const open = new Set()
  let expired = false
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  const late = new Promise(resolve => {
    timer = setTimeout(() => {
      expired = true
      for (const s of open) s.close()
      resolve(null)
    }, timeoutMs)
  })

  const keyed = (async () => {
    const hellos = addrs.map(async addr => {
      const socket = await dial(`ws://${addr}:${locator.port}/`, timeoutMs)
      if (expired) {
        socket.close()
        throw new Error('late')
      }
      open.add(socket)
      const nonce = await nextMessage(socket)
      if (!nonce || nonce.length !== NONCE_BYTES) {
        socket.close()
        throw new Error('not a rendezvous')
      }
      return { socket, nonce, addr }
    })
    /** @type {{ socket: LanSocket, nonce: Bytes, addr: string }} */
    let won
    try {
      won = await Promise.any(hellos)
    } catch {
      return null
    }
    const winner = won.socket
    // Every other connection is closed, whether it answered already or does
    // later: one keypair, on one connection (the header).
    for (const h of hellos) {
      h.then(({ socket }) => { if (socket !== winner) socket.close() }, () => {})
    }
    const { socket, nonce, addr } = won
    const keypair = await createEphemeralKeypair()
    const dialPublic = await exportPublicKey(keypair)
    // The commitment, not the key: D stays off the wire until L is on it.
    const sealed = await sealCommit(key, nonce, dialPublic)
    socket.send(sealed)
    const reply = await nextMessage(socket)
    const listenPublic = reply && await openListen(key, nonce, sealed.slice(0, COMMITMENT_BYTES), reply)
    if (!listenPublic || expired) {
      socket.close()
      return null
    }
    return { socket, nonce, addr, keypair, dialPublic, listenPublic }
  })()

  const met = await Promise.race([keyed, late])
  clearTimeout(timer)
  if (!met) return null
  const { socket, nonce, addr, keypair, dialPublic, listenPublic } = met
  open.clear()

  // Past this send the dialler is paired, and a failure is terminal: the
  // listener may already hold the reveal and be showing its SAS. A WebSocket
  // send queues the whole message or nothing, so there is no half-sent
  // reveal for a timeout to cut, which is why it stays outside the timer.
  socket.send(await sealReveal(key, nonce, dialPublic, listenPublic))
  const session = await establishSession({ keypair, peerPublicRaw: listenPublic, secret, role: 'guest' })
  return createSocketRoom({ session, socket, peer: addr })
}

/**
 * A listener that does not own its socket server: it pulls arrived
 * connections from `arrivals` and runs answerRendezvous on each, keeping the
 * first that proves the code. The app's page is the caller
 * (app/src/lan.js), because a webview cannot accept a connection and its
 * shell's relay (src-tauri/src/lan.rs, `offline_listen`) can, but has no
 * secret: the relay hands the page every connection, and the page decides.
 *
 * node/lan-server.js's listenOffline keeps the same rules with a server
 * that pushes: at most `limit` handshakes at once, each cut at `timeoutMs`,
 * at most `perSource` of them from one address, and one win. `spare` calls
 * to `arrivals()` are always outstanding, even at the limit, and an arrival
 * into a full house cuts the oldest handshake rather than waiting behind it
 * (MAX_HANDSHAKES says why). This used to stop asking at the limit, which
 * left the relay holding the real peer behind 32 silent strangers until its
 * own cap dropped it.
 *
 * `arrivals` resolves null once the source has ended, which ends the
 * listener as a failure unless it already won.
 *
 * @param {object} args
 * @param {Bytes} args.secret
 * @param {() => Promise<{ socket: LanSocket, from: string } | null>} args.arrivals
 * @param {number} [args.limit]
 * @param {number} [args.timeoutMs]
 * @param {number} [args.spare] Arrivals asked for ahead of need (SPARE_ARRIVALS).
 * @param {number} [args.perSource] Handshakes one address may hold (PER_SOURCE_HANDSHAKES).
 * @returns {{ accepted: Promise<PairedRoom>, close: () => void }}
 */
export function acceptRendezvous({
  secret, arrivals, limit = MAX_HANDSHAKES, timeoutMs = HANDSHAKE_TIMEOUT_MS, spare = SPARE_ARRIVALS,
  perSource = PER_SOURCE_HANDSHAKES,
}) {
  const keyed = rendezvousKey(secret)
  // Insertion-ordered, so the first key is the oldest handshake.
  /** @type {Map<LanSocket, string>} */
  const running = new Map()
  let asking = 0
  let done = false

  /** @type {(room: PairedRoom) => void} */
  let resolveAccepted = () => {}
  /** @type {(error: Error) => void} */
  let rejectAccepted = () => {}
  /** @type {Promise<PairedRoom>} */
  const accepted = new Promise((resolve, reject) => {
    resolveAccepted = resolve
    rejectAccepted = reject
  })
  accepted.catch(() => {})

  /** @param {Error} error */
  const end = error => {
    if (done) return
    done = true
    for (const socket of running.keys()) socket.close()
    running.clear()
    rejectAccepted(error)
  }

  /**
   * @param {LanSocket} socket
   * @param {string} from
   */
  const handshake = async (socket, from) => {
    let fromHere = 0
    for (const source of running.values()) if (source === from) fromHere++
    if (fromHere >= perSource) return socket.close()
    if (running.size >= limit) {
      const [oldest] = running.keys()
      running.delete(oldest)
      oldest.close()
    }
    running.set(socket, from)
    const timer = setTimeout(() => socket.close(), timeoutMs)
    /** @type {SessionKeys | null} */
    let session = null
    try {
      session = await answerRendezvous(socket, secret, await keyed)
    } catch { /* a malformed message is a stranger, like a wrong MAC */ }
    clearTimeout(timer)
    running.delete(socket)
    // Open is checked as well: the timeout can land during the last await
    // of a handshake that then succeeds, on a socket it has already closed.
    if (!session || done || !socket.open) {
      socket.close()
      return ask()
    }
    done = true
    for (const other of running.keys()) other.close()
    running.clear()
    resolveAccepted(createSocketRoom({ session, socket, peer: from }))
  }

  const ask = () => {
    while (!done && asking < spare) {
      asking++
      arrivals().then(arrived => {
        asking--
        if (!arrived) return end(new Error('Stopped listening'))
        if (done) return arrived.socket.close()
        handshake(arrived.socket, arrived.from)
        ask()
      }, error => {
        asking--
        end(error instanceof Error ? error : new Error(String(error)))
      })
    }
  }
  ask()

  return {
    accepted,
    close: () => end(new Error('Stopped listening')),
  }
}

/**
 * A PairedRoom whose every frame, both ways, rides one authenticated socket.
 *
 * - `channel` is the socket's from the start, and never switches.
 * - The peer leaving is the socket closing; leaving is closing it.
 * - `path()` is 'local': the rendezvous dials only private addresses.
 * - `direct` is what tells a caller not to negotiate a LAN or QUIC upgrade,
 *   since it is already on the link either would offer. A sender that sent
 *   a lan-hello anyway would be answered, and would open a second socket to
 *   the peer it is already talking to.
 *
 * @param {object} args
 * @param {SessionKeys} args.session
 * @param {LanSocket} args.socket
 * @param {string} args.peer The peer's address, as peerId: there is no
 *   Trystero id, and nothing else in the room to tell it apart from.
 * @returns {PairedRoom}
 */
export function createSocketRoom({ session, socket, peer }) {
  /** @type {((bytes: Bytes) => unknown) | null} */
  let frameHandler = null
  /** @type {Bytes[]} */
  const early = []
  /** @type {(() => void) | null} */
  let peerLeft = null
  let closing = false
  /** @type {Array<() => void>} */
  const closers = []

  /** @type {() => void} */
  let markClosed = () => {}
  /** @type {Promise<void>} */
  const closed = new Promise(resolve => { markClosed = resolve })

  socket.onmessage = bytes => {
    if (frameHandler) return frameHandler(bytes)
    if (early.length < EARLY_FRAME_LIMIT) early.push(bytes)
  }
  socket.onclose = () => {
    markClosed()
    if (!closing) peerLeft?.()
  }
  // Closed during the handshake's last await, with no close event left to see.
  if (!socket.open) markClosed()

  return {
    session,
    peerId: peer,
    channel: createLanChannel(socket),
    direct: true,

    onFrame(callback) {
      frameHandler = callback
      for (const bytes of early.splice(0)) callback(bytes)
    },

    onPeerLeave(callback) {
      peerLeft = callback
    },

    path: async () => 'local',
    pathEvidence: async () => null,
    isRelayed: async () => false,

    // Nothing to adopt: a second socket to the same peer can only be slower
    // than this one, and frames split across two would race each other.
    attachLan(other) {
      other.close()
    },

    // Already there, which is the answer a sender at Accept wants.
    sendOverLan: () => !closing && socket.open,

    onClose(fn) {
      closers.push(fn)
    },

    /**
     * Settles when the socket has closed, or after a second, so a process
     * about to exit gives the close frame its chance to go out, which is what
     * tells the other device, and is never held hostage by a peer that does
     * not answer it.
     */
    close() {
      if (!closing) {
        closing = true
        for (const fn of closers.splice(0)) {
          try { fn() } catch { /* a closer failing must not keep the socket open */ }
        }
        socket.close()
      }
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer
      const bound = new Promise(resolve => { timer = setTimeout(resolve, 1000) })
      return Promise.race([closed, bound]).then(() => clearTimeout(timer))
    },
  }
}
