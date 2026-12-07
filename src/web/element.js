/**
 * The `<qr-drop>` custom element: session wiring, teardown, and the DOM the
 * pure `render()` cannot own.
 *
 * Both peers run a receiver, always. A sending peer still has to read the
 * accept/done/error replies coming back, and those arrive as control frames on
 * the same channel as an inbound file would.
 *
 * Two user gestures gate every transfer, and neither is decorative:
 *   - the sender confirms the SAS matches before a manifest goes out
 *   - the receiver accepts, which is also the click that lets the browser open
 *     a save destination (see web/sink.js)
 *
 * WHY A CUSTOM ELEMENT: this used to be a script that grabbed elements off
 * `document` by id and assumed it owned the whole page. That is unusable as a
 * package export -- a consumer embedding qrdrop into their own site would
 * collide on every id the moment they had two of anything on the page, or
 * even one <qr-drop> twice. A shadow root gives this component its own
 * element scope: ids in the rendered markup are only unique within one
 * instance, the way ids in a component are supposed to work.
 *
 * The frame-refusal check that used to live at the top of this file (refusing
 * to run inside an iframe) is NOT here any more -- see site/main.js. A page
 * that deliberately embeds <qr-drop> is a legitimate consumer of the package,
 * and it is not this element's place to refuse to render itself just because
 * some *other*, unrelated page decided to frame the specific deployment at
 * share.stan-ely.com. That refusal is a property of the hosted site, not of
 * the component, so it moved to the site's own entry point.
 *
 * WHY THIS FILE IS SMALL NOW: src/web/view.js is a pure function from a plain
 * state object to a vnode tree, and src/web/vdom.js turns that into real DOM.
 * What is left here is exactly what a pure function cannot hold: the
 * session/room objects, the receiver wiring, teardown, the `_sessionEnded`
 * flag, and the handful of native browser events (drag, drop, paste,
 * `location.hash`) that happen to the whole component rather than to any one
 * rendered element.
 */

import {
  generateSecret, encodeSecret, encodeSecretURL, decodePairing, deriveTopic, derivePassword,
} from '../core/secret.js'
import { openRoom, RELAYED_MAX_BYTES, combinePaths } from '../transport/room.js'
import { createControlStream, sendControl } from '../core/control.js'
import { createLanLink } from '../transport/lan.js'
import { dialRendezvous } from '../transport/rendezvous.js'
import { createReceiver, sendPathVerdict } from '../core/receiver.js'
import { sendFile } from '../core/sender.js'
import { relayCapMessage, relayCapDeclineMessage, METERED_WARN_BYTES, PEER_DISCONNECTED, LAN_CLOSED, pathDescription } from '../core/messages.js'
import { bytes } from '../core/format.js'
import { getPlatform } from './platform.js'
import { renderQR, scanQR, cameraAvailable } from './qr.js'
import { startBeamSend, startBeamReceive, DEFAULT_FPS } from './beam.js'
import { fromFile } from './source.js'
import { isText, textFile, textBytes, tooLongMessage, createTextSink, TEXT_MAX_BYTES, TEXT_MIME } from './text.js'
import { patch } from './vdom.js'
import { render, dialogContent, NO_CAMERA_SCAN, NO_SAVE_FOLDER, LOCATOR_UNREACHABLE } from './view.js'
import { enableSheetDismiss } from './sheet-gesture.js'
import { copyText } from './copy.js'
import { STYLES } from './styles.js'
import { transferRecord } from './events.js'

/**
 * @typedef {import('./platform.js').NativeFile} NativeFile
 * @typedef {import('./platform.js').NativeSession} NativeSession
 * @typedef {import('./platform.js').NativeEvent} NativeEvent
 * @typedef {import('./platform.js').NativeWord} NativeWord
 */

/**
 * A path for the native session rather than a `File`. A `File` carries no
 * `path` in any webview this ships in, and a plain object no Blob methods.
 *
 * @param {File | NativeFile} file
 * @returns {file is NativeFile}
 */
const isNativeFile = file => !(typeof Blob !== 'undefined' && file instanceof Blob) && 'path' in file && typeof file.path === 'string'

/**
 * Shown on the choose screen only when this browser cannot stream a
 * download straight to disk (see web/sink.js's canStreamToDisk). Computed
 * once per instance -- the capability does not change mid-session.
 */
const CAPABILITY_NOTE =
  'This browser cannot stream downloads to disk, so received files are held in '
  + 'memory until complete. Expect trouble much above a gigabyte.'

/**
 * Whether the primary pointer is a finger.
 *
 * The query, not a width breakpoint and not a touch-events sniff. Width is
 * the wrong question -- a tablet is as wide as a laptop and still cannot drag
 * a file onto a page -- and `'ontouchstart' in window` is true on a laptop
 * with a touchscreen, whose owner is using the trackpad. `pointer: coarse`
 * asks the one thing that matters here: is the thing doing the pointing
 * precise enough to aim at a drag target.
 *
 * Guarded, because matchMedia is absent in a non-DOM test environment and
 * this module is imported by tests that never build an element. Absent means
 * "assume a mouse", which is the behaviour this component already had.
 */
/**
 * The screens on which something is running.
 *
 * Everything except the two where nothing is: 'choose', where it has not
 * started, and 'done', where it has finished. In between there is a room open,
 * a camera on, or bytes moving, and usually a peer on the other end waiting.
 *
 * ONE SET, THREE CONSEQUENCES, and they are readings of the same fact rather
 * than a coincidence worth splitting. A host hears it through `screenchange`,
 * and the app hides its navigation for as long as it holds, which is what
 * keeps a session's screens free of anything that leaves them. The display must not sleep here
 * (_syncWakeLock), because on none of these screens is anyone touching the
 * phone -- which is exactly what a display timeout counts, and a beam runs for
 * minutes held up to another device's camera. And the back gesture must not
 * walk out of here without asking (_syncBackGuard), because leaving abandons a
 * live session rather than a screen. Two sets would be two places to add the
 * next screen to, and forgetting one fails silently.
 *
 * @type {Set<string>}
 */
const RUNNING_SCREENS = new Set([
  'send', 'receive', 'verify', 'transfer', 'beam-send', 'beam-receive',
])

/**
 * The running screens on which there is a transfer to speak of: a peer has
 * paired, or a beam has begun. Leaving one of these ends a session that the
 * host hears about as `transferend` (_recordReset); leaving the two before
 * them is only putting a QR or a camera away. A subset rather than a flag on
 * RUNNING_SCREENS, because what it answers is a different question.
 *
 * @type {Set<string>}
 */
const SESSION_SCREENS = new Set(['verify', 'transfer', 'beam-send', 'beam-receive'])

/**
 * The shortest gap between two progress renders; see _trackProgress. Ten a
 * second is smoother than a person reads a percentage, and each skipped
 * render is main-thread time the sender spends sealing the next frame instead.
 */
const PROGRESS_INTERVAL_MS = 100

const coarsePointer = () =>
  typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

/**
 * One CSSStyleSheet for every instance on the page. Null on browsers without
 * constructable stylesheets, which fall back to a <style> child; see the
 * constructor.
 * @type {CSSStyleSheet | null}
 */
const SHEET = (() => {
  try {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(STYLES)
    return sheet
  } catch {
    return null
  }
})()

/**
 * A self-contained P2P encrypted file transfer widget.
 *
 * Usage: `<qr-drop></qr-drop>` after calling `defineQRDrop()`. Everything the
 * component needs -- markup, styles, behaviour -- lives inside its shadow
 * root; the host page supplies nothing but the tag, and optionally a
 * `base-url` attribute (see `attributeChangedCallback`).
 */
export class QRDropElement extends HTMLElement {
  static get observedAttributes() { return ['base-url'] }

  constructor() {
    super()
    const root = this.attachShadow({ mode: 'open' })
    this._root = root

    // The stylesheet is adopted rather than appended as a <style> child, and
    // that is load-bearing rather than a modernisation. patch() owns every
    // child of this root: anything the view did not describe gets removed as
    // stale. A <style> element sitting at childNodes[0] is therefore
    // overwritten by the first screen vnode on the very first render, which
    // silently strips the component back to unstyled browser defaults --
    // buttons as grey chrome, the step rail as a bulleted list -- while every
    // test still passes, because the e2e reads text and visibility, not
    // paint. An adopted sheet is not a child node at all, so it is genuinely
    // outside the patched region in the way a <style> child only looked.
    //
    // It is also constructed once at module scope and shared by every
    // instance: two <qr-drop>s on a page then parse this CSS once between
    // them rather than once each.
    /**
     * @type {HTMLStyleElement | null} Fallback only; see above and _render.
     *
     * DECLARED BEFORE THE BRANCH BELOW, NOT AFTER IT. This line used to sit
     * underneath the `else` that fills it in, so the fallback built a <style>
     * element and then had it overwritten with null two statements later --
     * on every browser that took that branch. `_render`'s
     * `if (this._styleEl)` could therefore never be true, and any engine
     * without constructable stylesheets rendered the component completely
     * unstyled: exactly the failure the long comment above describes an
     * appended <style> child causing, arrived at from the other direction and
     * invisible to the same tests for the same reason (the e2e reads text and
     * visibility, not paint).
     */
    this._styleEl = null

    if (SHEET) root.adoptedStyleSheets = [SHEET]
    else {
      // No constructable stylesheets. Re-appended after each patch instead --
      // see _render.
      this._styleEl = document.createElement('style')
      this._styleEl.textContent = STYLES
    }

    /**
     * The one <dialog>, created once and never rebuilt.
     *
     * Built here rather than described in the view for the same reason the QR
     * <svg> and the beam <canvas> are: patch() stops at an `adopt`ed node and
     * never descends into it, so a dialog described in vnodes would be
     * reconciled like any other element -- and a rebuilt <dialog> is a
     * different element from the one showModal() was called on, which drops it
     * out of the browser's top layer mid-transfer.
     *
     * Its contents are patched separately, against _dialogPrev. Two roots, one
     * owner each; see _render.
     */
    this._dialogNode = document.createElement('dialog')
    this._dialogNode.className = 'sheet'

    /** @type {import('./vdom.js').VNode[] | null} prev-tree for the dialog's own patch root. */
    this._dialogPrev = null

    // Escape, and the close button on any sheet that has one. A <dialog>
    // dismissed by the platform does not tell the component anything, so
    // without this `state.modal` stays set, _render keeps calling showModal()
    // on an already-open dialog, and the sheet cannot be reopened because
    // nothing ever observed it closing.
    this._dialogNode.addEventListener('close', () => {
      // `close` is dispatched as a task, after close() has returned -- so a
      // sheet closed and another opened in the same task (one modal replaced
      // by the next) receives the first one's event once the second is
      // already up, and without this guard dismissed it. Chromium showed it:
      // the beam confirm sheet opening straight after another sheet was shut
      // by its predecessor's close. A dialog that is open is not closed,
      // whatever event is still in the queue.
      if (this._dialogNode.open) return
      // A file picked for beaming is held only while its confirm sheet is
      // open. However the sheet closes -- Cancel, Escape, or 'beam:start'
      // having already taken it -- nothing is left waiting to be started by
      // some later click.
      this._pendingBeam = null
      if (this._state.modal) this._setState({ modal: null })
    })

    // A tap beside the sheet, or a drag down from its handle, closes it as
    // Escape does, and the `close` listener above is what reports it. Asked
    // first only on the compose sheet, and only while its box holds text: that
    // is the one sheet whose contents are the person's own work, and a tap
    // beside a half-written message must not throw it away.
    enableSheetDismiss(this._dialogNode, {
      canDismiss: () => {
        if (this._state.modal !== 'text-compose') return true
        const box = /** @type {HTMLTextAreaElement | null} */ (this._dialogNode.querySelector('#text-input'))
        return !box?.value
      },
    })

    /**
     * The file picked for beaming, between the picker and the confirm sheet's
     * Start. Held here and not in `state`, which carries only its name and
     * size for the sheet's copy: a File is not something the pure view has
     * any use for, and state is what fixtures and tests construct by hand.
     * @type {File | null}
     */
    this._pendingBeam = null

    /**
     * Whether the host element is fullscreen because _setBeamEnlarged asked
     * for it -- so leaving the enlarged code exits only a fullscreen this
     * component entered, never one the embedding page did.
     */
    this._fullscreen = false

    /** @type {(() => void) | null} */
    this._onFullscreenChange = null

    /** @type {string | null} Set via the `base-url` attribute; see below. */
    this._baseURL = this.getAttribute('base-url') || null

    /**
     * The document-level paste listener, kept so disconnectedCallback can
     * take it off again. See connectedCallback for why it is not on `this`.
     * @type {((ev: ClipboardEvent) => void) | null}
     */
    this._onPaste = null

    /**
     * The window-level hashchange listener, kept for the same reason
     * _onPaste is: disconnectedCallback takes it off so a detached component
     * is not held alive. See connectedCallback for what it is for.
     * @type {(() => void) | null}
     */
    this._onHashChange = null

    /**
     * The `(pointer: coarse)` subscription, kept for the same reason the two
     * above are: disconnectedCallback has to take it off, or a detached
     * component stays subscribed to a query that outlives the page it was on.
     * Held as the pair rather than the handler alone because removal needs
     * both, and the MediaQueryList must be the same object addListener saw.
     * @type {{ query: MediaQueryList, handler: () => void } | null}
     */
    this._onPointerChange = null

    /**
     * The held screen wake lock, or null when the screen is free to sleep.
     *
     * @type {any}
     */
    this._wakeLock = null

    /**
     * Whether a wake lock request is in flight.
     *
     * request() is async and the screen can change while it is out, so
     * without this a person who reached 'transfer' and cancelled before the
     * promise settled would be handed a lock nothing would ever release --
     * and a second, third and fourth request would queue up behind every
     * re-render that asked. _acquireWakeLock re-checks the screen when the
     * promise lands, for the same reason.
     */
    this._wakeLockPending = false

    /**
     * The document-level visibilitychange listener, kept so
     * disconnectedCallback can take it off -- see _onPaste above.
     * @type {(() => void) | null}
     */
    this._onVisibility = null

    /**
     * The window-level popstate listener, kept for the same reason.
     * @type {(() => void) | null}
     */
    this._onPopState = null

    /** Whether a sentinel history entry is currently pushed. */
    this._backGuard = false

    /**
     * Whether the next popstate is one this component caused itself, by
     * winding the sentinel back off the stack on the way out of a running
     * screen. Without it that pop would be read as a back gesture and answer
     * itself with a toast on the screen the user just legitimately reached.
     */
    this._popSuppressed = false

    /**
     * Whether a back gesture has already been refused once and a second one
     * would cancel. Cleared on a timer and on every screen change, so the
     * armed window cannot outlive the screen that armed it.
     */
    this._backArmed = false

    /** @type {any} */
    this._backTimer = null

    /**
     * Whether the exchange has reached a terminal state.
     *
     * Both peers call room.close() once a transfer finishes, so each one sees
     * the other disappear. Without this flag that normal ending is reported
     * as "The other device disconnected" on a screen that has just said the
     * transfer succeeded. A disconnect still needs reporting while a transfer
     * is live -- that is what rescues a sender otherwise blocked forever
     * waiting for a 'done' that is never coming -- so the signal is
     * suppressed rather than removed.
     */
    this._sessionEnded = false

    // A live session's teardown, so cancelling never leaves a camera on, a
    // relay socket open, or a half-built peer connection lingering.
    /** @type {(() => void) | null} */
    this._teardown = null

    // The two halves of the path verdict. Both peers classify their own end
    // and tell the other, because neither sees the whole picture -- see
    // _mergePeerPath.
    /** @type {NetworkPath | null} */
    this._myPath = null
    /** @type {NetworkPath | null} */
    this._peerPath = null
    /** @type {(() => number) | null} */
    this._nextControlIndex = null

    // One-shot closures for the two safety gestures. Set when the relevant
    // offer/SAS becomes available, cleared the instant they fire (mirroring
    // the old `{ once: true }` listeners) so a slow double-click cannot
    // re-enter `showSaveFilePicker` or send a manifest twice.
    /** @type {(() => void) | null} */
    this._onVerifyConfirm = null
    /** @type {(() => void) | null} */
    this._onOfferAccept = null
    /** @type {(() => void) | null} */
    this._onOfferDecline = null

    /** @type {number | undefined} */
    this._copyTimer = undefined

    /** @type {number | undefined} Clears the transient toast; see _toast. */
    this._toastTimer = undefined

    /**
     * The running beam player, kept only so the fps control can reach it.
     *
     * Stopping it goes through `_teardown` like every other live thing, so
     * this is deliberately NOT a second teardown path -- one place that ends a
     * session is the whole reason _teardown exists.
     * @type {{ setFps: (fps: number) => void } | null}
     */
    this._beam = null

    /**
     * Frames in one full pass of the running beam, so the fps control can
     * recompute the per-pass estimate without asking the player again.
     * @type {number}
     */
    this._beamCycle = 0

    this._dispatch = this._dispatch.bind(this)

    this._state = this._initialState()
    /** @type {import('./vdom.js').VNode[] | null} */
    this._prev = null
  }

  /**
   * TEMPORARY: whether to show the raw candidate-pair dump under the badge.
   *
   * Read from the QUERY STRING on purpose. The fragment is where a transfer
   * secret lives and is the one part of a URL never sent to a server -- adding
   * unrelated flags to it invites exactly the confusion that invariant exists
   * to prevent. A debug flag is not a secret and belongs in the query, which
   * is also why decodeSecret still refuses to read a code from there.
   *
   * @returns {boolean}
   */
  _pathDebugEnabled() {
    try {
      return new URLSearchParams(location.search).get('debug') === 'path'
    } catch {
      return false
    }
  }

  /**
   * Publishes which route the connection took into state, for the badge.
   *
   * Awaited only when the transfer is big enough for the answer to change what
   * someone would do -- classifyPath polls for up to three seconds, and paying
   * that on every pairing would delay the verify screen, and so the SAS
   * gesture, including for a 40 KB photo nobody is reading the badge for.
   * Below the threshold it resolves in the background and the badge arrives a
   * moment late, which costs nothing.
   *
   * The wait deliberately happens HERE, before the offer or verify screen is
   * drawn -- never inside the Accept handler. That handler's user activation is
   * what permits showSaveFilePicker to open, and an await in front of
   * createSink spends an activation that has already expired.
   *
   * @param {PairedRoom} room
   * @param {number} size
   */
  async _publishPath(room, size) {
    this._publishPathDebug(room)

    /** @param {NetworkPath} path */
    const publish = path => {
      this._myPath = path
      if (this._sessionEnded) return
      this._announcePath(combinePaths(path, this._peerPath ?? 'unknown'))
      // No control stream, no send. This used to fall back to `() => 0`,
      // which is not a harmless default: index 0 is the manifest's, and two
      // control frames sharing an index under one key is AES-GCM nonce reuse
      // -- the exact failure frame.js counts indices to make impossible.
      // Skipping an advisory message is the only acceptable answer here.
      const nextControlIndex = this._nextControlIndex
      if (!nextControlIndex) return

      // Advisory, so the rejection is swallowed: a peer on an older build, or
      // one that has already gone, must not turn into a failed transfer.
      sendPathVerdict({
        channel: room.channel,
        key: room.session.sendKey,
        nextControlIndex,
        path,
      }).catch(() => {})
    }

    if (size > METERED_WARN_BYTES) {
      publish(await room.path())
      return
    }
    room.path().then(publish, () => {})
  }

  /**
   * Folds the peer's verdict into ours.
   *
   * Both peers see genuinely different evidence: Firefox withholds the address
   * of a peer-reflexive candidate, so the side that could not resolve the
   * other's mDNS name can only answer 'unknown' about a connection the other
   * side describes exactly. Without this, two people sitting together are
   * shown different answers for one transfer -- the original complaint about
   * this feature, in a new form.
   *
   * @param {NetworkPath} path
   */
  _mergePeerPath(path) {
    this._peerPath = path
    if (this._sessionEnded) return
    this._announcePath(combinePaths(this._myPath ?? 'unknown', path))
  }

  /**
   * TEMPORARY: stashes the candidate-pair dump into state under `?debug=path`.
   * Never awaited by anything -- a diagnostic must not be able to delay or
   * fail a transfer.
   *
   * @param {PairedRoom} room
   */
  _publishPathDebug(room) {
    if (!this._pathDebugEnabled()) return
    room.pathEvidence().then(evidence => {
      if (!this._sessionEnded) this._setState({ pathDebug: JSON.stringify(evidence, null, 2) })
    }, () => {})
  }

  /** @returns {import('./view.js').State} */
  _initialState() {
    return {
      screen: 'choose',
      role: /** @type {'sender' | 'receiver' | null} */ (null),
      status: '',
      error: /** @type {string | null} */ (null),
      code: '',
      qrNode: /** @type {Element | null} */ (null),
      qrIsLink: false,
      path: /** @type {NetworkPath | null} */ (null),
      lan: false,
      quic: false,
      pathDebug: /** @type {string | null} */ (null),
      cameraAvailable: cameraAvailable(),
      // Read once per instance, same as cameraAvailable above -- neither
      // capability changes mid-session, and platform.js's registration (if
      // any) has already happened by the time this element is constructed.
      // A native session is a WebRTC stack the page does not have to own:
      // Linux's webview has none, and the app's Rust brings its own.
      rtcAvailable: typeof RTCPeerConnection !== 'undefined' || Boolean(getPlatform().session),
      capabilityNote: getPlatform().canStreamToDisk() ? null : CAPABILITY_NOTE,
      // NOT read once, unlike the two capabilities above, and that is the
      // whole reason it is state rather than a module constant: a tablet
      // gains a coarse pointer the moment its keyboard folio comes off and
      // loses one when a mouse is plugged in. connectedCallback subscribes to
      // the query's `change` event, and scripts/check-layout.mjs sets this
      // field directly to walk the touch variant of every screen in an engine
      // whose emulation cannot fake a pointer.
      //
      // It may only ever change COPY and CSS, never the SHAPE of the tree
      // view.js returns -- see the dropzone comment there. A pointer change
      // that added or removed a vnode would shift the index of the adopted
      // <svg>, <video> and <canvas>, which vdom.js's canReuse keeps alive by
      // position: the camera would go dark and the beam canvas would orphan
      // because someone plugged in a mouse.
      coarse: coarsePointer(),
      sas: '',
      sasWords: /** @type {string[]} */ ([]),
      offer: /** @type {{ name: string, size: number } | null} */ (null),
      file: /** @type {{ name: string, size: number } | null} */ (null),
      progress: /** @type {{ moved: number, total: number } | null} */ (null),
      outcome: /** @type {'sent' | 'received' | 'declined' | 'failed' | 'too-large' | 'mismatch' | null} */ (null),
      message: /** @type {string | null} */ (null),
      digest: '',
      dragging: false,
      // The two -failed variants are not optional: _copy sets them when
      // copyText rejects, and view.js's copyLabel reads them to render
      // "Couldn't copy". This annotation had only the two success values, so
      // the widening happened silently at the assignment.
      copied: /** @type {import('./view.js').State['copied']} */ (null),
      pairing: false,
      busy: false,
      manualError: /** @type {string | null} */ (null),
      mode: /** @type {'p2p' | 'beam'} */ ('p2p'),
      beamNode: /** @type {Element | null} */ (null),
      dialogNode: /** @type {Element | null} */ (this._dialogNode),
      modal: /** @type {import('./view.js').State['modal']} */ (null),
      toast: /** @type {string | null} */ (null),
      beam: /** @type {import('./view.js').State['beam']} */ (null),
      beamEnlarged: false,
      saveLocation: /** @type {string | null} */ (null),
      savedFile: /** @type {SavedFile | null} */ (null),
      canChangeFolder: false,
      // Offered wherever a transfer can run, which is rtcAvailable's test. A
      // native session takes the text itself rather than as a path (_sendText),
      // so Linux's webview, with no WebRTC of its own, has it too.
      canSendText: typeof RTCPeerConnection !== 'undefined' || Boolean(getPlatform().session),
      canPairOffline: false,
      isText: false,
      text: /** @type {string | null} */ (null),
      draft: '',
      draftError: /** @type {string | null} */ (null),
    }
  }

  /**
   * @param {string} name
   * @param {string | null} _old
   * @param {string | null} value
   */
  attributeChangedCallback(name, _old, value) {
    if (name === 'base-url') this._baseURL = value || null
  }

  connectedCallback() {
    if (!window.isSecureContext) {
      this._fail(new Error('This page must be served over HTTPS: WebCrypto and the camera are unavailable otherwise.'))
    }

    // Render once before wiring anything else, so the ids referenced below
    // (and by drag/drop/paste guards) actually exist.
    this._render()

    // Drop/paste apply to the whole component, not to any one rendered
    // element -- "drop a file anywhere on qrdrop" is a property of the host,
    // which is why these listeners live here instead of as vnode props in
    // view.js. Guarded to the choose screen so a file cannot be dropped or
    // pasted mid-transfer, clobbering a session already in flight.
    //
    // The drag highlight is driven by a depth counter rather than by
    // dragenter/dragleave directly. Those two fire again on every crossing
    // between child elements, so a pointer moved from the dropzone onto the
    // button inside it emits a leave immediately followed by an enter --
    // clearing and re-setting the highlight, which reads as a flicker for
    // exactly as long as the user is deciding where to let go. Counting
    // enters against leaves means the highlight only clears when the pointer
    // has actually left the component.
    let dragDepth = 0
    const setDragging = (/** @type {boolean} */ on) => {
      if (this._state.dragging !== on) this._setState({ dragging: on })
    }

    this.addEventListener('dragenter', ev => {
      if (this._state.screen !== 'choose') return
      ev.preventDefault()
      dragDepth++
      setDragging(true)
    })
    this.addEventListener('dragover', ev => {
      if (this._state.screen !== 'choose') return
      ev.preventDefault() // otherwise the browser navigates to the dropped file
    })
    this.addEventListener('dragleave', () => {
      if (this._state.screen !== 'choose') return
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0) setDragging(false)
    })
    this.addEventListener('drop', ev => {
      if (this._state.screen !== 'choose') return
      ev.preventDefault()
      dragDepth = 0
      setDragging(false)
      const file = ev.dataTransfer?.files?.[0]
      if (file) this._startSend(file).catch(e => this._fail(e))
    })

    // Paste is bound to the document, not to this element, and that is not an
    // oversight. A paste event targets whatever has focus; on a freshly
    // loaded page that is <body>, and events do not travel *down* into
    // children, so a listener on this host would simply never hear the one
    // keystroke it exists to catch. Binding the document is the only way
    // "press Ctrl-V to send what you copied" actually works.
    //
    // The cost is that this component then hears pastes meant for the rest of
    // an embedder's page, so it declines any that landed in somewhere a
    // person was plainly typing, and -- as with drop -- any that arrive when
    // this is not the choose screen. It is removed again on disconnect.
    this._onPaste = ev => {
      if (this._state.screen !== 'choose') return
      const target = ev.composedPath()[0]
      if (target instanceof HTMLElement
        && (target.isContentEditable || target.closest('input, textarea'))) return
      const file = [...(ev.clipboardData?.files ?? [])][0]
      if (file) return void this._startSend(file).catch(e => this._fail(e))
      // Pasted text opens the compose sheet with it filled in, and does not
      // send. A file on the clipboard was put there on purpose; text is on
      // everyone's clipboard all the time, and a stray Ctrl-V that started a
      // pairing would be the app acting on something nobody asked it to. A
      // modal already open is left alone -- the beam sheet, or this one,
      // whose own textarea is excluded above anyway.
      const text = ev.clipboardData?.getData('text/plain') ?? ''
      if (text.trim() === '' || !this._state.canSendText || this._state.modal) return
      ev.preventDefault()
      this._setState({ modal: 'text-compose', draft: text, draftError: null })
    }
    document.addEventListener('paste', this._onPaste)

    // Auto-join: a code carried in the URL fragment (see core/secret.js's
    // encodeSecretURL) skips the "tap Receive" click, but not the SAS screen
    // -- _startReceive still stops there like every other path, so this never
    // bypasses either safety gesture, only the click that gets a user to the
    // same waiting room a scan or a pasted code would.
    this._consumeHashCode()

    // hashchange, not just the one read above, because the Tauri shell
    // delivers a scanned universal link by setting location.hash on the
    // already-running window (app/src/main.js -> app/src/deep-link.js): there
    // is no fresh page load for the connectedCallback read to catch. On the
    // deployed site this also means a link pasted into the address bar mid-use
    // is honoured instead of silently ignored. Guarded to the choose screen
    // inside _consumeHashCode so it cannot interrupt a transfer already in
    // flight. Bound here and removed in disconnectedCallback like _onPaste,
    // for the same detached-component reason.
    this._onHashChange = () => this._consumeHashCode()
    window.addEventListener('hashchange', this._onHashChange)

    // The platform drops a screen wake lock every time the page is hidden and
    // never gives it back on its own, so coming back to the foreground is the
    // only moment a lock can be re-taken -- see _syncWakeLock. Without this,
    // glancing at a notification mid-beam would leave the display free to
    // sleep for the rest of the transfer, which is both the longest and the
    // likeliest case. Bound here and removed in disconnectedCallback like
    // _onPaste, for the same detached-component reason.
    if (typeof document !== 'undefined') {
      this._onVisibility = () => this._syncWakeLock()
      document.addEventListener('visibilitychange', this._onVisibility)
    }

    // The back gesture, on every platform that has one -- see _syncBackGuard
    // for why this is a history entry rather than a Kotlin override, and why
    // it is emphatically not navigation.
    this._onPopState = () => {
      if (this._popSuppressed) {
        this._popSuppressed = false
        return
      }
      // Not on a running screen, so there is nothing to protect and no reason
      // to interfere: let the browser or the activity do what it would have.
      if (!RUNNING_SCREENS.has(this._state.screen)) return
      this._onBackGesture()
    }
    window.addEventListener('popstate', this._onPopState)

    // Fullscreen can end without us: Escape and F11 are the browser's, not
    // the component's. When it does, the enlarged code comes down with it, or
    // the overlay would stay up inside an ordinary window having lost the one
    // thing it was for.
    if (typeof document !== 'undefined') {
      this._onFullscreenChange = () => {
        if (document.fullscreenElement === this || !this._fullscreen) return
        this._fullscreen = false
        this._setBeamEnlarged(false)
      }
      document.addEventListener('fullscreenchange', this._onFullscreenChange)
    }

    // The pointer can change under a running page -- a folio keyboard comes
    // off a tablet, a mouse is plugged into a phone dock -- and the choose
    // screen's copy tells the user which gesture to make. Read once at
    // construction and never again, that copy would go on saying "drop a
    // file here" to someone now holding a tablet, which is the exact bug this
    // work exists to fix, reintroduced one layer down.
    //
    // NOTE WHAT IS NOT GUARDED ON THIS. The drag and paste listeners above
    // stay bound at every pointer, and deliberately. A touch device fires no
    // drag events at all, so unbinding them buys nothing; paste is worse than
    // nothing, because a tablet with a bluetooth keyboard and no mouse
    // reports `pointer: coarse` and can press Ctrl-V perfectly well. Guarding
    // the listener on !coarse would take a working gesture away from the one
    // device most likely to use it. What was ever wrong on touch is the copy
    // promising a gesture that does not exist, and copy is view.js's job.
    if (typeof matchMedia === 'function') {
      const query = matchMedia('(pointer: coarse)')
      const handler = () => this._setState({ coarse: query.matches })
      // addEventListener rather than the deprecated addListener, with no
      // fallback: every engine that has constructable stylesheets (see SHEET
      // above, which this component already requires for its own styling)
      // has had the modern form for years.
      query.addEventListener('change', handler)
      this._onPointerChange = { query, handler }
    }
  }

  /**
   * Hand this component a file to send, from outside it.
   *
   * THE ONE PUBLIC WAY IN, and it exists because there are now two callers
   * that are not a person clicking: the deployed site receiving an OS share
   * (site/sw.js hands the file to site/main.js), and the Tauri shell
   * receiving an Android ACTION_SEND intent. Both had the alternative of
   * reaching into _startSend, and a private method with two external callers
   * is a public method that nobody has thought about.
   *
   * Guarded to the choose screen, exactly as drop, paste and _consumeHashCode
   * are, and for the same reason: a share arriving mid-transfer would clobber
   * a session already in flight, and on this path the person did not
   * necessarily mean to interrupt anything -- Android may hand the intent to
   * an app that was already open and busy. Declining is the safe answer and
   * the return value says which happened, so a caller can tell the difference
   * between "sent" and "ignored" rather than guessing from the screen.
   *
   * It does NOT bypass either safety gesture. This is the same entry a drop
   * or a picked file uses, so the sender still confirms the SAS before a
   * manifest goes out.
   *
   * A `NativeFile` -- a path, from the app's native session -- is sent by
   * that session, and still confirms the SAS first.
   *
   * @param {File | NativeFile} file
   * @returns {boolean} whether the file was accepted. False means a transfer
   *   was already in progress and nothing was touched.
   */
  sendFile(file) {
    if (this._state.screen !== 'choose') {
      // SAYING SO, not just declining. A share arriving at a busy app is
      // exactly what _toast is for -- a change the user did not cause and
      // could not otherwise notice. Returning false silently was the first
      // shape and it is the failure this whole path is most likely to have:
      // the person taps Share, the app comes to the front showing a transfer
      // they had forgotten about, and nothing they can see connects that to
      // the file they just sent. The return value is still there for a caller
      // that wants to act on it; this is for the person holding the phone.
      this._toast(`Finish this transfer before sending ${file.name}`)
      return false
    }
    this._startSend(file).catch(e => this._fail(e))
    return true
  }

  /**
   * Start one of the choose screen's actions from outside the component --
   * sendFile's counterpart for an entry point that carries an intention rather
   * than a file.
   *
   * Its callers are the Android launcher shortcuts and the Quick Settings
   * tile, both of which mean "open qrdrop, on this screen". The OS is the menu
   * there, which is the point: a person who long-presses the icon to reach the
   * scanner should not land on the choose screen and have to choose again.
   *
   * IT GOES THROUGH _dispatch AND MUST KEEP DOING SO. Reaching past it into
   * _beginScan or _startSend would be a second way into a flow that already
   * has one, and the guarantees live on this side of that call -- most of all
   * that a send confirms the SAS before a manifest goes out. Same rule
   * sendFile is written to, and the same reason CLAUDE.md gives for there
   * being no third entry.
   *
   * Guarded to the choose screen exactly as sendFile, drop, paste and
   * _consumeHashCode are, and for a sharper reason than any of them: a tile
   * can be pulled down from inside another app while a transfer is running
   * here, and the person doing it has no way of knowing that. Declining and
   * saying so beats interrupting.
   *
   * @param {string} action One of 'receive', 'send' or 'photo'.
   * @returns {boolean} Whether it was accepted.
   */
  startAction(action) {
    // 'receive' means "point the camera at the other screen", and which scan
    // that is follows rtcAvailable -- the same test view.js's choose screen
    // makes. Without it a shortcut on a platform with no WebRTC would open a
    // scanner for a pairing code that can never arrive.
    const intents = {
      receive: this._state.rtcAvailable ? 'receive:scan' : 'beam:scan',
      send: this._state.rtcAvailable ? 'send:pick' : 'beam:pick',
      photo: 'send:photo',
    }
    const intent = intents[/** @type {keyof typeof intents} */ (action)]
    if (!intent) {
      // A name this build does not know, which means a shortcut definition
      // shipped in the Android manifest and a web layer that predates it --
      // the app updates as one package, so this is a mistake rather than a
      // version skew, and it is worth a console line.
      console.warn('qrdrop: unknown launch action', action)
      return false
    }

    if (this._state.screen !== 'choose') {
      this._toast('Finish this transfer first.')
      return false
    }

    this._dispatch(intent)
    return true
  }

  /**
   * Reads a `#qrdrop:…` code out of location.hash, clears it, and starts a
   * receive. Only on the choose screen: anywhere else a code is cleared and
   * refused with a toast, and any other hash is left alone.
   *
   * The hash is cleared immediately, before the code inside it is even
   * decoded, via replaceState rather than a normal navigation (which would add
   * a history entry). A decryption key sitting in the address bar can be
   * copied, bookmarked or shared from there without anyone realising it is
   * sensitive -- the bare `qrdrop:` code never had that problem because it
   * never went in a URL at all.
   *
   * What this cannot do is take the visit back. The browser recorded the URL,
   * fragment and all, in its history list when it navigated, before any
   * script ran, and replaceState rewrites the tab's entry, not that record --
   * so a browser that syncs history still carries the code to the person's
   * other devices. docs/threat-model.md lists that among the ways a code
   * leaks, and says how long one stays worth anything once it has.
   */
  _consumeHashCode() {
    const hash = location.hash.slice(1)
    if (!hash) return
    // The done screen is not busy, whatever it is showing: the session it
    // reports has ended, and a code scanned with the system camera while the
    // app sits there is the next transfer. It used to be refused with "Finish
    // this transfer first." -- about a transfer that had finished -- and was
    // then gone, measured on a phone. The one roll per secret is not touched:
    // that rule is about re-entering our own pairing, and this is a new secret
    // the other device chose.
    if (this._state.screen === 'done') {
      try {
        decodePairing(hash)
        this._reset()
      } catch { /* an ordinary anchor; left to the branch below */ }
    }
    if (this._state.screen !== 'choose') {
      // Busy: the code is refused, and it is still cleared. This used to
      // return before the replaceState, so a code that arrived mid-transfer
      // stayed in the address bar, was copied into every entry the back
      // guard pushes, and was joined automatically on the next load -- a
      // pairing the person had every reason to think had been ignored. Only
      // a code is cleared here; an ordinary anchor is the page's business.
      try {
        decodePairing(hash)
      } catch {
        return
      }
      history.replaceState(history.state, '', location.pathname + location.search)
      this._toast('Finish this transfer first.')
      return
    }
    history.replaceState(null, '', location.pathname + location.search)
    try {
      const { secret, locator } = decodePairing(hash)
      this._startReceive(secret, locator).catch(e => this._fail(e))
    } catch {
      // Not a qrdrop code -- an ordinary in-page anchor, most likely.
      // Nothing to do; this element does not own the rest of the page's hashes.
    }
  }

  /**
   * Tears down any live session on the way out, for the same reason reset()
   * does -- an element that gets removed from the page mid-transfer must not
   * leave a camera or a peer connection behind it.
   */
  disconnectedCallback() {
    // The document-level paste listener above outlives this element unless it
    // is taken off by hand; left behind, it would keep a detached component
    // (and the session it may still be holding) alive for the page's lifetime.
    if (this._onPaste) document.removeEventListener('paste', this._onPaste)
    this._onPaste = null

    if (this._onHashChange) window.removeEventListener('hashchange', this._onHashChange)
    this._onHashChange = null

    if (this._onVisibility) document.removeEventListener('visibilitychange', this._onVisibility)
    this._onVisibility = null

    if (this._onPopState) window.removeEventListener('popstate', this._onPopState)
    this._onPopState = null

    if (this._onFullscreenChange) document.removeEventListener('fullscreenchange', this._onFullscreenChange)
    this._onFullscreenChange = null
    if (this._fullscreen && document.fullscreenElement === this) document.exitFullscreen().catch(() => {})
    this._fullscreen = false
    // Takes the sentinel back off the history stack if one is still pushed,
    // via the isConnected term in _syncBackGuard. A detached component leaving
    // its guard behind would make the page's own back button dead for one
    // press, on a page that no longer has anything to guard.
    this._syncBackGuard()
    this._disarmBack()

    // Before _teardown, so a component pulled out of the document mid-beam
    // stops holding the display on. Nothing else would ever release it: the
    // lock outlives the element, and the screen it was taken for is gone.
    this._releaseWakeLock()

    if (this._onPointerChange) {
      const { query, handler } = this._onPointerChange
      query.removeEventListener('change', handler)
    }
    this._onPointerChange = null

    try { this._teardown?.() } catch { /* already gone */ }
    this._teardown = null
    clearTimeout(this._copyTimer)
    clearTimeout(this._toastTimer)
  }

  /**
   * @param {string} intent
   * @param {any} [payload]
   */
  _dispatch(intent, payload) {
    switch (intent) {
      case 'send:pick': {
        // A native session sends a path, which only the platform's own picker
        // gives up; without one (Android) the page's picker and session stay.
        const pick = getPlatform().session?.pick
        if (!pick) return this._pickFile()
        return void pick().then(file => file && this._startSend(file)).catch(e => this._fail(e))
      }
      // Same picker, told to open the camera. See _pickFile for why this is a
      // parameter rather than a second function.
      case 'send:photo': return this._pickFile(undefined, { accept: 'image/*', capture: 'environment' })
      case 'receive:scan': return void this._beginScan().catch(e => this._fail(e))
      // Opens the compose sheet and nothing else; 'text:send' on that sheet is
      // what starts a pairing, exactly as 'beam:start' is for beam.
      case 'text:compose': return this._setState({ modal: 'text-compose', draftError: null })
      case 'text:send': return this._sendText(payload)
      case 'text:save': return void this._saveText().catch(e => this._fail(e))
      // Picking a file does not start the beam; it opens the confirm sheet
      // that carries BEAM_WARNING, and 'beam:start' on that sheet is what
      // starts it. See _confirmBeam.
      case 'beam:pick': return this._pickFile(async file => this._confirmBeam(file))
      case 'beam:start': return this._beginConfirmedBeam()
      case 'beam:scan': return void this._startBeamReceive().catch(e => this._fail(e))
      case 'beam:fps': return this._setBeamFps(payload)
      case 'beam:enlarge': return this._setBeamEnlarged(payload ?? !this._state.beamEnlarged)
      case 'manual:submit': return this._submitManualCode(payload)
      case 'verify:confirm': return this._onVerifyConfirm?.()
      // Not a one-shot callback like the three around it. Those need the live
      // `room` out of _startSend's closure; this needs nothing the instance
      // does not already hold, and making it a method is what lets it be the
      // same answer whichever flow put us on the verify screen.
      case 'verify:reject': return this._rejectVerification()
      case 'offer:accept': return this._onOfferAccept?.()
      case 'offer:decline': return this._onOfferDecline?.()
      // Closes the sheet only. Never routed to _reset: dismissing an
      // explanation is not declining a transfer, and a sheet whose Close
      // button silently cancelled the thing it was explaining would be the
      // most expensive possible reading of a dismissal.
      // canPairOffline is read here rather than kept from construction: the
      // app registers its LanPlatform a few milliseconds after the component
      // is defined (app/src/main.js), and the No network? sheet is the one
      // reader, so the moment it opens is the moment to ask.
      case 'modal:open': return this._setState({ modal: payload, canPairOffline: Boolean(getPlatform().lan?.openOffline) })
      case 'modal:close': return this._setState({ modal: null })
      case 'cancel': return this._reset()
      case 'restart': return this._reset()
      case 'copy': return void this._copy(payload)
      case 'save:change-folder': return void this._changeSaveFolder().catch(e => this._fail(e))
      case 'file:open': return void this._openSaved(getPlatform().openReceived)
      case 'file:reveal': return void this._openSaved(getPlatform().revealReceived)
      default: throw new Error(`Unknown intent: ${intent}`)
    }
  }

  /**
   * Applies a partial state update and re-renders synchronously.
   *
   * Two behaviours are folded in here rather than left for every call site
   * to remember:
   *
   *  - A screen change clears any stale error banner unless the same update
   *    sets a new one. The old version's error banner was a sibling of every
   *    section, cleared only by the imperative `_show()`, so it could linger
   *    across a transition; here it is simply a fact about `state.error`.
   *  - Reaching 'done' sets `_sessionEnded`, same as the old `_show('done')`
   *    did -- see the flag's own comment in the constructor for why it
   *    exists at all.
   *
   * @param {Partial<ReturnType<QRDropElement['_initialState']>>} partial
   */
  _setState(partial) {
    const prior = this._state
    const prevScreen = prior.screen
    if ('screen' in partial && partial.screen !== prevScreen) {
      // `modal: null` alongside the error reset, and for the same reason: a
      // sheet belongs to the screen that opened it. Left set across a screen
      // change it would reopen itself over the new screen -- the beam offer
      // sheet floating above the choose screen after a cancel -- describing a
      // decision that is no longer on the table.
      //
      // beamEnlarged for the same reason: the enlarged code belongs to
      // beam-send, and an overlay that outlived the screen would cover the
      // next one with a canvas nobody is painting any more.
      partial = { error: null, modal: null, beamEnlarged: false, ...partial }
    }
    if (partial.screen === 'done') this._sessionEnded = true

    this._state = { ...this._state, ...partial }
    this._render()

    if (this._state.screen !== prevScreen) {
      // First, because the host may be keeping this component out of sight and
      // inert behind a page of its own (the app's Settings, with a deep link
      // arriving), and it has to bring it back before the focus below lands.
      // The back guard after it, so a host reading history sees the session
      // start from where it was.
      const { screen } = this._state
      this.dispatchEvent(new CustomEvent('screenchange', {
        detail: { screen, running: RUNNING_SCREENS.has(screen) },
      }))
      // With the state before as well, because the landing on done clears
      // what a failure and a mismatch would otherwise be recorded without.
      if (screen === 'done') this._recordEnd(transferRecord(this._state, { prior }))
      this._focusScreenHeading()
      // Both consequences of RUNNING_SCREENS -- whether the display may sleep
      // here, and whether the back gesture may leave. Hung off the screen
      // change rather than off every _setState because a transfer calls this
      // once per progress tick.
      this._syncWakeLock()
      this._syncBackGuard()
      this._syncFullscreen()
      // An armed "press back again" belongs to the screen that armed it. A
      // transfer that finishes inside the window would otherwise leave the
      // next press cancelling on the done screen.
      this._disarmBack()
    }
  }

  /**
   * Take or drop the screen wake lock to match the screen being shown.
   *
   * Called on every screen change and on every visibility change, and it is
   * idempotent in both directions so neither caller has to know what the
   * other did.
   *
   * WHY THIS IS IN THE COMPONENT AND NOT IN KOTLIN. The obvious home for
   * "keep the display on" is an Android window flag, and it would fix the app
   * and nothing else. The deployed site has the identical problem -- a beam
   * from Chrome on a phone is the same phone held up to the same camera for
   * the same several minutes -- so a fix that only the packaged shell gets
   * leaves the larger half of the users with the bug. navigator.wakeLock
   * needs a secure context, which the app has: wry serves the page from
   * http://tauri.localhost, and *.localhost is potentially trustworthy, which
   * WebCrypto working in the app already proves.
   *
   * Absent on Firefox, hence the feature test -- a screen that sleeps is the
   * behaviour every browser had until this line, so there is nothing to warn
   * about and nothing to fall back to.
   */
  _syncWakeLock() {
    // isConnected as well as the screen: disconnectedCallback releases too,
    // but a component torn out of the document mid-transfer must not have its
    // lock re-taken by a _setState still in flight behind it.
    const want = this.isConnected
      && RUNNING_SCREENS.has(this._state.screen)
      // The platform revokes the lock whenever the page stops being visible
      // and will not grant one while it is hidden, so asking is pointless
      // until it comes back. The visibilitychange listener is what re-asks.
      && (typeof document === 'undefined' || document.visibilityState === 'visible')

    if (want) this._acquireWakeLock()
    else this._releaseWakeLock()
  }

  _acquireWakeLock() {
    if (this._wakeLock || this._wakeLockPending) return
    const wakeLock = /** @type {any} */ (navigator).wakeLock
    if (!wakeLock) return

    this._wakeLockPending = true
    wakeLock.request('screen').then(/** @param {any} lock */ lock => {
      this._wakeLockPending = false
      // The screen may have moved on, or the element been detached, while the
      // request was out. Releasing immediately is the whole point of
      // re-checking: a lock taken for a transfer that has since been
      // cancelled has nothing left to release it.
      if (!this.isConnected || !RUNNING_SCREENS.has(this._state.screen)) {
        lock.release?.().catch(() => {})
        return
      }
      this._wakeLock = lock
      // The platform releases the lock on its own when the page is hidden,
      // and does not tell _syncWakeLock. Without this the field would still
      // name a dead sentinel, _acquireWakeLock would decline to ask for
      // another, and the screen would sleep for the rest of the transfer once
      // it had been backgrounded a single time.
      lock.addEventListener?.('release', () => {
        if (this._wakeLock === lock) this._wakeLock = null
      })
    }).catch(() => {
      // Denied, or the document was not visible after all. Not worth a
      // warning: the consequence is the display behaving as it always did.
      this._wakeLockPending = false
    })
  }

  _releaseWakeLock() {
    const lock = this._wakeLock
    this._wakeLock = null
    lock?.release?.().catch(() => {})
  }

  /**
   * Keep exactly one sentinel history entry pushed while a session is running,
   * so the back gesture has something to land on instead of leaving.
   *
   * WHAT BACK DID BEFORE THIS: closed the app, mid-transfer, silently. The
   * generated WryActivity installs an OnBackPressedCallback that calls
   * mWebView.goBack() when canGoBack() and finishes the activity otherwise, so
   * with no history to walk, a gesture made by accident on a phone ended a
   * running transfer with no confirmation and no way back. The installed PWA
   * and a mobile browser tab behave the same way for the same reason.
   *
   * A pushState entry is a navigation-controller entry, so canGoBack() sees it
   * and goBack() fires popstate -- which means one implementation in the
   * component covers the app, the PWA and the web, rather than a Kotlin
   * override that would cover only the first.
   *
   * THIS IS NOT NAVIGATION, and must not become it. The screens are not
   * history entries and back does not move between them: the entry exists only
   * to be a thing to catch, and the answer to catching it is a question, never
   * a transition. That distinction is what keeps the two safety gestures safe
   * -- back can offer to cancel on the verify screen and on beam's Accept, and
   * there is no gesture that can advance past either.
   *
   * TWO ENTRIES, NOT ONE. Catching a press means pushing the sentinel back from
   * popstate, and on a fresh app there is nothing under it until that lands, so
   * a second press in those 30-100 ms finished the activity. The spare stays
   * under the sentinel, so there is always one more entry to pop and the second
   * press reaches _onBackGesture like the first.
   *
   * THAT RE-PUSH HAS A COST THIS FILE CANNOT PAY. It runs with no user
   * activation, and after a native goBack() the WebView's canGoBack() then
   * answers false with every entry still there. The app gets round that in
   * MainActivity.onWebViewCreate. A browser's own Back button is out of reach
   * from here, and how it treats the second press has not been measured.
   */
  _syncBackGuard() {
    const running = this.isConnected && RUNNING_SCREENS.has(this._state.screen)
    if (running === this._backGuard) return

    if (running) {
      // No URL argument: the address must not change. A history entry that
      // altered the URL would be one a person could bookmark or share, and on
      // this component the only thing a URL ever carries is a code.
      this._fillBackGuard()
      return
    }

    this._backGuard = false
    this._disarmBack()
    // Wind the sentinel back off on the way out, or it would outlive the
    // session that needed it: back from the done screen would then be absorbed
    // by a guard for a transfer that has already finished, and a person would
    // have to press it twice to leave. A traversal fires popstate
    // asynchronously, hence the suppression flag rather than a local. One
    // history.go() and not two back() calls, because the second of those is not
    // reliably honoured in a WebView, and because app/src/shell.js takes the
    // first popstate after a session as the sign that its own entries are next.
    if (history.state?.qrdropGuard) {
      this._popSuppressed = true
      history.go(history.state.spare ? -1 : -2)
    }
  }

  /**
   * Brings the guard back to its two entries from wherever a press left it: on
   * the spare, or off both when two presses landed before either was answered.
   */
  _fillBackGuard() {
    if (!history.state?.qrdropGuard) history.pushState({ qrdropGuard: true, spare: true }, '')
    history.pushState({ qrdropGuard: true }, '')
    this._backGuard = true
  }

  /**
   * A back gesture arrived on a running screen.
   *
   * Answered the way Android has answered "are you sure" without a dialog for
   * fifteen years: refuse once, say so, and let a second press within the
   * window mean it. A modal would be the other option and is worse here -- it
   * is one more thing that can be dismissed by the same gesture that opened
   * it, and on the verify screen it would put a dialog over the SAS at the
   * exact moment a person is comparing four words with someone.
   *
   * The second press cancels rather than confirming anything, which is the
   * only direction back is ever allowed to move: _reset tears the session down
   * and returns to choose. There is no path from here that accepts a file or
   * confirms an SAS.
   */
  _onBackGesture() {
    // Put the sentinel straight back, so a third press is caught too. Done
    // before anything else: if this throws or the state below changes, the
    // guard must already be in place.
    this._fillBackGuard()

    // Back on the enlarged code means "put it back", which is what back
    // means on every full-screen image viewer a person has used. It is not a
    // step towards cancelling, so it neither arms nor spends the second press.
    if (this._state.beamEnlarged) {
      this._setBeamEnlarged(false)
      return
    }

    if (this._backArmed) {
      this._disarmBack()
      this._reset()
      return
    }

    this._backArmed = true
    this._toast('Press back again to cancel.')
    // Matched to the toast's own 4000ms in _toast: the window has to end when
    // the message saying it is open does, or a press four seconds after the
    // words disappeared would cancel a transfer with nothing on screen having
    // asked for it.
    this._backTimer = setTimeout(() => { this._backArmed = false }, 4000)
  }

  _disarmBack() {
    clearTimeout(this._backTimer)
    this._backArmed = false
  }

  _render() {
    this._prev = patch(this._root, render(this._state, this._dispatch), this._prev)
    // Only reached on browsers without constructable stylesheets, where the
    // sheet has to be a real child and patch() has just discarded it.
    if (this._styleEl) this._root.append(this._styleEl)

    // The dialog's own patch root. The pass above stops at the adopted node
    // and never descends into it (see vdom.js's adoptInto), so this is the
    // only thing that renders what is inside the sheet.
    //
    // Only while a sheet is wanted. A closing sheet keeps the contents it
    // closed with, because it is still on screen: sheetCSS transitions its exit,
    // and patching it to nothing at close slid out an empty box. A closed
    // <dialog> renders nothing and is inert, so the leftovers cost nothing,
    // and the next sheet patches over them before it opens.
    const wantOpen = this._state.modal !== null
    if (wantOpen) {
      this._dialogPrev = patch(
        this._dialogNode, dialogContent(this._state, this._dispatch), this._dialogPrev)
    }

    // showModal(), not the `open` attribute. Only showModal puts the element
    // in the browser's top layer, and only the top layer is immune to being
    // clipped by the fixed-height, overflow-hidden boxes this layout is now
    // made of. It also brings the focus trap, the inert background, ::backdrop
    // and Escape -- none of which this component had before, since there was
    // no keyboard handling anywhere in src/web/ at all.
    //
    // Guarded on .open in both directions: showModal() on an already-open
    // dialog throws, and close() on a closed one fires a spurious 'close'
    // event straight back into _setState.
    if (wantOpen && !this._dialogNode.open) this._dialogNode.showModal()
    else if (!wantOpen && this._dialogNode.open) this._dialogNode.close()
  }

  /**
   * Moves focus to the new screen's <h2> so assistive tech announces the
   * transition instead of leaving focus stranded on a button that just went
   * `hidden`. Deliberately never called for the SAS-confirm or Accept
   * buttons specifically -- those are safety gestures (see the class
   * comment) and must not be dismissible by a stray Enter keypress, which is
   * exactly what auto-focusing a primary button would invite.
   */
  _focusScreenHeading() {
    const heading = this._root.getElementById(`screen-${this._state.screen}`)?.querySelector('h2')
    if (heading instanceof HTMLElement) heading.focus()
  }

  /**
   * Set the network path, and say so out loud the first time it settles.
   *
   * The badge this feeds arrives a beat after the verify screen has already
   * been read -- it is the one thing on that screen that appears on its own,
   * with no gesture behind it, quietly inserting itself above the SAS tiles.
   * It is also the most security-relevant sentence in the app: "Local network"
   * and "Relayed" are materially different promises about where the bytes go,
   * and a user who never noticed the badge change has not been told.
   *
   * Once per settled value, not once per call. Both sides' verdicts arrive
   * independently (see _mergePeerPath) so this runs twice for one pairing, and
   * combinePaths can also sharpen 'unknown' into a real answer a moment later
   * -- announcing every call would toast the same fact two or three times.
   *
   * @param {NetworkPath} path
   */
  _announcePath(path) {
    const changed = path !== this._state.path
    this._setState({ path })
    if (changed && path !== 'unknown') this._toast(pathDescription(path).label)
  }

  /**
   * Announce something that just happened, briefly.
   *
   * Deliberately narrow. A toast for every state change is a UI that flashes
   * constantly and is therefore ignored, which is a worse outcome than the
   * silence it replaced -- these fire for changes the user did not cause and
   * could not otherwise notice. Anything the screen can go on describing
   * belongs in `status`; anything that went wrong belongs in the error sheet,
   * which does not disappear on a timer.
   *
   * @param {string} message
   */
  _toast(message) {
    clearTimeout(this._toastTimer)
    this._setState({ toast: message })
    // Long enough to read a short sentence twice. Cleared through _setState
    // rather than by touching the DOM, so a re-render in between cannot
    // resurrect a toast that has already expired.
    this._toastTimer = setTimeout(() => this._setState({ toast: null }), 4000)
  }

  /** @param {unknown} error */
  _fail(error) {
    console.error(error)
    // textContent, never innerHTML: some of these strings originate from the peer.
    //
    // A sheet rather than the banner this used to render at the bottom of the
    // card. The banner was the last element on a page that could be taller
    // than the screen, so the thing most worth reading was the thing least
    // likely to be seen -- and on a layout that no longer scrolls it would
    // simply be clipped. A failure is also exactly the case where a change on
    // screen has to be impossible to miss rather than quietly announced.
    this._setState({
      error: error instanceof Error ? error.message : String(error),
      modal: 'error',
    })
  }

  /**
   * Ends the live session, once, without touching the screen.
   *
   * Separate from _reset because a failure has to leave the 'done' screen
   * standing with its explanation on it rather than bouncing the user back to
   * 'choose' -- but the room underneath has to go either way, and it did not.
   * A failed transfer used to leave the room open with a receiver still wired
   * behind it, so every frame still in flight re-entered a dead state machine,
   * threw again, and sent the peer one more error control frame each time.
   *
   * _sessionEnded is set BEFORE the teardown so that the onPeerLeave handler
   * _establish installs does not stack a second modal reading "The other
   * device disconnected" on top of the real reason.
   */
  _endSession() {
    this._sessionEnded = true
    try { this._teardown?.() } catch { /* already gone */ }
    this._teardown = null
  }

  /**
   * A failed transfer must look failed.
   *
   * Landing on 'done' with outcome 'failed' clears the frozen progress bar
   * that a plain error banner would leave behind -- without this, "Received
   * 80 KB of 300 KB" would just sit there looking like a hang rather than a
   * fault the transfer has already given up on.
   *
   * @param {unknown} error
   */
  _failTransfer(error) {
    // Safe to close here and not a moment earlier: createReceiver's onError
    // fires at the END of abortActive, after sendControl({ t: 'error' }) has
    // been awaited, so the peer's notification is already on the wire. Closing
    // before that await would close the room with the error not yet sent --
    // do not move this up. (The flake CLAUDE.md once blamed on such a flush
    // was the sender acting on the leave before decrypting what preceded it;
    // see receiver.settled().)
    this._endSession()
    this._setState({ screen: 'done', outcome: 'failed', file: null, digest: '', message: null })
    this._fail(error)
  }

  /**
   * The sender says the four emoji do not match.
   *
   * The SAS is four symbols out of 64 -- 24 bits, and that number only holds
   * at ONE attempt per secret. Bits times shots is the real strength, and the
   * shots are a UX property rather than a cryptographic one: a user who can
   * re-scan the same QR after a mismatch lets an attacker keep rolling
   * against the same secret, and by the second or third try that user has
   * been taught to read a re-pair as ordinary flakiness. A genuine pairing
   * failure and an active attack look identical from here, which is exactly
   * why the recovery cannot be cheap.
   *
   * So this ends the session and lands on 'done'. Deliberately not _reset():
   * that returns to 'choose' with nothing said, which is the behaviour that
   * left the user to guess what they had just seen. Deliberately not
   * _failTransfer() either -- nothing failed, and an error sheet is the wrong
   * register for a decision the user made correctly. The one route back to a
   * pairing from 'done' is 'restart' -> _reset() -> 'choose' -> _startSend(),
   * which mints a fresh secret; test/view.test.mjs pins that this screen
   * offers no shortcut past it.
   *
   * Sender-only, matching where the control is rendered. The receiver sees
   * the same symbols and a mismatch means the same thing there, but its
   * verify screen already carries Accept and Decline and the copy is a
   * separate question -- worth its own change rather than a guess made here.
   */
  _rejectVerification() {
    if (this._state.screen !== 'verify' || this._state.role !== 'sender') return

    // Before the teardown, not after: _endSession closes the room, and a
    // confirm still armed at that point would seal a manifest into a channel
    // that has gone.
    this._onVerifyConfirm = null
    this._onOfferAccept = null
    this._onOfferDecline = null

    this._endSession()

    // `path` goes with it, which none of the other outcomes do. The badge
    // describes the route to the peer we paired with -- and on this screen
    // that peer is the one the mismatch says is relaying, so "Local network"
    // would sit directly beside "something is relaying between them" and read
    // as reassurance about the connection the user has just been told not to
    // trust. Accurate and misleading at once. Caught by looking at the
    // screenshot; every assertion in check-layout.mjs was green.
    this._setState({
      screen: 'done', outcome: 'mismatch', file: null, digest: '', message: null, path: null, lan: false, quic: false,
    })
  }

  /**
   * Tear the session down and go back to the choose screen.
   *
   * @param {string} [message] Shown in the error banner on the way out. Most
   *   resets need none -- Cancel and Restart are the user's own doing, and
   *   explaining them back would be noise. It exists for the resets the user
   *   did NOT ask for and cannot otherwise account for: dismissing the save
   *   dialog tears down a live, already-accepted transfer, and landing back
   *   on a blank choose screen with no word about it reads as a crash.
   * @param {'declined' | 'cancelled'} [outcome] How the session ended, when
   *   it was one: a Decline says so, and anything else is a cancel, or a
   *   failure the person was already shown (see _recordReset).
   */
  _reset(message, outcome) {
    const prior = this._state
    try { this._teardown?.() } catch { /* already gone */ }
    this._teardown = null
    this._beam = null
    this._beamCycle = 0
    this._onVerifyConfirm = null
    this._onOfferAccept = null
    this._onOfferDecline = null
    // Per-session, all three: a verdict or a control counter surviving into
    // the next transfer would describe a connection that no longer exists.
    this._myPath = null
    this._peerPath = null
    this._nextControlIndex = null
    clearTimeout(this._copyTimer)
    clearTimeout(this._toastTimer)
    this._setState({
      screen: 'choose', role: null, status: '', code: '', qrNode: null, qrIsLink: false,
      sas: '', sasWords: [], offer: null, file: null, progress: null,
      outcome: null, message: null, digest: '', pairing: false, copied: null, dragging: false,
      mode: 'p2p', beamNode: null, beam: null, busy: false, manualError: null,
      path: null, lan: false, quic: false, pathDebug: null, saveLocation: null, savedFile: null, canChangeFolder: false,
      isText: false, text: null, draftError: null,
      // With the timer above, or a toast standing when the session ended stays
      // for good: measured on a phone, "Press back again to cancel." outlived
      // the cancel it announced and lay over Settings and About from then on.
      toast: null,
      // Last key wins over the `error: null` _setState injects for any
      // update carrying a screen change, which is what lets this one reset
      // set an error while every other one still clears the stale one. The
      // same trick puts the message in a sheet rather than leaving it to be
      // clipped: these are the resets the user did not ask for, so the
      // explanation has to be the thing they cannot miss.
      error: message ?? null,
      modal: message ? /** @type {const} */ ('error') : null,
    })
    this._recordReset(prior, outcome)
  }

  /**
   * transferend for a session that ends on choose rather than done.
   *
   * Done is not the only ending. A receiver's Decline goes back to choose, as
   * do Cancel, a second Back, and a beam the sender stops, and a history that
   * only heard about done screens would leave out every transfer someone
   * turned down. So a reset records the session it ended, when there was one
   * worth a line: the person had paired, or a beam had started, and the
   * record has a subject. Cancelling a QR nobody scanned is not a transfer.
   * Restart from done is not either, since the done screen recorded it.
   *
   * @param {ReturnType<QRDropElement['_initialState']>} prior
   * @param {'declined' | 'cancelled'} [outcome]
   */
  _recordReset(prior, outcome) {
    if (!SESSION_SCREENS.has(prior.screen)) return
    if (!prior.file && !prior.offer && !prior.isText) return
    const ended = outcome
      ?? (prior.mode === 'beam' && prior.role === 'sender' ? 'beamed'
        // An error the person is leaving behind is what ended it. The sheet
        // said so; Cancel was only the way out of it.
        : prior.error ? 'failed' : 'cancelled')
    this._recordEnd(transferRecord(prior, { outcome: ended }))
  }

  /** @param {import('./events.js').TransferRecord} record */
  _recordEnd(record) {
    this.dispatchEvent(new CustomEvent('transferend', { detail: record }))
  }

  /**
   * @param {'code' | 'digest' | 'text'} target
   */
  async _copy(target) {
    const text = target === 'code' ? this._state.code
      : target === 'text' ? this._state.text
        : this._state.digest
    if (!text) return
    const ok = await copyText(text)
    clearTimeout(this._copyTimer)
    clearTimeout(this._toastTimer)
    // A failed copy gets a state of its own rather than the early return it
    // used to get -- see view.js's copyLabel for why silence was the wrong
    // answer. It reverts on the same timer as the success case.
    this._setState({ copied: ok ? target : /** @type {const} */ (`${target}-failed`) })
    // Transient confirmation, not a permanent state -- it reverts on its own
    // rather than waiting for the next unrelated re-render to clear it.
    this._copyTimer = setTimeout(() => this._setState({ copied: null }), 1500)
  }

  /**
   * The compose sheet's Send. Checked here and refused against the field,
   * like a rejected code, because the text is still in the box to be fixed:
   * an over-long message is a complaint about what was typed, not a failure.
   *
   * From here it is an ordinary send of an ordinary File -- see text.js for
   * why there is no other road -- so the SAS comes before any manifest. A
   * native session sends the same name, type and bytes, handed over as text
   * because a File has no path it could open, and it waits for the same
   * Confirm.
   *
   * @param {string} raw
   */
  _sendText(raw) {
    if (this._state.screen !== 'choose') return
    const text = String(raw ?? '')
    if (text.trim() === '') return this._setState({ draft: text, draftError: 'There is nothing to send yet.' })
    const size = textBytes(text)
    if (size > TEXT_MAX_BYTES) return this._setState({ draft: text, draftError: tooLongMessage(size) })
    this._setState({ modal: null, draft: '', draftError: null })
    const file = textFile(text)
    const start = getPlatform().session ? this._startNativeSend(file, text) : this._startSend(file)
    start.catch(e => this._fail(e))
  }

  /**
   * Save a received message as a file, through the same platform sink a file
   * would have used: a picker on the web, the app's own folder on a phone.
   * Nothing is awaited ahead of createSink, because this click is the user
   * activation showSaveFilePicker spends -- the rule the Accept handler
   * keeps, for the same reason.
   */
  async _saveText() {
    const text = this._state.text
    if (text === null) return
    const data = new TextEncoder().encode(text)
    const sink = await getPlatform().createSink({
      t: 'manifest', seq: 0, name: this._state.file?.name ?? 'message.txt', size: data.length,
      mime: 'text/plain;charset=utf-8', chunks: 1,
    })
    if (!sink) return
    try {
      await sink.write(data)
      await sink.close()
    } catch (error) {
      await sink.abort()
      throw error
    }
    this._toast(sink.location ? `Saved to ${sink.location}` : 'Saved.')
  }

  /** @param {string} raw */
  _submitManualCode(raw) {
    try {
      const { secret, locator } = decodePairing(raw)
      this._teardown?.()
      this._setState({ manualError: null })
      this._startReceive(secret, locator).catch(e => this._fail(e))
    } catch (error) {
      // Not _fail: decodeSecret rejecting is a complaint about the text in
      // the field, so it is shown against the field (see view.js's receive()).
      // Everything downstream of a code that DID parse still goes to the
      // page-level banner, because by then the problem is the session's, not
      // the input's.
      console.error(error)
      this._setState({ manualError: error instanceof Error ? error.message : String(error) })
    }
  }

  /**
   * Everything both roles need once the room is up.
   *
   * @param {object} args
   * @param {PairedRoom} args.room
   * @param {Parameters<typeof createReceiver>[0]['onOffer']} [args.onOffer]
   * @param {(p: ReceiveProgress) => void} [args.onProgress]
   * @param {(file: { name: string, size: number, digest: string }) => void} [args.onFileDone]
   * @param {Parameters<typeof createReceiver>[0]['onPeerLan']} [args.onPeerLan]
   * @param {Parameters<typeof createReceiver>[0]['createSink']} [args.createSink]
   */
  _attachReceiver({
    room,
    onProgress,
    onFileDone,
    // A sending peer runs a receiver too, but only to read its own replies --
    // it has no screen for an inbound file. Throwing lands in processFrame's
    // catch, which tells the peer and surfaces the fault locally; that is
    // what happened before this argument was optional, and it stays the
    // right answer. Silently dropping the manifest would leave the offering
    // peer waiting on a reply that is never coming.
    onOffer = () => { throw new Error('Peer offered a file while we were sending one') },
    onPeerLan,
    createSink = getPlatform().createSink,
  }) {
    const control = createControlStream()
    let controlOut = 0
    const nextControlIndex = () => controlOut++
    // Shared with _publishPath and sendFile as this one function object, not a
    // copy: control.js's sendControl keeps this side's control frames in index
    // order by queueing on it, and a second closure over controlOut would get a
    // queue of its own and race the manifest again (CLAUDE.md, "Control frames
    // in one direction leave in index order").
    this._nextControlIndex = nextControlIndex

    const receiver = createReceiver({
      channel: room.channel,
      sendKey: room.session.sendKey,
      recvKey: room.session.recvKey,
      control,
      nextControlIndex,
      onOffer,
      onProgress,
      onFileDone,
      onError: e => this._failTransfer(e),
      onPeerPath: path => this._mergePeerPath(path),
      onPeerLan,
      createSink,
    })

    // handleFrame serialises internally, so a burst of frames cannot race.
    room.onFrame(frame => receiver.handleFrame(frame).catch(e => { this._fail(e); return false }))

    // Cancel, a failure and a finished transfer all end in _teardown, which
    // on this path used to be _establish's room.close() alone. The sink stayed
    // open, so a cancelled receive left its partial file on disk -- 15,910,050
    // bytes of a 64 MiB receive on a phone -- and the app's native handle open
    // until the next one. Beam's teardown has always aborted its sink; this is
    // the network path catching up. cancel() is a no-op on a receiver that has
    // already stopped, so running it on every teardown is safe.
    const closeRoom = this._teardown
    this._teardown = () => {
      receiver.cancel().catch(() => {})
      closeRoom?.()
    }

    return { control, nextControlIndex, receiver }
  }

  /**
   * One progress renderer for both directions, which is why it reads the
   * union `TransferProgress`.
   *
   * At most one render per PROGRESS_INTERVAL_MS, plus the last one. Both
   * cores report after every 16 KiB frame, and `_setState` renders the whole
   * UI synchronously, so this used to be ~8,000 full renders for 128 MiB,
   * each one on the main thread between one frame and the next. On the
   * RMX3868 that was 0.53 ms a frame, and the fast path's send is bound by
   * main-thread time per frame: four alternating 64 MiB rounds to the CLI
   * went 12.2 MB/s rendering every frame and 15.5 MB/s at this interval.
   * The same rule beam's onTick keeps, for the same reason. The last report
   * always renders, so the bar never stops short of 100%.
   *
   * @param {string} verb 'Sent' or 'Received'.
   * @returns {(p: { sent: number, total: number } | { received: number, total: number }) => void}
   */
  _trackProgress(verb) {
    let rendered = -Infinity
    return p => {
      const moved = 'sent' in p ? p.sent : p.received
      const now = performance.now()
      if (moved < p.total && now - rendered < PROGRESS_INTERVAL_MS) return
      rendered = now
      this._setState({
        progress: { moved, total: p.total },
        status: `${verb} ${bytes(moved)} of ${bytes(p.total)}`,
      })
    }
  }

  /**
   * Opens the rendezvous and pairs. Shared by both roles.
   *
   * @param {object} args
   * @param {Bytes} args.secret
   * @param {'host' | 'guest'} args.role
   * @param {import('../core/secret.js').Locator | null} [args.locator] Where
   *   the code says the other device is listening. Dialled before any relay,
   *   and only where a native shell lends a LanPlatform: the website cannot
   *   open a socket to a LAN address, so it ignores the locator and pairs
   *   over the relays exactly as before (docs/notes/offline-pairing.md).
   * @param {OfflineListener | null} [args.listener] The sender's, whose
   *   locator is in the code it is showing. Raced against the rooms.
   * @returns {Promise<PairedRoom>}
   */
  async _establish({ secret, role, locator = null, listener = null }) {
    const [topic, password] = await Promise.all([deriveTopic(secret), derivePassword(secret)])
    const lanPlatform = getPlatform().lan

    const room = await openRoom({
      topic,
      password,
      secret,
      role,
      onStatus: text => this._setState({ status: text }),
      listener: listener ?? undefined,
      dial: locator && lanPlatform
        ? () => dialRendezvous({ locator, secret, dial: lanPlatform.dial })
        : undefined,
      // A code that names a local address was made by a sender asking to pair
      // without internet, and a browser cannot open a socket to that address.
      // Waiting on the relays is still right, since the sender races them
      // beside its listener, but if it has no route out the wait can only
      // time out, and a plain "Waiting for the other device" would read as a
      // hang. Said once, in the line the wait already shows, with the one
      // thing that would work instead.
      waitingStatus: locator && !lanPlatform ? () => LOCATOR_UNREACHABLE : undefined,
    })

    this._sessionEnded = false
    this._teardown = () => room.close()
    room.onPeerLeave(() => {
      if (!this._sessionEnded) this._fail(new Error(PEER_DISCONNECTED))
    })

    return room
  }

  /**
   * The app's offline listener, when its shell lends one and the person has
   * switched it on; null otherwise, and always on the website, which has no
   * LanPlatform. A device with no private address (mobile data alone) has
   * nowhere to be reached, so it keeps no listener and sends the bare code.
   * A listener that cannot bind is no reason to fail a send that the relays
   * can still carry, so it is logged and skipped.
   *
   * @param {Bytes} secret
   * @returns {Promise<OfflineListener | null>}
   */
  async _openOffline(secret) {
    const open = getPlatform().lan?.openOffline
    if (!open) return null
    try {
      const listener = await open(secret)
      if (listener && !listener.locator) listener.close()
      return listener?.locator ? listener : null
    } catch (error) {
      console.warn('qrdrop: offline listener unavailable', error)
      return null
    }
  }

  /** @param {File | NativeFile} file */
  async _startSend(file) {
    if (isNativeFile(file)) return this._startNativeSend(file)
    const secret = generateSecret()
    const listener = await this._openOffline(secret)
    const locator = listener?.locator ?? null

    // The QR and #manual-code deliberately encode different strings when
    // base-url is set. The QR is for a phone's own camera app -- it needs
    // the URL form, since a bare `qrdrop:` string is not something that app
    // knows how to open (see core/secret.js's encodeSecretURL). The manual
    // code exists for the opposite case: a human reading it aloud or typing
    // it in by hand, for whom the bare form is strictly better -- shorter,
    // and with no scheme/host noise to transcribe. `decodeSecret` accepts
    // both forms on the way back in, so nothing is lost by keeping the two
    // independent; a receiver typing the bare code in gets exactly the same
    // session as one who scanned the URL.
    //
    // Both carry the locator when there is one: it is what lets a device on
    // the same Wi-Fi pair with no internet, and a code typed by hand is that
    // device's only other way to learn it.
    const qrText = this._baseURL ? encodeSecretURL(secret, this._baseURL, locator) : encodeSecret(secret, locator)
    const code = encodeSecret(secret, locator)

    this._setState({
      screen: 'send', role: 'sender', code, qrNode: renderQR(qrText), qrIsLink: Boolean(this._baseURL),
      status: 'Starting…', pairing: true, file: { name: file.name, size: file.size },
      isText: isText(file),
    })

    // Cancel before pairing ends here, which is what stops the listener. A
    // pairing that completes replaces this with the room's close.
    if (listener) this._teardown = () => listener.close()
    const room = await this._establish({ secret, role: 'host', listener })
    listener?.close()
    this._setState({ pairing: false })

    // Free TURN is metered; refuse a large file before the manifest goes out
    // rather than have it throttled or cut partway. Only bites on a relayed
    // path -- a direct connection has no such limit.
    if (file.size > RELAYED_MAX_BYTES && await room.isRelayed()) {
      room.close()
      throw new Error(relayCapMessage({ name: file.name, size: file.size, limit: RELAYED_MAX_BYTES }))
    }

    /** @type {ReturnType<typeof createLanLink> | null} */
    let lan = null
    const { control, nextControlIndex, receiver } = this._attachReceiver({
      room,
      onPeerLan: msg => lan?.handle(msg),
    })
    // The local-network fast path, where a native shell lends one (only
    // app/src/main.js registers getPlatform().lan, so the website never
    // has it). Created here and silent until Confirm below: start() is what
    // says anything, and it runs only after the SAS. Not on a room that is
    // already a socket on the local network: there is nothing faster.
    const lanPlatform = getPlatform().lan
    if (lanPlatform && !room.direct) {
      lan = createLanLink({
        role: 'sender',
        platform: lanPlatform,
        room,
        send: msg => sendControl({ channel: room.channel, key: room.session.sendKey, nextControlIndex }, msg),
      })
    }

    // Set on Confirm. From then on sendFile's catch below is what reports a
    // failure, so the leave handler must not report it a second time -- nor at
    // all, when the send turns out to have finished.
    let sending = false

    // Replaces the handler _establish installed (onPeerLeave assigns, it does
    // not add), because that one could only open the error sheet: the control
    // stream did not exist yet. A sheet alone left sendFile streaming the rest
    // of the file into an empty room and then awaiting a 'done' forever, with
    // the room never closed. Failing the stream ends the send at its next
    // chunk, into the catch below, which lands on done/failed and closes the
    // room. Before Confirm there is no send to end, but there is a session:
    // it is ended here and lands on done/failed, as the receiver's handler
    // does. It used to open the sheet and nothing else, and on a phone whose
    // receiver had gone, closing that sheet left the verify screen standing
    // over a dead room, "They match -- send the message" still live under it.
    //
    // Deferred behind receiver.settled() for the reason runSend in cli.js
    // gives: a receiver's close arrives right behind its 'done' (or its
    // decline), while that frame is still being decrypted, and failing first
    // reported a finished transfer as a disconnect. Once settled, a 'done' has
    // reached sendFile's wait and the fail rejects nothing -- and because the
    // sheet is left to the catch after Confirm, a finished send is not
    // contradicted by one either, however the microtasks fall between that
    // wait resolving and _sessionEnded being set.
    room.onPeerLeave(() => {
      receiver.settled().then(() => {
        if (this._sessionEnded) return
        const error = new Error(PEER_DISCONNECTED)
        control.fail(error)
        if (sending) return
        this._onVerifyConfirm = null
        this._failTransfer(error)
      })
    })

    await this._publishPath(room, file.size)
    // The peer can leave during that await, and the verify screen set below
    // would then stand over the done screen the leave has just put up.
    if (this._sessionEnded) return

    // Verify before anything about the file leaves this device -- the
    // manifest alone would disclose its name and size.
    this._setState({ screen: 'verify', sas: room.session.sas, sasWords: room.session.sasWords })

    const source = fromFile(file)

    this._onVerifyConfirm = async () => {
      // One-shot, mirroring the old button's `{ once: true }` listener: this
      // is the sender's half of the two safety gestures, and it must not be
      // re-triggerable while the send it just started is in flight.
      this._onVerifyConfirm = null
      sending = true

      this._setState({ screen: 'transfer', status: '', progress: { moved: 0, total: file.size } })

      // After the SAS, before the manifest: the hello and the manifest share
      // one ordered control queue, so the peer reads this first.
      lan?.start()

      try {
        const result = await sendFile({
          channel: room.channel,
          key: room.session.sendKey,
          file: source,
          fileSeq: 0,
          control,
          nextControlIndex,
          onProgress: this._trackProgress('Sent'),
          // The one moment the channel may move (transport/lan.js).
          onAccept: async () => {
            if (lan && await lan.ready()) this._setState({ lan: true })
          },
        })

        this._sessionEnded = true

        if (result.declined) {
          this._setState({ screen: 'done', outcome: 'declined' })
          return
        }

        this._setState({ screen: 'done', outcome: 'sent', digest: result.digest })
      } catch (error) {
        this._failTransfer(error)
      } finally {
        room.close()
      }
    }
  }

  /** @param {Bytes} secret */
  /**
   * @param {Bytes} secret
   * @param {import('../core/secret.js').Locator | null} [locator]
   */
  async _startReceive(secret, locator = null) {
    if (!await this._ensureSaveLocation()) return
    if (getPlatform().session) return this._startNativeReceive(secret, locator)
    this._setState({ screen: 'receive', role: 'receiver', status: 'Starting…', pairing: true })

    const room = await this._establish({ secret, role: 'guest', locator })
    this._setState({ pairing: false })

    /** @type {ReturnType<typeof createLanLink> | null} */
    let lan = null

    // The accepted sink, kept for the done screen: an app sink may settle the
    // file's final name and location only when it closes (tauri-sink.js), so
    // the location is read from it then, not copied when the transfer starts.
    /** @type {Sink | null} */
    let accepted = null
    // Set instead of a platform sink when the offer is text (text.js), and
    // read back only in onFileDone, once the digest has checked out.
    /** @type {ReturnType<typeof createTextSink> | null} */
    let textSink = null

    // Handlers go on before anything is drawn, so a manifest arriving the
    // instant the sender is ready has somewhere to land.
    const { receiver, nextControlIndex } = this._attachReceiver({
      room,
      onPeerLan: msg => lan?.handle(msg),
      createSink: manifest => {
        if (!isText(manifest)) return getPlatform().createSink(manifest)
        textSink = createTextSink(manifest)
        return Promise.resolve(textSink)
      },

      onOffer: ({ manifest, accept, decline }) => {
        // onOffer itself is synchronous (see receiver.js); the relay check is
        // not, so it runs in a detached async step before the prompt is drawn.
        void (async () => {
          if (manifest.size > RELAYED_MAX_BYTES && await room.isRelayed()) {
            await decline()
            this._setState({
              screen: 'done', outcome: 'too-large',
              message: relayCapDeclineMessage({ name: manifest.name, size: manifest.size, limit: RELAYED_MAX_BYTES }),
            })
            return
          }

          this._onOfferDecline = async () => {
            this._onOfferDecline = null
            this._onOfferAccept = null
            try { await decline() } catch (e) { this._fail(e) }
            this._reset(undefined, 'declined')
          }

          // This is the receiver's half of the two safety gestures: this
          // click is what permits showSaveFilePicker to open (see
          // web/sink.js), so it has to stay a real, synchronous-enough user
          // gesture -- one-shot for the same reason the sender's confirm is.
          this._onOfferAccept = async () => {
            this._onOfferAccept = null
            this._onOfferDecline = null
            this._setState({ busy: true })

            let sink
            try {
              sink = await accept()
            } catch (error) {
              // Saving failed -- a destination the native sink could not
              // open, a picker that refused to -- which is not the person
              // closing the dialog and must not be worded as though it were.
              // accept() has already told the peer why.
              this._setState({ busy: false })
              return this._failTransfer(error)
            }
            // The sender left while the dialog was up, and the leave handler
            // below has already landed on done/failed and cancelled the
            // receiver -- so a null here is a file accept() released, not a
            // dismissal, and reading it as one would replace the real reason
            // with the wrong one. A sink that did come back is already being
            // aborted by that cancel; drawing the transfer screen over it
            // would be the stuck "Receiving, 0%" described below.
            if (this._sessionEnded) return
            // The save dialog was dismissed. This is a full teardown of a
            // transfer the user had already accepted, so it says so rather
            // than dropping them on a blank choose screen.
            if (!sink) return this._reset('The save dialog was closed without choosing a location, so nothing was saved.')
            accepted = sink

            this._setState({
              screen: 'transfer',
              busy: false,
              file: { name: manifest.name, size: manifest.size },
              // Text is held in memory by design and is never more than
              // TEXT_MAX_BYTES, so the warning about buffering is not news.
              status: sink.streaming || textSink ? '' : 'This browser buffers the file in memory before saving it.',
              progress: { moved: 0, total: manifest.size },
            })
          }

          await this._publishPath(room, manifest.size)

          this._setState({ offer: { name: manifest.name, size: manifest.size }, isText: isText(manifest) })
        })().catch(e => this._fail(e))
      },

      onProgress: this._trackProgress('Received'),

      onFileDone: file => {
        this._sessionEnded = true
        this._setState({
          screen: 'done', outcome: 'received',
          file: { name: file.name, size: file.size }, digest: file.digest,
          saveLocation: accepted?.location ?? null,
          savedFile: textSink ? null : accepted?.savedFile ?? null,
          // Nothing was saved for text, so there is no folder to change yet;
          // Save as file on the done screen goes through the same platform
          // sink and says where it put it.
          canChangeFolder: !textSink && Boolean(getPlatform().changeSaveLocation),
          text: textSink?.text() ?? null,
        })
        room.close()
      },
    })

    // Replaces _establish's handler, as _startSend does, and for the receive
    // side's version of the same reason: that one only opens the error sheet,
    // and nothing else ends a receive whose sender has gone. Found on a phone.
    // ColorOS freezes a backgrounded app about 11 s after it leaves the screen,
    // and the save dialog is what puts qrdrop there. A sender whose person took
    // 45 s to choose a location was gone, by ICE consent timeout, before the
    // phone thawed. On the thaw the sheet opened, accept() came back with the
    // file, the transfer screen replaced the sheet, since a screen change
    // clears a modal, and "Receiving, 0%" stood there with the sink open and
    // nothing left that could ever end it. Failing the transfer instead closes
    // the room and cancels the receiver, which releases that file whichever
    // side of accept() it is on.
    //
    // Behind receiver.settled(), so an error or a decline the sender sent just
    // before leaving is reported as itself first, as runSend in cli.js does
    // for the mirror case. And only on the two screens this session can still
    // be on: a Decline resets to choose without setting _sessionEnded, and a
    // late leave must not fail a session that has already ended there.
    room.onPeerLeave(() => {
      receiver.settled().then(() => {
        if (this._sessionEnded) return
        if (this._state.screen !== 'verify' && this._state.screen !== 'transfer') return
        this._failTransfer(new Error(PEER_DISCONNECTED))
      })
    })

    // The receiver's half of the local-network fast path. It says nothing
    // until the sender's hello arrives, which the sender sends only after its
    // own SAS confirm. onLost is the receive side's reason to exist here: a
    // link that dies mid-file stops the sender's frames while WebRTC may stay
    // up, so no leave is coming to end the transfer screen. Guarded and
    // deferred exactly as the leave handler above is, for the same reasons.
    // A direct room has nothing to upgrade to, and its sender sends no hello.
    const lanPlatform = getPlatform().lan
    if (lanPlatform && !room.direct) {
      lan = createLanLink({
        role: 'receiver',
        platform: lanPlatform,
        room,
        send: msg => sendControl({ channel: room.channel, key: room.session.sendKey, nextControlIndex }, msg),
        onLost: () => {
          receiver.settled().then(() => {
            if (this._sessionEnded || this._state.screen !== 'transfer') return
            this._failTransfer(new Error(LAN_CLOSED))
          })
        },
        // The receiver never switches, so the first frame over the socket is
        // the first it knows of the sender having done so.
        onCarrying: () => {
          if (!this._sessionEnded) this._setState({ lan: true })
        },
      })
    }

    this._setState({ screen: 'verify', sas: room.session.sas, sasWords: room.session.sasWords })
  }

  /**
   * _startSend on the native session: the same screens, drawn from what
   * app/src/native.js reports rather than from a room this page holds.
   *
   * The two invariants _startSend is written around hold here by the same
   * construction. The secret is generated on the native side, fresh for every
   * call, and this method is the only caller -- so the one roll per secret
   * still comes only from choose. And nothing about the file leaves before
   * this screen's Confirm: native.rs pairs, reports the SAS and waits, and
   * only the 'confirm' word starts the session. One difference, which is the
   * session's shape rather than a choice: the relay cap is checked once the
   * session is up, so a too-large file on a relayed path fails just after
   * Confirm rather than just before it. The manifest still never goes out.
   *
   * @param {NativeFile | File} file A path to open, or with `text` the File
   *   textFile() built around it.
   * @param {string} [text] A typed message, sent from memory: it has no path,
   *   and a temporary file would put it on disk.
   */
  async _startNativeSend(file, text) {
    const native = /** @type {NativeSession} */ (getPlatform().session)
    this._setState({
      screen: 'send', role: 'sender', status: 'Starting…', pairing: true, file: { name: file.name, size: file.size },
      isText: text !== undefined,
    })
    const progress = this._trackProgress('Sent')
    let sending = false
    let paired = false
    const { control, live } = this._nativeTeardown()

    /** @param {NativeEvent} ev */
    const onEvent = ev => {
      if (!live()) return
      switch (ev.t) {
        case 'paired':
          paired = true
          this._setState({ pairing: false, screen: 'verify', sas: ev.sas, sasWords: ev.words })
          this._onVerifyConfirm = () => {
            this._onVerifyConfirm = null
            sending = true
            this._setState({ screen: 'transfer', status: '', progress: { moved: 0, total: file.size } })
            control('confirm')
          }
          return
        case 'progress': return progress({ sent: ev.moved, total: ev.total })
        case 'sent':
          this._sessionEnded = true
          return this._setState({ screen: 'done', outcome: 'sent', digest: ev.digest })
        case 'declined':
          this._sessionEnded = true
          return this._setState({ screen: 'done', outcome: 'declined' })
        case 'error': return this._nativeFailed(new Error(ev.message), sending || paired)
        default: return this._nativeCommon(ev)
      }
    }
    const started = text === undefined
      ? await native.send(/** @type {NativeFile} */ (file), onEvent)
      : await native.sendText({ text, name: file.name, mime: TEXT_MIME }, onEvent)
    control.to(started.control)
    if (!live()) return started.control('cancel')

    // decodePairing and not decodeSecret, which drops the locator native.rs
    // put in the code when "Pair without internet" is on.
    const pairing = decodePairing(started.code)
    const qrText = this._baseURL ? encodeSecretURL(pairing.secret, this._baseURL, pairing.locator) : started.code
    this._setState({ code: started.code, qrNode: renderQR(qrText), qrIsLink: Boolean(this._baseURL) })
  }

  /**
   * _startReceive on the native session. The receiver's Accept is still the
   * one gesture that answers the SAS and the offer together, and nothing is
   * written before it: native.rs opens the destination on the 'accept' word.
   *
   * Text is decided here, by isText, as _startReceive decides it. The answer
   * is the word Accept sends: 'acceptText' has native.rs hold the bytes in
   * memory and open nothing, and they come back on 'received', which only
   * follows a digest that checked out.
   *
   * @param {Bytes} secret
   */
  /**
   * @param {Bytes} secret
   * @param {import('../core/secret.js').Locator | null} [locator] Passed on in
   *   the code, which native.rs decodes with it and dials first.
   */
  async _startNativeReceive(secret, locator = null) {
    const native = /** @type {NativeSession} */ (getPlatform().session)
    this._setState({ screen: 'receive', role: 'receiver', status: 'Starting…', pairing: true })
    const progress = this._trackProgress('Received')
    let paired = false
    const { control, live } = this._nativeTeardown()

    const started = await native.receive(encodeSecret(secret, locator), ev => {
      if (!live()) return
      switch (ev.t) {
        case 'paired':
          paired = true
          return this._setState({ pairing: false, screen: 'verify', sas: ev.sas, sasWords: ev.words })
        case 'offer': {
          const text = isText(ev)
          this._onOfferDecline = () => {
            this._onOfferDecline = null
            this._onOfferAccept = null
            control('decline')
            this._reset(undefined, 'declined')
          }
          this._onOfferAccept = () => {
            this._onOfferAccept = null
            this._onOfferDecline = null
            this._setState({ busy: true })
            control(text ? 'acceptText' : 'accept')
          }
          return this._setState({ offer: { name: ev.name, size: ev.size }, isText: text })
        }
        case 'tooLarge':
          this._sessionEnded = true
          return this._setState({ screen: 'done', outcome: 'too-large', message: ev.message })
        case 'accepted': {
          const offer = this._state.offer
          return this._setState({
            screen: 'transfer', busy: false, status: '',
            file: offer && { name: offer.name, size: offer.size },
            progress: { moved: 0, total: offer?.size ?? 0 },
          })
        }
        case 'progress': return progress({ received: ev.moved, total: ev.total })
        case 'received':
          this._sessionEnded = true
          return this._setState({
            screen: 'done', outcome: 'received',
            file: { name: ev.name, size: ev.size }, digest: ev.digest,
            // As _startReceive's onFileDone: nothing was saved for text, so
            // there is no location to report and no folder to change yet.
            saveLocation: ev.text === null ? ev.location : null,
            savedFile: ev.text === null ? ev.file ?? null : null,
            canChangeFolder: ev.text === null && Boolean(getPlatform().changeSaveLocation),
            text: ev.text,
          })
        case 'error': return this._nativeFailed(new Error(ev.message), paired)
        default: return this._nativeCommon(ev)
      }
    })
    control.to(started.control)
    if (!live()) started.control('cancel')
  }

  /**
   * This session's teardown, installed before the native call so a Cancel
   * while it is in flight is not lost, and a way for the event handler to
   * tell whether it is still the live session's: _reset and _endSession both
   * replace `_teardown`, and every event after that is a stale session's.
   *
   * Words sent before the native side has answered are held and sent once it
   * has, in order -- the only one that can be is 'cancel'.
   */
  _nativeTeardown() {
    /** @type {((word: NativeWord) => void) | null} */
    let send = null
    /** @type {NativeWord[]} */
    const held = []
    const control = Object.assign(
      /** @param {NativeWord} word */ word => { if (send) send(word); else held.push(word) },
      { to: (/** @type {(word: NativeWord) => void} */ fn) => { send = fn; held.splice(0).forEach(fn) } },
    )
    const teardown = () => control('cancel')
    this._sessionEnded = false
    this._teardown = teardown
    return { control, live: () => this._teardown === teardown && !this._sessionEnded }
  }

  /**
   * The events both roles draw the same way.
   *
   * @param {NativeEvent} ev
   */
  _nativeCommon(ev) {
    switch (ev.t) {
      case 'status': return this._setState({ status: ev.text })
      // Already both sides' verdicts combined, by the session.
      case 'path': return this._announcePath(ev.path)
      case 'lan': return this._setState({ lan: true })
      case 'quic': return this._setState({ quic: true })
    }
  }

  /**
   * A native session ended for `error`. Once paired that is a failed
   * transfer, landing on done as _failTransfer has it; before, it is the
   * pairing that failed, which the JS path reports from the screen it is on.
   *
   * @param {Error} error
   * @param {boolean} paired
   */
  _nativeFailed(error, paired) {
    if (paired) return this._failTransfer(error)
    this._endSession()
    this._fail(error)
  }

  /**
   * ONE picker, parameterised -- not a second function for the camera.
   *
   * `capture` and `accept` are attributes on the same <input type="file">
   * that the plain "choose a file" path already uses; a dedicated
   * _pickPhoto() would be this function again with two attributes set, and
   * the half that matters (the once-only change listener, the _fail
   * plumbing, the fact that .click() must stay synchronous inside the user
   * activation) would then exist twice.
   *
   * @param {(file: File) => Promise<void>} [start] Which send this picker
   *   feeds. Defaults to the network path, so the existing 'send:pick' intent
   *   reads exactly as it did.
   * @param {{ accept?: string, capture?: string }} [opts] Narrows what the
   *   system picker offers. Omitted, the picker offers everything, which is
   *   what every existing call wants.
   */
  _pickFile(start, opts) {
    const begin = start ?? (/** @param {File} f */ f => this._startSend(f))
    const input = Object.assign(document.createElement('input'), { type: 'file' })
    // setAttribute rather than a property: `capture` has no IDL attribute on
    // HTMLInputElement in every engine that honours it, so assigning
    // input.capture sets an expando the browser never reads -- a camera
    // button that silently opens the ordinary file browser instead.
    if (opts?.accept) input.setAttribute('accept', opts.accept)
    if (opts?.capture) input.setAttribute('capture', opts.capture)
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (file) begin(file).catch(e => this._fail(e))
    }, { once: true })
    input.click()
  }

  /**
   * Beam: animate the file as QR codes for another device's camera.
   *
   * NOTE WHAT IS ABSENT. There is no _establish, no SAS, and no verify screen,
   * and that is structural rather than an omission. A one-way channel has no
   * handshake, so there is no peer to authenticate and nothing a SAS could
   * compare. Fabricating a decorative one would be worse than having none: it
   * would teach that the gesture is theatre, on a codebase where the real one
   * is the entire man-in-the-middle defence. view.js says plainly on-screen
   * that this mode is unencrypted; that honesty is the substitute.
   *
   * @param {File} file
   */
  async _startBeamSend(file) {
    this._setState({
      screen: 'beam-send', mode: 'beam', role: 'sender',
      file: { name: file.name, size: file.size },
      status: 'Preparing the code…',
      beam: { fps: DEFAULT_FPS, loops: 0, solved: 0, blocks: 0, eta: null },
    })

    const player = await startBeamSend({
      source: fromFile(file),
      fps: DEFAULT_FPS,
      onTick: ({ loops }) => {
        // Re-rendered once per LOOP, not once per frame. onTick fires ten
        // times a second, and _setState renders synchronously -- so calling it
        // per frame would run the whole view, every screen in it, ten times a
        // second, for a number that changes every few minutes. The canvas
        // repaints itself outside the vdom precisely so this does not have to
        // (see beam.js's header), and this guard is the other half of that.
        const beam = this._state.beam
        if (!beam || beam.loops === loops) return
        this._setState({ beam: { ...beam, loops } })
      },
    })

    // Cancelling must stop the animation, exactly as it closes a room on the
    // network path.
    this._beam = player
    this._teardown = () => player.stop()

    const { manifest } = player
    this._beamCycle = player.cycleLength
    this._setState({
      beamNode: player.canvas,
      beam: {
        fps: DEFAULT_FPS, loops: 0, solved: 0, blocks: player.frameCount,
        eta: Math.round(player.cycleLength / DEFAULT_FPS),
      },
      // The compression figure is worth showing rather than hiding: it is the
      // difference between a transfer that takes one minute and one that takes
      // six, and it is the only lever a sender has (send the CSV, not the zip
      // of the CSV).
      status: manifest.encoding === 'gzip'
        ? `Compressed to ${bytes(manifest.encodedSize)} from ${bytes(manifest.size)}.`
        : `${bytes(manifest.encodedSize)} to send.`,
    })
  }

  /** @param {number} fps */
  _setBeamFps(fps) {
    this._beam?.setFps(fps)
    const beam = this._state.beam
    if (!beam) return
    // The per-pass estimate is the whole reason anyone touches this control,
    // so it has to move with it. Left stale it would say the same "about 2
    // min" at 5 fps and at 20, which is worse than showing nothing.
    const eta = this._beamCycle ? Math.round(this._beamCycle / fps) : beam.eta
    this._setState({ beam: { ...beam, fps, eta } })
  }

  /**
   * The sender's one look at BEAM_WARNING, before a single frame is shown.
   *
   * The warning used to be a two-sentence callout on the beam-send screen for
   * the whole transfer, which is where it did the least good: by the time it
   * was on screen the file was already playing, and for the minutes after
   * that it was the thing standing between the QR and the size a camera
   * across a desk needs. Said here, it is said while the choice is still
   * open, and answered by a click -- "Start beaming" -- rather than scrolled
   * past. The screen keeps a "Not encrypted" tag so the fact never leaves it.
   *
   * Guarded to the choose screen like every other way in, since the picker
   * resolves whenever the person finishes choosing.
   *
   * @param {File} file
   */
  _confirmBeam(file) {
    if (this._state.screen !== 'choose') return
    this._pendingBeam = file
    this._setState({ file: { name: file.name, size: file.size }, modal: 'beam-confirm' })
  }

  _beginConfirmedBeam() {
    const file = this._pendingBeam
    this._pendingBeam = null
    if (!file || this._state.screen !== 'choose') return
    this._startBeamSend(file).catch(e => this._fail(e))
  }

  /**
   * The sender's code, filling the display or back in the card.
   *
   * The overlay is CSS (styles.js, `.beam-stage[aria-pressed="true"]`) and is
   * the part that works everywhere. The Fullscreen API is asked for on top of
   * it, only to take the browser's own chrome away as well -- and it is asked
   * of the host rather than the stage, so the toast ("Press back again to
   * cancel") still shows above the code. It is best effort on purpose:
   * iPhone Safari has no element fullscreen at all, and an Android WebView
   * without an onShowCustomView handler (wry's) rejects or ignores the
   * request. Either way the overlay alone has to be the whole feature, so
   * nothing here waits on the promise.
   *
   * @param {boolean} on
   */
  _setBeamEnlarged(on) {
    if (this._state.screen !== 'beam-send' || on === this._state.beamEnlarged) return
    this._setState({ beamEnlarged: on })

    if (on && !document.fullscreenElement && typeof this.requestFullscreen === 'function') {
      try {
        this.requestFullscreen().then(() => { this._fullscreen = true }, () => {})
      } catch { /* no fullscreen here; the overlay stands alone */ }
    }
    if (!on) this._syncFullscreen()

    // Focus follows the code, so Escape and Enter reach the stage's own
    // handlers whichever way it was toggled -- Safari does not focus a
    // clicked button, and back or fullscreenchange never focused anything.
    const stage = /** @type {HTMLElement | null} */ (this._root.getElementById('beam-stage'))
    stage?.focus({ preventScroll: true })
  }

  /** Leaves a fullscreen this component entered, once nothing wants it. */
  _syncFullscreen() {
    if (this._state.beamEnlarged || !this._fullscreen) return
    this._fullscreen = false
    if (document.fullscreenElement === this) document.exitFullscreen().catch(() => {})
  }

  /**
   * Beam: collect a file from another device's screen through this camera.
   */
  async _startBeamReceive() {
    if (!await this._ensureSaveLocation()) return
    this._setState({
      screen: 'beam-receive', mode: 'beam', role: 'receiver',
      // Empty: the heading already says exactly this, and a status line that
      // repeats the heading under it is one more line pushing the camera down.
      status: '',
      beam: { fps: 0, loops: 0, solved: 0, blocks: 0, eta: null },
    })
    if (!cameraAvailable()) return

    const startedAt = Date.now()

    // _setState renders synchronously, so the <video> the view just described
    // is already in the shadow root. Reaching for it by id afterwards is the
    // same shape as _beginScan's, and for the same reason: a MediaStream is a
    // real DOM attachment the pure view cannot own.
    const video = /** @type {HTMLVideoElement} */ (this._root.getElementById('beam-scanner'))

    /** @type {Sink | null} */
    let sink = null
    let wrote = false
    /** @type {(() => Promise<Bytes>) | null} */
    let assemble = null
    /** @type {import('../core/beam.js').BeamManifest | null} */
    let manifest = null

    // Accepting and completing race, and either can land first: the user may
    // still be reading the prompt when the last frame arrives, or may accept
    // within seconds and then wait minutes. So both paths call this, and it
    // does nothing until it has both halves.
    const finish = async () => {
      if (!sink || !assemble || !manifest) return
      const received = manifest
      const produce = assemble
      assemble = null // one-shot: never write the same file twice

      try {
        // assemble() inflates and verifies the SHA-256 before a byte is
        // written, so a corrupt transfer never reaches the user's disk as a
        // plausible-looking partial file.
        await sink.write(await produce())
        await sink.close()
        wrote = true
      } catch (error) {
        await sink.abort()
        return this._failTransfer(error)
      }

      this._sessionEnded = true
      this._setState({
        screen: 'done', outcome: 'received',
        file: { name: sink.name, size: received.size },
        saveLocation: sink.location ?? null,
        savedFile: sink.savedFile ?? null,
        canChangeFolder: Boolean(getPlatform().changeSaveLocation),
        // The manifest's own hash, which assemble() has just checked the bytes
        // against. On the network path this field holds a chained digest both
        // peers computed independently; here there is only one computation and
        // no peer to agree with, so it is a checksum rather than a mutual
        // confirmation. The copy in view.js must not overstate it.
        digest: received.sha256,
      })
    }

    const session = startBeamReceive({
      video,

      onManifest: incoming => {
        manifest = incoming

        this._onOfferDecline = () => {
          this._onOfferDecline = null
          this._onOfferAccept = null
          this._reset(undefined, 'declined')
        }

        // The receiver's half of the two safety gestures, and it fires HERE --
        // seconds in, the moment the manifest decodes -- rather than when the
        // file is complete. That is not an optimisation. This click is the
        // user activation that permits showSaveFilePicker to open (see
        // web/sink.js), and the transfer runs for minutes afterwards; asking
        // at the end would spend an activation that expired long before.
        // Nothing is awaited ahead of createSink for the same reason.
        this._onOfferAccept = async () => {
          this._onOfferAccept = null
          this._onOfferDecline = null

          this._setState({ busy: true })

          try {
            sink = await getPlatform().createSink({
              t: 'manifest', seq: 0, chunks: incoming.blocks,
              name: incoming.name, size: incoming.size, mime: incoming.mime,
            })
          } catch (error) {
            // Nothing caught this before, so a sink that failed to open left
            // the sheet's buttons disabled and the failure in the console.
            // Same wording rule as the network path's accept.
            this._setState({ busy: false })
            return this._failTransfer(error)
          }
          if (!sink) return this._reset('The save dialog was closed without choosing a location, so nothing was saved.')

          // modal: null explicitly, not as a consequence of offer going null.
          // The screen does not change here, so _setState's screen-change
          // reset never runs, and dialogContent would simply render an empty
          // sheet over a running transfer.
          this._setState({ offer: null, modal: null, status: '', busy: false })
          await finish()
        }

        // The sheet opens itself the moment the manifest decodes, rather than
        // waiting to be asked. That is the point: the warning it carries is
        // about a file this is going to create on disk immediately, and the
        // previous arrangement -- the same words as a paragraph above an
        // Accept button a phone could not show -- delivered neither the
        // warning nor the button.
        //
        // Opening it here also keeps the activation intact. The click on
        // Accept inside the sheet is the user activation showSaveFilePicker
        // spends; if opening the sheet were itself part of that click, the
        // gesture would be spent on the dialog instead of the picker.
        //
        // Accept and Decline live only on this sheet. A sheet dismissed with
        // Escape is reopened by the action bar's `Review file` button, which
        // carries no activation of its own -- it just sets modal: 'beam-offer'
        // again.
        this._setState({
          offer: { name: incoming.name, size: incoming.size },
          modal: 'beam-offer',
        })
      },

      onProgress: ({ solved, blocks }) => {
        const beam = this._state.beam
        if (!beam || beam.solved === solved) return

        // Measured, not assumed. A receiver has no idea what rate the sender
        // chose -- there is no back channel to ask -- so the only honest
        // estimate is the one this camera is actually achieving, which also
        // folds in a shaky hand and a slow decoder for free. Withheld for the
        // first few seconds because a rate extrapolated from two blocks
        // predicts an hour and then collapses, which reads as broken.
        const elapsed = (Date.now() - startedAt) / 1000
        const eta = solved > 0 && elapsed > 4
          ? Math.round((blocks - solved) * (elapsed / solved))
          : null

        this._setState({
          beam: { ...beam, solved, blocks, eta },
          progress: { moved: solved, total: blocks },
        })
      },

      onComplete: produce => {
        assemble = produce
        this._setState({ status: 'Got the whole file. Saving…' })
        finish().catch(e => this._failTransfer(e))
      },

      onError: e => this._failTransfer(e),
    })

    // Cancelling has to release the save handle as well as the camera. The
    // file itself is already on disk and empty -- showSaveFilePicker creates
    // it the moment a location is chosen, minutes before there are any bytes
    // to put in it -- and nothing here can delete it, because the File System
    // Access handle only permits writing to it. That asymmetry is exactly how
    // an abandoned beam transfer comes to look like a corrupted download, so
    // the honest fix is the warning view.js shows before Accept is clicked;
    // this is only the half that stops the writable leaking.
    this._teardown = () => {
      session.stop()
      if (sink && !wrote) void sink.abort()
    }
  }

  /**
   * Settles where a received file will go, before anything is paired or the
   * camera opens. A no-op on the website, which has no prepareReceive and asks
   * at Accept because showSaveFilePicker must; and in the app nearly always a
   * no-op too, since the desktop and Android 10+ save to Downloads/qrdrop.
   *
   * It exists for Android 7 to 9, which can write nowhere until the person
   * grants a folder. Asking for that at Accept, as the save dialog used to, is
   * what took the app off the screen mid-session and let ColorOS freeze it
   * until the sender gave up -- here there is no peer yet to give up. Every
   * receive entry point calls it, the scanner's included, and it runs again
   * when a scanned code reaches _startReceive: that second call finds the
   * folder held and returns at once.
   *
   * @returns {Promise<boolean>} false when the person dismissed the picker,
   *   having been told why a receive cannot go ahead without a folder.
   */
  async _ensureSaveLocation() {
    const prepare = getPlatform().prepareReceive
    if (!prepare) return true
    if (await prepare()) return true
    this._reset(NO_SAVE_FOLDER)
    return false
  }

  /**
   * The done screen's "Change folder". Only offered where the platform has
   * one to change (the Android app), and only after a receive, where the
   * person has just seen where their file went and can judge whether that was
   * the right place. The file just received stays where it is.
   */
  /**
   * The done screen's Open and Show in folder. A failure -- the file moved,
   * nothing on the phone opens its type -- is a toast, not the error sheet:
   * the transfer it would describe succeeded, and the sheet would say it had
   * not.
   *
   * @param {((id: string) => Promise<void>) | undefined} action
   */
  async _openSaved(action) {
    const file = this._state.savedFile
    if (!action || !file) return
    try {
      await action(file.id)
    } catch (error) {
      this._toast(error instanceof Error ? error.message : String(error))
    }
  }

  async _changeSaveFolder() {
    const change = getPlatform().changeSaveLocation
    if (!change) return
    const folder = await change()
    if (folder) this._toast(`Files you receive will be saved in ${folder}.`)
  }

  async _beginScan() {
    if (!await this._ensureSaveLocation()) return
    this._setState({
      screen: 'receive', role: 'receiver',
      status: cameraAvailable() ? 'Point the camera at the code.' : NO_CAMERA_SCAN,
    })

    if (!cameraAvailable()) return

    const controller = new AbortController()
    this._teardown = () => controller.abort()

    try {
      const video = /** @type {HTMLVideoElement} */ (this._root.getElementById('scanner'))
      const value = await scanQR({ video, signal: controller.signal })
      const { secret, locator } = decodePairing(value)
      this._startReceive(secret, locator).catch(e => this._fail(e))
    } catch (error) {
      // Cancelling is the ordinary way out of this screen, not a fault.
      if (!(error instanceof Error) || error.name !== 'AbortError') this._fail(error)
    }
  }
}

/**
 * Registers the element, guarded against double-registration.
 *
 * `customElements.define` throws if the tag name is already taken, and a
 * consumer's bundler can easily end up evaluating this module twice (once
 * directly, once through a duplicate dependency graph). Checking first turns
 * that from a page-breaking exception into a harmless no-op -- the tag is
 * already defined, which is exactly what the caller wanted.
 *
 * @param {string} [tagName]
 */
export function defineQRDrop(tagName = 'qr-drop') {
  if (!customElements.get(tagName)) {
    customElements.define(tagName, QRDropElement)
  }
}
