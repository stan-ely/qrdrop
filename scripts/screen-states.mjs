/**
 * The stand-in states every screen is photographed from, and the in-page
 * function that installs one.
 *
 * Two scripts drive the component this way and they must not drift apart:
 * scripts/make-screenshots.mjs photographs three of these for the README, and
 * scripts/check-layout.mjs walks all of them at three viewport sizes looking
 * for content pushed out of sight. When those kept private copies of the
 * fixtures, the README shots were the only ones anyone maintained -- which is
 * how `beam-receive` came to be the screen with a below-the-fold Accept button
 * and no picture of it anywhere. Same argument as src/web/tokens.js: one home,
 * because the second copy is the one that rots.
 *
 * The states are deltas, not whole states. `_setState` merges into the
 * component's own initial state (see element.js `_initialState`), so each
 * fixture names only what makes its screen the screen it is.
 */

import { SAS_EMOJI } from '../src/core/session.js'
import { LOCATOR_UNREACHABLE } from '../src/web/view.js'

/**
 * A stand-in pairing code: the real encoder's shape (43 base64url characters,
 * 32 bytes) but not a real secret, and deliberately a constant rather than a
 * fresh random one. A code regenerated on every run turns a file nothing else
 * touched into a noisy diff, and the picture is no more honest for it -- a
 * qrdrop secret is per-session and dead the moment the page closes, so the
 * one in a screenshot is inert either way.
 *
 * The QR drawn from it is real and scannable. Do not swap it for a decorative
 * fake: a screenshot of a tool that asks to be trusted should show the thing
 * it actually draws, which is the same argument scripts/make-og.mjs makes
 * about the code on the social card.
 */
export const CODE = 'QueCZnVwaHOHqoOYKx2i57Ws5miuBTLfG1rmjN7ysgG'

export const LINK = `https://share.stan-ely.com/#${CODE}`

// Fixed indices rather than random ones: a screenshot that changes every time
// it is regenerated makes a noisy diff out of a file nothing else touched.
const SAS = [4, 32, 35, 21].map(i => SAS_EMOJI[i])

const PDF = { name: 'report.pdf', size: 2_384_912 }
const NOTES = { name: 'quarterly-notes.md', size: 184_320 }

const DIGEST = 'b1946ac92492d2347c6235b4d2611184'

// Long on purpose: the received text's box caps its height and scrolls inside
// itself, and a message shorter than that cap would never test it. The link
// is one unbroken word, which is what tests the wrapping.
const MESSAGE = [
  'Wi-Fi for the flat: the network is upstairs-5g and the password is below.',
  '',
  'correct-horse-battery-staple-7731',
  '',
  'The router is in the hall cupboard if it needs a restart. Booking details:',
  'https://example.com/bookings/2026/10/flat-14b?ref=a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8',
  '',
  'Check-in is from three, check-out by eleven. Bins go out on Thursday night.',
  'Spare key is with the neighbour at number 12, ask for Sam.',
  'Heating is on a timer; the override button is on the left of the boiler.',
  'Have a good stay!',
].join('\n')

/**
 * `cameraAvailable` is forced true on every scanner screen rather than left to
 * the browser. Headless Chromium reports no camera, so the real value renders
 * the "no camera" fallback -- and the scanner frame, which is the single
 * tallest element in the app and the direct cause of the overflow these
 * pictures exist to catch, would never appear in one.
 *
 * @typedef {object} Fixture
 * @property {string} name
 * @property {string} screen         the `#screen-` id this fixture lands on
 * @property {Record<string, unknown>} state
 */

/** @type {Fixture[]} */
export const FIXTURES = [
  {
    name: 'choose',
    screen: 'choose',
    state: { screen: 'choose' },
  },
  {
    // Someone on the choose screen who has tapped the frame's 'No network?'
    // button: the info sheet is the only place the two beam buttons live now,
    // and it is the tallest thing this screen can show.
    name: 'choose-beam-sheet',
    screen: 'choose',
    state: { screen: 'choose', modal: 'info' },
  },
  {
    // The same sheet in the app, which can pair on a Wi-Fi with no internet
    // and says where the switch is. One sentence longer than the site's.
    name: 'choose-offline-sheet',
    screen: 'choose',
    state: { screen: 'choose', modal: 'info', canPairOffline: true },
  },
  {
    // The sender's beam confirm: a file has been picked and nothing is shown
    // yet. This sheet is the one place the sender reads BEAM_WARNING in full,
    // so Start beaming has to be reachable under it on every viewport.
    name: 'beam-confirm-sheet',
    screen: 'choose',
    state: { screen: 'choose', modal: 'beam-confirm', file: NOTES },
  },
  {
    // The compose sheet, filled by a paste: the box, the note under it and
    // Send have to fit together, and Send is the one that must stay reachable.
    name: 'text-compose-sheet',
    screen: 'choose',
    state: { screen: 'choose', modal: 'text-compose', draft: MESSAGE },
  },
  {
    name: 'send',
    screen: 'send',
    state: {
      screen: 'send', role: 'sender', code: CODE, qrIsLink: true,
      file: PDF,
      status: 'Waiting for the other device…', pairing: true,
    },
  },
  {
    // The send screen with its 'About this code' sheet open -- the read-it-
    // aloud fallback and the password warning, which moved off the screen and
    // now sit behind the frame's Details button.
    name: 'send-info-sheet',
    screen: 'send',
    state: {
      screen: 'send', role: 'sender', code: CODE, qrIsLink: true,
      file: PDF,
      status: 'Waiting for the other device…', pairing: true,
      modal: 'info',
    },
  },
  {
    name: 'receive',
    screen: 'receive',
    state: {
      screen: 'receive', role: 'receiver', cameraAvailable: true,
      status: 'Point the camera at the code on the other device…',
    },
  },
  {
    // A receiver on a device with no usable camera: the scanner frame is
    // replaced by the same-sized empty frame carrying NO_CAMERA_SCAN, and the
    // manual-entry form below is the real way through.
    name: 'receive-no-camera',
    screen: 'receive',
    state: {
      screen: 'receive', role: 'receiver', cameraAvailable: false,
      status: 'No camera available — enter the code by hand.',
    },
  },
  {
    // A scanned code whose address did not answer: the longest line the
    // scanner caption carries, and the one that explains a wait on a network
    // with no route out.
    name: 'receive-dial-failed',
    screen: 'receive',
    state: {
      screen: 'receive', role: 'receiver', cameraAvailable: true, pairing: true,
      status: 'Couldn’t reach the other device directly, waiting for it over the internet (nostr, torrent)…',
    },
  },
  {
    // The website reading a code that names a local address it cannot dial.
    name: 'receive-locator-site',
    screen: 'receive',
    state: {
      screen: 'receive', role: 'receiver', cameraAvailable: true, pairing: true,
      status: LOCATOR_UNREACHABLE,
    },
  },
  {
    name: 'verify',
    screen: 'verify',
    state: {
      screen: 'verify', role: 'sender',
      // Four entries lifted from the real table rather than typed out here,
      // so a picture of the SAS cannot show a pairing the app could never
      // produce. `sas` is the emoji string the tiles decorate with; the words
      // beneath are the content, and are what a person reads aloud.
      sas: SAS.map(e => e[0]).join(' '),
      sasWords: SAS.map(e => e[1]),
      file: PDF,
      // The path badge is part of this screen now, so the picture of it shows
      // one. 'local' rather than a metered path because the warning that comes
      // with those is size-triggered, and report.pdf is under the threshold --
      // a shot pairing a 2 MB file with a data-cost warning would be showing a
      // combination the app never produces.
      path: 'local',
    },
  },
  {
    // The receiver's half of verify, which the sender-side shot above never
    // reaches: this is the branch that renders Accept/Decline, and it is one
    // of only two screens in the app where a safety gesture can be pushed out
    // of view.
    name: 'verify-accept',
    screen: 'verify',
    state: {
      screen: 'verify', role: 'receiver',
      sas: SAS.map(e => e[0]).join(' '),
      sasWords: SAS.map(e => e[1]),
      offer: PDF,
      path: 'local',
    },
  },
  {
    // The receiver's OTHER half of verify: paired, SAS on screen, and waiting
    // on a sender who has not offered a file yet. Between the two of them
    // these are every state #verify-status can be in, and this is the one
    // nothing had ever looked at -- which is how it went unnoticed that
    // #verify-status had no CSS rule at all, so its Accept and Decline touched
    // edge to edge while every other action bar in the app had a gap. A branch
    // absent from this list is a branch nobody has seen.
    //
    // No `path`: classification resolves a beat after pairing, so a receiver
    // still waiting on the manifest usually has no badge yet either.
    name: 'verify-waiting',
    screen: 'verify',
    state: {
      screen: 'verify', role: 'receiver',
      sas: SAS.map(e => e[0]).join(' '),
      sasWords: SAS.map(e => e[1]),
      offer: null,
    },
  },
  {
    name: 'transfer',
    screen: 'transfer',
    state: {
      screen: 'transfer', role: 'receiver',
      file: PDF, path: 'local',
      progress: { moved: 1_310_720, total: PDF.size },
      status: 'Receiving…',
    },
  },
  {
    name: 'done',
    screen: 'done',
    state: {
      screen: 'done', role: 'receiver', outcome: 'received',
      file: PDF, path: 'local', digest: DIGEST,
    },
  },
  {
    // Received text: the message box, which scrolls inside itself, and three
    // buttons -- Copy, Save as file and the restart -- in the action bar.
    name: 'done-text',
    screen: 'done',
    state: {
      screen: 'done', role: 'receiver', outcome: 'received', isText: true,
      file: { name: 'message.txt', size: MESSAGE.length }, path: 'local', digest: DIGEST,
      text: MESSAGE,
    },
  },
  {
    // The app's receive on Android: saved without a dialog, so the done
    // screen carries the one line saying where, and the bar holds Open, the
    // restart and "Change folder" -- the only done screen with three, and
    // the one to watch for a wrapped bar on a landscape phone.
    name: 'done-app',
    screen: 'done',
    state: {
      screen: 'done', role: 'receiver', outcome: 'received',
      file: PDF, path: 'local', digest: DIGEST,
      saveLocation: `Download/qrdrop/${PDF.name}`, canChangeFolder: true,
      savedFile: { id: 'fixture', openable: true, revealable: false },
    },
  },
  {
    // The desktop app's receive: Show in folder shares the location's line,
    // which is what keeps the bar to Open and the restart.
    name: 'done-app-desktop',
    screen: 'done',
    state: {
      screen: 'done', role: 'receiver', outcome: 'received',
      file: PDF, path: 'local', digest: DIGEST,
      saveLocation: `Downloads/qrdrop/${PDF.name}`,
      savedFile: { id: 'fixture', openable: true, revealable: true },
    },
  },
  {
    // The failure outcome, which is the sparsest screen the app can render:
    // no filename (view.js drops it unless the outcome succeeded), no digest
    // (a failed transfer never computes one, and _failTransfer clears the
    // progress with it), and a red banner instead of a green one. So it is
    // both the only screen whose card is nearly empty and the one place the
    // 'bad' variant of .outcome is ever drawn -- neither had a picture.
    name: 'done-failed',
    screen: 'done',
    state: {
      screen: 'done', role: 'receiver', outcome: 'failed',
      file: null, digest: '',
    },
  },
  {
    // The mismatch outcome, which is the longest message this screen ever
    // carries -- three sentences into the banner that 'done-failed' fills
    // with one, on the screen whose card is otherwise the emptiest in the
    // app. It is also the only outcome whose restart label is neither "Send
    // another file" nor "Receive another file", so it is the only place that
    // branch is drawn.
    //
    // role 'sender', because that is the only role that can reach it: the
    // control lives in verifyStatus's sender branch.
    name: 'done-mismatch',
    screen: 'done',
    state: {
      screen: 'done', role: 'sender', outcome: 'mismatch',
      // path explicitly null, not merely absent: _rejectVerification clears
      // it, and a fixture that inherited 'local' from the screen before it
      // would draw a badge the app never renders here.
      file: null, digest: '', path: null,
    },
  },
  {
    name: 'beam',
    screen: 'beam-send',
    state: {
      screen: 'beam-send', mode: 'beam', role: 'sender',
      file: NOTES,
      beam: { fps: 10, loops: 2, solved: 0, blocks: 0, eta: 31 },
    },
  },
  {
    // beam-send with its 'About beaming' sheet open -- BEAM_WARNING for
    // reference, and the "several passes are normal" reassurance that is not
    // what the screen's own lines are for.
    name: 'beam-info-sheet',
    screen: 'beam-send',
    state: {
      screen: 'beam-send', mode: 'beam', role: 'sender',
      file: NOTES,
      beam: { fps: 10, loops: 2, solved: 0, blocks: 0, eta: 31 },
      modal: 'info',
    },
  },
  {
    // The code enlarged over everything: the stage square and centred on the
    // largest square the viewport holds, the backdrop over the rest. The
    // square assertion is what holds this -- a stage stretched to the
    // viewport would be an oblong with the code pinned into one side of it.
    name: 'beam-enlarged',
    screen: 'beam-send',
    state: {
      screen: 'beam-send', mode: 'beam', role: 'sender',
      file: NOTES,
      beam: { fps: 10, loops: 2, solved: 0, blocks: 0, eta: 31 },
      beamEnlarged: true,
    },
  },
  {
    // The screen this whole sweep was written for. `offer` set is what puts it
    // on the answered-offer branch -- the manifest has decoded and the camera
    // is still running. The action bar shows `Review file`, which reopens the
    // sheet if it was dismissed; the click that spends the showSaveFilePicker
    // activation is Accept inside that sheet (fixture below). If `Review file`
    // is not visible in this picture, that is the bug.
    name: 'beam-receive',
    screen: 'beam-receive',
    state: {
      screen: 'beam-receive', mode: 'beam', role: 'receiver',
      cameraAvailable: true,
      offer: NOTES,
      beam: { fps: 10, loops: 1, solved: 41, blocks: 190, eta: 74 },
    },
  },
  {
    // The Accept sheet, open. This is the state a beam receiver is in for the
    // whole time it matters: the manifest has decoded, BEAM_WARNING is on
    // the sheet, and the click that spends the showSaveFilePicker activation is
    // in front of them. It is a separate fixture rather than a flag on the
    // one above because both states are real and both have to fit.
    name: 'beam-offer-sheet',
    screen: 'beam-receive',
    state: {
      screen: 'beam-receive', mode: 'beam', role: 'receiver',
      cameraAvailable: true,
      offer: NOTES,
      modal: 'beam-offer',
      beam: { fps: 10, loops: 1, solved: 41, blocks: 190, eta: 74 },
    },
  },
  {
    // A beam receiver on a device whose camera the browser will not grant:
    // _startBeamReceive sets a zeroed beam and returns early, so there is no
    // offer and no progress -- just the tag and the same-sized empty
    // scanner frame carrying NO_CAMERA_BEAM, which this mode has no fallback
    // for because a beam code is thousands of frames, not a string to type.
    name: 'beam-receive-no-camera',
    screen: 'beam-receive',
    state: {
      screen: 'beam-receive', mode: 'beam', role: 'receiver',
      cameraAvailable: false,
      status: '',
      beam: { fps: 0, loops: 0, solved: 0, blocks: 0, eta: null },
    },
  },
  {
    // The toast, over the screen it most often appears on. It is position:
    // ABSOLUTE against :host -- this comment used to say fixed, and styles.js
    // says the opposite and explains why at length: fixed anchors to the
    // viewport, which on the deployed site is the page's bottom edge and not
    // the component's, so the toast landed on top of the site footer's links.
    // Nothing clips it either way (:host sets no overflow), so the
    // overflow-hidden justification this comment gave was never the reason.
    // Which of the two it is, is precisely the kind of claim worth a picture.
    name: 'toast',
    screen: 'verify',
    state: {
      screen: 'verify', role: 'sender',
      sas: SAS.map(e => e[0]).join(' '),
      sasWords: SAS.map(e => e[1]),
      file: PDF,
      path: 'local',
      toast: 'Local network',
    },
  },
  {
    // An error sheet over a live screen. Errors used to render as a banner at
    // the very bottom of the card, which on a page that no longer scrolls is
    // the one place a message cannot be read from.
    name: 'error-sheet',
    screen: 'receive',
    state: {
      screen: 'receive', role: 'receiver', cameraAvailable: true,
      error: 'The other device disconnected before the transfer finished.',
      modal: 'error',
    },
  },
]

/**
 * The app's own pages, which only exist in the app tree (app/index.html). Not
 * in FIXTURES, because the site has no such pages: check-layout.mjs walks these
 * after them, and only when the tree it was given is the app channel.
 *
 * `shell` goes to app/src/shell.js's setState as `state` goes to the
 * component's. The folder is a long one, in the state that also offers Change
 * folder: both at once is the row's tallest and narrowest form.
 *
 * @typedef {object} AppFixture
 * @property {string} name
 * @property {Record<string, unknown>} shell
 */

/** @type {AppFixture[]} */
/** What src-tauri/src/history.rs hands back, newest first. */
const HISTORY_ENTRIES = [
  {
    kind: 'file', direction: 'received', size: 734_003_200, route: 'local', outcome: 'received',
    name: 'Quarterly-planning-offsite-recording-day-two-afternoon-session-with-every-breakout-room-merged-final-FINAL-v3 (exported from the meeting tool).mp4',
    location: 'Downloads/qrdrop/Quarterly-planning-offsite-recording-day-two-afternoon-session-with-every-breakout-room-merged-final-FINAL-v3 (exported from the meeting tool).mp4',
    date: '2026-11-03T09:41:00.000Z',
    file: 'fixture-a', saved: { id: 'fixture-a', openable: true, revealable: true },
  },
  { kind: 'file', direction: 'sent', size: 2_411_724, route: 'lan', outcome: 'sent', name: 'boarding-pass.pdf', location: null, date: '2026-11-02T18:05:00.000Z' },
  { kind: 'text', direction: 'received', size: 64, route: 'direct', outcome: 'received', name: null, location: null, date: '2026-11-02T12:30:00.000Z' },
  { kind: 'file', direction: 'sent', size: 104_857_600, route: 'relay', outcome: 'declined', name: 'holiday.zip', location: null, date: '2026-11-01T20:12:00.000Z' },
  { kind: 'file', direction: 'sent', size: 9_120, route: null, outcome: 'mismatch', name: 'keys.txt', location: null, date: '2026-10-31T08:00:00.000Z' },
  { kind: 'file', direction: 'received', size: 1_048_576, route: 'beam', outcome: 'received', name: 'config.tar.gz', location: 'Download/qrdrop/config.tar.gz', date: '2026-10-30T16:45:00.000Z', file: 'fixture-b', saved: { id: 'fixture-b', openable: true, revealable: true } },
  { kind: 'file', direction: 'received', size: 5_242_880, route: 'lan', outcome: 'received', name: 'setup.exe', location: 'Downloads/qrdrop/setup.exe', date: '2026-10-30T09:10:00.000Z', file: 'fixture-c', saved: { id: 'fixture-c', openable: false, revealable: true } },
  { kind: 'file', direction: 'received', size: 52_428_800, route: 'direct', outcome: 'failed', name: 'photos.zip', location: null, date: '2026-10-29T11:20:00.000Z' },
]

export const APP_FIXTURES = [
  {
    name: 'app-settings',
    shell: {
      page: 'settings', canChangeFolder: true,
      saveLocation: 'primary:Documents/Received from qrdrop/a folder with a long name',
      history: { enabled: true, entries: [], error: null },
      // The switch's longest copy, the firewall line included, which is a
      // desktop's; on a phone the same row is a sentence shorter.
      offline: { on: false, available: true, prompts: true },
    },
  },
  {
    // The shape a desktop and an Android 10+ phone start in: nothing to change.
    name: 'app-settings-fixed',
    shell: {
      page: 'settings', canChangeFolder: false, saveLocation: 'Downloads/qrdrop',
      history: { enabled: true, entries: HISTORY_ENTRIES.slice(0, 2), error: null },
      offline: { on: true, available: true, prompts: false },
    },
  },
  { name: 'app-about', shell: { page: 'about', version: '1.3.0' } },
  // With the long disclosure open, which is the one state that has to scroll.
  { name: 'app-about-open', shell: { page: 'about', version: '1.3.0' } },
  { name: 'app-history', shell: { page: 'history', history: { enabled: true, entries: [], error: null } } },
  {
    // Every shape an entry takes, and a filename long enough that nothing
    // about its length can be assumed: a peer chose it.
    name: 'app-history-entries',
    shell: {
      page: 'history', files: { open: true, reveal: true },
      history: { enabled: true, error: null, entries: HISTORY_ENTRIES },
    },
  },
  {
    // A row's Open that found the file gone: the note above a list that is
    // still all there.
    name: 'app-history-file-error',
    shell: {
      page: 'history', files: { open: true, reveal: false },
      fileError: 'That file is no longer where qrdrop saved it.',
      history: { enabled: true, error: null, entries: HISTORY_ENTRIES.slice(0, 3) },
    },
  },
  {
    name: 'app-history-off',
    shell: { page: 'history', history: { enabled: false, error: null, entries: HISTORY_ENTRIES.slice(1, 3) } },
  },
  {
    // The question that replaces Clear history, which is the one row here
    // with two buttons side by side.
    name: 'app-settings-clear',
    shell: {
      page: 'settings', canChangeFolder: false, saveLocation: 'Downloads/qrdrop', confirm: 'clear',
      history: { enabled: true, error: null, entries: HISTORY_ENTRIES },
    },
  },
  {
    name: 'app-settings-history-off',
    shell: {
      page: 'settings', canChangeFolder: true, saveLocation: 'Download/qrdrop', confirm: 'off',
      history: { enabled: false, error: null, entries: HISTORY_ENTRIES },
    },
  },
]

/** The three fixtures the README leads with, by name. */
export const README_SHOTS = ['send', 'verify', 'beam']

/**
 * Waits for a state to finish arriving, running **inside the page**.
 *
 * One frame used to be enough, because the only motion was a few pixels of
 * rise on the card's contents. A sheet now slides up from the bottom edge,
 * and measured one frame after showModal() it is still most of the way below
 * the viewport -- so every button on it read as off-screen to check-layout,
 * and the store pictures caught it half risen. So this waits out every finite
 * animation, as make-store-screenshots.mjs already did for its own reasons.
 *
 * The component's animations are in its shadow root, which
 * document.getAnimations() does not reach, so each root is asked for its own.
 * Infinite ones -- the indeterminate bar -- are skipped: their `finished`
 * never settles, and waiting on it hung the first run of that script for good.
 * The frame first, because an animation is only created once style has run.
 */
export async function settleAnimations() {
  const el = /** @type {any} */ (document.querySelector('qr-drop'))
  const roots = [document, el?.shadowRoot].filter(Boolean)
  await new Promise(requestAnimationFrame)
  const finite = roots.flatMap(r => r.getAnimations())
    .filter(a => a.effect?.getComputedTiming().iterations !== Infinity)
  await Promise.all(finite.map(a => a.finished.catch(() => {})))
  await new Promise(requestAnimationFrame)
}

/**
 * Installs one fixture, running **inside the page**.
 *
 * Passed to `page.evaluate`, which serialises it, so it must close over
 * nothing from this module -- everything it needs arrives as its argument or
 * off `window`. The two QR builders mirror renderQR and renderQRToCanvas in
 * src/web/qr.js rather than importing them: those are ESM with a bare
 * specifier, and the page is serving a bundle that does not re-export them.
 * The mirror is small and its only job is to look right in a picture.
 *
 * @param {{ state: Record<string, unknown>, link: string }} arg
 */
export function installState({ state, link }) {
  const el = /** @type {any} */ (document.querySelector('qr-drop'))
  if (!el) throw new Error('no <qr-drop> on the page')
  const qrcode = /** @type {any} */ (window).qrcode

  /** @param {string} text */
  const svgNode = (text) => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    const t = document.createElement('template')
    t.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true })
    const svg = t.content.firstElementChild
    // Mirrors renderQR's explicit intrinsic size. Not cosmetic here: without
    // it the sweep goes on measuring markup the app no longer produces, which
    // is the one way this fixture could report a pass the real screen has not
    // earned.
    const side = (qr.getModuleCount() + 3 * 2) * 6
    svg?.setAttribute('width', String(side))
    svg?.setAttribute('height', String(side))
    return svg
  }

  /** @param {string} text */
  const canvasNode = (text) => {
    const qr = qrcode(0, 'L')
    qr.addData(text)
    qr.make()
    const count = qr.getModuleCount()
    const margin = 2
    const size = count + margin * 2
    const canvas = document.createElement('canvas')
    // The id and class the real player sets (src/web/beam.js): .beam-canvas
    // is what scales one canvas pixel per module up to the stage, so a canvas
    // without it photographs at its intrinsic module size.
    canvas.id = 'beam-canvas'
    canvas.className = 'beam-canvas'
    canvas.setAttribute('aria-hidden', 'true')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no 2d context')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, size, size)
    ctx.fillStyle = '#000'
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) ctx.fillRect(col + margin, row + margin, 1, 1)
      }
    }
    return canvas
  }

  const next = { ...state }
  if (state.screen === 'send') next.qrNode = svgNode(link)
  // A beam frame in the middle of a run: opaque payload, which is what one
  // actually looks like.
  if (state.screen === 'beam-send') {
    next.beamNode = canvasNode('qrb1:7f3a:' + 'Kx2i57Ws5miuBTLfG1rmjN7ysgGQueCZnVwaHOHqoOYK'.repeat(13))
  }
  // Over a fresh initial state, not over whatever the last fixture left. The
  // fixtures are deltas, and merged onto each other they inherit fields they
  // never named: the received-text fixture's message went on showing on every
  // done screen after it, and the failures read as layout bugs in those
  // screens. _initialState re-reads the pointer and the platform, which is
  // what the browser context says they are, so nothing a fixture relies on is
  // lost.
  el._setState({ ...el._initialState(), ...next })
}
