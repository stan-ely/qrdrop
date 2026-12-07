# The app UI revamp

Planned 2026-11-02. This file is the plan and its tracking document: a session that works on it
starts by reading **Status** and ends by updating it. When a phase ships, behaviour that a future
change could break moves into CLAUDE.md, the way the LAN path's rules did.

## Status

| Phase | State | Depends on | Device needed | Notes |
|---|---|---|---|---|
| 1. Close the native gaps; start this note | built | none | no | text both ways and the QUIC badge on the native session; see "Phase 1: as built" |
| 2. App shell, Home, Settings, About | built | 1 | Android recommended | see "Phase 2: as built" |
| 3. Screen redesign, shared with the site | built | 2 | no | direction approved 2026-11-03; see "Phase 3: as built" and "Phone checks, 2026-12-07". Seen on one phone; four bugs found and fixed |
| 4. History | built | 2 | Android recommended | see "Phase 4: as built" and "Phone checks, 2026-12-07". Run on one phone, and survives an update |
| 5. Platform polish | built | 3, 4 | yes | see "Phase 5: as built". Android on one phone; Windows; Linux under WSLg; macOS not run |
| 6. Offline-pairing UI | built | 3 and offline pairing phase C | yes | see "Phase 6: as built" and "Phone checks, 2026-12-07". A v4 and a v6 locator code scanned off a laptop screen by the app and paired offline; v7 not scanned |

Phases 3 and 4 can run in either order. Each runs in a fresh session.

## Phone checks, 2026-12-07

A debug build from the tree, on the Realme RMX3868 (Android 16, WebView 151), driven by
`adb input` taps and swipes, so every gesture was a real touch, with the page read over
CDP. It was installed twice more over itself with `adb install -r`.

**Seen working.** Verify, done, the error sheet, the compose sheet above the keyboard with
Send reachable, History and Settings at phone size, and the History switch. A file and a
message in each direction against the CLI, over the local network. History kept every
entry across both updates, so `app_data_dir` survives an update.

**Found and fixed.** Each one passed everything that is not a finger.

- **The drag-to-dismiss never worked under a finger.** The sheet's `touch-action` was
  `auto`, so Chrome took the movement for a pan: two `pointermove`s, then a
  `pointercancel`, and the sheet sprang back. A synthetic drag never pans. The handle
  band now claims the `touchstart`. The first version of that claim forgot a lower
  bound, and a tap on the backdrop above the sheet counted as the handle. Its click was
  swallowed, so a backdrop tap stopped closing anything. It was found on the same phone
  and fixed before commit.
- **A code arriving on done was refused** with "Finish this transfer first.", about a
  transfer that had finished. Done now resets and takes it.
- **A sender whose receiver vanished at the SAS was left on verify.** The leave opened the
  error sheet and nothing else. Closing the sheet left "They match -- send the message"
  live over a dead room. It now lands on done/failed, as the receiver's handler already
  did. Measured: about 13 s from a killed CLI to the screen changing.
- **History said "Received" of a receive that failed.** It says Incoming or Outgoing
  unless the transfer completed.

The toast moved from the bottom of the component to the top. At the bottom it lay over
"They don't match" for its four seconds, because the path toast fires on verify.

**Found and not fixed.** Back with a sheet open on the choose screen closes the app. The
WebView does not route Back to a dialog the way Chrome's CloseWatcher does, and on choose
there is no sentinel entry to catch it. A fix means a history entry per open sheet, which
runs into the shell's one-entry-per-step rule and `checkAppNavigation`'s count of pushes.
It is a decision for its own session.

**Phase 6's scans.** A person held the phone at a laptop screen showing `qrdrop send
--offline` in a terminal. The app scanned the code and paired through the rendezvous, then
received the file over the local network. First the bare code with one address, v4: 5 s
from the camera opening to "Paired over the local network", and the file 6 s after that.
Then a link with one address (`--qr-url`), v6: the file in about 20 s from the window
opening, a return to the scanner included. Each scan took on the first try. v7 is the
`/edge/` link with four addresses, and this machine has one, so it was not scanned.

**Still owed.** A v7 scan, the `@starting-style` entrance on WebView2 and Safari, and every
check on a second phone.

## The problem

The native apps load the website's page: `scripts/build-site.mjs` reads `site/index.html` for every
channel, so the app shows a masthead, tagline, build stamp, a Source and Feedback footer, and a
floating card. That is why it reads as a web page. Recent work also left gaps in the UI: received
text was only shown on the JS session, the QUIC event was dropped, and offline pairing has no states
yet.

## Decisions

Made with the user:

| Topic | Decision |
|---|---|
| Platforms | Android, Windows, macOS and Linux desktop. iOS is not a target. |
| Approach | App-shaped in the Tauri webview, one qrdrop look on every platform |
| Website | Shared screens and copy, a separate app shell; the site keeps its chrome and gets the visual refresh |
| Scope | Restyle plus the review's gaps, plus app structure: History and Settings |
| Navigation | Home with a top bar (History and Settings icons), hidden while a session runs |
| History | App only, on by default, with an off switch and Clear history. Stores filename, size, direction, date, route, outcome, saved location. Never codes, keys or text content |

**No framework.** The look comes from the shell and the CSS, not the renderer. `vdom.js` already
gives `state -> view`, `exports["./web"]` serves raw ESM with no build step, and the root package has
a no-new-dependencies invariant. Preact or a component library would be a rewrite of `view.js` for no
visible gain.

Made for the plan, open to change:

- Keep the terracotta accent. No Material You dynamic colour.
- The theme follows the system, with no in-app switch, because the palette keys on
  `prefers-color-scheme`.
- App-only code lives in `app/src/`, so none of it reaches the website or the npm tarball.
- History is stored by the Rust shell, not in `localStorage`, because webview storage can vanish.

## Architecture

- **Template:** `app/index.html`, chosen by `build-site.mjs` on the `app` channel, with no website
  chrome.
- **Shell:** `app/src/shell.js` (state and pages) and `app/src/app-view.js` (pure render, built on
  `src/web/vdom.js`) own the top bar, Settings, About and History, and wrap `<qr-drop>`.
- **Seam out of the component:** `element.js` dispatches `screenchange` (`{ screen, running }`, from
  `RUNNING_SCREENS`) and `transferend` (the History record). It knows nothing about the shell.
- **App styling of the screens:** a `shell="app"` attribute, styled with `:host([shell="app"])` in
  `src/web/styles.js`. It is the same vnode tree on both, so the position-based `canReuse` is
  unaffected.
- **CLAUDE.md change:** "all user-facing copy lives in `view.js`" gains one exception, `app-view.js`
  for app-only pages. It needs the same rules: pure, no `innerHTML`.

## Rules every phase keeps

- SAS and Accept stay as they are: no auto-advance, no auto-focus, no re-pair control on verify,
  nothing awaited ahead of `createSink`.
- Navigation cannot be reached on a running screen, and Back never moves between session screens.
- Peer filenames stay text nodes. Adopted nodes (QR svg, video, canvas) keep their tree position.
- `check-layout.mjs` passes on both engines and every deployed tree, and the screenshots get looked
  at.
- New hand edits under `gen/` get a row in CLAUDE.md's table.

## Phase 3: proposed direction

Written 2026-11-02 from every fixture photographed in light mode on the site and app trees, at
390x844 touch and 1280x720 mouse, before any code changed. Nothing here is built yet.

**What the pictures show.** Six faults, and each one repeats across screens.

- The heading is the weakest thing on the screen. It is 18px, under the media on a phone, so
  `verify` asks its question below the thing it is asking about.
- The two most important moments are the smallest. The SAS tiles sit at about 80x60 with 200px of
  white above them. `transfer`'s 54% is 30px in a screen that is otherwise empty.
- Everything secondary is 13px muted text, and a ghost button looks like a line of that text. On
  desktop `choose` is four controls in one row, two of them reading as plain words.
- The rail reads as a status light: green and terracotta side by side, on a card that has no other
  green or red meaning at that moment.
- `verify-accept` has three exits and they wrap badly: Accept, then Decline and Cancel at different
  heights. `verify` is three rows of buttons on a phone.
- `done` splits one thought in two: a pale banner carrying the sentence, and the heading ~120px
  below it. `done-failed` is worse, with the whole card between them.
- Beam has the same faults, and a few of its own. On `beam` the media slot stretches, which leaves
  about 80px of nothing between "Tap the code to enlarge it" and the heading, and the heading still
  sits under the code. Speed is a raw native `<select>` with a 13px readout under it, and Stop, the
  only button, is ghost text. On `beam-receive` a person holds the phone up for minutes watching a
  6px bar and a 13px line, under a viewfinder twice as tall as it is wide.
- Text has no screens of its own: it is the compose sheet over `choose`, then `verify` and
  `transfer` exactly as a file, then `done`. Both ends of that need work. The compose sheet's box is
  six rows on a phone with the rest of the sheet's height unused, and its note repeats what `verify`
  will show. On `done-text` the message comes first with nothing to say what it is, and the
  heading, "Nothing was saved", Save as file, the path badge and the digest are stacked between it
  and Copy. The restart reads "Receive another file" after a message, where the sender's already
  reads "Send something else".

Two things are simply broken. `receive-no-camera` and `beam-receive-no-camera` draw `--muted` on
`--scan-bg`, about 3:1, in a frame the size of a camera that is not there. And the no-camera frame
takes the room from the form that is the only way through.

**The direction: one question per screen, asked at the top and answered by one large thing.**

1. *Structure.* The heading leaves `.card-copy` and becomes a slot the frame draws (`title`, on the
   same enforced-shape argument as the Details button). It goes above the media on a stacked
   layout, and beside it at the top of the copy column on the wide and flat branches. `transfer` and
   `done` put it below their hero with `order`, because there the hero is the answer and the
   heading its caption.
2. *Type.* Headings go to 22px at weight 700, tightened, and hold that on a phone. A new `--fs-4`
   (2.75rem) for `transfer`'s number. Notes and status go from 13px to 14px through a new token, so
   the site chrome that shares `--fs--1` does not move. No web font: the CSP and the install stay
   as they are.
3. *Colour.* The accent means "the one thing to press" and "how far along", and nothing else. The
   rail becomes accent-filled up to the current step on `--line`. Green and red are for outcomes
   only, which is what makes them mean something when they arrive: the outcome becomes a solid disc
   with a glyph on it, needing a new `--on-status` token. Every new pair gets measured in both
   palettes and the number goes in `tokens.js`.
4. *Buttons.* Three weights, named: `primary` (filled, one per screen), a tonal secondary (replacing
   the outlined `.btn`), and `ghost` for exits, which gains enough presence to look pressable.
   `.danger` stays outlined.
5. *Less copy.* `send` loses the camera sentence's second half and folds its bar and status into one
   line. `verify` says "If they differ, stop." and the path sentence goes behind nothing, since it
   is already gone on a phone. `receive`'s status becomes a caption inside the camera frame, where
   it is said once rather than beside a heading saying the same. This is what pays for the larger
   type, and it is the route to closing send's and verify's overflow at 800x360, so the
   `copyScroll` budget should fall from 28, not grow.
6. *Fewer exits.* Once there is an offer, `verify` drops Cancel: Decline already is the way out, and
   it tells the sender. The sender keeps one primary on its own row and "They don't match" beside
   Cancel on the next. The primary still names the file, truncated.
7. *Sheets.* On a coarse pointer: a drag handle, slide up and slide down, a backdrop that fades, and
   drag or backdrop tap to dismiss, in `element.js` since a view cannot hold a gesture. Dismissing is
   what Escape already does, so no sheet gains a way past a safety gesture. The compose sheet ignores
   a backdrop tap while its box has text, so a stray tap cannot lose a message. On a mouse they stay
   centred and fade. `@starting-style` and `allow-discrete` carry the exit, with a plain cut wherever
   an engine lacks them.
8. *Motion.* Each transition says something: the heading and hero rise on a new screen, the SAS
   tiles arrive in sequence, the outcome disc scales in once, a sheet comes from the edge it returns
   to. Nothing loops but a wait. Under reduced motion all of it cuts, and state still reads from
   colour and text.
9. *`choose`.* The dropzone fills its column on a mouse too. Send is primary, Receive is tonal, and
   Send text and No network? drop to a quiet second row.
10. *Beam.* Both ends get the title slot, so the instruction comes first and the code or camera
    under it. On `beam` the code takes the slot's full width with its caption directly under it, and
    the gap goes away. The filename and the Not encrypted tag go on one line, and the keep-showing
    callout follows. Speed becomes a segmented control of `FPS_CHOICES` (5, 10, 15, 20) with "Shown
    2× · 30 s a pass" beside it. These are still real radio inputs in `controls`, so the flat branch
    places them as before. Stop becomes the tonal secondary: it ends something running, and nothing
    here is the primary. On `beam-receive` the viewfinder is capped square-ish, which is the tall
    viewfinder follow-up, and the progress gets `transfer`'s treatment: the percentage at `--fs-4`,
    a thicker bar, and the time left as its caption. Review file stays the one primary. Both beam
    sheets get the bottom-sheet behaviour in point 7. `BEAM_WARNING` stays the danger callout at the
    top, Start beaming or Accept is the primary, and Cancel or Decline is secondary. The enlarged
    overlay is unchanged.
11. *Text.* The compose sheet's box grows to the height the sheet has, staying above the keyboard
    where `dvh` allows. Its note shortens to "You will both check four symbols before it is sent."
    The backdrop-tap guard in point 7 is the one exception to dismissal. On `done-text` the title
    slot puts "Message received" above the message, with a small solid check beside it, so the disc
    is not spent on a screen whose subject is the text. The message takes the slack. Copy stays the
    one primary. Save as file stays out of the bar, where a third button wrapped it at 800x360. It
    becomes a small tonal button on the box's caption row, beside "Nothing was saved to this
    device", which is the sentence it answers. The path badge and digest drop to one quiet row. The receiver's restart becomes "Receive something else" to
    match the sender's. `#done-text` and `btn-copy-text` are unchanged. A sent message takes the
    ordinary `done` treatment.

**Kept as they are:** every id in CLAUDE.md's contract, `#sas` verbatim, the QR and beam surfaces, the
scan tokens, the 2x2 SAS grid, `BEAM_WARNING`'s words and where it is said, the keep-showing callout,
Accept's no-await rule, and the vnode shape across pointer and orientation.

**`check-layout.mjs` has to change once.** It measures one frame after a state lands, and a sheet
sliding up is off-screen then, so it waits for finite animations first, as
`make-store-screenshots.mjs` already does.

**Phase 2's follow-ups taken here:** the disclosure's website-only wording, the `fastlane/`
screenshots, and how the tall viewfinder looks.

## Phase 6: as built

Built 2026-11-08, after offline pairing phases B and C. Two of the prompt's five items were
already done when the session started, and one of those turned out not to work.

**The dial fallback was said and never seen.** `openRoom` and Rust's `open_room` both said
"Couldn't reach the other device directly, trying the internet…" and then, straight after,
"Waiting for the other device (nostr, torrent)…". Each status line replaces the last on screen,
so the reason was gone within the same tick on both sessions; the Rust CLI prints every line,
which is why it looked done. It is one line now, in both:
"Couldn't reach the other device directly, waiting for it over the internet (nostr, torrent)…".
`test/offline.test.mjs` fails if any waiting line follows it.

**The No network? sheet puts Wi-Fi pairing first.** Beam had been the sheet's only answer.
Now a line before it says two devices on the same Wi-Fi can pair without internet. In the app
it names the Settings switch, and only the sender needs that, since a receiving app dials any
address it reads. On the site it says the qrdrop app can. Beam's paragraph now opens "With no
shared network at all". `canPairOffline` is read from `getPlatform().lan` when a sheet opens,
not at construction, because the app registers its LanPlatform a few milliseconds after the
component is defined. `test/view.test.mjs` pins both variants.

**The site explains a locator code's wait** (`LOCATOR_UNREACHABLE`, via `openRoom`'s new
`waitingStatus`). It does not promise a failure: the sender races the relays beside its
listener, so a sender with internet still pairs.

**The opt-in on Windows and macOS was already built**: phase C's Settings row, which states
the firewall prompt when `lan.listen === 'prompt'`. Nothing changed there.

**QR density, measured with the real encoder at level M** (the pairing QR's):

| Code | No locator | One address | Four addresses |
|---|---|---|---|
| stable link | v5 (78 chars) | v6 | v6 |
| /edge/ link | v5 | v6 | v7 (110 chars) |
| bare `qrdrop:` | v4 | v4 | v5 |

The plan's estimate holds. Whether v6 and v7 scan reliably from a phone held at a laptop
screen has **not** been measured: no phone was attached. That, and the three new fixtures
(`choose-offline-sheet`, `receive-dial-failed`, `receive-locator-site`) seen on a real screen,
go to the next device session.

## Phase 5: as built

Built 2026-11-03. CLAUDE.md now has the rules: nothing in the app is selectable unless a rule
says so and the context menu follows the CSS, the Windows browser keys are off in release
builds, the Back callback is on only while there is history, and five new rows in the `gen/`
table. This section records what they do not say.

**Measured on a Realme RMX3868, Android 16, gesture navigation, WebView 156.** In both themes a
cold start shows `--bg` from the first frame, with no white between the splash and the page,
and the status-bar icons are the right colour. Switching night mode with the app open updates
the page and the icons in the same process. The strip under the gesture bar is `--bg`, which
closes phase 2's follow-up. With the keyboard up, the compose sheet sits above it with Send in
view. A long press on a button or a heading selects nothing, and a drag past the end of About
draws no stretch. Back from Settings lands on Home; in a session the first press shows the
toast and two presses a second apart cancel with the app still open.

**Predictive back could not be seen on that phone.** ColorOS draws its own arrow bubble on
every back gesture and no back-to-home preview, so whether the system preview now appears is
unmeasured. What was measured: the page has `qrdropBack`, and at Home after a page it is at
index 0, so the callback should be off there. A Pixel or an emulator on API 34 or later is the
way to see it. Check the session guard on any device that tries: one press too few caught is
the failure that matters.

**A stale toast was a finding, not part of the plan.** `_reset` cleared the toast's timer and
not the toast, so "Press back again to cancel." stayed after the cancel it announced, over
Settings and About as well. It predates this phase. Fixed and seen gone on the phone.

**The window is 900x640, minimum 360x640.** The two-column layout fits every fixture there
(check-layout has it as `app-window`), and gives the SAS tiles and the beam code more room
than the phone-shaped 480x720 did. 640 is tall enough for the short single column at any
width, and short enough for a 1366x768 laptop under its taskbar.

**Overscroll is under a finger only, because of a measurement.** The first version set
`overscroll-behavior: none` everywhere, and Chromium gives a scroller that sets it greyscale
text: the copy column lost its ClearType on Windows. That was also the only change the store
screenshots showed, with an animation frame on send, so they were not regenerated.

**Mica was tried and dropped.** See CLAUDE.md. The pictures are a grey Mica bar over an opaque
`--bg` page.

**Keyboard.** Tab order on Home is the bar, then the screen, then the action bar; on Settings,
the switch, Clear history when it has something to clear, and About. Escape leaves a page, and
over a pasted sheet it closes only the sheet. Tab passes through one dead stop on `<body>`
before it wraps, as it would in a browser. Fixing that means finding tabbable elements across
the shadow root and the inert subtree, and it was left.

**Not run.** macOS, which has no machine here: the CSS it gets is the WebKit path, which reads
`-webkit-user-select` and `-webkit-user-drag` and is why the context-menu check reads both
names.

**Linux** ran under WSLg (Ubuntu 24.04, WebKitGTK) as a debug build, which needed Rust 1.98
beside the distro's 1.89. It opens at 900x640 with GTK's own decorations, Home lays out as it
does on Windows, and a right-click on a button or on the heading opens no menu. A transfer from
it was not run.

**Follow-ups.**

- A transfer from the Linux app, on a Linux machine rather than WSLg.
- The Tab wrap above.
- Predictive back on a device that draws the system preview.

## Phase 4: as built

Built 2026-11-03. CLAUDE.md now has the invariant (no code, key, digest or message text
in History, with two fences) and the two endings `transferend` covers. This section
records what it does not say.

**`transferend` had to learn a second ending.** Phase 2 dispatched it on reaching done,
and a receiver's Decline, Cancel, a second Back and a stopped beam all go back to choose
without passing through it. `_reset` now records the session it ended when the prior
screen was one of `SESSION_SCREENS` (verify onward) and the record has a subject. A
cancel on the unscanned QR is not a transfer. An error sheet the person cancels out of
is recorded as `failed`, since that is what ended it. Two outcomes exist only for
History: `cancelled`, and `beamed` for a beam the sender stopped, which is all a beam
sender can know. Phase 2's note that a failure had cleared `file` was right, and the
record now reads the state just before done for the name.

**A message keeps its size.** It is how long the message was, not what it said, and
"Message · 64 B" is how a person tells two messages apart. Its name is dropped,
because text.js gives every message the same one, and showing it would make the record
look like a file.

**The store is one file, `{ enabled, entries }`, and the switch lives with the list.**
Separate files would let one survive without the other, and a missing switch reads as
on. Writes go to a temporary file and are renamed over the old one, so a crash cannot
leave half a list. A list that cannot be parsed is reported on the page, and Clear
replaces it with recording off (CLAUDE.md says why). The cap is 200 entries, not an
age: a list that empties itself on a schedule is one more thing for a person to keep in
mind.

**Clear and switching off ask on the row, not in a sheet.** The question replaces the
Clear history row, focus moves to the harmless answer (Keep, or Cancel), and never to
Clear, for the reason Accept is never focused. Turning the switch off records nothing
further at once and then asks about what is kept. Someone turning it off may want the
past gone, or may only want no more of it.

**Android backup was a finding, not part of the plan.** `allowBackup` defaulted to true,
so `history.json` would have gone into the person's Google backup and, on Android 12+,
onto their next phone, and Settings' "on this device only" would have been false. The
app now opts out of both (`allowBackup="false"` and `res/xml/data_extraction_rules.xml`,
two new rows in CLAUDE.md's `gen/` table). Everything is excluded, not History alone,
because which directory `app_data_dir` resolves to is Tauri's choice. Nothing else the
app keeps is worth restoring: a folder grant is not carried across by a restore. The
packaged manifest was checked with `aapt2`. Whether a real backup then leaves the file
out has not been checked on a device (`adb shell bmgr backupnow` is the way to check).

**`QRDROP_HISTORY_DIR` exists for `app-native`.** The debug binary shares its data
directory with an installed copy, and an e2e run's transfers do not belong in a
person's History. The suite points it at a temporary directory and reads the file back.

**What is verified.** `app-native` ran all five legs against the Node CLI and then read
`history.json`: five entries, newest first, the right kinds and outcomes, no name or
location on either message, and no code, digest or message text anywhere in the file.
It also opened the History page in the real app. `check-layout` passed on `app/dist` in
both engines with the new fixtures, including a 146-character filename, and the
pictures were looked at. A filename wraps anywhere and is shown whole. The location
shows only the folder when it ends in the name already shown, and the whole path when
the file was saved under another name (Android's `report (1).pdf`).

**Not verified:** any of it on a phone. The Android History page, the switch under a
finger, and whether `app_data_dir` survives an app update there.

**Google Play's data safety form does not change.** Play counts data as collected only
when it is transmitted off the device. History is stored and read on the device and is
never sent anywhere, and with backup off, the platform no longer sends it either. The
form's "no data collected, no data shared" stays true. The one caveat is that the form
asks about the app as a whole and our answer depends on the backup opt-out: if a later
change turns backup back on, the question is worth revisiting. The privacy policy at
PRIVACY.md, which the store listings link to, now has a History section.

**Follow-ups.**

- **Open the file from History.** Left out on purpose. A desktop path would need
  `plugin-opener`'s `openPath` and a capability scoped to the save folder. On Android
  the location is a MediaStore entry or a document in a granted SAF tree, and opening
  it needs a `content://` URI and an `ACTION_VIEW` intent with a read grant, which is
  new Kotlin in `StoragePlugin.kt` and a new IPC route. History would also have to
  record that URI, not the display path it holds now. Phase 5 is the natural home.
- A received file that was later moved or deleted is still listed with its old
  location. That is true of when it was received. Checking the disk on every render is
  the alternative, and on Android it means a ContentResolver query per row.

## Phase 3: as built

Built 2026-11-03 in five commits: tokens and weights, the title slot, the screens, beam, then
sheets and motion. CLAUDE.md now has the rules (the title slot, one primary per screen, no
copyScroll budget, and how sheets close). This section records what they do not say.

**The scroll budget fell to copy, not to CSS.** Every landscape overflow left the same way.
The screen's question moved into the heading the frame draws, the explanation moved behind
Details, and a bar that wrapped lost a button that repeated another one (the receiver's
Cancel beside Decline, and Save as file moved next to the sentence it answers). Rearranging
the grid bought a few pixels each time and nothing more.

**Beam's media slot hugs its code on a stacked layout, and that cost three tries.** In portrait
the code is bounded by the slot's width, so a slot that took the card's slack only centred a
square in a taller box: 80px of nothing between the caption and the filename. Hugging alone
fixed that, but made the slot rigid, so the copy scrolled 8px at 390x844. Adding
`min-block-size: 0` brought that to 3px, because the copy, with a shrink factor of 1 like the
slot, took half the loss. The slot needs the default media slot's 100 as well. The
keep-showing line was cut to "Keep this on screen until it is done." so it fits on one line.

**The speed picker is four radios, not a `<select>`.** A sender changes rate when the other
camera struggles, sometimes twice, and a select hides the choices behind the platform's
picker. Its label is hidden on a landscape phone, and the unit is in the readout.

**A closing sheet is still on screen.** Once the exit animation existed, patching the dialog
to nothing at close slid out an empty box. `_render` now patches the dialog only while a
sheet is wanted.

**What is not verified.** Every picture is from Playwright, in Chromium and Firefox. The
drag-to-dismiss, the sheet's rise and the compose box above a real keyboard have not been seen
on a phone. Safari and WebView2 have not run the `@starting-style` entrance. Without it the
sheet still appears, just with no motion.

## Phase 2: as built

CLAUDE.md has the rules, under "The app has its own page". What is recorded here is what they
do not say.

**The copy is lifted at build time, because the site template could not move.** The obvious
home for shared words is a JS module both pages import, and that rewrites `site/index.html`,
which had to stay byte-identical and whose copy reads with no script running. So
`infoCopy` reads the site's markup and `app/index.html` carries it in a `<template>`.

**Back took three shapes.** The first draft pushed one entry per page and read the page out of
`history.state`. A deep link arriving on About left two stale entries behind the sentinel, and
when the session ended the top one said "about", so the done screen was replaced by a page
nobody had asked for. The second had one entry, with Back from About re-pushing it from
`popstate`. Every desktop and Playwright run passed, and on the emulator a second press went
to the launcher. This note and `e9acf63` blamed a window before the push landed, and that was
wrong: see "A second Back" below. The third is one entry per page with the page held in state,
which fixes both. See the header of `shell.js`.

**A second Back closed the app at any speed, not just a quick one.** The guard re-pushes from
`popstate` with no user activation, and after a native `goBack()` a log in `MainActivity` read
index 2 of 3 and `canGoBack=false`, 1.9 s after the push. That looks like Chromium's history
manipulation intervention, though only the symptom was measured. Three readings were wrong
before that log. Slow presses seemed to work only because Playwright's `evaluate` carries a user
gesture, so reading the page between presses hid the bug; a spare entry alone changed nothing;
and `goBackOrForward(-1)` changed nothing. The app now reads the back/forward list and runs
`history.back()` in the page (`MainActivity.onWebViewCreate`), and `canGoBack` stayed true
throughout. Six double presses at gaps from 0 to 900 ms cancelled the session with the app
alive, where the same script closed it six times out of six. The spare entry is kept for the
real window before the re-push lands, 30 to 100 ms here. The site has no such callback, and how
a browser's own Back button treats a second press there has not been measured.

**`transferend` exists with nobody listening.** It is here because the plan puts the seam in
this phase and it is cheap to pin what the record leaves out. Phase 4 is where it is first
read, and the record's fields can change then: a failed transfer has cleared `file` by the
time it reaches done, so its record has no name.

**`plugin-opener` is a new app dependency, which the plan did not list.** The site's links
are `target="_blank"`, which a webview has nowhere to send. The npm package must stay on the
crate's minor version or `tauri build` refuses, and that refusal is easy to miss:
`app-native` will happily run the previous binary.

**Follow-ups for later phases.**

- The disclosure says "this page serves a bundle" and "the server hosting it", which is the
  website's situation. In the app the code is in the install. The copy is shared by decision,
  so changing it is a change to the site's page; phase 3 touches both and is the place.
- The store screenshots in `fastlane/` still show the website chrome. They are not regenerated
  here, because phase 3 restyles the same screens and they would change again.
- A viewfinder in a full-bleed window is taller than it is wide (`.scanner-frame` has no
  square assertion). It works; phase 3 owns how it looks.
- Settings has one setting. History's off switch and Clear history join it in phase 4.
- The strip under the navigation bar is the window's white rather than `--bg`, now that
  `clearNavigationBar` pads the content view. Phase 5's. It hides nothing.

**Measured on an emulator, not a phone.** No phone was attached, so everything Android here ran
on one API 29 emulator with WebView 158 and three-button navigation. Settings showed
`Download/qrdrop` and Change folder, the Source link opened Chrome and came back to About, the
bar was hidden in a session, and landscape fit. What that cannot show is whether a newer
device's WebView reports the navigation bar, which is why `clearNavigationBar` consumes it, or
how a gesture-navigation phone looks.

## Phase 1: as built

**Text on the native session.** The rule stays in one place. `offer` now carries `mime`, the page
applies `isText`, and Accept sends either `accept` or the new word `acceptText`. Rust has no copy of
the rule and no copy of the 64 KiB limit. Its `TextSink` bounds the bytes at the size the offer was
accepted at, as `createTextSink` does.

Text cannot reach the page before its digest, by construction rather than by care.
`handle_complete` compares the digest before it raises `Event::Complete`, which is what closes a
sink. `TextSink::close` is the only thing that fills the slot `drive` reads, and `received` is
emitted after that. Nothing opens a file for text, so nothing can be left behind.

`decode_text` matches `new TextDecoder('utf-8')`: U+FFFD for invalid bytes, and a leading byte order
mark dropped, which `String::from_utf8_lossy` alone would keep.

**Send text.** A new command, `native_send_text`, takes the text, and `TextSource` reads it from
memory. A temporary file to get a path was the alternative, and it would put a pasted password on
disk. Both commands go through `start_send` and `run_send`, so the fresh secret and the wait for
Confirm are shared rather than repeated. The page passes the name and type, so they are spelled only
in `text.js`. `_sendText` goes native whenever a session is registered, which includes Android on the
`qrdrop:native-session` override, even though a picked file keeps the JS session there.

**A file sent natively is never shown as text.** A native `FileSource` has no type, so it goes out
as `application/octet-stream`, and the receiver saves it. Only a typed message takes the text road
from a native sender. Both ends agree, so this is a gap and not a bug.

**QUIC on the badge.** `quic` is a separate state beside `lan`, and `lan` wins, because the session
prefers the LAN. It takes the `direct` colour and keeps the metered warning. `QUIC_PATH` claims only
that no relay is involved, since a QUIC link can cross the internet and nothing at this layer knows
which addresses it settled on. The app is still built without the `quic` feature, so **the event has
never fired in a shipped build**: the view test covers the badge, the `native.rs` test covers the
event's name, and no run has shown the two joined.

**The e2e's text leg needs its own peer.** Neither CLI offers `text/plain`, so
`e2e/send-text-peer.mjs` is the JS core sending what the compose sheet sends.

**Follow-ups for later phases.** None of these block phase 2.

- `app/CHANGELOG.md`'s 1.3.0 entry still says "Not yet on Linux", because it describes what shipped
  in 1.3.0. The Unreleased entry supersedes it.
- Send text and Show text on Linux have been checked on Windows with the native session forced on,
  not on a Linux machine. Phase 5 runs Linux if one is available.
