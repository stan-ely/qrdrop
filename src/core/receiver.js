/**
 * Inbound side of a transfer.
 *
 * One demultiplexer serves both roles, because a peer is simultaneously
 * receiving files and receiving the replies to files it is sending. Control
 * frames addressed to our sender (accept / decline / done) are pushed onto the
 * shared control stream; everything else is handled here.
 *
 * The receiver never trusts the frame it was handed to tell it where the frame
 * belongs. Expected indices come from state tracked locally and are passed into
 * open(), so a peer that replays, skips, or reorders is rejected before a byte
 * of it reaches the disk.
 *
 * Rejected how, though, is the part that matters, and there are two answers
 * rather than one. A frame whose tag fails did not come from our peer at all,
 * and the only correct response is to drop it: anything louder hands whoever
 * sent it the power to end a transfer they cannot read. A frame whose tag
 * PASSES and whose index is still wrong is our peer contradicting itself, and
 * that is fatal, because it is either a bug in this protocol or an attempt to
 * make a partial file look whole. See open() in frame.js for the ordering that
 * makes those two distinguishable.
 */

import {
  CHUNK_SIZE, HEADER_BYTES, TYPE_CHUNK, TYPE_CONTROL, UnauthenticatedFrame,
  decodeHeader, open, openControl,
} from './frame.js'
import { sendControl as sendControlFrame } from './control.js'
import { EMPTY_CHAIN, chainHash, hex, equalHex } from './digest.js'

/**
 * Why a manifest cannot be acted on, or null when it can.
 *
 * Nothing checked one before this, and every check downstream assumed a
 * number. A sender that left `size` out, or sent an object, made both
 * `size > RELAYED_MAX_BYTES` (the relay cap, element.js and cli.js) and
 * `received > manifest.size` (the over-size check, below) compare against
 * NaN and come out false: the cap never declined, and chunks were written
 * without limit until a `complete` that need never come. The offer screen
 * said "NaN KB". The peer is authenticated by then, so this is a paired
 * sender misbehaving, and it is fatal like every other contradiction from
 * our own peer. The Rust receiver's serde types already refuse the same.
 *
 * @param {Manifest} m
 * @returns {string | null}
 */
export function manifestProblem(m) {
  // fileSeq 0xffffffff is the control frames' (frame.js's CONTROL_SEQ).
  if (!Number.isInteger(m.seq) || m.seq < 0 || m.seq >= 0xffffffff) return 'seq'
  if (typeof m.name !== 'string') return 'name'
  if (m.mime !== undefined && typeof m.mime !== 'string') return 'mime'
  if (!Number.isSafeInteger(m.size) || m.size < 0) return 'size'
  if (m.chunks !== Math.max(1, Math.ceil(m.size / CHUNK_SIZE))) return 'chunks'
  return null
}

// Replies to our sender, versus offers addressed to us.
const SENDER_REPLIES = ['accept', 'decline', 'done', 'error']

// Application-level flow control. The transport hands frames to handleFrame()
// fire-and-forget, as fast as the DataChannel delivers them -- see the wiring
// in web/element.js and cli.js, `room.onFrame(f => receiver.handleFrame(f)...)`,
// whose returned promise nothing awaits. handleFrame() only appends to a
// promise chain, so when createSink()'s write() drains slower than frames
// arrive that chain fills with unresolved closures -- each pinning one frame's
// ~16 KiB -- until the whole file is resident in RAM. SCTP flow control never
// steps in, because this side never stops reading.
//
// So we tell the peer to stop. Above PAUSE_AT bytes accepted-but-not-yet-
// written we send { t: 'pause' }; once the backlog falls back below RESUME_AT
// we send { t: 'resume' }. The gap between them is hysteresis: a single
// threshold would emit a pause/resume pair on every frame at the boundary.
//
// Degrades both ways. A sender too old to know 'pause' drops it as an
// unrecognised control type and keeps sending -- today's unbounded behaviour,
// so this is never a regression. A receiver too old to send 'pause' simply
// never does, and the sender's gate stays open. The bound exists only when
// both peers run this code.
const PAUSE_AT = 4 * 1024 * 1024
const RESUME_AT = 1 * 1024 * 1024

// The bound above is a request, and a sender that ignores it used to grow this
// side's memory without limit, a file's worth of closures in the queue. So past
// PENDING_LIMIT the transfer fails. Sixteen times PAUSE_AT, because a sender
// that honours the pause still overshoots by whatever was in flight when it
// arrived: a round trip's worth of bytes plus the channel's buffer, single-
// digit megabytes on a fast LAN. Every sender since npm 0.4.0, which is older
// than the first app release, honours it, so the one peer this fails is one
// that ignores it on purpose.
const PENDING_LIMIT = 16 * PAUSE_AT

/**
 * @param {object} args
 * @param {Channel} args.channel
 * @param {CryptoKey} args.sendKey Used only for the replies this side originates.
 * @param {CryptoKey} args.recvKey Used to open everything the peer sends.
 * @param {ControlStream} args.control
 * @param {() => number} args.nextControlIndex
 * @param {(offer: { manifest: Manifest, accept: () => Promise<Sink | null>, decline: () => Promise<void> }) => void} args.onOffer
 * @param {(p: ReceiveProgress) => void} [args.onProgress]
 * @param {(file: { name: string, size: number, digest: string }) => void} [args.onFileDone]
 * @param {(error: unknown) => void} [args.onError]
 * @param {(path: NetworkPath) => void} [args.onPeerPath] The peer's own view of
 *   the network route. Advisory: nothing waits for it, and a peer that never
 *   sends one is not an error.
 * @param {(msg: Extract<ControlMessage, { t: 'lan-hello' | 'lan-offer' }>) => void} [args.onPeerLan]
 *   The peer's half of the local-network negotiation (transport/lan.js).
 *   Advisory in the same way as onPeerPath: a transfer never waits on it.
 * @param {(manifest: Manifest) => Promise<Sink | null>} args.createSink Where received
 *   bytes land. Required, and deliberately not defaulted: this module is the
 *   runtime-agnostic core, and a default would have to name either the browser
 *   sink (File System Access) or the Node one (fs), dragging one runtime's
 *   globals into a file that must run in both. src/web/ and src/node/ each
 *   supply their own; the tests supply a third. Resolving null means the
 *   person chose not to save -- a dismissed dialog -- and is a decline.
 *   Rejecting means saving failed, and is not one: see accept().
 * @returns {{
 *   handleFrame: (bytes: Bytes) => Promise<boolean>,
 *   cancel: () => Promise<void>,
 *   settled: () => Promise<void>,
 *   readonly busy: boolean,
 *   readonly dropped: number,
 *   readonly pending: number,
 * }}
 */
export function createReceiver({
  channel, sendKey, recvKey, control, nextControlIndex,
  onOffer, onProgress, onFileDone, onError, onPeerPath, onPeerLan, createSink,
}) {
  let controlIn = 0

  // Frames that failed their tag and were dropped. Diagnosis, not a fault
  // counter: a healthy transfer sees zero, and a non-zero count beside a
  // transfer that still COMPLETED is the evidence that something else is
  // putting packets into this room. Without it, dropping silently would mean
  // the next report of this looks exactly like nothing happening.
  let dropped = 0

  // Bytes handed to handleFrame() but not yet through sink.write(): the backlog
  // the pause/resume pair bounds. Exposed as `pending` for the same reason
  // `dropped` is -- so a memory problem under a slow sink is measurable rather
  // than inferred from a heap that keeps climbing.
  let pending = 0
  let flowPaused = false

  // Set by the first fatal failure and by cancel(), and never cleared: this
  // receiver's session is over either way. Every frame already queued behind
  // that point is skipped rather than processed against a transfer that no
  // longer exists -- which is what the error storm was. abortActive nulled
  // `active`, each chunk still in flight threw "Chunk arrived with no accepted
  // file" and reported itself, and on a device the real cause was on screen
  // for four milliseconds under 119 of them (app/CAPABILITIES.md). Only an
  // authenticated failure or the person cancelling sets it, so it gives a
  // stranger nothing the drop arm in processFrame takes away.
  let halted = false

  /**
   * @type {{
   *   manifest: Manifest,
   *   sink: Sink,
   *   expected: number,
   *   digest: Bytes,
   *   received: number,
   * } | null}
   */
  let active = null
  // An offer delivered to onOffer and not yet answered.
  let offered = false

  // Every reply this side originates goes through control.js's sendControl,
  // which queues on nextControlIndex so that replies reach the wire in index
  // order however they overlap.
  /** @type {(obj: ControlMessage) => Promise<void>} */
  const sendControl = obj => sendControlFrame({ channel, key: sendKey, nextControlIndex }, obj)

  // pause/resume fire from handleFrame() and its settle handler, so nothing
  // awaits them. This used to keep a promise chain of its own, on the belief
  // that these two were the only sends not already ordered by the inbound frame
  // queue. They were not the only ones: the path verdict goes out beside them,
  // and accept()/decline() run from a click. Ordering moved into sendControl,
  // one queue per direction, which is what covers all of them.
  /** @param {'pause' | 'resume'} t */
  const signalFlow = t => {
    sendControl({ t }).catch(() => {
      // The channel is gone. The transfer surfaces that on its next frame; a
      // rejection here must not escape the transport's unawaited handleFrame()
      // call and become an unhandledRejection.
    })
  }

  // Re-checked after `pending` grows (considerPause) and after it shrinks
  // (considerResume). Split rather than one function because the two are called
  // from different places and the flag makes each edge fire exactly once.
  function considerPause() {
    if (flowPaused || pending < PAUSE_AT) return
    flowPaused = true
    signalFlow('pause')
  }
  function considerResume() {
    if (!flowPaused || pending > RESUME_AT) return
    flowPaused = false
    signalFlow('resume')
  }


  /**
   * Tell the peer before giving up locally.
   *
   * Without this the sender waits for a reply that will never arrive: it has
   * finished transmitting and is blocked on 'done' while the receiver has
   * already torn its side down. A silent receiver is indistinguishable from a
   * slow one, so the failure has to be stated rather than implied.
   *
   * @param {unknown} reason
   */
  async function abortActive(reason) {
    halted = true
    const seq = active?.manifest?.seq
    const sink = active?.sink
    active = null
    // Swallowed: the thing being reported is `reason`, and an abort that fails
    // as well must not become the message that replaces it.
    if (sink) await sink.abort().catch(() => {})
    await tellPeer(seq ?? 0, reason)
    onError?.(reason)
  }

  /**
   * @param {number} seq
   * @param {unknown} reason
   */
  async function tellPeer(seq, reason) {
    try {
      await sendControl({
        t: 'error',
        seq,
        message: String(
          reason instanceof Error ? reason.message : reason,
        ).slice(0, 200),
      })
    } catch {
      // The channel itself may already be gone; the local error still reports.
    }
  }

  /** @param {Manifest} manifest */
  async function handleManifest(manifest) {
    if (active) throw new Error('Peer offered a file while one was already in flight')
    // A second offer before the first is answered is something no sender
    // does, since every one waits for its reply, and the Rust receiver has
    // always refused it. Accepting it here let a sender replace the offer on
    // screen just before the click, so Accept answered metadata the person
    // had not read.
    if (offered) throw new Error('Peer offered a second file before the first was answered')
    const problem = manifestProblem(manifest)
    if (problem) throw new Error(`Peer sent an unusable offer: ${problem}`)
    offered = true

    const decline = async () => {
      active = null
      offered = false
      await sendControl({ t: 'decline', seq: manifest.seq })
    }

    // accept() must run inside a user gesture: opening the destination uses
    // showSaveFilePicker, which browsers refuse outside one.
    const accept = async () => {
      if (halted) return null
      /** @type {Sink | null} */
      let sink
      try {
        sink = await createSink(manifest)
      } catch (error) {
        // A failure, not a choice, and it must not be worded as one. This
        // used to catch everything as the person dismissing the save dialog,
        // which is how the Android app's sink_open failure reached the screen
        // as "The save dialog was closed" after the person had pressed Save.
        // So the peer hears why, this side stops, and the error goes back to
        // whoever clicked Accept -- the one caller with a screen to put it
        // on. Not through onError as well, which would report it twice.
        halted = true
        await tellPeer(manifest.seq, error)
        throw error
      }
      // The dialog can still be open when the receive is cancelled under it.
      // The file it has just created is released rather than written into.
      if (halted) {
        await sink?.abort().catch(() => {})
        return null
      }
      if (!sink) {
        // The person closed the dialog without choosing a location.
        await decline()
        return null
      }
      active = {
        manifest,
        sink,
        expected: 0,
        digest: EMPTY_CHAIN(),
        received: 0,
      }
      offered = false
      await sendControl({ t: 'accept', seq: manifest.seq })
      return sink
    }

    onOffer({ manifest, accept, decline })
  }

  /** @param {Bytes} frame */
  async function handleChunk(frame) {
    if (!active) {
      // Opened with no expectation purely to answer one question: is this our
      // peer? A frame that fails the tag here is a stranger's, and
      // processFrame's catch drops it. One that PASSES is our peer sending
      // chunks for a file we never accepted, which is a genuine protocol
      // violation and stays fatal.
      //
      // This used to throw on the cleartext type byte alone, which made those
      // two cases indistinguishable -- and since stray frames arrive as a
      // stream rather than one at a time, each one aborted an already-dead
      // transfer again and sent the peer one more error control frame for it.
      // That is the storm behind a "got N" that climbs while the user watches.
      await open(recvKey, frame, null)
      throw new Error('Chunk arrived with no accepted file')
    }

    // Held locally across the awaits below: cancel() can null `active` while
    // this frame is still being written, and everything after that write is
    // then about a file nobody is receiving any more.
    const current = active
    const { plaintext, last } = await open(recvKey, frame, {
      type: TYPE_CHUNK,
      fileSeq: current.manifest.seq,
      index: current.expected,
    })

    await current.sink.write(plaintext)
    if (current !== active) return
    current.digest = await chainHash(current.digest, plaintext)
    current.expected += 1
    current.received += plaintext.length

    if (current.received > current.manifest.size) {
      throw new Error('Peer sent more data than the manifest declared')
    }
    if (last && current.expected !== current.manifest.chunks) {
      throw new Error('End-of-file flag arrived at the wrong chunk')
    }

    onProgress?.({
      received: current.received,
      total: current.manifest.size,
      chunk: current.expected,
      chunks: current.manifest.chunks,
    })
  }

  /** @param {Extract<ControlMessage, { t: 'complete' }>} msg */
  async function handleComplete(msg) {
    if (!active || msg.seq !== active.manifest.seq) throw new Error('Unexpected completion')

    // Three independent ways a short or altered file gets caught.
    if (active.expected !== msg.chunks) throw new Error('Chunk count mismatch')
    if (active.received !== active.manifest.size) throw new Error('Size mismatch')
    if (!equalHex(hex(active.digest), msg.digest)) throw new Error('Digest mismatch')

    const current = active
    await current.sink.close()
    // Cancelled while the close was in flight. The file may well be whole on
    // disk by now, but the person has already been told it was abandoned, and
    // a "received" landing after that would contradict the screen they chose.
    if (current !== active) return
    const finished = { name: current.sink.name, size: current.received, digest: msg.digest }
    active = null
    await sendControl({ t: 'done', seq: msg.seq })
    onFileDone?.(finished)
  }

  /** @param {Bytes} bytes */
  async function processFrame(bytes) {
    if (halted) return
    try {
      if (bytes.length < HEADER_BYTES) throw new Error('Runt frame')

      if (decodeHeader(bytes).type === TYPE_CONTROL) {
        const msg = await openControl(recvKey, bytes, controlIn)
        controlIn += 1

        // Handled before the reply queue and entirely outside the transfer
        // state machine: 'path' is one peer telling the other what kind of
        // network route it observed, it is not part of any request/response
        // pair, and nothing ever waits for it. Pushing it into the control
        // queue would leave sendFile's control.next() holding a message it
        // did not ask for.
        if (msg.t === 'path') return void onPeerPath?.(msg.path)

        // 'pause' / 'resume' is the peer's sink asking our send loop to wait or
        // carry on. Like 'path' it answers no request and nothing awaits it as
        // a reply, so it is routed straight past the control queue -- sender.js
        // consults control.flowGate() between chunks. The pure receiving side
        // never sees this (it is the side that sends it); a misbehaving peer
        // that sent one anyway would only toggle a gate no send loop reads.
        if (msg.t === 'pause' || msg.t === 'resume') return void control.setFlow(msg.t)

        // The local-network negotiation, for the same reasons as 'path': it
        // describes the connection, answers no request here, and nothing
        // awaits it as a reply. Called synchronously and in frame order, which
        // transport/lan.js relies on: a receiver's reply to the sender's
        // hello is queued from inside this call, ahead of any Accept.
        if (msg.t === 'lan-hello' || msg.t === 'lan-offer') return void onPeerLan?.(msg)

        if (SENDER_REPLIES.includes(msg.t)) return void control.push(msg)
        if (msg.t === 'manifest') return void await handleManifest(msg)
        if (msg.t === 'complete') return void await handleComplete(msg)

        // Ignored, not fatal. This threw until adding the 'path' message
        // proved why it must not: a peer one version ahead sent a type this
        // build had never heard of, the throw reached processFrame's catch,
        // and a working transfer died with "Unknown control message" and
        // nothing saved. Any new control message is a breaking change while
        // this line throws, which makes the protocol effectively unextendable.
        //
        // Safe because the frame is already open: only a peer holding the
        // session key can produce one, so an unrecognised type is a newer
        // build talking, never an attacker probing. Anything a transfer
        // actually depends on is awaited by name in control.next(), so
        // dropping a message that no one is waiting for cannot hide a
        // failure -- it stalls into that wait instead, which is reported.
        return
      }

      await handleChunk(bytes)
    } catch (error) {
      // A frame that failed its tag is not from the peer we paired with --
      // the header is the AAD, so nobody without the session key can produce
      // one that opens. Dropping it is the only defensible response: aborting
      // would let anyone who can get a packet into this room end a transfer
      // in progress, which is exactly the failure this arm exists to close.
      //
      // Silently is not quite silently -- it is counted, and reported beside
      // a transfer rather than instead of one.
      //
      // Nor can a real fault hide behind it. A dropped chunk resurfaces at
      // handleComplete as a chunk-count, size or digest mismatch, all three
      // of which are fatal; a dropped control frame cannot swallow anything a
      // transfer depends on, because those are awaited by name in
      // control.next() and a missing one stalls into that wait. Same argument
      // as the unrecognised control message above.
      //
      // Deliberately NOT a threshold that gives up after N drops. That reads
      // like prudence and is a two-line denial of service: a stranger who can
      // send N frames gets the abort back that this change just took away.
      //
      // And a frame that was already mid-flight when the receiver stopped --
      // a write into a sink cancel() has just aborted -- is not a second
      // failure to report. The first one, or the cancel, has already said it.
      if (halted) return
      if (error instanceof UnauthenticatedFrame) {
        dropped += 1
        return
      }
      control.fail(error)
      await abortActive(error)
    }
  }

  /**
   * Feed every inbound DataChannel message here.
   *
   * Frames are processed strictly one at a time, and that serialisation is the
   * whole reason this wrapper exists.
   *
   * A real RTCDataChannel fires 'message' again without waiting for the
   * previous handler to settle, and processFrame awaits both AES-GCM
   * decryption and a disk write. Unserialised, a burst of frames runs
   * concurrently, every one of them reads the same `active.expected` before any
   * has incremented it, and the receiver rejects its own peer with something
   * like "expected 12, got 15" partway through a working transfer.
   *
   * This bit is easy to miss in testing, because a hand-written fake channel
   * naturally awaits each delivery and so hides the race. Two tabs of the same
   * browser deliver in a tight enough burst to expose it immediately.
   *
   * Serialised here rather than at the call site so that no caller can get it
   * wrong by attaching the listener in the obvious way.
   */
  let queue = Promise.resolve()

  /**
   * Resolves false for a frame that failed its tag and was dropped, true for
   * any other. room.attachLan reads it: a LAN link counts as carrying the
   * file only once a frame over it has passed its tag.
   *
   * @param {Bytes} bytes
   * @returns {Promise<boolean>}
   */
  function handleFrame(bytes) {
    // A stopped receiver processes nothing (processFrame returns at once), so
    // queueing a frame behind the others would only pin its bytes until the
    // chain reached it. That is the backlog the limit below exists to end.
    if (halted) return Promise.resolve(true)

    // Counted here, synchronously, because here is where the backlog forms:
    // every call appends one closure to `queue` and returns, whether or not
    // the frame before it has been written yet. considerPause() therefore sees
    // the true depth of the chain, not the depth as of the last frame drained.
    pending += bytes.length
    considerPause()
    if (pending > PENDING_LIMIT) {
      pending -= bytes.length
      // Unauthenticated bytes count toward this too, which is right: a
      // stranger's frames are filtered by peer id before they get here, so
      // everything counted came from the paired peer.
      void abortActive(new Error('The other device kept sending after being asked to pause'))
      return Promise.resolve(true)
    }

    const next = queue.then(async () => {
      const before = dropped
      await processFrame(bytes)
      return dropped === before
    })
    // One frame failing must not break the chain for those behind it.
    queue = next.then(() => {}, () => {})

    // Decrement once this frame is through processFrame -- for a chunk that
    // means past sink.write(). .finally keeps the returned promise settling
    // exactly as `next` does, so callers that .catch() it are unaffected.
    return next.finally(() => {
      pending -= bytes.length
      considerResume()
    })
  }

  /**
   * Ends this side's part without calling it a failure: the person pressed
   * Cancel. Aborts the file being received, if there is one, so the partial
   * file and whatever handle is behind it go with the session. The network
   * receive path used to close the room and nothing else, and a phone kept
   * 15,910,050 bytes of a cancelled 64 MiB receive under the name it was
   * given. Tells the peer nothing and reports nothing -- the peer learns from
   * the room closing, which is what the caller does next.
   *
   * Not queued behind the inbound frames, because a cancel waits for nothing.
   * A frame mid-write when it lands finds `active` gone and stops there
   * (handleChunk), and every frame after it is skipped. Idempotent, and a
   * no-op on a receiver that has already stopped, so it is safe to run on
   * every teardown.
   */
  async function cancel() {
    if (halted) return
    halted = true
    const sink = active?.sink
    active = null
    if (sink) await sink.abort().catch(() => {})
  }

  /**
   * Resolves once every frame already handed to handleFrame() has been through
   * processFrame, whatever became of it.
   *
   * For a caller about to act on the peer leaving. The transport delivers a
   * peer's last frame and its departure in order, but hands the frame over
   * un-awaited, so the leave handler runs while that frame is still in AES-GCM
   * decryption -- and a sender that fails its control stream there loses a
   * 'done' it had in fact been sent. That was the interop e2e's long-standing
   * flake, blamed for a while on the receiver's room.close() racing the flush
   * of its own reply. It was never the flush: Trystero sends its leave message
   * behind that reply on the same ordered channel. Reproduced first try between
   * two local CLIs as a whole 64 MB transfer reported as a disconnect, and it
   * turns a decline, or an error the receiver sent before closing, into the
   * same wrong message.
   *
   * `queue` is read at the call, so a frame arriving after it is not waited
   * for; a peer that has left sends none.
   *
   * @returns {Promise<void>}
   */
  function settled() {
    return queue
  }

  return {
    handleFrame,
    cancel,
    settled,
    get busy() { return active !== null },
    get dropped() { return dropped },
    get pending() { return pending },
  }
}

/**
 * Tells the peer which network route this side observed.
 *
 * Sealed and index-counted like every other control message rather than sent
 * beside them in the clear. The verdict is not a secret -- a TURN operator
 * carrying the packets can already see the path -- but an unauthenticated one
 * could be forged, and a forged 'local' suppresses the warning that a transfer
 * is about to cost someone money. Cheap to authenticate, so authenticate it.
 *
 * Fire-and-forget by contract: the peer may never send one back, may be an
 * older build that has never heard of this message, or may answer after the
 * transfer is over. Nothing waits on it, and a failure here must never fail a
 * transfer -- callers swallow the rejection.
 *
 * @param {object} args
 * @param {Channel} args.channel
 * @param {CryptoKey} args.key This side's send key.
 * @param {() => number} args.nextControlIndex
 * @param {NetworkPath} args.path
 * @returns {Promise<void>}
 */
export async function sendPathVerdict({ channel, key, nextControlIndex, path }) {
  // Through sendControl like every other control frame -- and this is the
  // message that showed why that has to be true of all of them. It is fired
  // beside the manifest on a sender and beside Accept on a receiver, so with a
  // take-index-then-seal-then-send of its own it could reach the wire behind a
  // frame holding a higher index. `nextControlIndex` must be the same function
  // the rest of this side's control frames are sent with.
  await sendControlFrame({ channel, key, nextControlIndex }, { t: 'path', path })
}
