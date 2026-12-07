/**
 * The pure `state -> vnode tree` function for `<qr-drop>`.
 *
 * This is the file to read to understand the UI: every screen, every piece
 * of user-facing copy, and every id the e2e suite depends on lives here in
 * one place, instead of scattered across forty-odd imperative DOM pokes the
 * way it used to be (see the note at the top of the old element.js).
 *
 * HARD RULE: `render` takes a plain state object and a `dispatch` function
 * and returns vnodes. It never touches `document`, `window`, a room, a
 * socket, a camera, or a promise. Two calls with the same `state` produce
 * the same tree, full stop -- that is what makes this file legible without
 * running the app, and it is what element.js's `_setState` leans on: a
 * screen that cannot be reached cannot be rendered, and a screen that is
 * reached renders identically no matter what came before it.
 *
 * `dispatch(intent, payload)` is the only way a rendered element talks back.
 * The intents are: 'send:pick', 'receive:scan', 'manual:submit' (payload:
 * the raw text typed or pasted), 'verify:confirm', 'offer:accept',
 * 'offer:decline', 'cancel', 'restart', 'copy' (payload: 'code' | 'digest' | 'text'),
 * 'beam:pick', 'beam:scan', 'beam:fps' (payload: the chosen number),
 * 'save:change-folder', 'file:open' and 'file:reveal' (the app's done screen,
 * after a receive),
 * 'text:compose' (opens the compose sheet), 'text:send' (payload: what is in
 * its box) and 'text:save' (the done screen, after receiving text). The
 * beam intents are the no-network path's equivalents of 'send:pick' /
 * 'receive:scan' -- a separate pair rather than overloading the originals,
 * because element.js needs to know at the moment of the click which of two
 * entirely different subsystems (WebRTC pairing vs. web/beam.js's player or
 * camera collector) to spin up. Drag-and-drop and paste are deliberately NOT
 * among them -- element.js wires those on the host element itself (see its
 * class comment), because "drop anywhere on the component" is a property of
 * the whole custom element, not of any one vnode this file describes.
 *
 * ALL EIGHT SCREENS ARE ALWAYS PRESENT IN THE TREE, toggled with the `hidden`
 * boolean prop rather than being added and removed. Three things depend on
 * that: e2e/transfer.e2e.mjs asserts on `#screen-X:not([hidden])`, the vdom's
 * node-reuse-by-key needs stable positions to keep `<video id="scanner">`'s
 * live MediaStream and `#manual-input`'s focus/caret across re-renders (see
 * vdom.js's canReuse), and it is what makes "only one screen visible at a
 * time" a rendering fact rather than something every call site has to
 * remember to maintain by hand.
 *
 * The same rule now governs the step rail INSIDE each card, for the sharper
 * version of the second reason: it is rendered hidden on the beam screens
 * rather than omitted, because omitting it would shift .card-body up a
 * position and canReuse would rebuild the subtree holding the adopted canvas.
 * See stepRail below.
 */

import { h } from './vdom.js'
// printable() on every name this file draws: the receiver's names came from
// the peer, and a bidi override or an invisible character in one reorders
// what the person reads on the very screen where they decide to accept it.
// Text nodes made it inert as markup, never as text.
import { bytes, duration, printable } from '../core/format.js'
import { pathDescription, meteredWarning, LAN_PATH, QUIC_PATH } from '../core/messages.js'
// A value import, not just a type -- checked once against beam.js's own
// module top level before relying on it here: it defines constants and
// exported functions and touches neither `document` nor a camera at import
// time (the DOM work only happens inside startBeamSend/startBeamReceive,
// which this file never calls). That makes it safe for a PURE file to import
// without smuggling a side effect in behind it. FPS_CHOICES is also exactly
// the "one source of truth" src/web/tokens.js already models for the design
// tokens -- duplicating the array here would drift the day someone tunes the
// range in beam.js and forgets this copy.
import { FPS_CHOICES, DEFAULT_FPS } from './beam.js'
import { TEXT_NAME } from './text.js'

/**
 * The shape element.js's `_state` always is -- mirrors its `_initialState()`
 * field for field. Declared here, not in element.js, because this is the
 * file a reader reaches for to know what the UI can represent at all;
 * element.js references it back via `import('./view.js').State`.
 *
 * @typedef {object} State
 * @property {'choose' | 'send' | 'receive' | 'verify' | 'transfer' | 'done' | 'beam-send' | 'beam-receive'} screen
 * @property {'sender' | 'receiver' | null} role
 * @property {'p2p' | 'beam'} mode
 * @property {string} status
 * @property {string | null} error
 * @property {string | null} manualError a rejected hand-entered code, shown
 *   against the input rather than in the page-level banner
 * @property {string} code
 * @property {Element | null} qrNode
 * @property {boolean} qrIsLink whether the QR on the send screen carries a
 *   link (the deployed site, which sets base-url) or the bare `qrdrop:`
 *   code (an embedder that did not). It changes what the other device has
 *   to do, so the send screen has to say which one it drew.
 * @property {NetworkPath | null} path which route
 *   the connection took, or null before classification resolves -- and always
 *   null in beam mode, which has no connection to classify.
 * @property {boolean} lan whether this side's file is moving over the
 *   local-network fast path: the sender once it switched at Accept, the
 *   receiver once the first frame arrived over it. Never set on the website,
 *   which has no LanPlatform. The badge prefers it to `path`.
 * @property {boolean} quic the same, for the direct QUIC connection between
 *   two native sessions. The badge prefers it to `path` and `lan` to it.
 * @property {string | null} pathDebug TEMPORARY: the raw candidate-pair dump,
 *   populated only under `?debug=path`. Remove with collectPathEvidence.
 * @property {boolean} cameraAvailable
 * @property {boolean} rtcAvailable whether this webview has RTCPeerConnection
 *   at all. False on Linux/WebKitGTK as built today (app/CAPABILITIES.md) --
 *   the choose screen hides the network transfer buttons rather than offer a
 *   connection that cannot form. Beam and the CLI do not depend on this.
 * @property {string | null} capabilityNote
 * @property {string} sas
 * @property {string[]} sasWords
 * @property {{ name: string, size: number } | null} offer
 * @property {{ name: string, size: number } | null} file
 * @property {{ moved: number, total: number } | null} progress
 * @property {'sent' | 'received' | 'declined' | 'failed' | 'too-large' | 'mismatch' | null} outcome
 * @property {string | null} message
 * @property {string} digest
 * @property {boolean} dragging
 * @property {boolean} coarse whether the primary pointer is a finger, from
 *   element.js's `(pointer: coarse)` subscription. It selects COPY ONLY, and
 *   must never select a different tree shape: see the dropzone in choose().
 *   Layout differences belong in styles.js's own `pointer: coarse` block,
 *   where CSS can make them without this file knowing.
 * @property {'code' | 'digest' | 'text' | 'code-failed' | 'digest-failed' | 'text-failed' | null} copied
 * @property {boolean} pairing
 * @property {boolean} busy true between the receiver's Accept click and the
 *   save destination coming back -- see element.js's onOfferAccept handlers
 * @property {Element | null} dialogNode the adopted <dialog> element.js owns.
 *   Its contents are patched separately -- see dialogContent below.
 * @property {string | null} toast a transient announcement, cleared on a timer
 *   by element.js. For things that HAPPENED rather than things that are true:
 *   a state a screen can go on describing belongs in `status`, which is always
 *   on screen, not in something that disappears.
 * @property {'beam-confirm' | 'beam-offer' | 'text-compose' | 'error' | 'info' | null} modal which sheet is open, if any.
 *   The sheet is the only box on a non-scrolling page allowed to scroll
 *   inside itself, so it is where long copy and anything unplanned goes.
 * @property {Element | null} beamNode the adopted <canvas> the player owns
 * @property {{ fps: number, loops: number, solved: number, blocks: number, eta: number | null } | null} beam
 *   `eta` is seconds: one full pass on the sending screen, and the measured
 *   time remaining on the receiving one. Null while there is not yet enough
 *   evidence to estimate honestly.
 * @property {boolean} beamEnlarged whether beam-send's code fills the display
 *   (styles.js's overlay). Reset on every screen change by element.js.
 * @property {string | null} saveLocation where the received file was saved,
 *   `Downloads/qrdrop/report (1).pdf` -- known only when the sink chose the
 *   place itself (the app). A browser's picker was the person's own choice,
 *   and repeating it back would be noise.
 * @property {SavedFile | null} savedFile the app's handle on the file it just
 *   saved, for the done screen's Open and Show in folder; null on the website,
 *   whose downloads are the browser's, and for anything not saved to a file.
 * @property {boolean} canChangeFolder whether the done screen offers "Change
 *   folder": set after a receive on a platform with a folder to change.
 * @property {boolean} canSendText whether the choose screen offers "Send text":
 *   wherever a transfer can run at all, on this page's WebRTC or a native
 *   session (see element.js).
 * @property {boolean} canPairOffline whether this device can pair on a Wi-Fi
 *   with no internet: the app, whose shell lends a LanPlatform with an
 *   offline listener. Read as a sheet opens; it changes the No network?
 *   sheet's copy only.
 * @property {boolean} isText whether this session's file is text (web/text.js),
 *   set from the file on the sending end and from the manifest on the
 *   receiving one. It changes copy only: the screens are the same screens.
 * @property {string | null} text the received text, set on done and only after
 *   the digest checked out. Peer-supplied, and rendered as a text node.
 * @property {string} draft what the compose sheet's box starts with -- a
 *   paste on the choose screen fills it. Not kept in step with typing.
 * @property {string | null} draftError the compose sheet's complaint about
 *   what is in the box, said against the box.
 */

/** @typedef {(intent: string, payload?: any) => void} Dispatch */

const SCREENS = /** @type {const} */ ([
  'choose', 'send', 'receive', 'verify', 'transfer', 'done', 'beam-send', 'beam-receive',
])

// The three-step rail's labels, indexed by the screen that step covers.
// 'choose' has no entry -- the rail is hidden there, because there is
// nothing yet to show progress through.
/** @type {Record<string, number>} */
const STEP_INDEX = { send: 0, receive: 0, verify: 1, transfer: 2, done: 2 }
const STEP_LABELS = ['Connect', 'Verify', 'Transfer']

const SUCCESS_OUTCOMES = new Set(['sent', 'received'])

// Every screen's builder, keyed by screen name. Module scope rather than a
// local inside screen() because dialogContent() needs it too: the `info` sheet
// reads its copy straight back off the builder for state.screen rather than
// keeping a second copy of it (the same reasoning tokens.js applies to the
// palette). The functions are declarations, so referencing them from a
// module-scope const above their definitions is safe -- they are hoisted and
// initialised before this runs.
/** @type {Record<typeof SCREENS[number], (state: State, dispatch: Dispatch) => { title: string | any[], heroFirst?: boolean, media?: any, body: any[], controls?: any[], actions: any[], info?: { title: string, content: import('./vdom.js').VNode[], label?: string } | null }>} */
const builders = {
  choose, send, receive, verify, transfer, done,
  'beam-send': beamSend, 'beam-receive': beamReceive,
}

/**
 * The network-path badge, plus the metered warning when there is one.
 *
 * Returns null rather than a placeholder while `path` is still null: the
 * classification resolves a beat after pairing, and a badge that reads "Path
 * unknown" for two seconds before correcting itself to "Local network" is worse
 * than one that simply arrives. Also null in beam mode -- beam has no peer
 * connection, and a badge there would be describing nothing.
 *
 * `aria-live="polite"` because it does arrive late: without it a screen-reader
 * user is never told the path at all, having already been read the screen.
 *
 * Passive text by construction -- no button, no dismiss, nothing focusable.
 * The two safety gestures are the SAS confirm and Accept, and this renders
 * beside them without becoming a third thing to click past.
 *
 * @param {State} state
 */
function pathBadge(state) {
  if ((!state.path && !state.lan && !state.quic) || state.mode === 'beam') return null

  // The fast path wins over the classification, which describes the WebRTC
  // connection the file has stopped using. It arrives on the transfer screen
  // (the switch is at Accept), replacing a badge already there, which is what
  // the aria-live below is for. It takes the 'local' colour because it makes
  // the 'local' promise, and no metered warning, because nothing it carries
  // leaves the network. QUIC replaces the badge the same way, but it can cross
  // the internet, so it keeps the metered warning and takes the 'direct' colour.
  const { label, detail } = state.lan ? LAN_PATH
    : state.quic ? QUIC_PATH
      : pathDescription(state.path ?? 'unknown')
  // The sender knows the file, the receiver knows the offer; whichever this
  // side has is the size the warning should be about.
  const subject = state.file ?? state.offer
  const warning = subject && state.path && !state.lan
    ? meteredWarning({ name: printable(subject.name), size: subject.size, path: state.path })
    : null

  return h('div', { class: 'path-info', 'aria-live': 'polite' }, [
    h('p', { class: `path-badge ${state.lan ? 'local' : state.quic ? 'direct' : state.path}` }, label),
    h('p', { class: 'note' }, detail),
    warning ? h('p', { class: 'callout warn' }, warning) : null,
    // TEMPORARY, `?debug=path` only. Text content via h(), never innerHTML --
    // this is peer-influenced data (addresses the other device chose to send)
    // and the no-innerHTML rule is what keeps it inert.
    state.pathDebug ? h('pre', { class: 'path-debug' }, state.pathDebug) : null,
  ])
}

/**
 * The label for one of the two Copy buttons.
 *
 * Three states, not two. copyText can genuinely fail -- no clipboard API, a
 * denied permission, a sandboxed frame -- and until now that failure was
 * swallowed: the button went on saying "Copy" exactly as it had before the
 * click, which is the same thing it says when nothing has happened at all.
 * Someone in that position has no way to tell a failed copy from a missed
 * click, and pastes whatever was on the clipboard already.
 *
 * @param {State} state
 * @param {'code' | 'digest' | 'text'} target
 */
function copyLabel(state, target) {
  if (state.copied === target) return 'Copied'
  if (state.copied === `${target}-failed`) return 'Couldn’t copy'
  return 'Copy'
}

/**
 * Visually hides an element while keeping it in the accessibility tree and
 * fully readable via `.textContent` -- the classic "sr-only" clip technique,
 * inlined as a style object rather than a class because src/web/styles.js is
 * a fixed, already-written contract this file does not touch.
 *
 * WHY #sas IS HIDDEN RATHER THAN STYLED: `session.sas` is a plain
 * space-joined emoji string (test/crypto.test.mjs pins that exact format),
 * and e2e/transfer.e2e.mjs reads `#sas`'s `.textContent` from both peers and
 * compares them for equality. The *visual* SAS below -- four `.sas-tile`s,
 * each an emoji stacked over its word so the pair can be read aloud over a
 * phone call -- is markup the plain string cannot be, and concatenating that
 * markup's text nodes would not reliably reproduce `session.sas` verbatim
 * (no guaranteed separators between tiles). Two peers running the same
 * concatenation would still agree with each other, so the e2e's equality
 * check would not actually break either way -- but pinning `#sas` to the
 * exact, already-tested string is the honest fix: one element holds the
 * value every other test already depends on, and the pretty tiles are free
 * to be whatever markup reads best without that value being a side effect
 * WHICH OF THE TWO ASSISTIVE TECH READS is deliberate, and it is the tiles,
 * not this string. A screen reader announcing the raw emoji would use its
 * own dictionary -- "honeybee", "red apple" -- and the whole point of the
 * SAS is that two people read it aloud to each other and agree. If one of
 * them hears "honeybee" while the other is looking at a tile captioned
 * "bee", the check fails for a reason that has nothing to do with an
 * attacker. So the words are the accessible name and this element is hidden
 * from the accessibility tree entirely; it exists only as the exact,
 * machine-readable value the tests and any programmatic reader depend on.
 * @type {Record<string, string>}
 */
const SR_ONLY_STYLE = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clip: 'rect(0,0,0,0)',
  'white-space': 'nowrap',
}

/**
 * @param {State} state
 * @param {Dispatch} dispatch
 * @returns {import('./vdom.js').VNode[]}
 */
export function render(state, dispatch) {
  // patch() (see vdom.js) takes a plain VNode[] with no gaps -- unlike an
  // h() children array, it is not run through flatten(), so the optional
  // toast is filtered out here rather than passed through as a literal
  // `null` entry.
  return /** @type {import('./vdom.js').VNode[]} */ ([
    // The step rail used to be here, as a sibling of the screens. It is now
    // rendered inside each .card by screen() -- see stepRail's own comment for
    // why a conditional element in this list was moving the whole layout every
    // time the flow touched a beam screen.
    ...SCREENS.map(name => screen(name, state, dispatch)),

    // The <dialog> is adopted, not described -- see the `adopt` prop in
    // vdom.js, and the same technique on the QR <svg> and the beam <canvas>.
    // `key` is required rather than decorative: it pins this wrapper's
    // position so canReuse never rebuilds it, and a rebuilt wrapper would
    // orphan the dialog element.js is holding a reference to and calling
    // showModal() on.
    //
    // patch() stops at an adopted node and never descends into it, so nothing
    // inside the dialog is rendered by this pass. dialogContent() below is
    // patched separately, against its own prev-tree. Two patch roots, one
    // owner each.
    h('div', { class: 'dialog-host', key: 'dialog-host', adopt: state.dialogNode }),

    // A change the user did not cause should still be a change the user
    // notices. The step rail and the status line both describe what is true
    // now, and neither draws the eye when what is true changes -- a peer
    // arriving or the route turning out to be relayed used to alter a word in
    // a paragraph and nothing else. This says it happened, once, and goes.
    //
    // role="status" rather than "alert": these are informational, and an alert
    // interrupts a screen reader mid-sentence, which is the wrong weight for
    // news that the connection is direct. Real failures go to the error sheet.
    state.toast
      ? h('div', { class: 'toast', role: 'status', key: 'toast' }, state.toast)
      : null,
  ].filter(Boolean))
}

/**
 * The contents of the adopted <dialog>, patched as its own root.
 *
 * Lives here rather than in element.js because this file is where all
 * user-facing copy lives, and a sheet is where the longest copy in the app now
 * goes -- putting it in element.js would move the most-read prose in the
 * component into a behaviour file.
 *
 * The heading carries `autofocus` and `tabindex="-1"`, and that is the whole
 * reason it exists. showModal() focuses the dialog's first focusable
 * descendant unless something claims it, which on the beam sheet would be
 * Accept: a person still lifting their finger off the Enter that opened the
 * sheet would accept a file. element.js's _focusScreenHeading has the same
 * rule for the same reason, and the safety gestures must not be dismissible by
 * a stray keypress.
 *
 * @param {State} state
 * @param {Dispatch} dispatch
 * @returns {import('./vdom.js').VNode[]}
 */
export function dialogContent(state, dispatch) {
  // The per-screen info sheet. Its copy is not stored here -- it is read back
  // off the same builder that draws the screen, so the words in the sheet and
  // the screen that owns them cannot drift apart. A builder that declares no
  // `info` for the current screen has no sheet to show; return nothing rather
  // than an empty dialog frame.
  if (state.modal === 'info') {
    const info = builders[state.screen](state, dispatch).info
    if (!info) return []
    return [
      h('h2', { class: 'sheet-title', tabindex: '-1', autofocus: true }, info.title),
      h('div', { class: 'sheet-body' }, info.content),
      h('div', { class: 'sheet-actions' }, [
        h('button', {
          class: 'btn', type: 'button', onclick: () => dispatch('modal:close'),
        }, 'Close'),
      ]),
    ]
  }

  // The sender's half of BEAM_WARNING, and the only place it is said in full
  // before anything is shown. See element.js's _confirmBeam for why this is a
  // sheet answered by a click rather than a callout on the screen: said on
  // beam-send it arrived after the file was already playing, and then sat
  // between the code and the size a camera needs for the whole transfer.
  if (state.modal === 'beam-confirm' && state.file) {
    return [
      h('h2', { class: 'sheet-title', tabindex: '-1', autofocus: true }, 'Beam without a network?'),
      h('div', { class: 'sheet-body' }, [
        h('p', { class: 'filename' }, `${printable(state.file.name)} (${bytes(state.file.size)})`),
        h('p', { class: 'callout danger', role: 'note' }, BEAM_WARNING),
        // The long form of BEAM_KEEP_SHOWING, said once where there is room:
        // the reason the sender cannot stop early is that this screen is never
        // told when the other device is done.
        h('p', {}, `${BEAM_KEEP_SHOWING} Nothing comes back to this screen, so only the other device can tell you.`),
      ]),
      h('div', { class: 'sheet-actions' }, [
        h('button', {
          class: 'btn primary', type: 'button', onclick: () => dispatch('beam:start'),
        }, 'Start beaming'),
        h('button', {
          class: 'btn ghost', type: 'button', onclick: () => dispatch('modal:close'),
        }, 'Cancel'),
      ]),
    ]
  }

  if (state.modal === 'beam-offer' && state.offer) {
    return [
      h('h2', { class: 'sheet-title', tabindex: '-1', autofocus: true }, 'Before you accept'),
      h('div', { class: 'sheet-body' }, [
        h('p', { class: 'filename' }, `${printable(state.offer.name)} (${bytes(state.offer.size)})`),

        // The receiver's half of BEAM_WARNING. This sheet opens itself the
        // moment the manifest decodes and nothing is written before Accept,
        // so it is the receiver's "before" in the same sense the confirm sheet
        // is the sender's -- and the screen behind it carries only the tag.
        h('p', { class: 'callout danger', role: 'note' }, BEAM_WARNING),

        // Said BEFORE the click, not after, because it is something a person
        // would have chosen differently had they known. Accepting opens a save
        // dialog, and the browser creates that file the instant a location is
        // picked -- minutes before there are any bytes to write into it. A
        // transfer abandoned in between therefore leaves a real, zero-byte file
        // sitting in Downloads, which is indistinguishable from a corrupted
        // download and is exactly how the first tester read it. Nothing can
        // delete it from here: the File System Access handle grants writing to
        // that file and nothing else.
        h('p', {},
          'Saving starts now and the file fills in at the end. '
          + 'Stop early and you are left with an empty file to delete.'),
        h('p', {}, BEAM_KEEP_GOING),
      ]),

      // The notice and the gesture in one box. These used to be two paragraphs
      // above an Accept button that a phone could not show, which is the worst
      // of both: the warning was unread and the button was unreachable.
      // Nothing is awaited between this click and createSink -- the click is
      // the user activation showSaveFilePicker spends, and an await here would
      // spend it on nothing.
      h('div', { class: 'sheet-actions' }, [
        h('button', {
          class: 'btn primary', type: 'button', disabled: state.busy,
          onclick: () => dispatch('offer:accept'),
        }, 'Accept'),
        h('button', {
          class: 'btn ghost', type: 'button', disabled: state.busy,
          onclick: () => dispatch('offer:decline'),
        }, 'Decline'),
      ]),
    ]
  }

  // Typing a message to send. Nothing pairs until Send, and Send is an
  // ordinary send of a File from then on -- see web/text.js -- so the SAS
  // still comes before anything about the text leaves.
  //
  // The heading takes autofocus like every sheet's, and not the box, although
  // the box is where a person is about to type: a paste lands here with the
  // text already in it, and focusing the box would put the caret where one
  // more Ctrl-V doubles it. One tap to start typing is the cheaper mistake.
  //
  // The submit button sits outside the <form>, in the sheet's action row with
  // every other sheet's buttons, and joins it by the `form` attribute. The box
  // is read off the form at submit rather than kept in state per keystroke,
  // as the manual-code field is: `draft` only seeds it.
  if (state.modal === 'text-compose') {
    return [
      h('h2', { class: 'sheet-title', tabindex: '-1', autofocus: true }, 'Send text'),
      h('div', { class: 'sheet-body' }, [
        h('form', {
          id: 'text-form', class: 'manual',
          onsubmit: /** @param {SubmitEvent} ev */ ev => {
            ev.preventDefault()
            const input = /** @type {HTMLTextAreaElement} */ (
              /** @type {HTMLFormElement} */ (ev.currentTarget).elements.namedItem('text-input')
            )
            dispatch('text:send', input.value)
          },
        }, [
          h('label', { class: 'manual-label', for: 'text-input' }, 'Message'),
          h('textarea', {
            id: 'text-input', name: 'text-input', class: 'text-input', rows: '6',
            value: state.draft,
            'aria-invalid': state.draftError ? 'true' : undefined,
            'aria-describedby': state.draftError ? 'text-error' : undefined,
          }),
        ]),
        state.draftError ? h('p', { id: 'text-error', class: 'callout danger', role: 'alert' }, state.draftError) : null,
        h('p', { class: 'note' }, 'You will both check four symbols before it is sent.'),
      ]),
      h('div', { class: 'sheet-actions' }, [
        h('button', { id: 'btn-text-send', class: 'btn primary', type: 'submit', form: 'text-form' }, 'Send'),
        h('button', {
          class: 'btn ghost', type: 'button', onclick: () => dispatch('modal:close'),
        }, 'Cancel'),
      ]),
    ]
  }

  if (state.modal === 'error' && state.error) {
    return [
      h('h2', { class: 'sheet-title', tabindex: '-1', autofocus: true }, 'Something went wrong'),
      // role="alert" so this is announced even though focus went to the
      // heading rather than to the message.
      h('div', { class: 'sheet-body' }, [
        h('p', { role: 'alert' }, errorCopy(state.error)),
        // Closed by default, so it costs no height on a layout that must not
        // scroll, and the raw sentence is one tap away for a bug report.
        // Rendered through h() like everything else -- some of these strings
        // originate from the peer, and there is no innerHTML path to reach
        // for even if one wanted it.
        errorCopy(state.error) === state.error ? null : h('details', { class: 'error-detail' }, [
          h('summary', {}, 'Details'),
          h('p', {}, state.error),
        ]),
      ]),
      h('div', { class: 'sheet-actions' }, [
        h('button', {
          class: 'btn', type: 'button', onclick: () => dispatch('modal:close'),
        }, 'Close'),
      ]),
    ]
  }

  return []
}

/**
 * Connect · Verify · Transfer, as three segments of a hairline along the top
 * edge of the card.
 *
 * Rendered as the card's first child rather than as a sibling of the screens,
 * and that is the point of the whole change. It was a row of labelled pills
 * above the card, hidden on `choose` and on both beam screens, so it appeared
 * and disappeared during ordinary use and took ~50px of layout with it each
 * way -- most visibly entering beam, where the card and everything in it
 * jumped as the sheet closed. Absolutely positioned inside the card (see
 * .rail in styles.js) it occupies no height at all, so being conditional
 * costs nothing.
 *
 * That is also what lets the honest-UI argument below survive unchanged: beam
 * can simply have no rail, rather than needing some representation invented
 * for it to avoid moving the page.
 *
 * @param {State} state
 */
function stepRail(state) {
  // Beam has no Connect/Verify handshake to show progress through -- it is a
  // single unbroken "camera pointed at screen" step, and there is no SAS to
  // land the rail's "Verify" label on. Folding it into STEP_INDEX would mean
  // inventing a fake middle step for a mode whose entire point is that it has
  // none, which is exactly the kind of dishonesty core/beam.js's header warns
  // against for the encryption claim -- the same principle applies to the UI
  // implying a verification step that cannot happen.
  //
  // HIDDEN, NOT ABSENT, and `key` is not decorative either. Returning null
  // here would drop a child from the top of every card on every beam screen,
  // and this element's siblings are .card-body -- which contains the `adopt`ed
  // <svg>, <video> and <canvas> that vdom.js's canReuse keeps alive by
  // POSITION. A rail that comes and goes shifts .card-body's index, canReuse
  // sees an <ol> where a <div> was, and the whole subtree is rebuilt, orphaning
  // the canvas web/beam.js is still painting into. The same reasoning the
  // dialog-host wrapper's key comment in render() spells out.
  //
  // `hidden` needs .rail[hidden] { display: none } in styles.js, because this
  // element sets an author `display` and an author display beats the UA
  // stylesheet's [hidden] rule. That is the trap .card[hidden] and .sheet[open]
  // both already exist to close, said a third time.
  //
  // `choose` is hidden for a plainer reason, and the original one: there is
  // nothing yet to show progress through. Rendering it there was tried --
  // three neutral segments as a preview of the flow's shape, which costs no
  // height -- and it reads as a misaligned border along the top of the card
  // rather than as anything meaningful. Three grey dashes are not a picture of
  // a journey not yet begun; they are a rendering artefact.
  const isBeam = state.screen === 'beam-send' || state.screen === 'beam-receive'
  const hidden = isBeam || state.screen === 'choose'

  const doneAll = state.screen === 'done' && SUCCESS_OUTCOMES.has(state.outcome ?? '')
  const current = STEP_INDEX[state.screen]

  return h('ol', {
    class: 'rail', key: 'rail', hidden, 'aria-label': 'Progress',
  }, STEP_LABELS.map((label, i) => {
    const status = doneAll || i < current ? 'is-done' : i === current ? 'is-active' : ''
    // The label is the segment's only content and it is clipped, not shrunk.
    // The short-height stylesheet used to compact this rail to bare dots with
    // `font-size: 0` under a comment claiming that was the sr-only clip
    // technique "preserving them for assistive tech". It is not -- there is no
    // clip and no overflow, and text at zero size is announced by nothing --
    // so on the viewport where the rail was least legible it was also least
    // accessible. SR_ONLY_STYLE is the real technique, it is already in this
    // file for #sas, and applying it here means the labels read identically at
    // every size instead of only above 46rem of height.
    //
    // aria-current stays exactly as it was: colour alone says which of a set
    // is current to nobody.
    return h('li', {
      class: `rail-seg ${status}`.trim(), key: label,
      'aria-current': status === 'is-active' ? 'step' : undefined,
    }, [h('span', { style: SR_ONLY_STYLE }, label)])
  }))
}

/**
 * @param {typeof SCREENS[number]} name
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function screen(name, state, dispatch) {
  // Every builder returns { body, actions } rather than one flat array, and
  // the two halves land in different boxes: `.card-body` may give up space and
  // scroll as a last resort, `.card-actions` never does. See the .card comment
  // in styles.js for the bug that shape exists to make unspeakable -- in
  // short, a button rendered after content can be pushed off a phone, and one
  // of these buttons is the user activation showSaveFilePicker spends.
  //
  // The split is enforced here rather than left as a convention, so a new
  // screen cannot accidentally opt out of it: there is nowhere else for a
  // button to go.
  // `media` is the screen's one visual thing -- the QR, the camera, the SAS
  // tiles. It is a slot of its own rather than the first entry in `body`
  // because on a wide, short window the card lays out in two columns with the
  // media beside the words, and "beside" is not something CSS can express
  // about one child among many siblings. Grid spanning was tried first and is
  // the wrong tool: an item spanning an unknown number of rows has to name a
  // count, and every row it names past the real ones still contributes a gap.
  // A span of 99 added 1584px of empty gaps to the send screen.
  //
  // `controls` is a fourth slot and exists for the same reason `media` does:
  // it is the one thing on a screen that is neither prose nor a button, and on
  // a landscape phone it belongs BESIDE the action bar rather than at the foot
  // of a column that is scrolling. Only beam-send has one -- a <select> and the
  // line reporting what that speed produces. CSS can only move an item within
  // the grid it is in, so the slot has to be a child of .card and not of
  // .card-copy, which is what makes styles.js's flat branch able to place it.
  //
  // Putting it in `actions` instead was the obvious shortcut and is wrong twice
  // over: check-layout.mjs asserts the action bar holds nothing but buttons
  // (the bug being that anything else in there grows and pushes the real
  // buttons off a phone), and the bar wraps, so on a narrow screen the control
  // would take a row from the buttons rather than sitting beside them.
  const { title, heroFirst, media, body, actions, controls, info } = builders[name](state, dispatch)

  // The Details button is appended here, by the frame, when a builder declares
  // `info` -- never rendered by the builder itself. It is the exact same
  // enforced-shape argument as the body/actions split above: a screen that
  // carries an info sheet should not also have to remember to draw, label, and
  // wire the button that opens it, and two screens hand-rolling that button
  // would drift in copy and placement the first time one of them was edited.
  // The frame owns the button; a builder owns only whether there is one, what
  // it opens onto, and -- via `info.label` -- what it is called when 'Details'
  // is the wrong word. `choose` names its sheet 'No network?'.
  const cardActions = info
    ? [
      ...actions,
      h('button', {
        class: 'btn ghost', type: 'button', onclick: () => dispatch('modal:open', 'info'),
      }, info.label ?? 'Details'),
    ]
    : actions

  return h('section', { id: `screen-${name}`, class: 'card', hidden: state.screen !== name }, [
    // Built from `state`, not from `name`: all eight sections are rendered on
    // every pass and seven are hidden, so this is the rail for the screen
    // currently showing, drawn into each card. Only one of them is ever
    // visible, which is the same trick the screens themselves use.
    stepRail(state),
    // The heading is drawn by the frame, from the builder's `title`, and it is
    // the body's first child rather than the copy column's. It used to open
    // `body`, which put it under the media on every stacked layout: verify
    // asked "check both devices show the same symbols" below the symbols, and
    // the question a screen exists to ask was the fifth thing on it. Here it
    // comes first on a phone and heads the copy column beside the media on the
    // wide and flat layouts (styles.js places it). `heroFirst` is for the two
    // screens whose media is the answer -- a percentage, an outcome -- where the
    // heading reads as its caption, and it is an `order` in CSS, never a
    // different tree, for the canReuse reason on the controls slot below.
    //
    // The frame owns it for the Details button's reason: one place that draws,
    // labels and focuses it (element.js's _focusScreenHeading finds it as the
    // screen's only <h2>, which check-layout.mjs asserts).
    h('div', { class: `card-body${media ? ' has-media' : ''}${heroFirst ? ' hero-first' : ''}` }, [
      h('h2', { class: 'card-title', tabindex: '-1' }, title),
      media ? h('div', { class: 'card-media' }, media) : null,
      h('div', { class: 'card-copy' }, body),
    ].filter(Boolean)),
    // Rendered on every screen and empty on all but one, exactly as the rail
    // above is hidden rather than absent, and for the identical reason: this
    // element's sibling .card-body holds the `adopt`ed <svg>, <video> and
    // <canvas>, and vdom.js's canReuse matches children by POSITION. A slot
    // that came and went would shift .card-actions' index on every arrival and
    // departure, and the screens that have one are the beam screens -- the
    // ones with a canvas being repainted ten times a second underneath.
    // `.card-controls:empty { display: none }` in styles.js is what stops the
    // empty ones costing a gap, the same trick .card-actions:empty uses.
    h('div', { class: 'card-controls' }, controls ?? []),
    h('div', { class: 'card-actions' }, cardActions),
  ])
}

/**
 * Whether the choose screen's media slot is a scanner rather than a drag
 * target -- asked by dropzone() and by choose(), which must agree or the
 * screen grows two ways to scan or none.
 *
 * Both terms are necessary. `coarse` is the whole point: a mouse can drag and
 * a thumb cannot, so the slot's best use differs by pointer. `cameraAvailable`
 * is the one that is easy to forget -- a panel reading "Tap to scan a code" on
 * a device with no camera is an instruction that cannot be followed, which is
 * the exact complaint this work started from, reintroduced from the other
 * side. Without a camera the box stays the file target it has always been.
 *
 * @param {State} state
 */
function slotScans(state) {
  return state.coarse && state.cameraAvailable
}

/**
 * The choose screen's media block: the drag target on a mouse, the scanner on
 * a thumb, and on every pointer the largest tap target in the app.
 *
 * WHAT THIS SLOT IS FOR, since it is now two different things. It is the
 * screen's primary spatial affordance -- the thing big enough to hit without
 * reading -- and what deserves that differs by pointer. On a mouse it is a
 * drop target, because dropping is the fastest way to send and there is
 * nowhere else to express it. On a phone it is a viewfinder, because holding
 * the device up and pointing it is the one thing here that WANTS a large
 * target, and because the alternative was what shipped last round: a box
 * taking every spare pixel of the card to offer one tap that the button two
 * inches below it already offered. Send did not need the space twice; receive
 * had none.
 *
 * So the action bar and this box divide the screen's two verbs between them
 * rather than both spending themselves on one. See choose(), which drops the
 * bar's receive button exactly when this takes it over.
 *
 * NOT A LIVE CAMERA. It looks like the viewfinder on the receive screen and it
 * is not one: tapping it dispatches the same intent the button did, and the
 * camera opens over there as it always has. Landing on a running camera was
 * the other design and is worse for three reasons -- a permission prompt on
 * cold start, the most-visited screen holding the one resource qr.js's release
 * invariant exists to police, and an app about privacy switching the camera on
 * because someone opened it.
 *
 * A <button>, at EVERY pointer, and that is load-bearing twice over.
 *
 * Once for the vdom: vdom.js's canReuse matches by tag and position, so a box
 * that were a <div> on a laptop and a <button> on a phone would be rebuilt the
 * moment someone unplugged a mouse. Nothing adopted lives on this screen
 * today, so the rebuild would be survivable here -- but the rule that a
 * pointer change may alter copy and never shape is worth keeping unbroken
 * where it is free, because the screens where it is not free (the QR, the
 * scanner, the beam canvas) give no warning when it is broken.
 *
 * Once for the mouse, which is the part that was not the plan: this box has
 * looked like a target since it was written and has never been clickable. A
 * person who did not want to drag had to read past it to the action bar. So
 * the touch fix is the desktop fix -- the same element, doing on click what
 * it already did on drop.
 *
 * The copy, the class and the handler are the only things the pointer changes.
 * "Drop a file here" is an instruction that cannot be followed on a phone,
 * which is exactly the complaint this work started from: the app's tallest,
 * most eye-catching element was telling a person to perform a gesture their
 * device does not have, directly above the two buttons that do work.
 *
 * WHICH SCAN, and it is not always the network one. Without WebRTC the choose
 * screen offers beam and nothing else (see choose()), so a panel dispatching
 * 'receive:scan' there would open a scanner for a pairing code that can never
 * arrive. The slot's meaning is constant -- "point the camera at the other
 * screen" -- and which of the two scans that is follows the same
 * rtcAvailable test the rest of the screen already follows.
 *
 * The id comes with the job. Whichever button the panel replaces in the action
 * bar gives up its id to it, so #btn-receive and #btn-beam-receive each exist
 * exactly once at every pointer -- they are part of the contract with
 * e2e/transfer.e2e.mjs, and a duplicate or a missing one is a broken selector
 * on a suite that runs at the other pointer and would never see it.
 *
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function dropzone(state, dispatch) {
  const scan = slotScans(state)
  const beam = !state.rtcAvailable
  return h('button', {
    type: 'button',
    id: scan ? (beam ? 'btn-beam-receive' : 'btn-receive') : undefined,
    class: `dropzone${scan ? ' scan-panel' : ''}${state.dragging ? ' is-dragging' : ''}`,
    onclick: () => dispatch(scan ? (beam ? 'beam:scan' : 'receive:scan') : 'send:pick'),
  }, [
    // is-dragging is still honoured on a scan panel, and that is not an
    // oversight: element.js does not gate its drag listeners on the pointer,
    // because a tablet reports coarse and can still have a file dragged onto
    // it from a desktop-class file manager. A drop there sends, exactly as it
    // does on the mouse layout, so the highlight is telling the truth.
    h('p', {}, scan
      ? 'Tap to scan a code.'
      : 'Drop a file here, or click to choose one.'),
  ])
}

/**
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function choose(state, dispatch) {
  // No RTCPeerConnection at all (Linux/WebKitGTK today -- see
  // app/CAPABILITIES.md) means the network path cannot form a connection,
  // full stop, not "slower" or "sometimes". Offering "Send a file" /
  // "Receive a file" anyway would be a button whose only possible outcome is
  // a failure screen -- worse than not offering it, since it teaches that
  // the button is unreliable rather than that this platform lacks it. Beam
  // stops being the buried escape hatch and becomes the only choice, said
  // plainly rather than left for someone to discover by opening a sheet
  // titled for a situation ("no network") that is not the one they are in.
  if (!state.rtcAvailable) {
    return {
      title: 'Send or receive a file',
      media: dropzone(state, dispatch),
      body: [
        h('p', { class: 'note' },
          'This platform has no WebRTC, so network transfer is not available here. '
          + 'Beam sends a file as an animated QR code instead — no network, no encryption.'),
      ],
      actions: [
        h('button', { id: 'btn-beam', class: 'btn primary', onclick: () => dispatch('beam:pick') },
          'Show it as a QR code'),
        // Gone when the panel above is the scanner, which took this button's
        // id with it -- see dropzone(). Leaving it would put "scan" on the
        // screen twice, which is the duplication this whole change removes,
        // and would put the id on the screen twice, which breaks a selector.
        slotScans(state)
          ? null
          : h('button', { id: 'btn-beam-receive', class: 'btn', onclick: () => dispatch('beam:scan') },
            'Scan a beamed file'),
      ].filter(Boolean),
    }
  }

  return {
    // The two buttons that used to sit inside the dropzone moved to the
    // action bar, where every screen's primary action now is, and they read no
    // differently for it. As this screen's one visual block the box takes the
    // left column on a wide, short window.
    //
    // It is now a third way to reach the same picker rather than only a drag
    // target -- see dropzone() above. Duplicating "Send a file" that way is
    // deliberate: on a phone the bar is where the eye ends up, and the box is
    // where the thumb lands, and neither audience should have to find the
    // other one's control.
    title: 'Send or receive a file',
    media: dropzone(state, dispatch),
    body: [
      // Shown only when this browser cannot stream a download to disk (see
      // web/sink.js's canStreamToDisk) -- everyone else never sees this note.
      state.capabilityNote ? h('p', { class: 'note' }, state.capabilityNote) : null,
    ],
    actions: [
      h('button', { id: 'btn-send', class: 'btn primary', onclick: () => dispatch('send:pick') },
        'Send a file'),

      /*
       * Coarse only, and this is the one place in this file where the pointer
       * decides whether a control EXISTS rather than what it says.
       *
       * That is allowed here and nowhere else: the choose screen has no
       * adopted node, so a pointer change rebuilding this subtree costs
       * nothing but a re-render. Do not copy the pattern onto send, receive
       * or either beam screen, where the QR, the viewfinder and the canvas
       * are kept alive by their position in the tree.
       *
       * It is here because a camera is not a file browser. On a phone the
       * thing a person most often wants to send is the photo in front of
       * them, and reaching it through "choose a file" is two dialogs and a
       * folder tree. capture=environment opens the rear camera directly.
       *
       * WORTH KNOWING BEFORE MOVING IT: on Android the plain picker already
       * offers Camera in its system chooser, so this button saves a tap there
       * rather than enabling anything new. It earns its place on iOS, where
       * the Files picker offers no such thing, and on any Android launcher
       * whose chooser has been replaced by a file manager that does not.
       *
       * IT SITS DIRECTLY AFTER "Send a file", not at the end of the bar, and
       * that is a layout decision as much as an editorial one. Both are ways
       * of starting a send and they read as a pair; parked after "Receive a
       * file" it read as a third, unrelated thing. It also costs a row --
       * .card-actions wraps greedily and .btn's 12rem basis means two
       * full-width buttons cannot share a line on a 390px phone, so a ghost
       * button beside the primary fills a gap that was there anyway, while
       * the same button at the end pushed "No network?" onto a third row.
       *
       * That last measurement predates the scan panel taking "Receive a file"
       * out of this bar. The bar is now one primary and two ghosts, which lays
       * out as Send on its own row and the two ghosts sharing the next -- so
       * the placement no longer costs or saves a row either way. It stays here
       * for the first reason, which was never about rows: this and "Send a
       * file" are both ways of starting a send and read as a pair.
       */
      state.coarse
        ? h('button', { id: 'btn-photo', class: 'btn ghost', onclick: () => dispatch('send:photo') },
          'Take a photo')
        : null,
      /*
       * The third way to start a send, so it sits with the other two. A ghost
       * like "Take a photo" because text is the lesser use of a file-transfer
       * app, and the sheet it opens is where the decision is made -- this only
       * opens a box to type in, it pairs with nothing.
       *
       * Absent rather than disabled where it cannot work (canSendText), which
       * is a fact about the platform and never changes mid-session, so it
       * cannot shift the tree under anything adopted -- and the choose screen
       * holds nothing adopted in any case.
       */
      state.canSendText
        ? h('button', { id: 'btn-text', class: 'btn ghost', onclick: () => dispatch('text:compose') },
          'Send text')
        : null,
      /*
       * Gone exactly when the media slot became the scanner, which took this
       * button's id with it (dropzone()). The bar is then send and only send
       * -- "Send a file", "Take a photo" -- and the box above is receive,
       * which is the point of the rearrangement: two verbs, two regions,
       * neither said twice.
       *
       * The condition is slotScans and not state.coarse, so a touch device
       * with no camera keeps this button and keeps a way to reach the
       * manual-code form behind it. That is the only route to a transfer left
       * on such a device, and losing it would be a phone that can send and
       * cannot receive.
       */
      slotScans(state)
        ? null
        : h('button', { id: 'btn-receive', class: 'btn', onclick: () => dispatch('receive:scan') },
          'Receive a file'),
    ].filter(Boolean),

    // Beam is not an equal option, and now nothing on the screen implies it is:
    // it has no button here at all, only the frame's generic details button
    // (relabelled 'No network?' via `info.label`) opening onto this sheet. The
    // network path is better in every measurable way when a network exists --
    // encrypted, faster, no camera needed -- so beam is an escape hatch for
    // when there genuinely is no network, not a third choice competing with
    // "Send a file" / "Receive a file" for the eye. The two beam buttons, with
    // their ids, classes and dispatches unchanged, live inside the sheet.
    info: {
      label: 'No network?',
      title: 'No network?',
      content: [
        // Beam used to be this sheet's only answer, and since offline pairing
        // it is the second one: two devices on one Wi-Fi with no internet pair
        // encrypted, at the network's speed, which beats beam on everything
        // beam is measured by. So that comes first, and beam is for when there
        // is no shared network at all. The app is told where the switch is
        // (only the sender needs it; a receiving app dials any address it
        // reads). The site, which cannot listen or dial, can only say that
        // the app can, rather than imply beam is all there is.
        h('p', { class: 'note' }, state.canPairOffline
          ? 'On the same Wi-Fi, two devices can pair without internet, encrypted as usual: on the sending '
            + 'device, turn on Pair without internet in Settings.'
          : 'On the same Wi-Fi, the qrdrop app can pair two devices without internet, encrypted as usual.'),
        h('p', { class: 'note' },
          'With no shared network at all, the file can play as an animated QR code read back by a camera, at '
          + 'about 6 kB/s. Not encrypted, and capped at 1 MiB compressed — text and code, rarely photos.'),
        // "No network?" was said three times inside one interaction: on the
        // ghost button that opens this sheet, as the sheet's own title
        // directly above these buttons, and again at the start of the first
        // button's label. By the time the question is being asked for the
        // third time it has already been answered twice -- the reader opened
        // the sheet, so they have no network. What the buttons have to say is
        // which of the two ends of a beam this device is.
        h('div', { class: 'choices secondary' }, [
          h('button', { id: 'btn-beam', class: 'btn', onclick: () => dispatch('beam:pick') },
            'Show it as a QR code'),
          h('button', { id: 'btn-beam-receive', class: 'btn', onclick: () => dispatch('beam:scan') },
            'Scan a beamed file'),
        ]),
      ],
    },
  }
}

/**
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function send(state, dispatch) {
  return {
    title: 'Scan this on the other device',
    media: h('div', { id: 'qr', class: 'qr', key: 'qr', adopt: state.qrNode }),
    body: [
    // The one thing the send screen never said, and the thing a first-time
    // sender is actually stuck on: who scans this, and with what. "Scan this
    // on the other device" reads as an instruction to find a scanner, which
    // sent people hunting for an app to install -- when on the deployed site
    // the QR is a URL (core/secret.js's encodeSecretURL) and the ordinary
    // camera app already does the whole job, landing on this page with the
    // key in the fragment and the receive flow started.
    //
    // Conditional on qrIsLink rather than stated unconditionally, because an
    // embedder without base-url gets the bare `qrdrop:` form, which no camera
    // app knows how to open. Telling those users "any camera app will do"
    // would be advice that cannot work, which is worse than the silence this
    // replaces.
    //
    // Shorter than it was ("-- this code is a link that opens qrdrop, ready to
    // receive"): the second half explained why the first is true, and the
    // first is the only part that changes what someone does. The reason is in
    // the Details sheet, where a person who doubts it will look.
    h('p', { class: 'note' }, state.qrIsLink
      ? 'Any camera app will do.'
      : 'On the other device, open qrdrop, tap “Receive a file”, and point it at this code.'),

    // The code and the one sentence that qualifies it, grouped: at the copy
    // column's gap they read as two unrelated blocks, and "anyone who learns
    // it can join" is not a statement about the screen, it is a caption on the
    // string directly above it.
    h('div', { class: 'stack' }, [
      h('div', { class: 'code-row' }, [
        h('code', { id: 'manual-code', class: 'code' }, state.code),
        h('button', {
          class: 'btn small', type: 'button', onclick: () => dispatch('copy', 'code'),
          'aria-label': 'Copy the transfer code',
        }, copyLabel(state, 'code')),
      ]),
      h('p', { class: 'note' }, 'Anyone who learns it can join.'),
    ]),
    // The bar and the line that says what it is waiting for, on one line: the
    // sentence is the bar's label, and stacked they cost a row this screen
    // does not have on a landscape phone.
    h('div', { class: 'wait-row' }, [
      state.pairing
        ? h('div', {
          class: 'bar indeterminate', role: 'progressbar', 'aria-label': 'Connecting', 'aria-valuetext': state.status,
        }, [h('div', { class: 'bar-fill' })])
        : null,
      h('p', { class: 'status', 'aria-live': 'polite' }, state.status),
    ]),
    ],
    actions: [
      h('button', { class: 'btn ghost', type: 'button', onclick: () => dispatch('cancel') }, 'Cancel'),
    ],

    // The read-it-aloud fallback and the password warning are both true and
    // neither is what a sender is looking at this screen to find out, so they
    // move off it. The inline note keeps only the one sentence that changes
    // what a person does next -- "anyone who learns it can join" -- and the
    // rest waits behind the frame's Details button.
    info: {
      title: 'About this code',
      content: [
        ...(state.qrIsLink
          ? [h('p', { class: 'note' }, 'The code is a link that opens qrdrop on the other device, ready to receive.')]
          : []),
        h('p', { class: 'note' }, 'Read it out if scanning fails.'),
        h('p', { class: 'note' }, 'Treat it like a password.'),
      ],
    },
  }
}

/**
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function receive(state, dispatch) {
  return {
    // The manual-entry form below is the real fallback when there is no camera,
    // but the media slot still has to be filled or this screen alone would drop
    // out of the two-column wide-and-short layout that verify, transfer, done
    // and receive-with-camera all use -- the card would reflow every time the
    // flow passed through here. A dashed, empty scanner-frame carrying the same
    // "no camera" line holds the slot at the size and shape the <video> would
    // have taken, and puts the message where a person is already looking for
    // the picture.
    //
    // With a camera, the status line is the frame's caption: "point the camera
    // at the code" said once, under the picture it is about, rather than in the
    // copy beside a heading saying the same. Always rendered, so the frame
    // holding the <video> the stream is attached to keeps its position.
    //
    // Without one, the frame is a short box rather than a square: there is
    // nothing to aim, and a camera-sized hole took the room from the form below,
    // which is then the only way through.
    media: state.cameraAvailable
      ? [
        h('div', { class: 'scanner-frame' }, [
          h('video', { id: 'scanner', key: 'scanner', class: 'scanner', muted: true, playsinline: '' }),
          h('div', { class: 'viewfinder' }, [h('span', {}, [])]),
        ]),
        h('p', { class: 'scanner-caption', 'aria-live': 'polite' }, state.status),
      ]
      : h('div', { class: 'scanner-frame is-empty' }, [
        h('p', { class: 'note' }, NO_CAMERA_SCAN),
      ]),
    title: "Scan the sender's code",
    body: [
    // A plain, always-visible label rather than a collapsed <details> --
    // manual entry is the fallback everyone needs when the camera fails or is
    // absent, so it is promoted out of hiding.
    //
    // This was a bare <summary> until now, kept only because
    // e2e/transfer.e2e.mjs clicked `#screen-receive .manual summary` on its
    // way to the form. Outside a <details> a <summary> has no behaviour, so
    // the click was already a no-op and the form was already visible before
    // and after it -- but it was still styled `cursor: pointer` in a muted
    // colour, which is to say it looked exactly like a disclosure control and
    // did nothing when pressed. Something that invites a click and then
    // ignores it is worse than no affordance at all, and it was also invalid
    // placement. A <label> is what the thing actually is: it names the field
    // below it, and clicking it now focuses that field, which is the
    // behaviour the shape was promising all along. The e2e's click is dropped
    // in the same change rather than re-targeted, since it never did anything.
    h('div', { class: 'manual' }, [
      h('label', { class: 'manual-label', for: 'manual-input' }, 'Enter the code by hand'),
      h('form', {
        id: 'manual-form',
        onsubmit: /** @param {SubmitEvent} ev */ ev => {
          ev.preventDefault()
          const input = /** @type {HTMLInputElement} */ (
            /** @type {HTMLFormElement} */ (ev.currentTarget).elements.namedItem('manual-input')
          )
          dispatch('manual:submit', input.value)
        },
      }, [
        h('input', {
          // No aria-label any more: the <label for="manual-input"> above is
          // now the accessible name, and an aria-label would override it with
          // different words. A visible label whose text is not in the
          // accessible name is the thing WCAG's "label in name" exists to
          // stop -- someone using voice control says what they can see. The
          // "or a link" half it used to carry is in the placeholder.
          id: 'manual-input', key: 'manual-input', type: 'text', placeholder: 'qrdrop:… or a link',
          autocomplete: 'off', spellcheck: 'false',
          'aria-invalid': state.manualError ? 'true' : undefined,
          'aria-describedby': state.manualError ? 'manual-error' : undefined,
        }),
        h('button', { class: 'btn', type: 'submit' }, 'Join'),
      ]),

      // The one error with somewhere better to be than the page-level banner
      // at the bottom of the card. Everything else that fails here -- a peer
      // vanishing, a relay refusing -- is about the session, and the banner
      // is the right home for it. A rejected code is about the twenty
      // characters still sitting in the field a few pixels above this line,
      // and an error that far from the thing it is describing is one the
      // reader has to go looking for. aria-invalid/aria-describedby on the
      // input are the same statement made to assistive tech, which otherwise
      // had no way at all to connect the two.
      state.manualError
        ? h('p', { id: 'manual-error', class: 'callout danger', role: 'alert' }, state.manualError)
        : null,
    ]),

    // Said in the frame when there is a camera (see `media`). Without one the
    // status is usually NO_CAMERA_SCAN again, and the frame has just said it.
    !state.cameraAvailable && state.status && state.status !== NO_CAMERA_SCAN
      ? h('p', { class: 'status', 'aria-live': 'polite' }, state.status)
      : null,
    ],
    actions: [
      h('button', { class: 'btn ghost', type: 'button', onclick: () => dispatch('cancel') }, 'Cancel'),
    ],
  }
}

/**
 * The line naming what is being sent, on verify and transfer. Typed text has
 * a filename only because it travels as a file (web/text.js), and
 * "message.txt" is a name nobody gave it -- so it is called what it is. A
 * .txt file someone picked keeps the name they picked, though both ends treat
 * it as text: the name is the one thing about it the person recognises.
 *
 * @param {State} state
 * @param {{ name: string, size: number }} item
 */
function subject(state, item) {
  const name = state.isText && item.name === TEXT_NAME ? 'A message' : printable(item.name)
  return `${name} (${bytes(item.size)})`
}

/**
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function verify(state, dispatch) {
  const emoji = state.sas ? state.sas.split(' ') : []

  return {
    media: h('div', {
      class: 'sas-grid',
      role: 'group',
      'aria-label': `Verification code: ${state.sasWords.join(', ')}`,
    }, state.sasWords.map(
      /** @param {string} word @param {number} i */
      // The emoji is decoration here and the word is the content: the word is
      // what the user says out loud, so it is what a screen reader must say.
      (word, i) => h('div', { class: 'sas-tile', key: word }, [
        h('span', { class: 'sas-emoji', 'aria-hidden': 'true' }, emoji[i] ?? ''),
        h('span', { class: 'sas-word' }, word),
      ]))),
    title: 'Do these match the other device?',
    body: [
      // The exact-string element the e2e suite and CLI interop depend on --
      // see SR_ONLY_STYLE's comment above for why this is separate from the
      // tile grid rather than being the tile grid's container.
      h('span', { id: 'sas', style: SR_ONLY_STYLE, 'aria-hidden': 'true' }, state.sas),

      // Two short sentences where there were two long ones. "Start over with a
      // fresh code" is what the mismatch outcome says, in full, on the screen
      // that pressing They don't match leads to -- here it was the reason the
      // note wrapped to three lines on a phone.
      h('p', { class: 'note' }, 'If they differ, stop. Someone may be between you.'),

      // Filename, then badge, then -- down in the action bar -- the gesture.
      // That is the order the receiver reads them in, and the reason the
      // filename comes first: the badge can warn that "holiday-video.mov is
      // 900 MB", and it must not do so above the only line that has told the
      // reader a holiday-video.mov exists. Both of these used to live inside
      // #verify-status, which put a filename and a path badge -- neither of
      // them a control -- in the action bar, where "the bar is where the
      // actions are" is the one thing that has to stay true. They render for
      // both roles now: the sender has no `offer`, so its filename line is
      // just absent rather than special-cased, and pathBadge already returns
      // null when there is no path to show.
      // Grouped, because the badge is a statement ABOUT the file named above
      // it -- "holiday-video.mov is 900 MB" and "this connection crosses the
      // internet" are one thought, and at the column gap they were two.
      h('div', { class: 'stack' }, [
        state.offer ? h('p', { class: 'filename' }, subject(state, state.offer)) : null,
        pathBadge(state),
      ]),
    ],
    actions: [
      // #verify-status stays one element -- e2e/transfer.e2e.mjs clicks
      // `#verify-status button.primary` and it is this screen's aria-live
      // region -- but it now holds only controls and the waiting-state
      // indeterminate bar. The filename and the path badge it used to carry
      // moved up into the body above.
      //
      // Cancel is inside it now, and only while it is the way out. Once an
      // offer has arrived, Decline is: it ends the session and tells the sender,
      // where Cancel beside it said the same thing a second way and wrapped the
      // bar onto three rows. Inside, so the sender's "They don't match" and
      // Cancel can share the row under the primary -- a sibling of this element
      // could not.
      h('div', { id: 'verify-status', class: 'verify-actions', 'aria-live': 'polite' },
        verifyStatus(state, dispatch)),
    ],
  }
}

/**
 * The role-dependent contents of `#verify-status`: this is the screen's only
 * dead end in the pre-restyle version (no Cancel existed at all), so this
 * function -- along with the Cancel button above -- is the fix for it.
 *
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function verifyStatus(state, dispatch) {
  if (state.role === 'sender') {
    return [
      h('button', { class: 'btn primary', type: 'button', onclick: () => dispatch('verify:confirm') },
        state.isText && state.file?.name === TEXT_NAME
          ? 'They match — send the message'
          : `They match — send ${state.file ? printable(state.file.name) : 'the file'}`),

      // The other half of the question this screen asks. Without it the
      // screen offers one answer and a neutral Cancel, so a user looking at
      // four emoji that do not match has nothing to press that means what
      // they are seeing -- and Cancel drops them on the file picker with no
      // word about it, which reads as flakiness rather than as the thing the
      // SAS exists to catch.
      //
      // Deliberately NOT .primary: e2e/transfer.e2e.mjs clicks
      // '#verify-status button.primary', and a second one here would make
      // that selector ambiguous rather than wrong -- a strict-mode throw in a
      // suite that needs two browsers and a relay to run.
      h('button', { class: 'btn danger', type: 'button', onclick: () => dispatch('verify:reject') },
        "They don't match"),
      cancelButton(dispatch),
    ]
  }

  // Receiver, no offer yet: waiting on the sender, not hung -- the
  // indeterminate bar is what tells those two states apart at a glance.
  if (!state.offer) {
    return [
      h('div', { class: 'bar indeterminate', role: 'progressbar', 'aria-label': 'Waiting for an offer' },
        [h('div', { class: 'bar-fill' })]),
      h('p', { class: 'status' }, 'Waiting for the sender…'),
      cancelButton(dispatch),
    ]
  }

  // `disabled` while busy, which is the window between the click and the
  // native save dialog handing a destination back. That dialog is a separate
  // OS window and can sit there for seconds, during which this screen used to
  // look exactly as it did before the click -- so the click read as having
  // missed, and the natural response was to click again. The button is not
  // being made safer here (the one-shot closure above already guarantees it
  // fires once); it is being made to admit that it heard.
  return [
    h('button', {
      class: 'btn primary', type: 'button', disabled: state.busy,
      onclick: () => dispatch('offer:accept'),
    }, 'Accept'),
    h('button', {
      class: 'btn ghost', type: 'button', disabled: state.busy,
      onclick: () => dispatch('offer:decline'),
    }, 'Decline'),
  ]
}

/** @param {string} text */
function capitalise(text) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** @param {Dispatch} dispatch */
function cancelButton(dispatch) {
  return h('button', { class: 'btn ghost', type: 'button', onclick: () => dispatch('cancel') }, 'Cancel')
}

/**
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function transfer(state, dispatch) {
  const moved = state.progress?.moved ?? 0
  const total = state.progress?.total ?? 0
  const pct = total > 0 ? Math.min(100, (moved / total) * 100) : 0

  return {
    // The progress bar is this screen's visual block -- the slot the QR, the
    // camera, and the outcome banner fill on the screens either side of this
    // one. transfer used to pass `media: null` on the grounds that a
    // percentage is part of the prose, and that made it the one screen in the
    // verify -> transfer -> done run without a media column: the wide-and-short
    // layout collapsed to one column here and sprang back on the next screen,
    // so the whole card visibly reflowed twice mid-transfer. The bar is a
    // picture of how far along things are, not a sentence about it, so it
    // belongs beside the words rather than among them. Every aria attribute is
    // exactly as it was when it sat in `body`.
    // The percentage above the bar, and the pair is the media block.
    //
    // The bar on its own was eight pixels of content in the slot that held a
    // 256px QR one screen earlier and holds the outcome banner on the next --
    // the emptiest moment in the app, placed at its longest wait. Now that
    // .card-media reserves a floor so the heading stops jumping between
    // screens (see its comment in styles.js), the choice was between
    // reserving that space for nothing and giving the screen a subject.
    //
    // The number is not new information: it is the same `pct` the bar's width
    // is already set from, and the status line below already says "Sent 1.2 MB
    // of 2.3 MB". Both stay, because they answer different questions -- the
    // readout answers "how far along", the status line answers "how far in
    // bytes", and those stop being the same question the moment the file is
    // 40 KB and the percentage jumps in tens.
    //
    // aria-hidden, and every aria attribute stays on the bar exactly where it
    // was. The progressbar role already exposes valuenow/valuemax, so a
    // screen reader announcing this would be reading the same number twice.
    media: h('div', { class: 'transfer-meter' }, [
      h('p', { class: 'transfer-pct', 'aria-hidden': 'true' }, `${Math.floor(pct)}%`),
      h('div', {
        class: 'bar', role: 'progressbar',
        'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(moved),
      }, [h('div', { class: 'bar-fill', style: { '--progress': `${pct}%` } })]),
    ]),
    title: state.role === 'receiver' ? 'Receiving' : 'Sending',
    heroFirst: true,
    body: [
    h('div', { class: 'stack' }, [
      state.file ? h('p', { class: 'filename' }, subject(state, state.file)) : null,
      pathBadge(state),
    ]),
    h('p', { class: 'status', 'aria-live': 'polite' }, state.status),
    ],
    actions: [
      h('button', { class: 'btn ghost', type: 'button', onclick: () => dispatch('cancel') }, 'Cancel'),
    ],
  }
}

/**
 * Glyph, colour variant, and heading for each terminal outcome.
 * @type {Record<'sent' | 'received' | 'declined' | 'too-large' | 'failed' | 'mismatch', { variant: string, glyph: string, title: string }>}
 */
const OUTCOME_INFO = {
  // All five are noun phrases naming what happened to the file. They used to
  // be three bare participles and two phrases, which read as two different
  // screens depending on the outcome -- and the two phrases are the ones that
  // cannot shorten without losing their meaning, so the short ones grew.
  sent: { variant: 'ok', glyph: '✓', title: 'File sent' },
  received: { variant: 'ok', glyph: '✓', title: 'File received' },
  declined: { variant: 'warn', glyph: '⚠', title: 'File declined' },
  'too-large': { variant: 'warn', glyph: '⚠', title: 'Too large for this connection' },
  failed: { variant: 'bad', glyph: '✕', title: 'Transfer failed' },
  // Not a noun phrase like the other five, and deliberately: this is the one
  // outcome the user caused by reading the screen, and it is worth their
  // words rather than the app's. It is also the only one that may be an
  // attack in progress, so it takes the same weight as a failure.
  mismatch: { variant: 'bad', glyph: '✕', title: "The symbols didn't match" },
}

/** @param {State} state */
function outcomeMessage(state) {
  // Set explicitly by element.js when the generic per-outcome line below
  // needs real numbers in it (the relay-cap decline, which names the file,
  // its size, and the limit -- see core/messages.js's relayCapDeclineMessage).
  if (state.message) return state.message
  if (state.isText && state.outcome === 'sent') return 'Your message was delivered.'
  // Said because it is the difference from a file: a person who has received
  // files before expects it in Downloads, and it is not there.
  if (state.isText && state.outcome === 'received') return 'Nothing was saved to this device.'
  switch (state.outcome) {
    case 'sent': return 'Your file was delivered.'
    case 'received': return 'The file was saved to your device.'
    case 'declined': return 'The other device turned down the file.'
    case 'failed': return 'Nothing was saved. Start over with a fresh code.'
    // Three things, in the order they matter to someone who has just been
    // told something is wrong: what is happening, that they lost nothing by
    // stopping, and what "start over" has to mean. The last is the one the
    // app cannot leave to inference -- see restartLabel below.
    case 'mismatch': return 'Different symbols on each device means something is relaying between them. '
      + 'Nothing about your file left this device — not its name, not its size. '
      + 'Start over, and use a fresh code.'
    default: return ''
  }
}

/**
 * A receiver who just received a file was, until now, offered "Send another".
 * @param {State} state
 */
function restartLabel(state) {
  // Ahead of the role, because after a mismatch the label is carrying the
  // safety property rather than the convenience. "Send another file" would be
  // true and would quietly invite the one thing that must not happen: the
  // four emoji are 24 bits, which only holds at one attempt per secret, so
  // re-offering the same code hands an attacker a second roll at it.
  if (state.outcome === 'mismatch') return 'Start over with a fresh code'
  // "Something else" after a message, as the sender's already said: a person
  // who has just been handed a password has not been receiving files.
  if (state.role === 'receiver') return state.isText ? 'Receive something else' : 'Receive another file'
  if (state.role === 'sender') return state.isText ? 'Send something else' : 'Send another file'
  return 'Start over'
}

/**
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function done(state, dispatch) {
  const base = (state.outcome && OUTCOME_INFO[state.outcome]) || OUTCOME_INFO.failed
  // Only the two successes change their heading. A declined or failed message
  // is still said as the file it travelled as, which is no less true, and
  // those headings are about what happened rather than to what.
  const info = state.isText && (state.outcome === 'sent' || state.outcome === 'received')
    ? { ...base, title: state.outcome === 'sent' ? 'Message sent' : 'Message received' }
    : base
  // The text itself, when this device received some. Peer-supplied and
  // arbitrary, and rendered the one way this file renders anything: as a text
  // node through h(), so it can contain any markup at all and do nothing.
  const text = state.outcome === 'received' ? state.text : null
  // A saved file's handle exists only in the app, whose sink chose the place;
  // the flags on it are the app's Rust saying what this file and this platform
  // allow, so the view adds no rule of its own.
  const saved = text === null && state.outcome === 'received' ? state.savedFile : null
  const open = Boolean(saved?.openable)
  // The app saves without asking, so the outcome sentence is the only place
  // the person learns where their file went. The full relative location
  // rather than the folder alone, because a second copy of a name is saved as
  // `name (1).ext` and the filename under it shows the name the sender used.
  //
  // Show in folder (desktop) and Change folder (Android) are both answers to
  // "where is it?", so they are words in that sentence rather than buttons.
  // MEASURED by check-layout.mjs: as a third button in the bar the bar wrapped
  // onto a second row on a landscape phone, and as a .btn.small beside the line
  // it took a row of its own on a short one; both scrolled the copy by 22 to
  // 62px.
  const located = text === null && state.outcome === 'received' && Boolean(state.saveLocation)
  const reveal = Boolean(saved?.revealable)

  return {
    // The outcome banner is this screen's visual block, so it takes the left
    // column on a wide, short window the way the QR and the camera do.
    //
    // Received text takes the banner's place, because then the text IS the
    // screen's subject. In the copy column it was the first thing that column
    // gave up: on an 800x360 phone it came out as one clipped line beside a
    // banner spending the whole left half on one sentence. The media slot is
    // the box that takes the card's slack and yields first down to a floor
    // (styles.js's .card-media), which is exactly what a message of unknown
    // length wants. The banner's sentence moves into the copy as a note.
    //
    // Focusable so it can be scrolled from the keyboard -- a scrolling region
    // a keyboard cannot reach is text a keyboard user cannot finish reading.
    //
    // The outcome is a disc now, solid in its colour, and the sentence moved to
    // the copy under the heading. As a pale banner it carried the sentence while
    // the heading sat a hundred pixels below it, and one thought read as two.
    // Green and red appear nowhere else in the flow, which is what lets a solid
    // one mean something when it arrives.
    media: text !== null
      ? h('pre', { id: 'done-text', class: 'message-text', tabindex: '0', 'aria-label': 'Message' }, text)
      : h('div', { class: `outcome ${info.variant}` }, [
        h('span', { class: 'glyph', 'aria-hidden': 'true' }, info.glyph),
      ]),
    // With text, the heading carries a small disc of its own, because the media
    // that would hold the large one is the message.
    title: text !== null
      ? [h('span', { class: `title-glyph ${info.variant}`, 'aria-hidden': 'true' }, info.glyph), info.title]
      : info.title,
    // The outcome is the answer and the heading its caption -- except for
    // received text, where the message is the subject and the heading says
    // what the box under it is before anyone reads it.
    heroFirst: text === null,
    body: [
    // Received text answers "where is it?" with "nowhere", and Save as file is
    // the answer to that, so they share a line. In the copy rather than a third
    // button in the bar, which wrapped the bar onto a second row on a landscape
    // phone. Saving is the occasional use; the bar keeps Copy, the reason
    // someone sent text, and the way out.
    text !== null
      ? h('div', { class: 'caption-row' }, [
        h('p', { class: 'note' }, outcomeMessage(state)),
        h('button', { class: 'btn small', type: 'button', onclick: () => dispatch('text:save') }, 'Save as file'),
      ])
      // Where the app saved it is the precise form of "The file was saved to
      // your device", so it takes that sentence's place rather than adding a
      // line under it: on a short phone the extra line scrolled the copy.
      : located
        ? h('p', { class: 'outcome-message', id: 'done-location' }, [
          `Saved to ${state.saveLocation}`,
          ...locationActions(state, reveal, dispatch),
        ])
        : h('p', { class: 'outcome-message' }, outcomeMessage(state)),
    h('div', { class: 'stack' }, [
      state.file && SUCCESS_OUTCOMES.has(state.outcome ?? '') && !(state.isText && state.file.name === TEXT_NAME)
        ? h('p', { class: 'filename' }, printable(state.file.name))
        : null,
    ]),
    // The route and the digest are both facts about a transfer already over,
    // and neither is what someone looks at this screen for, so they share one
    // quiet row at the foot of the copy instead of a row each.
    h('div', { class: 'done-meta' }, [
    pathBadge(state),
    // Only when there is one. A failed or declined transfer never computes a
    // digest, and an outcome screen offering to reveal "Verification digest"
    // that opens onto nothing reads as a second, smaller failure.
    //
    // Beam's is a different fact under the same field. It is the hash the
    // code itself carried, checked against what arrived: proof the file is
    // whole, and none of who sent it, since anyone can beam a file with a
    // matching hash. "Verification digest" over that, beside a sentence about
    // two devices agreeing, claimed an authentication beam does not have.
    state.digest ? h('details', {}, [
      h('summary', {}, state.mode === 'beam' ? 'File checksum' : 'Verification digest'),
      h('div', { class: 'code-row' }, [
        h('code', { id: 'done-digest', class: 'code' }, state.digest),
        h('button', {
          class: 'btn small', type: 'button', onclick: () => dispatch('copy', 'digest'),
          'aria-label': state.mode === 'beam' ? 'Copy the file checksum' : 'Copy the verification digest',
        }, copyLabel(state, 'digest')),
      ]),
      h('p', { class: 'note' }, state.mode === 'beam'
        ? 'The file matched the checksum it was beamed with. That shows it arrived whole, not who sent it.'
        : 'Both devices computed this independently from the file contents.'),
    ]) : null,
    ]),
    ],
    actions: [
      // Copying is why someone sent text, so it is the primary action and the
      // restart steps down beside it. Save as file is above, with the text.
      text !== null
        ? h('button', { id: 'btn-copy-text', class: 'btn primary', type: 'button', onclick: () => dispatch('copy', 'text') },
          copyLabel(state, 'text'))
        : null,
      // Opening the file is why someone received it, so it takes the primary
      // the way Copy does for a message. Never for a type that would run
      // (received.rs decides, and refuses it too): Show in folder is left.
      open
        ? h('button', { id: 'btn-open', class: 'btn primary', type: 'button', onclick: () => dispatch('file:open') }, 'Open')
        : null,
      h('button', { class: text !== null || open ? 'btn ghost' : 'btn primary', type: 'button', onclick: () => dispatch('restart') }, restartLabel(state)),
    ],
  }
}

/**
 * The actions that belong to the "Saved to" sentence, as words in it.
 *
 * Change folder is here and nowhere else on the component: after a receive,
 * with the location in the same sentence, is when someone can tell whether
 * that was the right place. Never on the offer screen -- Accept and Decline
 * are the decision there, and a third control beside them is one more thing
 * to misread.
 *
 * @param {State} state
 * @param {boolean} reveal
 * @param {Dispatch} dispatch
 * @returns {(import('./vdom.js').VNode | string)[]}
 */
function locationActions(state, reveal, dispatch) {
  const actions = [
    reveal
      ? h('button', { id: 'btn-reveal', class: 'inline-action', type: 'button', onclick: () => dispatch('file:reveal') }, 'Show in folder')
      : null,
    state.canChangeFolder
      ? h('button', { id: 'btn-change-folder', class: 'inline-action', type: 'button', onclick: () => dispatch('save:change-folder') }, 'Change folder')
      : null,
  ].filter(a => a !== null)
  return actions.flatMap(a => [' · ', a])
}

/**
 * Internal failure text, said the way a person would say it.
 *
 * The strings on the left are written for whoever is reading a stack trace,
 * and as diagnostics they are good ones: "Out-of-order frame: expected 0, got
 * 13877" names the exact fault. It was also, verbatim, the whole of what a
 * user standing in a room with a phone was told about why their file had
 * vanished.
 *
 * Unmatched messages pass through UNCHANGED, and that default is the point.
 * Most of what reaches here is already user copy -- PEER_DISCONNECTED, both
 * relay-cap sentences in core/messages.js, the insecure-context line -- and a
 * catch-all "Something went wrong" would trade several good sentences for one
 * worse one in order to improve a handful of bad ones. The sheet's heading
 * already says that much.
 *
 * Nothing is thrown away: anything translated here is still shown raw under a
 * Details disclosure, because "the transfer failed" is not a bug report
 * anyone can act on.
 *
 * @param {string} message
 * @returns {string}
 */
export function errorCopy(message) {
  // sender.js prefixes the peer's own message before it ever gets here, so
  // one underlying failure arrives in two shapes depending which end is
  // reading it. Peeled once rather than duplicated down the table.
  //
  // What is left after the peel is the other device's text, and when the
  // table below does not know it, it used to be shown as if this device had
  // said it. The peer is authenticated, but what it says is still its own
  // words, and a sentence on this screen with no attribution reads as this
  // app's instruction. So an unknown one is quoted and said to be theirs.
  const peerPrefix = /^Peer (?:refused|could not complete) the transfer: /
  if (peerPrefix.test(message)) {
    const theirs = message.replace(peerPrefix, '')
    const copy = errorCopy(theirs)
    return copy === theirs ? `The other device stopped the transfer, saying: “${theirs}”` : copy
  }

  if (/^Out-of-order frame/.test(message)
    || message === 'Unexpected frame type'
    || message === 'Frame from unexpected file'
    || message === 'Chunk arrived with no accepted file'
    || message === 'Unexpected completion'
    || message === 'Peer offered a file while one was already in flight') {
    return 'The two devices lost track of each other mid-transfer, so nothing was saved. '
      + 'Start again with a fresh code.'
  }

  if (message === 'Digest mismatch' || message === 'Size mismatch'
    || message === 'Chunk count mismatch'
    || message === 'Peer sent more data than the manifest declared'
    || message === 'End-of-file flag arrived at the wrong chunk') {
    return 'What arrived does not match what the other device said it was sending, '
      + 'so it was thrown away rather than saved.'
  }

  if (message === 'Frame too short' || message === 'Frame exceeds maximum size'
    || message === 'Runt frame') {
    return 'The other device sent something this one could not read, so the transfer stopped.'
  }

  return message
}

/**
 * The two ways to say "this device has no camera", each said once.
 *
 * There used to be three sentences for this one fact -- two typed into
 * element.js and one here -- and they had already drifted into three
 * different registers. They live here, next to the rest of the copy, and
 * element.js imports the string rather than retyping it.
 *
 * They are two constants and not one because the two screens are in
 * genuinely different situations, and flattening them would make one of them
 * a lie. receive() has the manual-entry form sitting directly below, so a
 * missing camera is an inconvenience and the sentence points at the way
 * round it. beamReceive() has no fallback at all and cannot have one -- a
 * beam code is thousands of frames, not a string a person could type -- so
 * there the sentence has to say the mode is simply unavailable here.
 */
export const NO_CAMERA_SCAN = 'No camera available — enter the code by hand.'
/**
 * The receiver's waiting line on the website, when the code it read names a
 * local address (docs/notes/offline-pairing.md). A browser cannot dial one,
 * so it waits on the internet, and the sender may have none. "May": the
 * sender races the relays beside its listener, so this often pairs anyway,
 * and the line must not promise a failure. It says what would work instead.
 */
export const LOCATOR_UNREACHABLE = 'Waiting over the internet. If the other device has none, scan with the qrdrop app: a browser can’t pair offline.'
/**
 * Said when a receive cannot start because the person dismissed the folder
 * picker -- the app on Android 9 and older, which can save nowhere until a
 * folder is chosen. It names the way forward, because the reset lands on the
 * choose screen and the next receive asks again.
 */
export const NO_SAVE_FOLDER = 'qrdrop needs a folder to save received files in. Start receiving again, and choose one when asked.'

export const NO_CAMERA_BEAM = 'This device has no usable camera, so it cannot receive a beamed file.'

/**
 * The one warning both ends of a beam must be shown, word for word. A single
 * source rather than hand-written copies for the same reason
 * src/web/tokens.js gives the palette exactly one home: two copies of a
 * safety-critical sentence drift the first time someone edits one of them,
 * and this particular sentence is the entire reason a receiver is allowed to
 * skip the SAS screen at all. See core/beam.js's header for why beam cannot
 * be encrypted (no handshake, so no ECDH, no forward secrecy, no SAS) --
 * this is that fact's UI half, and it must never be softened into something
 * that reads as "still somewhat protected."
 *
 * WHERE IT IS SAID, AND WHY NOT ON THE SCREENS. In full, in a sheet that has
 * to be answered before anything moves: the sender's confirm sheet
 * ('beam-confirm', before a single frame is shown) and the receiver's offer
 * sheet ('beam-offer', before Accept writes anything). The live screens carry
 * BEAM_TAG instead. They used to carry this sentence as a callout for the
 * whole transfer, and that was the worst place for it: it arrived after the
 * decision it informs, and it was the tallest thing competing with a QR that
 * has to be large to be read across a desk -- the code came out small under a
 * wall of warnings. Do not put it back on the screens; put it in front of the
 * next decision instead, if there ever is one.
 */
const BEAM_WARNING = 'This is not encrypted, and cannot be — there is no handshake, so nothing here to '
  + 'verify. Anyone who can see this screen while it plays can read the file.'

/**
 * What stays on the live beam screens of BEAM_WARNING: the fact, in two
 * words, in the danger colour. Short enough to sit beside the filename on one
 * line at 360px, which is the entire point of it being a tag.
 */
const BEAM_TAG = 'Not encrypted'

/**
 * The other instruction that must not drift, for a duller but more frequent
 * reason than BEAM_WARNING's.
 *
 * Beam is the only transfer here where accepting does NOT mean the bytes now
 * move on their own -- the camera has to keep watching a screen that has to
 * keep playing, for minutes. Every other transfer anyone has used, including
 * this app's own WebRTC path, works the other way round, so "Accept means I
 * can put the phone down" is the assumption a new user arrives with rather
 * than one they could be talked out of by a status line. It is said before as
 * well as after the click, because the first person to try it stopped showing
 * the code the instant they had tapped Accept, and got an empty file for it.
 *
 * TWO CONSTANTS, ONE PER END, and this is a deduplication rather than a
 * softening -- every screen still carries exactly one prominent statement of
 * it, in the same .callout warn it was in before. What is gone is the drift:
 * there were FOUR phrasings of this one instruction in this file, one typed
 * inline on beam-send, BEAM_KEEP_GOING on beam-receive, BEAM_KEEP_GOING again
 * in the offer sheet, and a fourth in beam-send's info sheet ("Nothing comes
 * back here, so stop only when the other device says so"). Four wordings of a
 * safety instruction is exactly the state this constant existed to prevent,
 * arrived at by adding screens around it.
 *
 * They are two and not one because the two ends are told genuinely different
 * things -- one person must not stop showing, the other must not stop looking
 * -- and collapsing them would make one of the two vague about which screen it
 * meant. The same reasoning, for the same reason, as NO_CAMERA_SCAN and
 * NO_CAMERA_BEAM above.
 */
// One short line each. The first version of the sender's ran to a second
// sentence and cost the beam screen 40px of copy it did not have on a 390x844
// phone -- check-layout.mjs failed it -- and even one full sentence was still
// two lines at that width, beside a QR that wanted every one of them. A safety
// instruction that pushes the rest of the screen out of view is not a safer
// screen, which is the whole lesson of the Accept button that started this
// layout. The longer form ("nothing comes back here") is said once, in the
// confirm sheet, where there is room for it. "until the other device is done"
// was still two lines once the slot started hugging the code, and a hugging
// slot is one whose code no longer gives way to a second line: it was 8px over.
const BEAM_KEEP_SHOWING = 'Keep this on screen until it is done.'
const BEAM_KEEP_GOING = 'Keep pointing until this says it is done.'

/**
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function beamSend(state, dispatch) {
  const fps = state.beam?.fps ?? DEFAULT_FPS
  const loops = state.beam?.loops ?? 0
  const eta = state.beam?.eta ?? 0

  return {
    // `adopt` and `key` are both load-bearing, not stylistic. The canvas is a
    // real DOM node web/beam.js's player repaints in place up to ten times a
    // second (see its header comment on why the QR is not described in
    // vnodes at all) -- describing its pixels here would mean a full render
    // of every screen on every repaint, and reconciling several hundred
    // <rect>s the vdom did not draw is not a thing it can do anyway. `key`
    // pins this <div>'s position across re-renders so vdom.js's canReuse
    // never decides to rebuild it: a rebuilt element would call adoptInto
    // again, which is a harmless no-op for the *same* node, but the player
    // holds no other reference to its canvas than the one this prop hands
    // back, so any path that let the wrapper be thrown away and recreated
    // would silently orphan the canvas the player is still painting to.
    //
    // A <button> at every size and every pointer, so the tag never changes
    // under the adopted canvas (the same canReuse argument as the dropzone's).
    // Pressing it enlarges the code to fill the display -- the one thing a
    // sender can do to make a far or fussy camera lock on -- and aria-pressed
    // is both its state for assistive tech and the hook styles.js hangs the
    // overlay on. Escape puts it back, as it would any full-screen viewer.
    media: [
      h('button', {
        id: 'beam-stage', class: 'beam-stage', key: 'beam-stage', type: 'button',
        adopt: state.beamNode,
        'aria-pressed': state.beamEnlarged ? 'true' : 'false',
        'aria-label': state.beamEnlarged ? 'Shrink the code' : 'Enlarge the code',
        onclick: () => dispatch('beam:enlarge'),
        onkeydown: /** @param {KeyboardEvent} ev */ ev => {
          if (ev.key === 'Escape' && state.beamEnlarged) dispatch('beam:enlarge', false)
        },
      }),
      // Always rendered, for the stage's position. It is the caption under the
      // code in the card and, enlarged, the backdrop behind it: fixed across
      // the whole viewport so a tap anywhere outside the code shrinks it too
      // and nothing underneath -- Stop, least of all -- can be hit by a thumb
      // that missed. The copy follows the pointer, as the dropzone's does.
      h('p', {
        class: 'beam-hint', key: 'beam-hint', 'aria-hidden': 'true',
        onclick: () => dispatch('beam:enlarge', false),
      }, state.beamEnlarged
        ? (state.coarse ? 'Tap to shrink' : 'Click or press Esc to shrink')
        : (state.coarse ? 'Tap the code to enlarge it' : 'Click the code to enlarge it')),
    ],
    title: 'Show this to the other device',
    body: [
    // The file and BEAM_TAG on one line. BEAM_WARNING itself was said in the
    // confirm sheet before this screen existed; see its comment for why it is
    // not repeated here.
    h('p', { class: 'beam-meta' }, [
      state.file ? h('span', { class: 'filename' }, `${printable(state.file.name)} · ${bytes(state.file.size)}`) : null,
      h('span', { class: 'tag danger' }, BEAM_TAG),
    ]),

    // The single most important instruction on the screen, and it is styled as
    // one rather than as a status line. The first person to use this stopped
    // showing the code as soon as the other device said "Accept", because in
    // every other transfer UI -- including this app's own WebRTC path -- Accept
    // means the bytes now move on their own. Here it means the opposite: the
    // work has not started yet. That misreading is the default, so it keeps
    // the callout even though BEAM_WARNING gave its up.
    h('p', { class: 'callout warn' }, BEAM_KEEP_SHOWING),
    ],

    // The speed control and the line reporting what that speed is producing,
    // grouped -- changing the speed changes the number in the status beside
    // it, so they are one control and its readout rather than two rows. They
    // move together for that reason: split across two regions, the cause would
    // be beside the buttons and the effect several inches away in the prose.
    //
    // In `controls` rather than in `body`, which is where this sat until a
    // phone was turned sideways. It is the only thing on the screen that is
    // neither a warning nor a button, and it was spending 84px of a 194px
    // column that had 316px of content to show -- while the action bar beside
    // it held 165px of buttons in 422px of row. In the landscape branch it
    // goes there instead; everywhere else it renders where it always did.
    // The screen loses nothing either way: styles.js places it, view.js does
    // not know which shape it is in, and there is no media query in this file.
    controls: [
      // Four radios drawn as one segmented control, where this was a <select>.
      // A select hides the choices behind a tap and, on a phone, behind the
      // platform's own picker sheet -- for a control whose whole point is that a
      // sender tries a slower rate when the other camera struggles, and then
      // perhaps a slower one again. All four on show is one tap each. Real
      // radio inputs with one name, so arrow keys move between them and a
      // screen reader announces a group of four with the current one checked;
      // `checked` is set as a property by vdom.js, so it follows state after a
      // click. Each one's accessible name carries its visible number.
      h('div', { class: 'beam-controls' }, [
        h('span', { id: 'beam-fps-label', class: 'beam-fps-label' }, 'Speed'),
        h('div', { class: 'segmented', role: 'radiogroup', 'aria-labelledby': 'beam-fps-label' },
          FPS_CHOICES.map(choice => h('label', { key: String(choice), class: 'segment' }, [
            h('input', {
              type: 'radio', name: 'beam-fps', value: String(choice), checked: choice === fps,
              'aria-label': `${choice} frames a second`,
              onchange: () => dispatch('beam:fps', choice),
            }),
            h('span', { 'aria-hidden': 'true' }, String(choice)),
          ]))),
      ]),

      // The rate first, which is the unit the segments above leave unsaid:
      // as a word beside them it wrapped onto a line of its own wherever this
      // slot is narrow, and here it is also the readout of the choice just made.
      //
      // Loops, not percent: a sender has no back channel at all (see
      // core/beam.js's header), so "how far along is the other device" is a
      // question this screen structurally cannot answer. The one honest signal
      // is how many times the whole file has already gone by, and how long a
      // single pass takes -- which at least turns "keep it up indefinitely" into
      // a number someone can plan around.
      h('p', { class: 'status', 'aria-live': 'polite' },
        `${fps} fps · shown ${loops}× · ${duration(eta)} per pass`),
    ],

    // "Stop", not "Cancel": what this button ends is a thing visibly running,
    // and nothing here is waiting to be cancelled. Tonal rather than ghost: it
    // is the screen's only button and the one thing a sender will press, so it
    // has to look pressable, and it is not a primary because nothing here is
    // what the screen asks of anyone -- the sender's job is to hold still.
    actions: [
      h('button', { class: 'btn', type: 'button', onclick: () => dispatch('cancel') }, 'Stop'),
    ],

    // The keep-it-on-screen instruction stays inline -- it is the one thing the
    // sender must still be acting on minutes from now. What lives here is the
    // reassurance around it: that many passes are expected, and what to do
    // when a camera cannot keep up. True, but not what the status line is for.
    //
    // A safety instruction that is only complete once you have opened a
    // details sheet is not one the screen can rely on having been read, which
    // is why nothing in this sheet is the only copy of anything.
    //
    // BEAM_WARNING is here as well as in the confirm sheet: the tag on the
    // screen says the fact, and this is where a person who taps Details to
    // ask "not encrypted how?" finds the answer in the same words.
    info: {
      title: 'About beaming',
      content: [
        h('p', { class: 'callout danger', role: 'note' }, BEAM_WARNING),
        h('p', { class: 'note' },
          'Several passes are normal. If the other camera struggles, enlarge the code or lower the speed.'),
      ],
    },
  }
}

/**
 * @param {State} state
 * @param {Dispatch} dispatch
 */
function beamReceive(state, dispatch) {
  const solved = state.beam?.solved ?? 0
  const blocks = state.beam?.blocks ?? 0
  const pct = blocks > 0 ? Math.min(100, (solved / blocks) * 100) : 0

  return {
    // Camera present: the live viewfinder. Absent: an empty frame the same size
    // carrying NO_CAMERA_BEAM, so the media slot is filled either way and this
    // screen stops dropping out of the two-column wide-and-short layout whenever
    // the device has no camera. See the body comment below for why the message
    // belongs here rather than in a note further down.
    media: state.cameraAvailable
      ? h('div', { class: 'scanner-frame' }, [
        h('video', { id: 'beam-scanner', key: 'beam-scanner', class: 'scanner', muted: true, playsinline: '' }),
        h('div', { class: 'viewfinder' }, [h('span', {}, [])]),
      ])
      : h('div', { class: 'scanner-frame is-empty' }, [
        h('p', { class: 'note' }, NO_CAMERA_BEAM),
      ]),
    title: 'Point the camera at the other screen',
    body: [
      // Unlike receive()'s scanner there is no manual-entry fallback here -- a
      // beam code is thousands of frames, not one string a person could read
      // aloud or paste -- so a missing camera has to be said outright rather
      // than left to a form that does not exist. It is said in the media slot
      // itself now (the is-empty scanner-frame above), landing in the space the
      // camera would have filled instead of as a note stranded below the
      // warning, where it read as one more thing gone wrong.

      // The same line beam-send has, so both ends of one transfer read alike:
      // the file (once the manifest has named it) and BEAM_TAG. BEAM_WARNING
      // itself is in the offer sheet, which opens before anything is saved.
      h('p', { class: 'beam-meta' }, [
        state.offer ? h('span', { class: 'filename' }, `${printable(state.offer.name)} · ${bytes(state.offer.size)}`) : null,
        h('span', { class: 'tag danger' }, BEAM_TAG),
      ]),

      // Post-Accept. This is the state the first tester was in when they put
      // the sending laptop down, so the instruction is promoted to the loudest
      // thing on the screen rather than left as the quiet status line it was.
      !state.offer && state.beam && state.beam.blocks > 0
        ? h('p', { class: 'callout warn' }, BEAM_KEEP_GOING)
        : null,
      !state.offer && state.status
        ? h('p', { class: 'status', 'aria-live': 'polite' }, state.status)
        : null,

      // Solving proceeds from the moment frames arrive, whether or not Accept
      // has been clicked yet (core/beam.js absorbs blocks eagerly; only the
      // final decompress-and-verify waits on the user's decision) -- so this
      // can and does progress while the Accept/Decline buttons are still
      // sitting there unanswered. `state.beam` is null until the first block
      // arrives, which is what keeps this from claiming 0% before there is
      // anything to report at all.
      // The bar and its readout, grouped -- the line is the bar's caption, and
      // at the column gap it was a paragraph that happened to follow a bar.
      // This is the block a person stares at for minutes while holding a phone
      // steady, so it is the one that most wants to read as a single object.
      //
      // The percentage is said large above the bar, as transfer says it, and for
      // transfer's reason: this end holds a phone up for minutes watching it. It
      // is aria-hidden for the same reason too -- the progressbar already
      // exposes the value -- so the status line under the bar keeps only what
      // the bar cannot say, how much longer.
      h('div', { class: 'stack beam-progress' }, [
        state.beam && blocks > 0
          ? h('p', { class: 'transfer-pct', 'aria-hidden': 'true' }, `${Math.floor(pct)}%`)
          : null,
        state.beam ? h('div', {
          id: 'beam-progress', class: 'bar', role: 'progressbar',
          'aria-valuemin': '0', 'aria-valuemax': String(blocks), 'aria-valuenow': String(solved),
        }, [h('div', { class: 'bar-fill', style: { '--progress': `${pct}%` } })]) : null,

        // A bare bar answers "is it moving?" only if you stare at it. These are
        // the two questions actually being asked -- how far, and how much longer
        // do I have to hold this phone up -- and neither was answerable before.
        // The remaining time is measured from the rate this camera is really
        // achieving rather than from the sender's chosen fps, which this device
        // has no way to learn; it stays absent for the first few seconds because
        // an estimate extrapolated from two blocks reads as broken.
        state.beam && blocks > 0 && state.beam.eta
          ? h('p', { class: 'status', 'aria-live': 'polite' }, `${capitalise(duration(state.beam.eta))} left`)
          : null,
      ]),
    ],

    // The offer is answered on the sheet, never here. Accept and Decline used
    // to be duplicated into this bar as well, so the same gesture appeared
    // twice -- and the bar copy had none of the warning the gesture exists to
    // follow. The sheet (dialogContent's 'beam-offer' branch) is now the only
    // place Accept and Decline live.
    //
    // The activation rule is untouched. The sheet opens itself the instant the
    // manifest decodes (element.js's onManifest), a second or two into pointing
    // the camera; the click that reaches 'offer:accept' is still the one on the
    // sheet's Accept, and nothing is awaited before createSink. See web/beam.js's
    // startBeamReceive doc comment for the beam-specific version of that rule.
    actions: state.offer
      ? [
        // Not the way in to the offer -- the sheet opened on its own when the
        // manifest decoded. This is the way BACK to it after someone presses
        // Escape. It only sets modal: 'beam-offer'; it carries no user
        // activation, and the activation-bearing click is still Accept inside
        // the sheet.
        h('button', {
          class: 'btn primary', type: 'button', disabled: state.busy,
          onclick: () => dispatch('modal:open', 'beam-offer'),
        }, 'Review file'),
      ]
      : [
        h('button', { class: 'btn ghost', type: 'button', onclick: () => dispatch('cancel') }, 'Cancel'),
      ],
  }
}
