# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

The user-facing docs are unusually complete — `docs/protocol.md` (key derivations, the
transport seam, sources and sinks), `docs/threat-model.md`, `docs/beam.md`, `docs/app.md`
and `docs/hosting.md` carry the reasoning, and it is not repeated here. Read the first
two before changing anything in `src/core/` or `src/transport/`. `README.md` is the
front page only — kept short on purpose, so depth goes in `docs/`, and a new install
channel is one row in its Install table. This file covers what the docs do not: the
invariants a change can break silently, and where they live.

## Commands

```bash
npm test                                   # unit suite, offline, ~2s
npm run typecheck                          # two tsc invocations; see below
npm run build                              # esbuild -> site/dist/ (the stable tree)
node scripts/build-site.mjs --channel edge --out site/dist-edge   # the other deployed tree

npm start                                  # build + serve site/dist/ flat on :4173 (deploy preview)
npm run web                                # build, then `qrdrop web`: serves the bundle, opens a browser
npm run cli -- send report.pdf             # drive the CLI without installing it
mise run web                               # same as npm run web, under mise (mise run web -- --no-open to pass args)
mise run cli -- receive --out ~/Downloads
mise watch build                           # rebuild site/dist/ on every change under src/ or scripts/ (mise run app:dev does not)
mise run lint:workflows                    # actionlint, with shellcheck on every run: step; after touching a workflow

node --test test/frame.test.mjs                          # one file
node --test --test-name-pattern="round-trips" test/frame.test.mjs   # one test

node scripts/bench-beam.mjs                # beam loss/overhead tables, ~3 min; the ONLY source for docs/beam.md's numbers
unshare -rn bash crates/qrdrop-session/examples/netem.sh   # Linux/WSL, no root: two Rust sessions over netem; nat.sh puts each behind a NAT.
                                           # Build first: cargo build --release -p qrdrop-session --examples --features quic. Source of CAPABILITIES' QUIC tables

node scripts/make-vectors.mjs              # rewrite test/vectors/ from src/core/, and crates/tryst/vectors/ from Trystero; --check exits 1 if stale
node scripts/record-trystero.mjs           # re-record two real peers over Trystero; --live goes through the public relays
mise run rust:test                         # the crates under crates/; the app, a member but not a default one, is `cargo test` in app/src-tauri
```

`test/vectors/` is the contract between the JS core and the Rust session
(`docs/notes/rust-session.md`), and `test/vectors.test.mjs` fails the moment the JS
moves away from it. Trystero's vectors and recordings are the same contract for `tryst`
and live in `crates/tryst/vectors/`, because a crate is packaged from its own directory
and its tests `include_str!` them. A change to `src/core/` that trips it is a change to the wire:
re-run `make-vectors.mjs` and read the diff before committing it. The other side of the
contract reads the same files: `crates/qrdrop-protocol/src/vectors.rs` `include_str!`s
them, so regenerated vectors that the Rust has not caught up with fail
`mise run rust:test`. That failure is the point. Do not regenerate vectors to make
either side pass.

Five image generators, all hand-run and none of them in `npm run build` — that
runs in CI and in `prepublishOnly`, where downloading a browser is not
acceptable. Their output is committed; run the relevant one when the palette,
the card copy, or a diagram source changes:

```bash
node scripts/make-og.mjs                                 # site/og.png + Play's featureGraphic.png (mise run img:og)
node scripts/make-icon.mjs                               # the app mark + site/favicon.png    (mise run img:icon)
node scripts/make-diagrams.mjs                           # docs/diagrams/*.png from the .mmd sources (mise run img:diagrams)
npm run build && node scripts/make-screenshots.mjs       # docs/screenshots/*.png              (mise run img:screenshots, which builds first)
node scripts/make-store-screenshots.mjs                  # fastlane/.../*Screenshots/*.png  (mise run img:store, which builds app/dist first)
```

`make-icon.mjs` writes `app/src-tauri/icons/source.png` and stops there; the
fan-out to every platform size is `npx tauri icon app/src-tauri/icons/source.png`,
deliberately a second command because it writes into `app/src-tauri/gen/`, which
is committed source. **Read that diff.** It resets the adaptive-icon background
colour in `gen/android/.../values/ic_launcher_background.xml` to white every
time, and that file is a hand-edit — one of several in `gen/`, tabulated under
"**The Tauri app**" below. The mark occupies the middle 47% of the canvas and that is
arithmetic, not taste: the same image becomes Android's adaptive-icon
foreground, a launcher masks it to the central 66.7%, and the largest square
inside that circle is 47.1%. At 64% the corner eyes are outside the mask on any
phone with round icons, which is invisible in a file browser.

`make-screenshots.mjs` produces the README's pictures and **only** those: three
screens, at one 760px-wide viewport. This file used to claim it drove `_setState`
"across all of them", and that claim is how `beam-receive` went unphotographed at
any size until a tester found its Accept button 99px below the fold on a phone.

Seeing every screen is `check-layout.mjs`'s job, and it is a check rather than an
image generator — it walks all of them at four viewport sizes and exits non-zero
on a page that scrolls or a button outside the viewport, writing a picture of
each failure to `docs/screenshots/layout/` (gitignored):

```bash
npx playwright install firefox        # one-time; only chromium ships by default
npm run build && node scripts/check-layout.mjs           # or: mise run check:layout (builds first)
node scripts/check-layout.mjs site/dist-edge   # the edge tree, built as above; or: mise run check:layout site/dist-edge
```

It crosses every viewport with a **pointer axis** (`hasTouch`), because without
one it had a blind spot exactly the shape of the bug it exists to catch: it
measured the phone viewport with a mouse, so the `@media (pointer: coarse)` rules
were never once laid out by it. That both engines report `pointer: coarse` from
`hasTouch` alone was measured, not assumed — `isMobile` is Chromium-only and
imposes a mobile meta viewport, which would have the two engines measuring
different pages.

**The app tree is the third one to walk, and it is a different page.**
`mise run app:build-site && node scripts/check-layout.mjs app/dist`. Served as
`make-store-screenshots.mjs` serves it, with every `invoke` failing and `main.js`
carrying on, so the platform-specific rows come from the fixtures. On that tree it
also walks `APP_FIXTURES` (Settings, About, History, driven through
`window.qrdropShell.setState` as the screens are through `_setState`), asserts the
top bar is hidden on every running screen and shown on the rest, and runs
`checkAppNavigation`: real clicks and `history.back()` against the real sentinel,
once per engine, including a session arriving over a page. A page may scroll down by
design, so on these it is sideways overflow, one `<h1>` and a 44px floor on a coarse
pointer that are fatal.

`--shots` writes a picture of **every** combination rather than only the
failures, into the same gitignored directory. Use it after anything that changes
the touch layout: the assertions here can only see a layout that is *illegal*,
never one that is legal and wrong, and that distinction has already cost this
project once (the sr-only build-stamp label). Delete the pictures afterwards;
there are 8 × 4 × 2 × 2 of them.

It runs **both** engines, and the second one earns its place: everything this script used
to assert was an overflow or a position, and engines rarely disagree about those. They
disagree about *sizing*, which is why it also asserts that `.qr` / `.beam-stage` is
actually square. That assertion found a real one immediately — 352x306 at 1280x620, in
both engines, because the wide-layout branch pinned `inline-size: 100%` while
`.card-media` (`flex: 1 100 auto`) went on squeezing the block axis. `preserveAspectRatio`
pins the code into a corner of a box that is not square, so the difference pays out as a
white band beside the QR.

**Landscape is its own layout, and `BREAKPOINT_FLAT` is where it lives.**
`(min-width: 48rem) and (max-height: 30rem)`, in `tokens.js` beside the other two
and interpolated into `site/styles.css` the same way. Reaching the wide branch was
only the first half; the arrangement it reached was still stacked on the one axis
this shape is short of. Measured at 800x360 before this: 139px of the 360 went on
page chrome (a header of 61, a footer of 30, and 48 of padding and row gaps), 32
on card padding and 64 on a full-width action bar holding two 82px buttons — so
the content laid out inside **111px**, with the media box capped at 128 inside it.

Three changes, all in that branch:

- **The page chrome folds onto one row.** `main` becomes a two-row grid with the
  header at 1/1 and the footer at 1/2, so the wordmark, "How it works" and the
  security disclosure sit on one baseline. Nothing is hidden — same elements, same
  tab order — they have only stopped each claiming a row. Card: **221 → 292px**.
- **The card is a grid and the action bar leaves the bottom.** `.card-body` is
  `display: contents` so the two columns are siblings in one grid and the media can
  span the action row; the bar moves into the second column under the copy it
  belongs to. Media box: **128 → 258px square**. The media track is a bare `18rem`
  and not `minmax(0, 18rem)` — with a zero floor it gave way to the `auto` track
  beside it and the beam QR came out 186x258, which is the 352x306 failure again.
- **The controls slot.** `screen()` in `view.js` has a fourth slot beside `media`,
  `body` and `actions`; only beam-send fills it, with its speed picker and the
  readout that picker changes. It is a child of `.card` because CSS can only move
  an item within the grid it is in, and it is rendered on every screen and hidden
  when empty because `vdom.js`'s `canReuse` matches by position and the screens
  that use it are the ones with an adopted canvas being repainted beside it.
  Beside the buttons rather than above them, and that was measured: side by side
  the bottom row is `max(controls, buttons)`, stacked it is their sum.

**The square assertion could not have caught the original bug, and the reason
generalises.** A collapsed box is 0x0, and 0x0 passes `width === height`. What
catches it is the **clipped-above** assertion: any child sitting above the copy
column's own scroll origin is fatal on every viewport, because `scrollTop` is
already 0 there and nothing can scroll back up to it. That is what
`justify-content: center` does to a column it cannot fit — it pushes the overflow
out *both* ends — and on 800x360 it had taken the `<h2>` and beam's encryption
callout off the top while every existing assertion saw an ordinary overflow. The
rule is `safe center` now. Zero-box children are exempt, for the same reason the
offscreen check exempts a closed dialog: an element that is not laid out reports
0x0 at the origin, which is above every scroll container on the page.

**There is no `copyScroll` budget left anywhere, and a new one is a regression to fix,
not a number to raise.** `VIEWPORTS` still takes the field. It was 28px at 800x360,
which was send's, and before that beam-send's 79. It went to zero in the phase-3
screen redesign (`docs/notes/app-ui-revamp.md`) by cutting copy, not by moving it:
each screen's question went into a heading the frame draws (the `title` slot), the
explanations went into the Details sheet, and two bars that wrapped onto a second row
lost a button that said the same thing a second way. It used to be a budget rather
than the `allowBodyScroll` flag before it, because an on/off exemption lets the one
screen that legitimately overflows hide every screen that does not. Under beam-send's
79, send (27), verify (17) and toast (14) had been scrolling unnoticed. If a budget
ever has to come back, take the larger engine's number, or it passes one engine and
fails the other on an unchanged tree.

**A button the page has hidden is not checked for position**, which is
`checkVisibility()` in the button filter: the done screen's digest Copy sits inside a
closed `<details>`, and a box that is not rendered reports a position outside every
viewport.

**What the first screenshot of that branch caught, which no assertion did:** the
part below the fold was `.callout.warn`, the keep-it-on-screen instruction
`view.js` calls the most important thing on the screen — legal, reachable, and the
exact shape of the Accept-below-the-fold bug this script was written after. The
`order: 1` rule that answered it is gone with the overflow it worked around.
Look at the pictures; the assertions cannot see this class of thing.

**"Take a photo" is `display: none` here.** Three buttons wrapped the choose bar
onto two rows and took 59px from the copy beside it. It is a second way to start a
send next to "Send a file", framing a photo is done with the phone upright, and it
returns the moment the phone is turned back. A rule rather than a branch in
`choose()`, so the vnode shape stays identical across orientations — and
`display: none` rather than `visibility`, so it leaves the tab order with the pixels.

Run it after anything that touches `src/web/view.js`, `src/web/styles.js`, or the
site's page chrome, **and run it against both deployed trees** — they differ in the
build stamp, and the page chrome is where this layout has no vertical slack — **and
against `app/dist`**, where the same screens lay out with no chrome and a different
scarce axis. `:host([shell="app"])` is where its differences live, and the same vnode
tree on both is the rule: going full-bleed made a phone's media slot taller than it was
wide, which came out as a 328x416 beam stage until the block size got a cap of its own.

The stamp sits beside the wordmark (`.masthead`), and that is a layout decision as
much as an editorial one: the h1's line box is already taller than `--fs--1` text, so
a stamp on it costs 3px, where the same two links in the footer's `.meta` row wrapped
it onto a second line at 390px and a fixed-height grid pays for that out of the card —
`beam.phone` scrolled internally by 21px in both engines. `.masthead` is
`flex-wrap: nowrap` for exactly that reason. Do not let it wrap.

Two findings from the three attempts it took are worth more than the CSS. The first:
the stamp shipped once with the cross-link's label clipped to sr-only, on the theory
that a shorter row bought back the wrapped line. It does not — `.meta` measured 68px
with the label or without — and the clip cost the link its only visible cue, since the
icon beside it was `aria-hidden` like every other icon in that row. On a phone it read
as a bare shield glyph parked beside the byline, and **this script cannot see that**: a
link with no accessible name overflows nothing. Layout being legal is not layout being
right; look at the screenshots.

The second: the fix for that made both of them full pills, which was the wrong register
before it was in the wrong place. The links in `.meta` are navigation; a build stamp is
a readout, and it now has no icon and no pill — just muted text and a hairline divider.
Weight and placement are design decisions this script has no opinion about either.
The fixtures both scripts drive are shared, in
`scripts/screen-states.mjs`, so a new screen gets added once and both see it. If
a screenshot comes out wrong, that is the finding.

`localhost` counts as a secure context, so WebCrypto and the camera work against
`npm start` without a certificate. The same is true of `127.0.0.1`, which is what
the `qrdrop web` subcommand (`src/cli.js` → `src/node/serve.js`) binds and prints
— it serves the prebuilt `site/dist/`, which now ships in the npm tarball
(`package.json` `files`). `npm run build` regenerates that directory; a stale one
in a working copy is exactly what `npm run web` (build + `qrdrop web`) or a bare
`node src/cli.js web` will serve. `prepublishOnly` rebuilds it so a hand-run
`npm publish` matches what CI ships. esbuild stays a devDependency — the bundle
is built before packing, never at `npx` time.

The e2e suites need a network and public Nostr relays, so they are out of `npm test`
and out of CI:

```bash
npm run test:e2e          # two real browsers over real relays
npm run test:e2e:interop  # two Node processes driving the CLI, pinned to WebRTC
npm run test:e2e:interop:lan  # the same, over the local-network fast path
npm run test:e2e:tryst    # the Rust tryst peer against a Node Trystero peer; `-- --live` for the public relays
mise run test:e2e:interop:matrix  # the Node CLI and the Rust CLI in all four pairings: WebRTC, LAN, then with QUIC on
mise run test:e2e:browser-cli     # Chromium against the Rust CLI both ways, served by its own `qrdrop web`
mise run test:e2e:app-native      # the desktop app on its native session against the Node CLI, over CDP (Windows)
```

The matrix and browser-cli need the Rust binary, which their mise tasks build
(`rust:cli`, with `site/dist` inside it for `qrdrop web`); app-native needs the debug
app, which its task builds (`npx tauri build --debug --no-bundle` in `app/`, which
embeds `app/dist` at compile time, so a stale binary runs a stale page). The npm
scripts of the same names expect them built already. `QRDROP_SEND_CLI` / `QRDROP_RECV_CLI` (`js`, `rust` or a path) pick
each side of a single interop run.

`mise.toml` mirrors every npm script as a task; either runner works.

## Deploying

The site is **two builds of this repo served from one Pages artifact**: the latest
`v*` tag at `/`, the tip of `main` at `/edge/`. `.github/workflows/pages.yml` builds
both — edge from the checkout it starts on, then `git checkout --detach <tag>` plus a
fresh `npm ci` for stable — and uploads them together. Each page therefore runs
exactly the code of the ref it names; there is no tree mixing one ref's `scripts/`
with another's `src/`.

**The order of those two builds is load-bearing.** Only the checkout on `main` has a
`build-site.mjs` that understands `--channel` and `--out`, so edge must be built and
set aside before the job moves off `main`. Swapping them fails with a flag error, but
a subtler version of the same mistake — building stable first and reusing its `_site/`
— would quietly serve one build twice.

They ship in one workflow because **a Pages deploy replaces the whole site**. Split
across two workflows, whichever ran last would delete the other half, and the symptom
is an intermittent 404 rather than anything that looks like a YAML mistake. For the
same reason `pages.yml` now triggers on `tags: ['v*']` as well as pushes to `main`:
without it, cutting a release would never update `/`.

`readBuildMeta` in `scripts/build-site.mjs` asks **git before `GITHUB_SHA`**, which is
the reverse of the obvious order and is the point: the stable tree is built after
`git checkout <tag>`, where `GITHUB_SHA` still names the commit that triggered the run
— the tip of `main`. Trusting it there stamps the stable page with a sha it was not
built from.

One consequence that will age out on its own: a release tagged before this existed has
no `__VERSION__` in its template, so `/` serves that release's code with no version
pill until the next tag carries the change. `/edge/` is stamped from the first deploy.

CNAME is written by the **stable build only**. Pages reads exactly one, at the artifact
root; a second one inside `edge/` is inert but reads like a binding to whoever finds it.

**`_site/fdroid/` is copied into the artifact, never built there.** It is the F-Droid
repository — a signed index and the APKs it describes — checked out from the `fdroid-repo`
branch and `cp -R`'d in. `pages.yml` does not run `fdroid update` and must not learn how:
regenerating an index needs the repository signing key, and that key has no business in a
workflow whose job is publishing HTML.

It goes **straight into `_site/`** and not into `site/dist` or `_site/edge`, because both of
those are `--out` directories for `build-site.mjs`, whose `main()` does an `rm -rf` before
writing a byte. `_site/` itself is only ever merged into, so a directory placed there
survives both builds. And it must be in **every** artifact, for the same reason the two
site builds ship together: a Pages deploy replaces the whole site, so an artifact without
it silently unpublishes the repository.

The branch carries its own `.gitattributes` marking everything `-text`, and that is not
tidiness. `entry.json` pins `index-v2.json` by sha256 **and size**, so a single LF rewritten
to CRLF on checkout invalidates the signature and every client declines the repository with
nothing in any log to read. `pages.yml` re-checks the served hash against what `entry.json`
signed, because the `.gitattributes` is a setting someone could change and the assertion is
a check.

## Releasing

A `v*` tag runs both `.github/workflows/publish.yml` (below) and `pages.yml` (above),
independently and in parallel.

`publish.yml` is seven jobs in a chain:
`binaries` (`cli-binaries.yml`, called: the Rust CLI for every platform in
`scripts/npm-platforms.mjs`'s `PLATFORMS`), then `package` (suite, typecheck, build,
tag-matches-`package.json`, the wiring, the suite again, then every tarball and the site
zip packed), then `publish` (those tarballs, one npm package per platform and then
`qrdrop` itself, all over OIDC), then `release` (a GitHub Release whose body is the CHANGELOG section for
that version, carrying the npm tarball, `qrdrop-site-<version>.zip`, the CLI archive for
each platform, `SHA256SUMS`, and a build provenance attestation), then `tap` (rewrites
`Formula/qrdrop.rb` in `stan-ely/homebrew-tap` from a template in that file), then
`scoop` (the same for `bucket/qrdrop.json` in `stan-ely/scoop-bucket`).

**The `qrdrop` command is the Rust CLI wherever a binary fits, and the Node CLI
everywhere else.** `bin/qrdrop.js` is the package's `bin`: it resolves
`qrdrop-<process.platform>-<process.arch>`, an optional dependency npm installs only where
`os` and `cpu` match, and runs the binary in it; with no such package — a platform not in
the list, an install with `--omit=optional`, a checkout — it imports `src/cli.js`, which
speaks the same wire with the same flags, exit codes and stdout. The fallback is silent
on purpose, because neither is a degraded mode of the other; `QRDROP_CLI=js` and
`QRDROP_CLI=native` pin one. The launcher ignores SIGINT, since the terminal already
delivered it to the child, and forwards SIGTERM and SIGHUP, which a supervisor sends to
it alone. Three things there are load-bearing:

- **The platform dependencies are written into `package.json` at publish time and never
  committed** (`npm-platforms.mjs --wire`). A dependency on a version not yet on the
  registry would break `npm ci` in this repository every time the version moved. For the
  same reason no test may assert their absence: the `package` job runs the suite again
  after the wiring, as `prepublishOnly` does for a hand-run `npm publish`.
- **Nothing that installs dependencies holds a write token or an id-token.** Every
  release workflow is `contents: read` at the top, and a job that needs more grants it
  to itself. `publish` gets `id-token` and runs only a pinned npm over tarballs that
  `package` made; `release` gets `contents: write` and the attestation grant and runs no
  `npm ci`; in `pages.yml` only `deploy` can deploy. Moving an `npm ci` or a build into
  one of those jobs, to save an artifact round trip, hands every dependency's install
  script a credential that publishes with valid provenance.
- **The platform packages are published before `qrdrop`**, so no moment exists in which
  the new version installs without its binaries; one already on the registry is skipped,
  so a re-run after a failed main publish gets past them.
- **Each platform package needs its own Trusted Publishing entry** against `publish.yml`,
  and npm configures one only on a package that already exists. The first publish of a new
  name is by hand: `node scripts/npm-platforms.mjs --placeholders <dir>` writes empty
  `0.0.0` packages for it.

**`cli-binaries.yml` also runs on its own, on main**, for any change to the crates, the
lock or the platform list. `publish.yml` runs only on a tag, so without it a target that
stopped building would be found after the npm version was spent. Linux is **musl and
static**, built on a runner of its own architecture because ring needs `musl-gcc` for the
target; a glibc build would carry the runner's glibc floor and fail on an older system with
a loader error. Windows links the C runtime statically (`+crt-static`) so the exe needs no
Visual C++ redistributable. x86_64 macOS is cross-compiled on the Apple-silicon runner and
smoke-tested there under Rosetta.

**Never rename `publish.yml`.** npm Trusted Publishing is configured on npmjs.com against a
repository *and a workflow filename*. The file has long since grown past what its name says
— renaming it to `release.yml` typechecks, tests clean, and then fails the next publish
asking for a token this repo deliberately does not have. For the same reason the release
and tap steps are jobs in that one file rather than a second workflow on the same tag: two
runs would both `npm ci`, both run the suite, and race the version check.

Two secrets, one per tap: `HOMEBREW_TAP_TOKEN` and `SCOOP_BUCKET_TOKEN`, each a
fine-grained PAT with `contents: write` scoped to its own repository and nothing else.
`GITHUB_TOKEN` cannot stand in for either — it is scoped to this repository, and a
cross-repository write is what it is not allowed to do. The tap already serves another
project under a secret of the same name; secrets are per-repository, so that one is invisible
here. Widening one PAT to cover both taps was the alternative and is worse than it looks: a
secret called `HOMEBREW_TAP_TOKEN` that also writes a Scoop bucket cannot be reasoned about
from the workflow that uses it, and one leak then moves two package indexes.

**The formula and the Scoop manifest point at the Release's binaries, not at npm.**
Neither needs Node any more. The formula has an `on_macos`/`on_linux` × `on_arm`/`on_intel`
`url` and `sha256` for each archive, and the `tap` job hashes each one **downloaded from the
Release**, not the copy the `release` job had on disk, because the URL in a formula is what
an install fetches. The Scoop manifest has a `64bit` zip and `bin: qrdrop.exe`. They both
used to install the npm tarball with `node` as a dependency. Scoop needed a `post_install`
that wrote a `.cmd` wrapper, because its shim generator cannot run a `.js` file. All of that
went with the switch.

The Scoop manifest is still built by piping JS into `node` through a **quoted** heredoc
(`<<'JS'`), not `node -e`. Its autoupdate URL is written in scoop's own `$version`
placeholder, which is a bash variable too, and an unquoted heredoc empties it silently. An
earlier draft used `node -e '…'` and lost a Windows path's backslashes to shell quoting.
The result was entirely valid JSON containing a broken command, a failure no JSON check can
see.

The manifest's `checkver` reads **the registry**, since that is where this package's version
lives and this repository's newest GitHub release is as often an `app-v*` one. Its
`autoupdate` takes the hash from the Release's `SHA256SUMS`, which is why that file is
written with bare names (`sha256sum -- *`, not `./*`): scoop finds the line by basename, and a
leading `./` defeats the match while staying invisible to `sha256sum -c`.

Release notes are extracted, not generated: `scripts/release-notes.mjs <version>` prints the
matching `## <version>` section of `CHANGELOG.md` and exits non-zero if there is none. The
`publish` job runs it before publishing, so a tag with no changelog entry fails while the
release can still be re-run — after publishing, the only fix is a hand-edited Release body.
Run it locally before tagging to see exactly what the Release will say.

No winget yet, but the reason is gone. It was that winget has no npm step and honours
`PackageDependencies` only in part, so a package meant vendoring a ~58 MB Node runtime. The
Release now carries an 11 MB self-contained `qrdrop.exe` in a zip, which is exactly the
portable package winget takes. It is one more job in `publish.yml` when someone wants it,
plus a first manifest submitted to `microsoft/winget-pkgs` by hand.

## Invariants

Each of these has already been broken once, and most were caught late or by accident.

**`src/core/` and `src/transport/` must not touch DOM or `fs`.** They are typechecked
twice — once under `tsconfig.json` with `types: []` and no Node lib, once under
`tsconfig.node.json` with Node's globals. A stray `Buffer.from` in core passes the second
and fails the first. That double-check is the only thing making "isomorphic" a build
property rather than a comment. Always run both (`npm run typecheck`), never one.

**Authenticate, then trust.** The ordering, type and `fileSeq` checks in `src/core/frame.js`
run **after** `crypto.subtle.decrypt`, never before. The header is the AAD and the nonce is
derived from it, so the tag already proves everything those comparisons could; running them
first bought a few microseconds of skipped decryption and cost a denial of service. Anyone
who could get one packet into the rendezvous room — no code, no pairing, never holding a key
— could end a live transfer with fourteen bytes of well-formed cleartext, and the receiver
would abort its sink and throw the partial file away. It was reported from the field as
`Out-of-order frame: expected 0, got 13877` on a sub-1 MB transfer that only ever had ~64
chunks in it. A frame that fails its tag is now dropped and counted (`receiver.dropped`),
never fatal; a frame that passes and is *still* out of order is our own peer contradicting
itself and stays fatal. Do not add a "give up after N drops" threshold — that hands the
same DoS back.

**Inbound frames are filtered by the paired `peerId`, exactly as outbound ones are targeted.**
`src/transport/channel.js` has always sent to one peer, and its comment names the reason: a
third party holding the code can be in the room. `src/transport/room.js` accepted from
anyone, which made that targeting a courtesy rather than a boundary. Both halves or neither.
`test/room.test.mjs` joins a third member to the topic and asserts it never reaches the
frame handler.

The paired peer's frames, though, are **held until `onFrame()` is registered, not
dropped**. The two devices do not wait for each other: the CLI registers its handler
only after its own SAS prompt, while the peer starts sending when *its* person
confirms, and the first thing it sends is a path verdict at control index 0. Dropping
that made the next control frame fatal (`Out-of-order frame: expected 0, got 1`,
between two CLIs). The hold is bounded (`EARLY_FRAME_LIMIT`) and processes nothing
before the caller registers, so a stranger still gets nothing held and the SAS still
comes before any offer.

**The two safety gestures cannot be softened.** The sender confirms the SAS before a
manifest goes out (the manifest alone leaks filename and size); the receiver's Accept
click is also the user activation that permits `showSaveFilePicker` to open. Never
auto-advance past either, never auto-focus either button, and keep Accept's handler from
losing its user activation behind an `await`. `--yes` skips the accept prompt and must
never skip the SAS.

**And the SAS gets one roll per secret.** Four symbols out of 64 is 24 bits, which is
strength only if an attacker gets a single attempt at it — bits × shots, where the shots
are a property of how the screens are wired rather than of any crypto. A user who can
re-scan the same QR after a mismatch lets the attacker keep rolling, and by the third try
that user has been taught to read a re-pair as ordinary flakiness. The only route back to
a pairing is `choose` → `_startSend`, which calls `generateSecret()` for fresh bytes; the
secret is a local in that method and never reaches `this` or `state`. So the verify screen
must never grow a control that re-enters a pairing — a "Try again" button is the tempting
one, because a genuine pairing failure and an attack look identical from that screen.
`_rejectVerification` is the sanctioned exit and it is terminal: it ends the session and
lands on `done` with outcome `mismatch`, whose restart label says *fresh code* rather than
"Send another file". `test/view.test.mjs` walks the rendered verify screen, fires every
`onclick` at a recording dispatch, and fails on any pairing intent by name.

**The camera track is released on every path out of `scanQRStream`, including an
abort that lands while the camera is still opening.** `src/web/qr.js` checks
`signal.aborted` before `getUserMedia` *and* again after it, `video.play()` and
`createDetector()`, and `stop()` is defined the moment the stream exists with
everything after it inside the `try`. The second check is the one that looks
redundant and is not: an abort arriving during those awaits finds no listener yet,
and a signal that has already fired never fires again, so the scan promise never
settles and its `finally` never runs. That left the webcam on for the life of the
page. The way in is ordinary rather than exotic -- the hand-entered code field is
on the scanner screen, and `_submitManualCode` aborts exactly this signal, so
pairing by pasted code aborts mid-open every time. It was caught by a light on a
laptop while every test passed, because nothing headless can see a camera that was
never released; `test/qr.test.mjs` asserts both that the track ends and that the
call settles.

**The ECDH keypair is generated per `joinVia` call and never cached.** `src/transport/room.js`
and `src/transport/rendezvous.js` are the only places `createEphemeralKeypair()` is
called, and its result must stay a local in both.
`openRoom` races two strategies, so one pairing generates two keypairs and discards one —
hoisting the call to module scope to save that looks like an obvious win and silently
costs forward secrecy, which is the only reason there is an ECDH at all. `test/room.test.mjs`
pairs twice over one secret against an in-memory fake strategy and asserts the sessions
cannot open each other; nothing else in the suite notices. The offline rendezvous keeps
the same rule per connection: `answerRendezvous` generates the listener's keypair only
after the dial message verifies, so a stranger never costs a key, and `dialRendezvous`
generates one for the single connection it keys.

**In a relay room, a key goes only to the member whose commitment, or key, arrived first.**
`joinVia` in `src/transport/room.js` and `Attempt::run` in `qrdrop-session`'s `pair.rs`
send `ecdh-commit` on every join and `ecdh` to the latched member alone. Sending the key on
join, as both did before, is the tempting simplification and it is the whole bug: anyone
holding the code then sees a key before fixing its own, and can grind candidates offline
until both screens show the same four emoji, which spends no roll at all. A key that does
not open the commitment abandons the attempt, never the session, since no SAS has been
shown. A bare key with no commitment before it is a peer from before this and is accepted
as its own commitment; refusing it is a later release's change, made with the pick's
second step, and not a cleanup. `test/room.test.mjs` and
`a_member_who_has_not_committed_never_receives_the_key` in `tests/session.rs` stand a
member in the room that never commits and assert it never sees our key.

**A guest pairs on the network the host picked, and waits for the pick only from a host
that committed.** Each side used to keep its own first network to finish, so two finishing
within milliseconds left the sides on different ones: two SASes that disagree, with nobody
attacking (`docs/notes/pairing-race.md`). The host sends `pick` on the room it kept, before
any SAS, and a guest's attempt resolves only when it arrives — in `joinVia`, not `openRoom`,
so `Promise.any` takes the attempt the host is in, and in `Attempt::run` in `pair.rs`. The
commitment is the capability flag: a host that sent one sends picks, and a bare key is an
older host that never will, which keeps first-winner with no timeout. Do not add a timeout
fallback for a committed host that sends no pick; that host is not following the protocol,
and the pairing deadline already ends it. A pick that does not match is dropped, never
fatal. `test/room.test.mjs` forces opposite finishing orders on two fake networks, and
`tests/session.rs` races both networks in every test, as the shipped binaries do.

**`decodeSecret` accepts the code only from a URL fragment, never the query string.** A
fragment is the one part of a URL never sent to the server, which is the entire reason a
link may carry a decryption key. Accepting `?code=` would silently start leaking secrets
to the host and every proxy in between. The bare `qrdrop:` form must also keep working
forever — CLI↔browser interop depends on it.

**Every deep-link entry into the Tauri app funnels through `decodeSecret`, and the app
only ever writes a code into `location.hash`.** `app/src/deep-link.js`'s
`secretFromDeepLink` is the one place a `qrdrop:` scheme URL or a
`https://share.stan-ely.com/#qrdrop:…` app link becomes a secret; it delegates the
fragment-only check above rather than parsing the URL itself, then re-encodes to the bare
form so `app/src/main.js` can put it after a `#` and nowhere else. Unwrapping a deep link
into a code any other way — reading `url.searchParams`, handing the raw URL to the
element — reintroduces the `?code=` leak on a platform where the OS, not the user, chose
to open the app. `test/deeplink.test.mjs` covers it. The `hashchange` listener in
`element.js` (`_consumeHashCode`) is what makes a code set on the running window take
effect; it is guarded to the choose screen so it cannot interrupt a live transfer.

**CLI colour helpers must be the identity function when stdout is not a TTY**, or when
`NO_COLOR` is set. `e2e/interop.e2e.mjs` parses stdout with it redirected. stdout and
stderr have independent `isTTY`; `src/cli/style.js` decides per stream.

**The beam player's canvas is never described in vnodes.** `src/web/beam.js`
creates one `<canvas>` and repaints it in place ~10 times a second; the view
`adopt`s it, exactly like the pairing QR's `<svg>` and the scanner's `<video>`.
Describing it in vnodes, or letting `patch()` rebuild it, means a full render of
every screen ten times a second and a canvas that loses its context. For the
same reason `onTick` only calls `_setState` when the *loop counter* changes, not
on every frame — a per-frame `_setState` renders the whole UI at 10 Hz and looks
fine right up until the QR starts stuttering on a slow phone.

**Beam's Accept fires when the manifest decodes, not when the file completes.**
Seconds in, not minutes. The click is the user activation that permits
`showSaveFilePicker`, and a beam transfer runs for minutes afterwards — asking
at the end spends an activation that expired long ago, and the picker silently
refuses to open. Nothing may be `await`ed ahead of `createSink` in that handler.
Beam has no SAS and must not grow a decorative one: there is no peer to
authenticate, and a fake gesture teaches that the real one on the network path
is theatre.

**Beam's "not encrypted" warning is confirmed before each end's decision, and the
live screens carry only a tag.** `BEAM_WARNING` is said in full on the sender's
`beam-confirm` sheet — picking a file opens it, and only its Start beaming
(`beam:start`) starts the player — and on the receiver's `beam-offer` sheet before
Accept writes anything. The beam screens show a "Not encrypted" tag beside the
filename. The paragraph used to sit on both screens for the whole transfer, where it
arrived after the decision it informs and was what kept the QR small. Do not move it
back onto a screen; put it in front of the next decision, if there is one.
`test/view.test.mjs` pins both sheets. The picked `File` waits in `_pendingBeam`,
never in `state`, and the dialog's `close` listener drops it. That listener returns
early while the dialog is open again: `close` is dispatched as a task, and a sheet
replaced by another in one task used to be shut by its predecessor's late event.

**The sender's code enlarges to fill the display, and the overlay is CSS, not the
Fullscreen API.** `#beam-stage` is a `<button>` (`beam:enlarge`, `aria-pressed`);
`.beam-stage[aria-pressed="true"]` is a fixed square of `100dvmin` less the largest
safe-area inset, and `.beam-hint` beside it becomes the full-viewport backdrop that
catches a missed tap. `requestFullscreen()` on the host is asked for on top, best
effort — iPhone Safari has no element fullscreen and wry's Android WebView ignores it,
so the overlay must stand alone. Back and Escape shrink it before they do anything
else. The stage stays square because `check-layout.mjs` asserts it; and its
`.card-media` gets `animation: none` while enlarged, because the entrance animation's
transform makes that box the containing block for anything fixed inside it.

**`MAX_FRAME_BYTES` is not derived from `CHUNK_SIZE`, and must not be "tidied" into
being.** The transport's action wire chunks a payload at `16 * 1024 - 36`, so
`CHUNK_SIZE` is sized to make a sealed frame land on exactly 16348 and travel as one
message (measured: 4,122 sends for 4,113 chunks, 1.002 per frame). It used to be a
flat 16 KiB, which overshot by 66 bytes -- and the transport does not reject an
overshoot, it splits it, so every frame travelled as a full message plus a 102-byte
runt (measured: 393 sends for 192 frames). Note the 36 is that chunking constant and
**not** the per-message header, which measured ~66 bytes on the wire (16,413.7 bytes
sent per call against a 16,348-byte frame): the emitted message is ~16414, i.e. over
16 KiB, which SCTP accepts because the negotiated `maxMessageSize` is far larger.
Do not re-derive the constant from "one SCTP message is 16 KiB" -- that reasoning
reaches the right number by luck. But
`MAX_FRAME_BYTES` is the INBOUND tolerance and still spells out `16 * 1024`, because
a peer on the old constant still seals 16414-byte frames. Shrinking what we send is
a local decision; shrinking what we accept is a wire break.

**The F-Droid repository signing key never changes.** A client pins its certificate when
the repository is added and refuses an index signed by any other, so a "rotation" is every
existing user silently stopping receiving updates until they remove and re-add the repo.
There is no migration path and there will not be one. Related, and load-bearing in the
opposite direction: the key must never reach `pages.yml` (whose job is publishing HTML) and
never reach a public branch — the `fdroid` job's staging step refuses outright if a
`*.p12`, `*.jks` or `*.keystore` is about to be pushed.

**`_site/fdroid` is copied, never built.** Anything under a `build-site.mjs --out` directory
is `rm -rf`'d by the next build, so it goes straight into `_site/` — and its bytes are
signed, so nothing anywhere may normalise their line endings.

**The APK filenames are derived from `SHA256SUMS`, never spelled in the `fdroid` job.** That
file is generated by `sha256sum *` over the very directory that was uploaded, so it cannot
disagree with the Release by construction; a literal filename would be the one string a
naming change could break with nothing in the diff to read. The extraction tolerates a
leading `./` because `app-v0.1.0` shipped that shape and the bare-names change landed in
`f4bf3d2` after it — and it requires **exactly one** match per ABI, because picking the
first of two would be a coin toss resolved in favour of whatever `sha256sum` happened to
sort first. The names themselves are made in the `android` job, from Tauri's Gradle
flavours (`arm64`) to Android's ABI names (`arm64-v8a`), and that is the one place they are
spelled.

**Every Android APK of one version has its own `versionCode`, and the ranks are ordered.**
`build.gradle.kts` sets each flavour's to the base times ten plus a rank: universal 0,
arm 1, arm64 2, x86 3, x86_64 4. F-Droid requires a distinct code per APK, and its client
installs the highest one a device can run — an arm64 phone can usually run the armv7 APK
too, so arm64 must outrank it, and universal is lowest so that an install from the Release
page moves onto its own ABI's APK at the next update. Tauri's flavours carry no codes of
their own, so without that block all four APKs share one. The `android` job asserts every
code with `aapt2`, because the block is a hand-edit in `gen/` and losing it fails nowhere
else.

**Control frames in one direction leave in index order, and there is one
`nextControlIndex` function per direction.** A control frame's index is its nonce, so it
has to be fixed before the seal, and a frame arriving out of index order is fatal by
design (above: our own peer contradicting itself). Every call site used to take its
index, await the seal, then send — so two control messages started together went out
in whichever order WebCrypto finished. It reached a phone as `Out-of-order frame:
expected 0, got 1`, because the CLI fires its path verdict and its manifest back to
back. `receiver.js` had serialised pause/resume alone, believing everything else was
ordered by the inbound frame queue; the path verdict and the Accept click never were.
`sendControl` in `src/core/control.js` now makes take-index, seal and send one queued
step, keyed on the `nextControlIndex` function. So pass the **same function** to
`createReceiver`, `sendFile` and `sendPathVerdict` on one side, never a second closure
over the same counter — that gets a queue of its own and races again. Do not add a
control send that calls `sealControl` and `channel.send` directly.
`test/control-order.test.mjs` slows the first seal and asserts both shapes stay in order.

**The local-network fast path moves the sender's frames at Accept and at no other
moment, and only after the SAS.** `src/transport/lan.js` carries the reasoning; these
are the parts a tidy-up breaks with every test still green. The switch
(`room.sendOverLan()`, called from `sendFile`'s `onAccept`) must stay between the
peer's accept and chunk 0. That is the one point where every frame already sent over
WebRTC is one the receiver has provably handled. Switch any earlier and a LAN frame
can overtake a WebRTC one, which the receiver treats as a fatal out-of-order frame.
The receiver never switches: its replies stay on WebRTC. The sender's `lan-hello`
goes out after its SAS confirm, and the receiver only ever speaks in reply. An
announce before the SAS hands a listening port to an unverified key. The receiver's
reply is queued synchronously inside its demux, which is what puts it ahead of its
Accept and lets `ready()` recognise an older peer without a timeout. Only a side that
can listen `'quiet'`ly listens (the Android app, Linux), because listening on
Windows or an unsigned macOS app raises a firewall prompt; neither quiet means
WebRTC. The app listens through `src-tauri/src/lan.rs`, a relay its page reaches over
`127.0.0.1`, and never through IPC: Android's invoke is base64 in JSON, and nothing
carries bytes from Rust back to a page. `ws:` is in the app channel's CSP only
(`buildCSP`'s `lan` flag). The website has no `LanPlatform`, and it must not gain
one. `test/lan.test.mjs` counts the frames that cross the socket, so a change that
quietly falls back to WebRTC fails there rather than passing as "still delivers the
file". `npm run test:e2e:interop:lan` is the live check. **The listener proves
itself with the offer's `answer`, and a link counts as carrying only after a frame
over it passes its tag.** Each was found in a security review. A dialler used to take
a one-byte ACK from whoever answered, so anyone on the path could become the link,
and since LAN wins, a pinned QUIC link lost to them. A receiver used to count a link
as carrying from its first message, so one junk frame and a close failed a transfer
that was arriving whole by another way. The answer must stay independent of the
token, because the dialler sends the token to whoever took the connection. A
malformed answer refuses the offer rather than reading as absent, since absent
means accepting ACK. The four ends are `transport/lan.js`, `node/lan-server.js`,
`app/src-tauri/src/lan.rs` and `qrdrop-session`'s `lan.rs`, and a change to one
changes them all.

**The QUIC path between two Rust peers keeps every one of those rules, and its
addresses never go in the signalling.** `crates/qrdrop-session/src/quic.rs`: `quic-hello`
at `lan-hello`'s moments, then one `quic-offer` each (candidates, certificate SHA-256), all
on the sealed control stream after the SAS. Putting the candidates in the Trystero signal
instead is the tempting shortcut, since it would save a round trip. That signal is sealed
only with the code's password, so anyone holding the code reads it and can race the real
peer to a public address. Each end's TLS accepts only the certificate the other named, and
still checks the handshake signature, because a certificate is public. Only the sender
switches, at Accept, and **LAN wins over QUIC when both are up**. That used to be the
other way round, on the reasoning that QUIC crosses a LAN as well as anything does. A
phone on Wi-Fi measured LAN's kernel TCP ahead of QUIC in both directions, in every one
of five rounds each way: sending, 19.8 MB/s against 12.7; receiving, 32.8 against 20.0.
No congestion controller closed the gap (`docs/notes/rust-session.md`, the fourth device
session). So a QUIC link that is already up still waits for a LAN link settling beside
it, and `with_both_direct_paths_up_the_file_takes_the_lan` pins the order. A JS peer ignores the hello,
so a Rust sender's wait at Accept costs it nothing. `--no-lan` turns QUIC off as well,
keeping the file on WebRTC as its help says, and the interop suite pins `QRDROP_QUIC=0`
except in its `--quic` leg. The app is built without the `quic` feature until the phone
has been measured.

The offline locator in the QR does not break this rule, and the reason is worth keeping
straight. The rule protects a public address in a signal anyone with the code can read.
A locator is a *private* address in the same picture as the code, so anyone who can read
it already holds the code, and racing to it gets them nothing pairing would not. The
rendezvous below means a racer without the code gets nothing at all.

**The offline rendezvous proves the code before anything latches, and a side that has
shown a SAS never falls back.** `docs/notes/offline-pairing.md` is the design;
`src/core/rendezvous.js` and `qrdrop-protocol`'s `rendezvous.rs` are the four
messages, pinned by `test/vectors/rendezvous.json`. A listening port is open to the whole
Wi-Fi before anyone pairs, which a relay room never is, so a listener that latched on the
first key to arrive would let anyone on the network force a SAS mismatch and spend the
one roll. Five things are load-bearing, and each was a decision rather than an accident:

- **The dialler races the addresses only as far as the nonce, and keys one connection.**
  Keying every address that answered gives each its own keypair, and a listener reachable
  at two addresses can finish on one while the dialler keeps the other: a false mismatch,
  `docs/notes/pairing-race.md` again. Its reveal goes out after the dial timeout is
  cleared, so the timeout cannot cut it half-sent while the listener latches on the whole.
- **The dialler commits to its key before the listener sends its own, and reveals it last.**
  Message 2 is `commitment(D)`, not `D`, and the listener checks the revealed key against it.
  The first version sent `D` in message 2, so someone holding the code could play the listener
  to the real dialler, see `D`, and try listener keys offline until the SAS matched the one it
  had already fixed with the real listener. Do not "simplify" message 2 back to carrying the
  key. A version 1 locator is ignored rather than dialled, because dialling one puts this side in
  that seat.
- **Paired means "sent the reveal" to the dialler and "checked the reveal" to the listener.** Before that
  either side may go to the relays, since nothing has been shown. After it a failure is
  terminal. A host whose rooms have all failed keeps waiting on its listener, because no
  relay answering is exactly the network it is for (`with_every_relay_unreachable_the_listener_still_pairs`
  in `qrdrop-session`'s tests, and the JS `openRoom` test "with every room failed").
- **A direct room does no upgrade.** `createSocketRoom` and Rust's `Via::Local` carry the
  whole session on the socket, and `room.direct` is what stops a sender sending a
  `lan-hello` that would open a second socket to the same peer.
- **The app's relay never sees the secret.** `offline_listen` in `src-tauri/src/lan.rs`
  hands every connection to the page, which runs `acceptRendezvous`. Deciding in Rust would
  mean handing Rust the secret, which the fast-path relay was designed never to hold.

**A listener open before pairing cuts its oldest handshake, never the newcomer, and destroys
what it closes.** Every one of them (`node/lan-server.js`, `acceptRendezvous`, Rust's
`admit.rs` used by `lan.rs`, `rendezvous.rs` and the app's relay) holds at most 32 handshakes
and eight from one address. Refusing the newcomer at 32 let anyone on the Wi-Fi keep the real
dialler out with silent connections reopened as they timed out. In Node a failed handshake
used to `end()` its socket, which half-closes it: a stranger who never sent FIN went on
streaming into a held queue, 64 MiB and a descriptor each, uncounted by the cap. A failed
`accept()` is skipped, not fatal, since one client's reset fails it. The page-socket side
of the app's relay has no per-source share, because the page is 127.0.0.1 too.

Nothing emits a locator by default yet. `send --offline` and the app's "Pair without
internet" switch (`app/src/offline.js`, localStorage, off) are opt-in, because a receiver
older than npm 0.7.0 or app 1.4.0 calls such a code "Not a qrdrop code", and listening on
Windows or macOS raises the firewall prompt. Turning it on by default waits a release cycle
past those, and on Windows and macOS it should stay a choice.

**A control stream's `fail()` is sticky, and the first error wins.** It used to reject the
waiter parked in `next()` if there was one and forget the error otherwise — and in the
middle of a file there is none, because the send loop is producing chunks rather than
awaiting a reply. Measured on a phone that cancelled at 25% of 64 MiB: the CLI sender took
the leave, streamed the other 48 MiB into an empty room through 3,012 `no peer with id`
warnings, printed "Sent 64 MB of 64 MB", and was still parked on a `done` two minutes
later. A `fail()` that only reaches a present listener looks exactly like handling, which
is why it survived. `src/core/control.js` now records the failure, and every wait after it
sees it: `next()`, `flowGate()` (checked before the pause flag, or a paused sender sits out
`PAUSE_TIMEOUT_MS` and then blames the pause), and `throwIfFailed()`, which `sendFile`
calls between chunks. `next()` checks the **buffered messages first** and the failure
second, and that order is load-bearing: a `done` that arrived before the leave has already
finished the transfer and must not lose to it. The first error rather than the last,
because what follows a real failure is usually its echo. `test/control-stream.test.mjs`.

**Trystero's reconnection lock is held at all times, and released only while a pairing
waits.** Trystero retires a relay socket for good once its backoff reaches 60 s, and its
relay manager hands that dead client to every later room: after about two minutes of
refused connections, every pairing for the life of the process joins nothing and times out.
Android's background firewall does exactly that to the app and to a backgrounded tab, with
`navigator.onLine` still true. `src/transport/reconnect.js` holds the lock (a closing socket
then queues its redial instead of spending a backoff step) and `openRoom` releases it on a
5 s tick while it waits. Every join passes `manualReconnection: true`, because Trystero's
own watcher would release the lock on an `online` event and leave it released.
`test/reconnect.test.mjs` runs Trystero's real `makeSocket` against a refusing network, and
its first test pins the bug, so a Trystero release that fixes it fails there and the gate
can be reconsidered. Measured A/B over the real relays, with 150 s of refused connections:
the next pairing timed out without the gate and paired in 3 s with it.

**Every path that ends a paired session closes the room, and an exit awaits it.** A room's
`close()` returns Trystero's `leave()` promise, which sends the leave message and never
rejects. The CLI's SIGINT handler used to run its interrupt hooks and exit with the room
still open, so no leave message went out and the other device learned about a Ctrl-C only
when the connection timed out: measured by hand, a sender went on to "Sent 340 MB" and
reported the disconnect about 11 s later. `runSend` and `runReceive` now put `room.close`
among `interruptHooks`, and the handler waits for them, bounded at 2 s so a hook that
hangs cannot stop Ctrl-C exiting; pressed by hand again, the sender
reported the disconnect 89 ms after its last progress line. A new command that pairs a
room must add it too.

**History never stores a code, a key, a digest or the text of a message.** It is the one
place qrdrop keeps anything about a transfer at rest, on the device and in the clear
(`app/src-tauri/src/history.rs`, in the app data directory). There are two fences, one on
each side of the IPC, and both are needed. `transferRecord` in `src/web/events.js` is an
explicit list of fields, never a copy of the state with some removed, because the state
holds the code, the digest and any received text, and a field added to it later must stay
inside until someone decides otherwise. `history.rs`'s `Entry` is the same list with
`deny_unknown_fields`, and closed enums for kind, direction, route and outcome, so a record
that grew a field is refused at the IPC rather than written. A message is `kind: 'text'`
with no name and no location; `sanitise` drops both again on the Rust side. The switch is
enforced in Rust as well as in `shell.js`, so an append the page should not have made is
still refused. A store that cannot be parsed is replaced by Clear **with recording off**:
its last setting is unknown, and a person who switched it off must not find it on again.
`test/app-view.test.mjs` runs every ending through the record with the secrets in the
state, checks that the Rust struct's fields match the record's, and pins that
`element.js`'s one dispatch goes through `transferRecord`; `app-native` searches the
written file for codes, digests and both messages. On Android the app opts out of backup
and device transfer (`gen/` table below), because "on this device only" is what Settings
says.

**The app opens a received file by an id it issued, never by a path the page names.**
`sink::finish` registers every file it saved with `app/src-tauri/src/received.rs` under 128
random bits, and the page (`savedFile`, `history.js`'s `saved`) holds only that id and two
flags. `received_open` and `received_reveal` resolve it in Rust, first among this run's
files and then in History, whose `append_in` keeps a record's `file` only if the id
resolves and copies the target in from the Rust side. A command that took a path from the
page would be `given_path`'s hole again, now with a launch at the end of it. Open is
withheld for a type whose default handler runs it (`openable`, a denylist), and **refused in
Rust as well as left off the screen**, because the peer chose the name. Do not "simplify"
the check down to the view. `finish` also marks the file as downloaded
(`received::mark_as_downloaded`): a `Zone.Identifier` stream (ZoneId=3) on Windows and
`com.apple.quarantine` on macOS, so a received `.exe`, `.app` or `.command` opened from
Show in folder meets SmartScreen or Gatekeeper anyway. A sandboxed macOS app gets the
attribute for free and this one is not sandboxed, so nothing else writes it. There is no
Mac on this project: `app.yml`'s macOS leg runs that module's tests, and is the only check. The opener calls are its Rust API, which `capabilities/default.json`'s narrow
`opener:allow-open-url` scope does not govern and need not widen for. Android opens
through `StoragePlugin.kt`'s `openFile`, an `ACTION_VIEW` with a read grant, and has no
Show in folder.

**No new runtime dependencies.** Four, plus one optional. The stated position
(`src/cli.js` header) is that every dependency is one more thing between `npm install`
and a working transfer. The one exception is the CLI's platform packages
(`scripts/npm-platforms.mjs`). They are optional, they are this project's own, npm installs
one of them on any machine, and each holds nothing but the Rust CLI built from this tree. The virtual DOM in `src/web/vdom.js` is hand-rolled for this
reason rather than using preact.

## Web UI architecture

The UI is `state → view`, not imperative DOM mutation. Three files, and the split
matters:

- **`src/web/vdom.js`** — `h()` and `patch()`. No `innerHTML` path anywhere, which is
  what keeps peer-supplied filenames inert by construction. Event handlers are *assigned*
  (`el.onclick = fn`), not `addEventListener`'d, because render runs on every progress
  tick and stacked listeners would send one manifest per accumulated handler. The `adopt`
  prop is the escape hatch for real DOM nodes the view does not describe — the QR `<svg>`
  and the scanner `<video>`, whose `MediaStream` a rebuild would destroy.
- **`src/web/view.js`** — pure `render(state, dispatch) -> VNode[]`. **All user-facing
  copy lives here**, with one exception: `app/src/app-view.js` holds the app-only pages,
  under the same rules (pure, no `innerHTML`), so that none of it reaches the website or
  the tarball. No DOM APIs, no room/session objects, no promises. This is the file to
  read to understand the UI.
- **`src/web/element.js`** — only what a pure function cannot hold: rooms, receivers,
  teardown, the `_sessionEnded` flag, and the whole-component native events (drag, drop,
  paste, `location.hash`).

### Traps specific to this design

**`patch()` owns every child of the shadow root.** Anything the view did not describe is
removed as stale. The stylesheet is therefore *adopted* (`adoptedStyleSheets`), not
appended as a `<style>` child — an appended one is deleted by the first render, stripping
the component to unstyled browser defaults while every test still passes, because the
e2e suite reads text and visibility, not paint.

**Screenshot the states when changing the view.** The above class of bug is invisible to
the test suite. Driving `_setState` from Playwright across every screen is how it was
found. `node scripts/check-layout.mjs` is that, automated.

**The layout is fixed-height and the page never scrolls.** The page owns the viewport
(`site/styles.css`: `body` is `100dvh`, `main` is an auto/1fr/auto grid) and the
component fills the row it is given — `:host` is `block-size: 100%`, never `100dvh`,
or it would overflow by exactly the height of the page chrome above it. Every screen
builder returns `{ title, media, body, controls, actions }` (and `heroFirst`, `info`):
the body may scroll as a last resort, the action bar never does. There is nowhere else
for a button to go, which is the point. `title` is the screen's question, drawn by
`screen()` as the `h2.card-title` above the media on every layout, which is why a builder
never writes its own `<h2>` and why `_focusScreenHeading`'s `querySelector('h2')` still
finds it. One primary per screen: a second action is `.btn` (tonal) or `ghost`, and a
way out that another button already provides (Cancel beside Decline) is dropped
rather than shown twice. `media` is the screen's one visual thing and `controls` its one control
that is not a button (only beam-send has one) — both are slots rather than entries in
`body` because "beside" is not something CSS can say about one child among siblings,
and both are rendered as children of `.card` so a media query can place them. Adding
a slot means adding it to the type on `builders` too; the typecheck is what says so.

**Anywhere a rule sets `display`, check what it just un-hid.** An author `display` beats
the UA stylesheet's `display: none` for both `[hidden]` and a closed `<dialog>`, and this
bit three times in one sitting — `.card` laid out all eight screens at once (a 4300px
page), and `.sheet` rendered both closed dialogs in flow. `.card[hidden]` and
`.sheet[open]` say the hiding again. Related: a host-page rule always beats `:host` for
the same property, regardless of specificity, which is why `site/styles.css` no longer
sets `display` on `qr-drop`.

**Long copy goes in a sheet, not on the screen.** The component owns one `<dialog>`
(`element.js`, adopted by the view) whose contents are patched as a *separate* root —
`patch()` stops at an adopted node and never descends into it. Its heading takes
`autofocus`, because `showModal()` would otherwise focus the first control, and on the
beam sheet that is Accept: a stray Enter would accept a file. Same rule, same reason as
`_focusScreenHeading`.

**Sheets animate in and out, and close by a backdrop tap or a drag from the handle.**
`sheetCSS` (shared with the site's two dialogs) uses `@starting-style` and
`allow-discrete` transitions on `display` and `overlay`. That means **a closing sheet is
still on screen**, so `_render` patches the dialog's contents only while a sheet is
wanted. Patching it to nothing at close slid an empty box off the screen. The gestures are
`src/web/sheet-gesture.js`, which ends in `dialog.close()` and so reports through the
`close` listener Escape already used. That equivalence is the safety argument: no sheet
decides anything by closing. The one `canDismiss` refusal is a backdrop tap on the
compose sheet while its box has text. A drag is wired only under `pointer: coarse`, where
the handle is drawn. A drawn handle that ignores a drag is worse than no handle.

**These ids are a contract with `e2e/transfer.e2e.mjs`**: `#btn-send`, `#screen-send`,
`#manual-code`, `#qr`, `#btn-receive`, `#screen-receive`, `#manual-input`, `#manual-form`,
`#screen-verify`, `#sas`, `#verify-status`, `#screen-done`, `#done-digest`. `#sas` in
particular holds `session.sas` verbatim and is visually hidden and `aria-hidden`; the
visible emoji tiles are separate markup, and the *words* are what assistive tech reads,
since those are what a person says aloud to their peer.

**Design tokens have exactly one home**, `src/web/tokens.js`. `tokensCSS(':host')` feeds
the component; `scripts/build-site.mjs` injects `tokensCSS(':root')` into the site's CSS
at build time. They used to be copy-pasted into two files. Do not reintroduce the second
copy — the same reasoning already governs `buildCSP`, which derives `connect-src` from
`SIGNALING_URLS` rather than a hand-kept list.

CSS lives in `src/web/styles.js` as a JS string, not a `.css` file, because
`exports["./web"]` serves raw ESM and consumers have no build step.

## The deployed site's own moving parts

**`site/sw.js` exists for exactly one reason and caches nothing.** Web Share
Target delivers files as a multipart POST, GitHub Pages cannot answer a POST, and
a service worker's `fetch` handler is the only thing that can — there is no
version of that feature without one. It has **no precache, no fetch fallback and
no cache-first anything**: every request but the share POST goes to the network
untouched, by simply not calling `respondWith`. Do not "finish" it by adding
offline support. This site is two builds out of one artifact, and a stale cached
bundle is a person running code from a release they cannot name on a page whose
build stamp says otherwise — for an app about authenticating the other end, two
devices silently running different framings is the one failure nobody could debug
from a screenshot. A transfer needs a network by definition anyway.

**The share handler refuses a POST whose `Origin` is anything but the site's own, `null`
included.** Any page can submit a form to `share`, which would land its visitor on a send of
a file the page chose. `Sec-Fetch-Site` is not visible to the worker (measured, Chromium 153:
it is added after the worker has the request); `Origin` is. A real OS share carries the
site's own origin (measured on Android 16, Chrome 158, from the share sheet into the installed
app), and a sandboxed frame's form sends `null`, so both a foreign origin and `null` are
refused. A missing `Origin` is let through, since refusing one would make a share do nothing
on any platform that sends none.

Registration is **relative** (`register('sw.js', { scope: './' })`), so stable at
`/` and edge at `/edge/` each get their own worker for their own tree. An
absolute `/sw.js` would have the stable worker claim `/edge/` too, and whichever
build was visited last would answer the other's shares.

**`manifest.webmanifest` is generated per channel**, for the reason CNAME and
og:url are. `start_url`, `scope` and `share_target.action` are all relative so
one generator is correct for both trees, and `id` is deliberately omitted so it
defaults to `start_url` and the two channels are distinct installs by
construction. `share_target` must stay `method: POST` with
`multipart/form-data`: the GET form carries a title, a text and a URL and cannot
carry files at all.

**The three share-handoff constants live in `site/share-keys.js`.** They are the
whole contract between a service worker and a page that never call each other,
and a disagreement would fail as "the app opened and nothing happened", only on
the path that runs when someone shares a file. The marker that says a file is
waiting is a **query parameter**, which is correct here and would never be for a
pairing code — it carries no secret, and the bytes never touch the URL.

**`viewport-fit=cover` and the `env(safe-area-inset-*)` padding are one
change.** Without the meta attribute every inset resolves to 0, which is how the
safe-area handling in `site/styles.css` sat there doing nothing from the day it
was written. Any rule that sets `main`'s `padding` shorthand must carry the four
env() terms, or it silently drops them — the narrow breakpoint did exactly that.

**`THEME_COLOR` lives in `src/web/tokens.js`** and feeds `--bg`, the
`theme-color` meta and the manifest. Drift there paints the wrong colour on the
splash and in the task switcher, before any stylesheet has loaded — visible only
on a cold start, which is the hardest moment to be looking. `THEME_COLOR_DARK`
beside it is the dark `--bg`, and the pair is the Android app's window colour in
each theme, written into `gen/` by `generate-tauri-config.mjs` (table below).

## The Tauri app (`app/`)

The desktop/mobile shell. It has its own `package.json` and `src-tauri/`, and its
onboarding is recorded phase by phase in `app/CAPABILITIES.md` — read that for the
measurements behind the rules below.

**The app has its own page, and only the screens are shared.** `build-site.mjs` takes
`app/index.html` and `app/styles.css` on the app channel, with the same CSP, tokens,
breakpoints and placeholder guard as the site, and it now also requires `__CSP__`,
`__SCRIPT__` and `__STYLES__` of a template, because a template that lacks one passes a
check for leftovers. `app/src/shell.js` (state, history) and `app/src/app-view.js` (pure)
draw the top bar, Settings, About and History around `<qr-drop shell="app">`, and
`docs/notes/app-ui-revamp.md` has the plan. Four things there break quietly:

- **`<qr-drop>` is written in the template and sits outside both patched roots**
  (`#app-bar`, `#app-page`), so no render can rebuild it and end a session.
- **The pages lie over Home; Home is never `display: none`.** A `<dialog>` in a hidden
  subtree renders nothing and still blocks the document, and the component opens one
  unprompted when text is pasted. `#app-page` is opaque and `<qr-drop>` is `inert`
  underneath, which a modal dialog escapes.
- **The shell has one history entry per step from Home, Back only ever pops, and the page
  lives in state, not in `history.state`.** Nothing may be pushed in answer to Back here: a
  push with no user activation is what left `canGoBack()` false (below), and
  `checkAppNavigation` counts the pushes. While a session runs every popstate
  belongs to the component. A session can start over a page (a deep link, a share, a tile),
  and `screenchange` pulls the page down, leaving ours under the sentinel; each popstate
  after the session winds one off. Reading the page from `history.state` would put Settings
  over the done screen the moment the transfer ended.
- **`screenchange` is dispatched before the focus move and before `_syncBackGuard`**,
  because the host has to bring an inert component back before focus lands on it.

**`element.js` dispatches two events on itself and knows nothing about the shell.**
`screenchange` (`{ screen, running }`, from `RUNNING_SCREENS`) and `transferend`, once per
session that ended. That is reaching done, **and** leaving one of `SESSION_SCREENS` for
choose (`_recordReset`): a receiver's Decline, Cancel, a second Back and a stopped beam all
end there, and a History that heard only done screens left out every transfer someone turned
down. Leaving `send` or `receive` before a pairing records nothing. The shell keeps the
record as History (below). Its record is built by `transferRecord` in `src/web/events.js`,
as an explicit list of fields and away from `element.js` so a test can pin what it leaves
out. The done screen's state has cleared `file` on a failure and a mismatch, so the record
also reads the state just before it.

**About's copy is read from `site/index.html` at build time, and is not written in `app/`.**
`infoCopy` in `build-site.mjs` lifts the two headings, the steps, the disclosure and the two
docs links into `app/index.html`'s `<template>`, the shell clones them, and the view adopts
the clones. It throws if the template stops matching, so a reworded site fails the build
rather than shipping an empty About. A disclosure is the worst thing to hold twice: the
second copy is the app promising something the site has stopped claiming. Adjust the site's
markup with that in mind; the words now describe both.

**External links go through `plugin-opener`, scoped to this repository.** A webview has
nowhere to open `target="_blank"`, and Android navigates the app itself to the page.
`shell.js` catches every link under `#app-page`, including those in the adopted copy.
`capabilities/default.json` lists the two URL patterns, narrower than `opener:default`'s
every http and https URL, and `test/app-view.test.mjs` checks every About link against them.

**In the app, nothing is selectable unless a rule says so, and the context menu follows the
CSS.** `app/styles.css`'s `body` and `:host([shell="app"])` in `src/web/styles.js` (said
twice because `:host` is `all: initial`) set `user-select: none`, the arrow cursor, no tap
highlight and no overscroll; the code, the digest, a received message, the save location,
the failure detail, About's copy and the fields opt back in. `app/src/main.js` refuses the
webview's context menu, which is a browser's and offers Refresh mid-transfer, everywhere
except a field, or selectable text with a selection (a long press on touch, which is how a
selection starts). It reads `getComputedStyle().userSelect` rather than a list, so a new
piece of copyable text is one CSS selector. On Windows a **release** build also turns off
WebView2's browser keys (`windows_keys` in `src/lib.rs`: F5, Ctrl+R, Ctrl+P, Ctrl+F, F12);
a debug build keeps them, since F12 is then the only way into devtools. Mica was tried and
is not used: the pages over Home must be opaque (above), so every page drew a seam against
the Mica bar, and the palette's contrast was measured on `--bg`, not on a wallpaper tint.

**`app/` is not in the npm tarball, and `@tauri-apps/*` is not a root dependency.**
The root `package.json` `files` array lists `src`, `types`, `site/dist` and nothing
else; "no new runtime dependencies" (see `## Invariants`) is a root-package rule, so
the Tauri API and CLI live in `app/package.json` only. A dependency added to the root
to "share" it with the app breaks both at once.

**The app version is `app/src-tauri/Cargo.toml`'s `version`, and it is deliberately
not the npm package version.** `tauri.conf.json` omits its own `version` field so
Tauri reads the crate's — two copies of one number drift. A webview-permission fix
should ship an app release without republishing an unchanged library, which is why
the two version lines are independent and `cargo-release` (tag `app-v{{version}}`)
drives the app while `v*` tags drive npm.

**`app/src-tauri/tauri.conf.json` and `Cargo.lock` are committed and generated.**
`scripts/generate-tauri-config.mjs` fills the CSP in `tauri.conf.template.json` from
`buildCSP(SIGNALING_URLS)` — the exact policy the website serves — so a relay added
to `src/transport/room.js` reaches the app's `connect-src` with no second edit, same
reasoning as `buildCSP` itself. Hand-editing `tauri.conf.json`'s `connect-src` is the
drift this exists to prevent. `Cargo.lock` is committed because this is a binary,
and it is the **root** one: the app is a member of the root workspace, which is a
reproducible-build requirement and not tidiness (the root `Cargo.toml` says why). Its
output still lands in `app/src-tauri/target`, through `app/.cargo/config.toml` (in `app/`, because Gradle runs cargo from there),
and it is not a default member, so a bare `cargo test` at the root is the session crates
and every `--workspace` run says `--exclude qrdrop`.
`app/dist/` is *not* committed (it is `dist/`-gitignored); `mise run app:dev` /
`app:build` rebuild it from `--channel app`.

**`app/src-tauri/gen/` is committed source, except `gen/schemas/`.** It used to be
ignored whole, and the reasoning was sound while it held nothing but generated
schemas: `tauri android init` regenerates it in one command, so a committed copy
would be a second source of truth. Android broke that. **This table is the only
thing standing between a `tauri android init` and losing the delta**, and it is
a table rather than the prose list it started as because the list reached the
size where "there are three of them" stopped being checkable at a glance.

Paths are under `app/src-tauri/gen/android/app/src/main/`.

**Edits to files Tauri generates** — a re-init overwrites these, silently:

| Path | What, and what breaks without it |
|---|---|
| `AndroidManifest.xml` | `<uses-permission android.permission.CAMERA>`. The scanner and beam cannot open the camera. |
| `AndroidManifest.xml` | The `ACTION_SEND` / `ACTION_SEND_MULTIPLE` intent-filter. The share sheet. |
| `AndroidManifest.xml` | `<meta-data android:name="android.app.shortcuts">`. The launcher shortcuts stop appearing, and `res/xml/shortcuts.xml` is orphaned with no error anywhere. |
| `AndroidManifest.xml` | The `QrdropTileService` `<service>`. The Quick Settings tile stops being offered; the class stays in the tree doing nothing. |
| `AndroidManifest.xml` | `android:allowBackup="false"` and `android:dataExtractionRules` on `<application>`. History's filenames go into the person's Google backup and onto their next phone, and Settings' "on this device only" is false. |
| `AndroidManifest.xml` | `android:enableOnBackInvokedCallback="true"` on `<application>`. Android 13 to 15 never preview Back to the launcher (16 has it on at this targetSdk regardless). |
| `AndroidManifest.xml` | `android:windowSoftInputMode="adjustResize"` on the activity. Below Android 11 the keyboard inset never reaches `keepClearOfBars`, and the keyboard covers the compose sheet's Send. |
| `java/com/stan_ely/qrdrop/MainActivity.kt` | `stashSharedFile` and `stashLaunchAction`, the writing end of both handoffs, and `refusal`, without which any app can share a `file:` path into our private directory, or a URI only our save-folder grant opens, and have qrdrop read it. `keepClearOfBars`, without which the action bar sits behind the navigation bar (the WebView reports `env(safe-area-inset-bottom)` as 0 there) and the keyboard covers Send text. `onWebViewCreate`'s Back callback, without which a second Back closes the app mid-transfer, and `handleBackNavigation = false` with `watchHistory`, without which predictive back never previews. `onConfigurationChanged`, without which a theme switch leaves dark status-bar icons on a dark page. The WebView's transparent background, without which a dark start flashes white. |
| `res/values/themes.xml`, `res/values-night/themes.xml` | `windowBackground` and `windowSplashScreenBackground`, both `@color/qrdrop_bg`. Without them the splash, the strip under the navigation bar and the moment before the page paints are white in either theme. |
| `res/values/ic_launcher_background.xml` | The adaptive-icon background colour, which **`tauri icon` also** resets to white every time. |
| `../../build.gradle.kts` (that is, `gen/android/app/`) | Three things. The version read from `src-tauri/Cargo.toml`: without it every release is versionCode 1 and none installs over another. The release signing config: without it a release APK is unsigned. The per-ABI `versionCode` block: without it the split APKs share one code and F-Droid cannot tell them apart. |

**Files Tauri does not generate** — added rather than edited, so a re-init has
nothing to overwrite. They are listed because each is reached only through a
hand edit above, and losing that edit leaves the file inert:

| Path | What |
|---|---|
| `java/com/stan_ely/qrdrop/QrdropTileService.kt` | The Quick Settings tile. |
| `java/com/stan_ely/qrdrop/StoragePlugin.kt` | The once-only save-folder grant and the documents created in it. Reached through `register_android_plugin` in `src-tauri/src/storage.rs` (via `lib.rs`), not a manifest entry; losing that call leaves every Android receive with nowhere to save. |
| `res/xml/shortcuts.xml` | The two launcher shortcuts. |
| `res/xml/data_extraction_rules.xml` | Excludes everything from cloud backup and device transfer. Needed on Android 12+, where `allowBackup="false"` stops only the cloud backup. |
| `res/values/qrdrop_entry_points.xml` | Their labels, and the tile's. Deliberately **not** in the generated `strings.xml`. |
| `res/values/qrdrop_colors.xml`, `res/values-night/qrdrop_colors.xml` | `qrdrop_bg`, the window's ground in each theme. **Generated** by `scripts/generate-tauri-config.mjs` from `THEME_COLOR` and `THEME_COLOR_DARK`, never edited; `test/build-site.test.mjs` fails on a stale one. Reached through the themes above and `onConfigurationChanged`. |
| `res/drawable/ic_qrdrop_scan.xml`, `ic_qrdrop_send.xml` | Their icons. |

The manifest's first four entries and `MainActivity.kt` are one delta, not five: the
filter without the handler puts qrdrop in the share sheet and has it do
nothing, which is worse than not being there, and the same is true of a
shortcut that opens the app and forgets what it was for. See "**The Android
share sheet**" and "**The Android entry points**" below for the two chains.

**`tauri.conf.json` has no field that can express any of them**, so
the delta lives only in `gen/` — where an ignored tree means every re-init silently
drops the camera permission and the scanner stops working with nothing to diff. A
script re-applying the delta after each init was the alternative; it relocates the
second source of truth rather than removing it, and it cannot carry the Kotlin file
that Android's runtime permission request may yet need. Do not re-run
`tauri android init` over the committed tree to "refresh" it — that is the
regeneration this arrangement exists to survive. iOS needs no such edit:
`Info.ios.plist` is merged natively, which is why it was staged in Phase 3.

**`bundle.targets` is desktop-only and that is not an oversight.** `tauri android
build` and `tauri ios build` do not consult it; the mobile knobs are
`bundle.android.minSdkVersion` and `bundle.iOS.minimumSystemVersion`, both stated
explicitly in `tauri.conf.template.json` at Tauri's own defaults rather than
inherited silently.

**mise pins the Android command-line tools; the `android` CLI pulls the packages.**
`android-sdk = "23.0"` installs cmdline-tools (~170 MB) and exports `ANDROID_HOME`,
`ANDROID_SDK_ROOT` and the bin dirs — it does *not* fetch the NDK, platforms or
build-tools, which is why pinning it is cheap. Those come from
`android sdk install …` into the same directory, so `mise uninstall android-sdk`
takes the NDK with it. `sdkmanager` is deprecated in favour of that `android` CLI,
whose package separator is `/` and not the `;` older instructions use, and the NDK
pin is the newest *stable* one: every 30.x build is still a release candidate, and
only the version field's `-rc.N` says so — the package path does not. The build-tools
pin is the opposite of newest: it is **AGP's default** (35.0.0 for AGP 8.11), because
AGP never asks what is installed and downloads its own default when it is missing. At
37.0.0 the pin installed a version nothing used while every CI build fetched 35 behind
its back. It moves when AGP does.

**`NDK_HOME` is built from `xdg_data_home`, and that is not a stylistic choice.**
`{{env.ANDROID_HOME}}` fails outright — a tool's own exports are not in scope while
`[env]` is evaluated, and mise says "Field ANDROID_HOME is not defined". The
documented `tools["android-sdk"].path` is out of scope there too. The cost is that
the SDK version appears twice in `mise.toml`; those two lines move together.
`JAVA_HOME` comes from mise's `java` and wins over any system JDK.

**`.github/workflows/app.yml` compiles the shell and ships nothing** — a desktop
`--no-bundle` matrix, an unsigned Android debug APK, and an iOS compile. It has no
tag trigger on purpose: `v*` belongs to `publish.yml` and `pages.yml`, and releasing
the app is `app-release.yml`'s job (below). Before this workflow, nothing compiled
the Rust crate on a pull request at all.

**It does not run on a change under `src/`, and `ci.yml` builds the app channel
instead.** The crate never reads `src/`; it embeds `app/dist` whole, so no change there
can break a compile or a link, and the one way it breaks the app — its channel of the
site build — is a seconds-long step in `ci.yml`'s `check` job. Listing `src/**` cost five
runners and four and a half minutes on nearly every commit.

**Every app job sets up through `.github/actions/app-setup`**, in this workflow and in
`app-release.yml`, and it installs only the tools that job names. A bare `mise-action`
installs all of `mise.toml` — a JDK, the Android SDK and fdroidserver in a Windows compile
check — and its cache is keyed on that file's hash alone, so it stored ~450 MB per OS again
on every edit. Those copies are what pushed the repository past the 10 GB Actions cache
quota, where eviction throws out the Rust caches that actually save minutes, so the action
runs with `cache: false`. It also sets `MISE_TASK_RUN_AUTO_INSTALL=false`: `mise run` would
otherwise reinstall every missing tool before its first task and undo the narrowing. The
Rust cache saves from `main` only, because a tag can restore `main`'s cache but never
another tag's. Android's Gradle cache is `gradle/actions/setup-gradle` with
`cache-provider: basic`, the MIT-licensed provider rather than the proprietary default.

**The iOS job runs `cargo build --lib --target aarch64-apple-ios-sim`, and both of
the more ambitious things it tried first are dead ends.** `tauri ios build` archives
and exports, which wants a development team even for the `debugging` export method,
so it fails on an identity-less runner for reasons that say nothing about the code.
Driving the generated Xcode project with `xcodebuild` directly fails too, and less
obviously: the project's "Build Rust Code" phase shells out to `tauri ios
xcode-script`, which panics reading `$TMPDIR/<identifier>-server-addr` — a file the
tauri CLI writes just before *it* invokes xcodebuild. Skipping the CLI skips the step
that creates it, so the path can never exist. It surfaces as a bare `exit 65`. The
configuration is not the variable: it fails identically in `debug` and `release`, so
"debug means dev mode" is a plausible reading of that panic and a wrong one. What is
left covers the crate, its plugins and both mobile crate types; it does not cover the
Swift shell, which is generated code nothing here edits and which the `tauri ios init`
step already proves regenerates.

**`.github/workflows/app-release.yml` is the app's release, on `app-v*`, and the tag
prefix is load-bearing.** A workflow's `tags:` glob is anchored at the start, so `v*`
matches `v0.3.1` and does *not* match `app-v0.1.0` — which is the whole reason the
npm and app releases can live in one repository without racing. Put the prefix on the
back instead (`0.1.0-app`) and an app release starts an npm publish. `cargo-release`
(`app/src-tauri/release.toml`) produces the tag, `push = false` so a human looks at it
first, and stamps `app/CHANGELOG.md`'s `## Unreleased` heading — the notes are
extracted from that file by `scripts/release-notes.mjs --file app/CHANGELOG.md`,
never generated from commit subjects, exactly as `publish.yml` does for npm.

The jobs are `check` → `desktop` + `android` → `android-sign` → `release` → `tap` + `fdroid` →
`pages`.
Everything after `release` consumes the Release rather than the build outputs, and
everything after `release` is guarded off on a prerelease
(`!contains(needs.check.outputs.version, '-')`): a prerelease should still get a Release
page, and must not move what an `install` or an update check resolves to.

**The `android` job ships an APK per ABI and a universal one, from two invocations and not a
matrix.** Each ABI's native library is 8–12 MB stored uncompressed, so the universal APK is
45 MB where an arm64 phone needs about 14. 32-bit x86 is dropped from both, being emulators
only. A matrix of one job per ABI buys no wall-clock time, because the universal APK still
needs all three libraries in one Gradle project; the `--split-per-abi` invocation after it
reuses cargo's outputs. The `fdroid` job indexes the three per-ABI APKs and not the universal
one.

**The app is installable from both taps, as `qrdrop-app` and never as `qrdrop`.** A
`tap` job in `app-release.yml` writes `Casks/qrdrop-app.rb` to `stan-ely/homebrew-tap` and
`bucket/qrdrop-app.json` to `stan-ely/scoop-bucket`, beside the CLI's formula and manifest in
the same two repositories. The name is what keeps them apart: a formula and a cask sharing
one token in one tap is legal, and it makes `brew install qrdrop` warn and quietly resolve to
the formula — a trap for whoever meant the app. That job hashes the dmg and the zip
**downloaded from the Release**, not the copies the `release` job had on disk, for the reason
`publish.yml` gives about hashing the registry's tarball: the URL in a manifest is what an
install actually fetches.

The cask is `depends_on arch: :arm64`, and that is a refusal rather than a precaution.
`macos-latest` is an Apple-silicon runner and the desktop job builds exactly one dmg from it,
so without that stanza an Intel Mac installs a bundle that cannot launch and says nothing
useful about why. Adding an `x86_64-apple-darwin` build was the alternative: a second cold
Rust compile every release, for hardware Apple no longer sells. Its `caveats` must keep
saying the app is unsigned and give the `xattr` line, because `brew install --cask` applies
the quarantine attribute — a tap that installs these bytes silently routes people around the
one warning the Release notes go out of their way to make legible.

**Scoop gets a portable zip of `qrdrop.exe`, not the NSIS installer.** Scoop installs into a
directory it owns and does not run installers. Extracting the `.exe` with 7-Zip is the
shortcut and the wrong one: what comes out is `$PLUGINSDIR` and a layout belonging to the
installer generator, so a manifest built on it breaks on an nsis-plugin change with nothing
to read in the diff. The `desktop` job zips the binary it already built instead. The one
thing that loses: the NSIS package downloads the Evergreen WebView2 runtime when it is
missing and a zip cannot — that is Windows 11 and Windows 10 21H2 or later out of the box,
and the Release body says so. `shortcuts` in that manifest is what puts a GUI app in the
Start Menu; a bare `bin` shim is right for a CLI and would leave this launchable only by
path. Its `checkver` carries an explicit `app-v` regex because the default `github` strategy
reads whatever release is newest, and this repository alternates npm tags with app tags.

`SHA256SUMS` in the app release is written with bare filenames (`sha256sum *`, not `./*`)
because scoop's autoupdate reads that file to find the hash of the artifact it is about to
point at, matching on the basename. A leading `./` is invisible to `sha256sum -c` and
silently defeats that match.

**The Microsoft Store gets an MSIX, not the NSIS installer, because only an MSIX is signed
by somebody else.** The Store re-signs an MSIX with Microsoft's certificate after
certification. An EXE or MSI submission, which is the path Tauri's own docs describe, has to
arrive Authenticode-signed with a certificate chaining to a trusted CA, and this project has
none. So `scripts/make-msix.mjs` packs `app/src-tauri/AppxManifest.template.xml` beside the
release `qrdrop.exe` with the Windows SDK's `makeappx`, **unsigned**, and the `desktop` job
uploads it as the `store-msix` **workflow artifact**. It is not a Release asset and must not
become one: an unsigned MSIX does not install from a download, and the release job's
copy-by-extension is what keeps it off that page. The Store's signature covers Store installs
and nothing else. The zip, the installer, Scoop and winget are exactly as unsigned as before.
Individual Store registration has been free since 2025, so that fee is not a reason to go
back to the EXE path.

**The package version is the crate version with `.0` appended, and a 0.x crate cannot
produce one.** The Store reserves the fourth part and forbids a first part of 0. Mapping
`0.1.0` onto some other number was the alternative and was turned down, because the listing
would then show a version no tag, Release or changelog agrees with. The app went to 1.0.0
instead, and the `check` job runs `make-msix.mjs --check` so a tag the Store cannot carry
fails in seconds. `--version` exists only to sideload a 0.x tree locally, and it is refused
when `CI` is set.

**Three entries in that manifest are load-bearing, and each one is silent when it is
missing.**

- **`uap3:Protocol` for `qrdrop`.** `register_all()` in `src/lib.rs` writes
  `HKCU\Software\Classes`. A packaged app's HKCU writes go copy-on-write into a private
  per-package hive the shell never reads, so the call succeeds and registers nothing.
  `Parameters="&quot;%1&quot;"` is what puts the URI in `argv[1]`, where the deep-link and
  single-instance plugins already look; without it a packaged full-trust app is launched with
  no argument and the link is lost. `test/make-msix.test.mjs` checks that every scheme in
  `tauri.conf.template.json` is declared.
- **`DeviceCapability webcam`.** WebView2 inherits the package token, so the per-app switch
  under Settings, Privacy & security, Camera now gates qrdrop by name, before the
  `SetPermissionState` grant in `src/lib.rs` is ever consulted.
- **`TargetDeviceFamily MinVersion="10.0.19044.0"`.** An MSIX cannot run the WebView2
  bootstrapper the NSIS installer uses. That is the same caveat the portable zip carries, and
  21H2 is where the runtime ships in the box.

As with `AndroidManifest.xml`, **no `--` inside a comment**. makeappx reports it only as
`'>' expected` at a line number, and the first pack hit exactly that. The test checks it on
every platform now, since makeappx only runs on Windows.

The identity values (`stan-ely.qrdrop`, `CN=83DEB6F1-2747-47C0-B94F-38A296EF8C5B`, display
name `stan-ely`) are copied verbatim from Partner Center. They are public, and an upload that
disagrees with the reserved product is refused. Verified on a Developer Mode machine by
registering the loose layout (`Add-AppxPackage -Register
app/src-tauri/target/msix/stage/AppxManifest.xml`): `tasklist /apps` shows the process
running as `stan-ely.qrdrop_1.0.0.0_x64__h6gby7b5haf52`, a `qrdrop:` link launches the
packaged exe with the URI in `argv[1]`, a second link reaches the running window rather
than starting another process, and Receive opens the live camera once the per-app switch
(filed under `stan-ely.qrdrop_h6gby7b5haf52`) is on.

The Windows App Certification Kit passes it overall (23 of 24), and **its one failure,
"Blocked executables", is optional and expected, so do not chase it.** It scans the binary
for process-launch imports and for executable names as raw substrings. The imports
(`CreateProcessW`, `ShellExecuteW`) come from Rust's `std` and the webview host, which starts
its own `msedgewebview2.exe` processes. The "names" (`cmd`, `basH`, `DnX`) are byte runs that
happen to occur inside compiled code. Nothing in qrdrop launches a shell. `appcert.exe` needs
an elevated terminal, so it cannot run from an ordinary shell or from CI here. Publishing from CI with `msstore` needs Partner Center Entra
credentials that do not exist yet, so the first submission is made by hand from the
`store-msix` artifact.

**Google Play gets an Android App Bundle signed with the one release key, and Play App
Signing must be enrolled with that same key — never a key Google generates.** Play takes
no APK from a new app, so the `android` job builds a third artifact, the universal
flavour as an `.aab` (versionCode base×10+0, the universal APK's), and uploads it as the
`play-aab` **workflow artifact** from `android-sign`. It is not a Release asset, for the
MSIX's reason: it installs from nowhere but Play. The release job's copy-by-extension is
what keeps it off. `android` proves its versionCode (a hash-pinned `bundletool dump
manifest`) and `android-sign` its certificate equal to the APKs' (`keytool -printcert
-jarfile`), because `apksigner` and `aapt2` read neither from a bundle.

The key is the load-bearing part, and it is decided **once, at the first upload, with no
way back**. Play re-signs everything it serves with its app signing key; let Google
generate that key and every Play install carries a certificate that is not
`ANDROID_CERT_FINGERPRINT`, so app links silently open the browser (see "`.well-known/`"
below), and a phone can no longer move between a Play install and an F-Droid or Releases
install without uninstalling, since Android refuses an update signed by a different
certificate. So the first upload chooses "use a different app signing key" and supplies
the existing keystore through Google's PEPK export. `wellKnownFiles` accepts a
comma-separated list of fingerprints if a second certificate ever became unavoidable, and
that is the fallback, not the plan.

**The store listing lives in `fastlane/metadata/android/en-US/`, and it is the one copy.**
Play (pasted by hand, or by `supply` one day), f-droid.org (which reads that path from the
source tree) and this project's own F-Droid repository (the `fdroid` job and `mise run
app:fdroid` copy it into `fdroid/metadata/com.stan_ely.qrdrop/`, which is gitignored)
all read it. The icon is written by `make-icon.mjs` beside the favicon, the 1024x500 feature graphic
by `make-og.mjs` from the social card's own HTML, and the phone and tablet screenshots
by `make-store-screenshots.mjs` from the app channel build (`mise run app:build-site`
first). **Play accepts exactly 16:9 or 9:16 and nothing between**, so a phone is 360x640
at 3x and the tablets are landscape; an earlier 360x720 on a believed 2:1 limit was
refused at upload. The first Play
upload is by hand from `play-aab`, and a `play` job waits on a service account that does
not exist yet, the same position as msstore. A new personal Play account must also run a
closed test (12 testers, 14 days) before production is allowed at all.

**Every Android build that ships goes through `scripts/android-env.mjs`, which is what
f-droid.org needs.** f-droid.org publishes our signed APK, and not one signed with its own
key, only if its build from source matches ours byte for byte. Rust writes absolute
source paths into the `.so` (every registry crate's, measured), so the script remaps the
checkout and `CARGO_HOME` with `--remap-path-prefix` and then runs the build command.
`.github/workflows/app-reproducible.yml` builds the arm64 APK twice, in two directories
with two `CARGO_HOME`s, and fails on any byte of difference or any build path left in
the APK. Three things in the script are there because the obvious alternatives were
measured and failed:

- **It carries a copy of Tauri's own rustflags** (`-landroid -llog -lOpenSLES`). The
  Tauri CLI sets `CARGO_TARGET_<triple>_RUSTFLAGS` outright, so a value of ours there is
  thrown away. Cargo also takes only the first rustflags source it finds, so ours replace
  Tauri's rather than joining them. `test/android-env.test.mjs` byte-searches the
  installed CLI binary for each copied flag; a flag Tauri adds is beyond it. That check runs only where `app/node_modules`
  exists, which includes the reproducibility workflow.
- **It is a wrapper, not a `BuildTask.kt` edit.** `tauri android build` compiles the Rust
  before it starts Gradle, so a flag set in that task never reaches the build that ships.
- **It is not `trim-paths` either.** That profile option does exactly this job, but it
  is still unstable in cargo 1.98.

**The Android app also ships from this project's own F-Droid repository, and it is a
_binary_ repository rather than an f-droid.org listing.** That is the entire design, not a
shortcut taken to avoid writing build recipes: an app built by F-Droid is signed with
F-Droid's key, whose fingerprint is not the one published at `.well-known/assetlinks.json`
on this very domain. Android checks app-link association against the signing certificate
and says **nothing at all** when it does not match — so a scanned pairing code would open a
browser tab instead of the app, for every install from such a build, indistinguishable from
association never having been set up. Serving our own signed bytes is what keeps
`ANDROID_CERT_FINGERPRINT` true for every install route at once, and it needed no change to
`wellKnownFiles()`. Measured: the signer recorded in the generated index is byte-identical
to that variable.

**Two keys, and they answer different questions.** `ANDROID_KEYSTORE_BASE64` signs the APK
and says "this is qrdrop" to Android. `FDROID_KEYSTORE_BASE64` signs `entry.jar` and
`index-v2.json` and says "this is the qrdrop repository" to the F-Droid client — which
**pins that certificate the moment a user adds the repo** and refuses an index signed by any
other one. So the repository key **cannot be rotated**: the only recovery from losing it is
asking every user to remove and re-add the repository. It is the one thing here with no
remediation, which is a second reason not to entangle it with a key that may one day have
to be replaced. Its fingerprint,
`889603b768cd2ca50f6c553086827880aa1aad5bbf0098a3028a7f1b7fd47582`, is **public** — it is
in the add-repo URL, the README and the Release notes, and it is deliberately not a
repository variable, because nothing in any workflow reads it (see `ANDROID_CERT_FINGERPRINT`
above for the doctrine, and note that a variable no job references is the mirror of the
mistake that doctrine warns about).

**The `fdroid` job's inputs are `fdroid/` on `main`; its output is the `fdroid-repo` branch,
which is a cache of bytes and not a history.** It force-pushes one fresh orphan commit every
release. `push_one` from the `tap` job deliberately does not carry over: a regenerated
`repo/` can *lose* files and `git add <dir>` does not stage a deletion, the target is a
branch of this repository rather than another repository's HEAD, and each APK is ~43 MB, so
ordinary history would grow by that much per release forever and `pages.yml` would clone all
of it on every single site deploy. Force-pushing is safe precisely because nothing on that
branch is a source of truth — the APKs are on the Releases page, the metadata is on `main`,
and the index is reproducible from the two. It uses `github.token`, not a PAT: the one-PAT-
per-index doctrine is about *cross*-repository writes.

**An F-Droid repository is cumulative**, so the job checks the branch out and carries the
previous APKs forward before regenerating. Building from this release's APK alone would
drop every earlier version from the index on the first release after this one, and a version
that vanishes from an index is not an error anywhere — it is simply gone, including for a
client that wants to reinstall it. The job then prunes to the newest three **versions**,
which is a size decision about one branch rather than a correctness one — versions and not
files, since a release is three APKs and pruning by file would keep one release and drop two
of its ABIs.

**`apksigner` must be installed in that job.** Without it `fdroidserver` falls back to
`jarsigner`, which cannot see an APK Signature v2 block — the only scheme the release APK
carries — concludes the jar is unsigned, moves the APK to `archive/` and publishes an
**empty** repository. That is a warning in the log and a green job, and the client shows the
repository as present with no apps in it, which reads as "no releases yet". The assertions
after `fdroid update` exist for exactly that failure and each one names its consequence.

**`fdroid/icon.png` is the repository icon's source, and it is deliberately not committed at
`fdroid/repo/icons/icon.png`.** `fdroid update` owns that directory and overwrites the file
there with a generated placeholder; the job copies the source in on every run.

**`fdroidserver` does not run on Windows**, so `mise run app:fdroid` is Linux/WSL only.
`update.py` builds its source-directory paths with `os.path.join` and then parses them by
splitting on `/`, so on Windows `os.walk`'s backslashes yield one segment and it dies with a
bare `IndexError`. That is upstream, not configuration.

**The site deploy after an app release is a `workflow_dispatch`, not a tag trigger on
`pages.yml`.** The race decides it: a tag-triggered pages run starts on the same push and
would check out `fdroid-repo` some fifteen minutes of Rust builds *before* the `fdroid` job
pushes to it, deploying the previous repository and never looking again. A `pages` job with
`needs: fdroid` is ordered by construction. It also sidesteps the tag-trigger staleness
documented at the top of `pages.yml` — whose recorded workaround *is* a `workflow_dispatch`
on `main` — and it leaves that file's anchored-glob comment true. That job needs an explicit
`permissions: { actions: write, contents: read }` block, and a job-level block **replaces**
the workflow one rather than adding to it.

**The APK is signed and everything else is not, and the Release body must keep saying
so.** There is no Windows certificate and no Apple Developer account, so macOS
quarantines the `.dmg` and SmartScreen warns about the installer. Those warnings are
accurate and the notes give the incantation for each rather than letting someone meet
them cold — a tool whose subject is authenticating the other end is the worst possible
place to teach people to click through a publisher warning. Build provenance
attestations are on every file, which is a verifiable claim about origin and not a
code signature; do not describe it as one. The Microsoft Store copy is signed by
Microsoft, but it is not an exception on the Release page: the `.msix` never becomes a
Release asset, and every Windows file there is still unsigned.

**The Android signing key never enters the repository, and never enters a job that
builds.** `ANDROID_KEYSTORE_BASE64` and its three passwords are repository secrets, read
only by `android-sign`, which checks out nothing and runs the runner image's own
`apksigner`, `jarsigner` and `keytool` over the unsigned outputs `android` made. The build
job runs Gradle, its plugins, cargo build scripts and npm install scripts, and the key used
to be on disk beside all of them; it cannot be rotated without every install refusing the
next update, so it is not given to code this project did not write. The unsigned outputs
travel as one tarball because the release job copies every `*.apk` among the run's
artifacts onto the Release. `gen/android/app/build.gradle.kts` still reads a
`keystore.properties` *if it exists* and leaves the release build unsigned if it does not,
which is what keeps a keyless `mise run app:android:build` working and what CI now relies
on. It is also how an unsigned APK could reach a Release unnoticed, so `android-sign` runs
`apksigner verify --print-certs` on every APK rather than trusting it, and `android` fails
if an output did not come out `-unsigned`. It deliberately does not
fall back to the debug key: a release APK signed with a per-machine debug certificate
installs, looks fine, and attests to nothing.

**`ANDROID_CERT_FINGERPRINT` is a repository *variable*, not a secret**, read by
`pages.yml` into `build-site.mjs`'s `wellKnownFiles`. A certificate fingerprint is
published by design at a well-known URL on that very domain; storing a public value
as a secret teaches that the secret list is where things go to feel safe. Setting it
is what makes `.well-known/assetlinks.json` non-empty — but on its own it was not
close to enough, and the two things it was hiding are worth knowing before debugging
a failed app link.

**`.well-known/` is a hidden directory, and `upload-pages-artifact` drops those unless
`include-hidden-files: true` says otherwise.** Measured live from one build:
`/edge/apple-app-site-association` served 200 while `/edge/.well-known/assetlinks.json`
served 404. Android reads assetlinks *only* from the dotted path, with no root
fallback. The comment above that step had predicted this failure and named the fix, and
it still shipped — so `pages.yml` now asserts the file is in `_site` rather than trusting
prose.

**The Android package name is not the bundle identifier.** `com.stan_ely.qrdrop`, with
underscores: a package name is a Java package name and cannot contain a hyphen, so Tauri
rewrites the configured `identifier` when it generates the Gradle project. `build-site.mjs`
derives it rather than restating it. Android matches it exactly and says nothing when it
does not match — the link just keeps opening the browser, which is indistinguishable from
association not being set up at all.

Note *which* half of the site the variable reaches: both trees are built in that job, but
the stable one at `/` comes from the latest `v*` tag, and a tag cut before `wellKnownFiles`
existed emits no association files at all. So association is live at `/edge/` and reaches
the domain root on the next npm release.

The lesson under all three: **check the served URL, not the built tree.** Everything here
was generated correctly in `site/dist/` the whole time.

**The Android share sheet is four files and a handoff on disk, and the handoff
is the design, not a shortcut.** An `ACTION_SEND` intent arrives as a
`content://` URI that only Android's ContentResolver can open — there is no path
for Rust to read and no way to pass the descriptor across without a full Tauri
Android plugin (a Kotlin class, a Rust binding, a Gradle entry and a permissions
manifest) for what is, in the end, one filename and one number. So
`MainActivity.kt` copies the stream into the app's cache directory and writes
`qrdrop-share.json` beside it; `src-tauri/src/share.rs`'s `take_shared_file`
**reads and deletes** that file; `app/src/main.js` turns it into a `File` and
calls the component's `sendFile`.

Four things there are load-bearing and none are obvious. The Rust side is plain
`std::fs` on the app's own cache directory and is registered on **every** target,
not gated behind `#[cfg(target_os = "android")]` — that is what lets it compile
and unit-test on a desktop host where no share sheet exists, and a command that
existed on one platform only would be a command whose absence JS has to
special-case. It is a **take**: leaving the handoff in place re-offers the same
file on every resume. Kotlin handles `onNewIntent` as well as `onCreate`, because
the activity is `launchMode="singleTask"` and a share into a *running* app never
calls `onCreate` — handling only the latter works exactly once per cold start,
which is the most misleading way this could fail. And JS takes both handoffs on
load, on `window.focus`, **and on a 1.5s poll** — where the poll is the half that
actually works on Android.

**`window.focus` never fires in this webview, and neither does anything else that
would announce a resume.** Measured on the device: across a background→foreground
cycle there is no `focus`, no `blur`, no `pageshow`, and no `visibilitychange` —
`document.visibilityState` reads `visible` and `document.hasFocus()` reads true
for the whole time the app sits behind the launcher. The webview is simply never
told. So the warm path — a share or a tile reaching an app that is already
running — silently did nothing: the handoff sat in the cache directory, unconsumed,
with the app foreground on top of it. Confirmed with no debugger attached, because
an attached debugger can itself keep a page from being backgrounded, and from both
the launcher and another app. The `focus` listener stays because it costs nothing
and does fire on desktop; the poll is what makes the feature work.

**The poll deliberately does *not* skip a busy component**, and gating it on the
choose screen was tried and reverted. Gating the *take* looks obviously right —
the take deletes, so why spend an intent that will only be declined? — and it
quietly converts "declined, and said so" into "deferred": the file waits and fires
whenever the app next reaches the choose screen. A transfer ends on **done**, not
choose, so a tile tapped mid-transfer would ambush the person with a scanner they
asked for minutes earlier and have stopped expecting. A tile pulled from inside
another app means *scan now*; if qrdrop cannot, the honest answer is the toast
`startAction` already shows while they are still looking.

The file is read through the **asset protocol** (`convertFileSrc` + `fetch`),
never `plugin-fs`. A Blob in a Chromium webview is disk-backed, so the `File`
built from the response slices lazily and `src/web/source.js`'s 2 MiB blocks and
read-ahead work on it unchanged. `plugin-fs`'s `readFile` would pull the whole
file across IPC into JS memory at the ~2 MB/s that path measures — eight minutes
and a gigabyte of heap for a 1 GB share, before the first frame goes out. Same
reasoning `tauri-sink.js` records for the write side. The asset scope is narrowed
to that one cache subdirectory in `tauri.conf.template.json`, and `ASSET_ORIGINS`
in `build-site.mjs` is what puts it in the app's CSP and, deliberately, not the
website's.

Verified as far as a machine here can take it: `mise run app:android:build --
--debug` compiles the Kotlin and packages an APK whose *packaged* manifest
carries the SEND/SEND_MULTIPLE filter with `*/*` beside the untouched
MAIN/LAUNCHER and deep-link filters (`aapt2 dump xmltree <apk> --file
AndroidManifest.xml`), the Rust cross-compiles for all four Android targets,
and `share.rs`'s tests pass on the host. What that cannot show is the share
actually appearing in the sheet and landing, and whether Tauri's
`app_cache_dir()` resolves to the same directory as Kotlin's `cacheDir` — the
one assumption the chain rests on. Check the served behaviour, not the built
tree, remains the rule. (That one is now answered: it does — measured on
device, `app_cache_dir()` is Kotlin's `cacheDir`.)

**The Android entry points are the share sheet's chain carrying an intention
instead of a file, and that reuse is the design.** A launcher shortcut
(long-press the icon) and the Quick Settings tile both mean "open qrdrop, on
this screen". Both put a string in `EXTRA_LAUNCH_ACTION`;
`MainActivity.stashLaunchAction` writes `qrdrop-launch.json` beside the share's
handoff; `share.rs`'s `take_launch_action` **reads and deletes** it;
`app/src/main.js` hands the name to the component's `startAction`. Same file-on-
disk bridge, same take-not-read, same called-on-load-and-on-focus, same
registered-on-every-target. A second mechanism for the second entry point was
the alternative and it is one more thing to keep in step with a chain that
already has four links.

Four things worth knowing before touching it. **The two handoffs are separate
files**, because both are taken on the same resume and a shared union would
have a shortcut's pickup swallow a file — `share.rs` has a test for exactly
that, since it would otherwise surface only as "sharing into a cold app
sometimes does nothing". **The action string is not trusted input** despite
coming from our own manifest: `MainActivity` is exported, so any app can fire
that extra at it. Nothing interpolates it — Kotlin filters it against
`LAUNCH_ACTIONS` and `startAction` looks it up in a fixed map — but the reason
it is safe is worth keeping true rather than rediscovering. **`startAction`
goes through `_dispatch`**, like `sendFile` goes through `_startSend`, and is
guarded to the choose screen for a sharper reason than any other caller: a tile
can be pulled down from inside another app while a transfer is running here,
and the person doing it cannot know that. And **`startActivityAndCollapse`'s
`Intent` overload throws on API 34+** — the version branch in
`QrdropTileService` is not politeness about a deprecation warning.

The set of action names is defined in three places and deliberately not four:
`res/xml/shortcuts.xml` names them, `MainActivity.LAUNCH_ACTIONS` filters them,
`element.js`'s `startAction` maps them to intents. `share.rs` carries the string
without an enum, because a fourth definition would be the only one nothing can
check against the others.

**`navigator.wakeLock` is held on every screen where something is running, and
that is a `src/web` concern rather than an Android one.** `RUNNING_SCREENS` in
`element.js` drives both it and the back guard below — one set, because they are
two readings of one fact and two sets would be two places to add the next screen
to. Beam is why it exists: minutes with the phone held up to another camera and
nothing touching the screen, which is exactly what a display timeout counts. A
Kotlin `FLAG_KEEP_SCREEN_ON` would have fixed the packaged app and left the
deployed site — where most of this runs, with the identical problem — alone.
The app has a secure context for it (`http://tauri.localhost`; `*.localhost` is
potentially trustworthy, which WebCrypto already working there proves). The
platform revokes the lock whenever the page is hidden and does not give it back,
so the `visibilitychange` listener is not optional: without it, one glance at a
notification frees the display for the rest of the transfer.

**The back gesture is answered, not navigated with.** It always existed —
`WryActivity` installs an `OnBackPressedCallback` that calls `mWebView.goBack()`
when `canGoBack()` and finishes the activity otherwise — so before this, an
accidental swipe closed the app mid-transfer, silently, and the installed PWA
and a browser tab did the same. `element.js` pushes a sentinel `pushState` entry
while a session is running and winds it off when it ends; a `pushState` entry is
a navigation-controller entry, so `canGoBack()` sees it and one implementation
covers the app, the PWA and the web. The sentinel has a **spare entry under it**,
because catching a press means re-pushing from `popstate`, and with nothing
underneath until that lands a second press finishes the activity. The wind-off is
one `history.go()`, because `shell.js` reads the first popstate after a session
as its cue.

**That re-push is why the app's Back is not `goBack()`.** It runs with no user
activation, and after a native `goBack()` the WebView then answered `canGoBack()`
false with every entry still there: measured as index 2 of 3, 1.9 s after the push.
That looks like Chromium's history manipulation intervention. So a second Back closed
the app at any speed, unless the screen had been touched in between.
`MainActivity.onWebViewCreate` reads the back/forward list and runs `history.back()`
in the page instead, and on that path `canGoBack()` stays true. `goBackOrForward(-1)`
did not help. **A test driving this over CDP cannot see it**: Playwright's `evaluate`
carries a user gesture, so reading the page between two presses clears the very thing
under test. Script the presses with nothing in between. How a browser's own Back button
treats the second press on the site has not been measured.

**That callback is enabled only while the page has history, which is what predictive back
needs.** The system previews leaving the app only when no callback is enabled as the
gesture starts, and WryActivity's, which was always on, is not registered
(`handleBackNavigation = false`). `app/src/main.js` wraps `pushState` and posts to
`MainActivity.watchHistory` over an origin-scoped web message listener. A push enables the
callback at once and nothing disables it without reading the back/forward list, because
the two errors are not equal: one too many enabled costs a preview, one too few closes the
app mid-transfer. A WebView without the listener keeps the callback on, which is the old
behaviour.

**Screens are not history
entries and back must never move between them.** The entry exists only to be
caught, and the answer to catching it is a question — refuse once with a toast,
cancel on a second press inside the toast's own 4000ms. That is what keeps the
two safety gestures safe: back may offer to cancel on the verify screen and on
beam's Accept, and nothing anywhere can advance past either. Do not "finish"
this by mapping back to screen transitions.

**Dark mode on this app is not under our control, and the investigation is
recorded here so it is not repeated.** The app theme is DayNight, so on a phone
in night mode the page comes out dark — but not by our doing. `tokens.js` has a
contrast-checked dark palette and it does not run: `prefers-color-scheme` reports
**light** while the render is dark, because what darkens it is a post-render
pixel transform, invisible to CSS and JS. The accent ships as `rgb(224,134,98)`
rather than `#a8462d`.

Two fixes were tried on a Realme RMX3868 (Android 16, WebView 151, targetSdk 36)
and only one of them belongs in the tree:

- `color-scheme: light dark` — **kept**, see below.
- `WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, true)` in a
  `MainActivity.onWebViewCreate` override — **reverted**. The call is reached and
  the feature is supported (WebView 105+), and `prefers-color-scheme` stays light
  regardless. WebView is evidently not the thing darkening: this device runs
  ColorOS's own force-dark compat engine (`customize_darkmode_opcompat=1`, tuned
  by `DarkMode_BackgroundMaxL` / `DarkMode_ForegroundMinL`), which sits outside
  WebView's `color-scheme` negotiation entirely. A permanent fourth hand-edit in
  `gen/` that measurably does nothing is worse than none — the same argument
  `tokens.js` makes about a token nothing consumes — so it is gone.

**The CSS half is kept and is not speculative.** `color-scheme: light dark` is
emitted by `tokensCSS` and stated in a `<meta>` for the first paint. Chrome for
Android under force-dark honours it with no app-side opt-in, so the deployed site
gets the real palette from that change alone, and it also fixes the UA-drawn form
controls and scrollbars everywhere. What it cannot do is beat a vendor
compositor.

The visible improvement on the app came from somewhere else entirely: `.dropzone`
was carrying a UA `buttonface` background (`appearance: none` does not clear it),
which the force-dark transform turned into a grey slab filling most of the
landing screen. That is fixed, so the darkened render is now merely not-our-
palette rather than broken.

**ColorOS freezes the app while the save dialog is open, and a slow choice loses the
sender.** Also vendor behaviour outside the WebView, also not worked around, and recorded
so the next device session does not re-derive it. The dialog is its own task, so opening
it is qrdrop leaving the screen, and `OplusHansManager` walks it through `R` for 6 s, `M`
for 5 s, then `F`: the process frozen and `OAppNetControlService: Close socket ...
App bg(IMMEDIATELY)` in the same millisecond, about 11 s after the dialog opened, every
run. The socket close is **not** what breaks a transfer — it takes the relay WebSockets
and leaves a direct UDP peer connection alone (a TCP-relayed one would presumably be cut;
not measured). What breaks it is a freeze longer than the sender's ICE consent timeout,
libjuice's `CONSENT_TIMEOUT` of 30 s: in the dialog 2 s and 20 s received, 45 s lost the
sender. Two things about testing it. **A run with the app on the `deviceidle` whitelist
passes for a different reason and proves nothing about a default install**: the freeze
still happens, but a whitelisted app is thawed by each incoming packet and so answers the
consent checks — the first passing Android receives had that whitelist on, which is why
this took a second session to find. And DocumentsUI cannot be read by `uiautomator dump`
("null root node"), so a timed Save is an `adb shell input tap` at coordinates taken from
a screenshot. The full table is in `app/CAPABILITIES.md`.

**So the app no longer opens a save dialog at Accept, and must not grow one back.**
`src-tauri/src/storage.rs` chooses the destination: `Downloads/qrdrop` on desktop (a plain
path); on Android 10+ a **MediaStore insert** into `Download/qrdrop`, created pending and
published at close; or a folder the person granted once on Android (`StoragePlugin.kt`, an
SAF tree grant), which wins when held. Android 7–9 has neither without a permission, so
`save_prepare` asks for that folder on the **Receive tap, before pairing** — element.js's
`_ensureSaveLocation`, at the top of every receive entry point — because a picker there has
no peer to lose. Nothing is overwritten: a path is opened `create_new` and steps to
`name (1).ext`, and both providers de-duplicate the name themselves.

Two things about the MediaStore route were measured on emulators and are not obvious. **A
plain path was tried first and is the wrong answer**, although scoped storage allows an app
to create files in Download by path on 11+: on an Android 15 emulator such files were
indexed late, stuck pending or not at all, and an explicit scan raced the close — the 0 B
listing again by a different road. And **the provider settles a duplicate's name at
publish, not at insert**: a second `report.pdf` is reported as `report.pdf` by the insert
and moved to `report (1).pdf` when `IS_PENDING` clears. So `finishDownload` returns the
published name, `sink_close` hands it to `tauri-sink.js`, which updates the sink, and the
done screen reads the location from the sink **after** close. Copying it at Accept shows a
name the file does not have. The mime is derived from the extension too
(`StoragePlugin.mimeFor`): when it disagrees, the provider treats the whole name as the
stem and de-duplicates to `report.pdf (1)`. The done screen
says where the file went, and on Android offers "Change folder". A "Save as…" on the offer
screen is the tempting addition and is exactly the dialog this removed. The website keeps
`showSaveFilePicker`, which needs the Accept click's activation and is unaffected.

**`download_dir()` on Android is not Downloads.** Tauri resolves it with
`getExternalFilesDir(DIRECTORY_DOWNLOADS)`, which is `Android/data/<package>/files/Download`
— app-private, hidden from most file managers since Android 11, and deleted on uninstall. A
received file put there is lost to the person who received it. The shared folder is
`home_dir()` + `Download`; `storage.rs`'s `downloads_folder` is the one place that knows.

**Comments in `AndroidManifest.xml` must not contain a double hyphen.** XML
forbids it inside a comment and this repository's prose style uses it as an em
dash. Gradle reports the result only as `Error parsing AndroidManifest.xml`.

**`element.js`'s `sendFile()` is the one public way to hand the component a
file from outside it**, and it has two callers that are not a person clicking:
the deployed site receiving an OS share (`site/sw.js` → `site/main.js`) and the
Tauri shell receiving an Android intent. It is guarded to the choose screen
exactly as drop, paste and `_consumeHashCode` are — a share can arrive at an app
that is already open and busy — and it returns whether it was accepted so a
caller can tell "sent" from "ignored". It goes through the same `_startSend`
everything else does, so the SAS is still confirmed before any manifest leaves.
Do not add a second external entry that reaches past it into `_startSend`.

**The platform seam must stay a seam.** `src/web/element.js` reads
`getPlatform().createSink` from `src/web/platform.js` rather than importing
`web/sink.js`. `registerPlatform()` is called by `app/src/main.js` and by nothing
else — never `site/main.js` — so the deployed site cannot regress from a change made
for the app. `platform.js` imports only `sink.js`; it ships in `qrdrop/web`.

**The native session is a second road to the same screens, and the page still owns both
safety gestures.** `getPlatform().session` (`src/web/platform.js`) is a transfer run by
`qrdrop-session` in the app's Rust (`src-tauri/src/native.rs`), with `element.js` drawing
what it reports through `_startNativeSend` / `_startNativeReceive`. `app/src/main.js`
registers it only when it should run: `native_session_default` says Linux, whose
WebKitGTK has no WebRTC (`QRDROP_NATIVE_SESSION=1`/`0` overrides it on a desktop), and a
`qrdrop:native-session` localStorage key overrides that, so a phone switches without a
rebuild. Everywhere else the JS session stays the default until the device runs in
`docs/notes/rust-session.md`'s phase 7 have passed. Three things there are the gestures
again, in Rust:

- **The sender's `paired.confirm()` waits for the page's `confirm` word**, because
  confirming is what starts the session, and with it the lan-hello. Calling it at pairing
  to have the route ready sooner hands the manifest's channel to an unverified key. The
  relay cap is therefore checked just after Confirm rather than just before it, which is
  the one visible difference from the JS path; the manifest still never goes out.
- **The receiver confirms at pairing and writes nothing before `accept`**, which is when
  `sink::open_new` opens the destination, through the same `storage.rs` choice the JS sink
  makes.
- **The secret is generated in `native_send`, fresh per call**, and only `_startSend`
  reaches it, so the one roll per secret still comes only from choose.

A native send needs a **path**, and a `File` from an `<input>` or an HTML drop has none.
So the desktop pick is plugin-dialog's `open()`, a desktop drop is the window's
`onDragDropEvent`, and the share handoff passes its cache path straight through. An
Android pick is a `content://` URI with no display name short of new Kotlin, so `pick` is
not offered there and a picked file keeps the JS session. A typed message has no path and
needs none: `native_send_text` sends it from memory through the same `run_send`, because a
temporary file would put a pasted password on disk. On the way in, `isText` stays the page's
rule. The offer carries `mime`, Accept sends `acceptText` for text, and `TextSink::close` is
the only thing that fills the slot `drive` reads, which is what keeps text behind the digest:
the session closes a sink only after it matched. The event names are a contract
with `platform.js`'s `NativeEvent`, which `native.rs`'s tests read. `npm run
test:e2e:app-native` (Windows; it attaches to WebView2 over CDP) drives the real debug app
both ways against the Node CLI, and a decline.

**The native sink's byte path does not use `plugin-fs`, and must not be "simplified"
back to it.** On WebView2 `@tauri-apps/plugin-fs`'s `write()` moves bytes at ~2 MB/s
regardless of block size — its argument is not travelling the raw IPC path, whatever
the docs imply. `app/src-tauri/src/sink.rs`'s `sink_write` takes the bytes in the
invoke request's raw body (`tauri::ipc::InvokeBody::Raw`) instead and does ~40 MB/s.
A JSON-array `invoke('save_chunk', { data: [...] })` is the *other* wrong answer — a
megabyte becomes a million stringified numbers.

**Opening the destination does use `plugin-fs` — its Rust API — and must not be
"simplified" back to `File::create`.** On Android, a document created in a granted
folder (and, before the dialog went, `plugin-dialog`'s `save()`) is a `content://` URI
from the Storage Access Framework, not a path. `File::create` on
that string fails with `os error 2`, and that is why the Android app shipped unable
to receive. `sink_open` hands the string to `app.fs().open()`, which resolves a
content URI through the ContentResolver into a real file descriptor and is plain
`std::fs` on desktop, so what `sink_write` holds is an ordinary `File` everywhere.
`sink_open` is `async` because on Android that open is a round-trip into plugin-fs's
Kotlin half, and a synchronous command would block the main thread on it.

**`sink_close` opens a `content://` URI a second time, in `"wa"`, and that is not
redundant.** Every file the app received on Android was listed as 0 B by the Files app
and by anything else reading the media index, while its bytes were whole. plugin-fs's
Kotlin half calls `detachFd()` so Rust can own an ordinary `File`; MediaProvider wraps
every *write* open in a close listener that rescans the file, and `ParcelFileDescriptor`
reports a detach to that listener exactly as it reports a close — immediately. So the
scan ran at `sink_open`, on a file `"wt"` had just emptied, and when Rust closed the real
descriptor nobody was listening. Measured on the Realme: the index row's `date_modified`
was the second of the open, and it still said 0 bytes ten minutes later. Reopening after
close fires the listener on the finished file (`_size=3000000`, hash equal). Both letters
of the mode are load-bearing: `"r"` gets no listener and rescans nothing, and a write mode
without append is allowed to truncate, which would wipe the file the index is being asked
to look at. Closing instead of detaching on the Kotlin side was the alternative, and it
means a Tauri plugin of our own or a patched plugin-fs for what one open achieves. The
reopen is best effort: the file is complete before it is tried, and failing a finished
transfer over a stale listing would report the wrong thing about the part that worked.

**Android has no raw body, so the sink's blocks go there as base64.** Tauri's IPC
script never uses the custom-protocol transport on Android (the WebView's request
interceptor cannot read a POST body), so every invoke arrives through `postMessage`
as JSON and `InvokeBody::Raw` never appears. Fixing `sink_open` alone got a device
to 1020 KB of a 2.9 MB receive and then `sink_write expects a raw body` at the first
1 MiB flush. `sink_write` now takes the raw body or `{ data: <base64> }`, and
`sink_open` returns which one this target can carry — `!cfg!(target_os = "android")`,
the same condition Tauri's script keys on — so `tauri-sink.js` never sniffs a user
agent. Desktop keeps the raw path unchanged. Do not "unify" the two by sending
base64 everywhere: that throws away the measured desktop rate for a platform that
was never going to have it. Nor by sending the bare `Uint8Array` on Android, which
the JSON path spells out one number at a time.

It also failed *invisibly*: `receiver.js`'s `accept()` used to turn any `createSink`
rejection into `null`, and `element.js` reports a `null` sink as "The save dialog was
closed without choosing a location". The person had pressed Save, the document existed
at 0 bytes, and the screen said they had cancelled. The contract is now two-valued: a
sink **resolves `null`** when the person dismissed the dialog, and **rejects** only
when saving failed, which `accept()` tells the peer and hands back to its caller. That
is why `web/sink.js` turns `showSaveFilePicker`'s `AbortError` into `null` itself. Do
not catch a sink rejection into `null` anywhere again — it is the one move that makes a
failure and a choice indistinguishable.

**`tauri-sink.js` coalesces frames to 1 MiB before each `invoke`, and that buffer is
load-bearing.** `element.js` calls the sink once per 16 KiB transfer frame; at that
size even the raw-body path is ~5 MB/s, because ~3 ms of per-invoke cost dominates.
256 KiB gets ~34 MB/s, 1 MiB ~42 and then it flattens. Passing frames straight
through is ~8× slower for no memory saving worth having (the buffer is one block).

**`fromFile` reads in 2 MiB blocks, and that buffer is load-bearing the same way
`tauri-sink.js`'s is.** A `File` from Android's Storage Access Framework is backed
by a `content://` provider, so every `arrayBuffer()` is a Binder round-trip to
another process: ~79 ms fixed plus ~3.7 ms per MiB, measured on-device across
256 KiB to 16 MiB. `src/web/source.js` used to read once per `CHUNK_SIZE` frame,
which made a 3 MB Android send 192 round-trips and 29.7 s of a 30.3 s transfer --
98% of it, against 21 ms of AEAD and 9 ms of data channel. Blocks took that to
3.34 s, and 64 MiB to 23.6 s (2.72 MB/s) where the per-frame read would have taken
about eleven minutes. The read-ahead then took the same 64 MiB to **16.8 s
(4.03 MB/s)**, measured on the device with both sides rebuilt from one commit,
and **reads now cost the transfer nothing**: across the 31 block boundaries the
read-ahead was late zero times, finishing 160-440 ms before the sender wanted
it every time. Note total read *wall* time rose there, 5,988 ms to 7,475 ms --
a read that runs against a busy main thread is slower in wall time and cheaper
in cost, so "share of the window spent reading" stopped being a cost measure at
that point and must not be quoted as one. The bottleneck past this is the
transport, not this file.

**This was never Tauri-specific, and `src/web/source.js` is the right home for the
fix because of it.** Chrome 152 on the same phone, same file, same SAF dialog,
measures ~72 ms fixed + ~1.8 ms/MiB -- it does not copy the picked file into its
cache, it passes the `content://` through like wry. So the deployed site had this
for every Android sender too, at 0.22 MB/s on a 16 KiB frame. Desktop browsers were
fine because a `File` there is backed by a real filesystem, which is exactly why it
survived: the sender was always a desktop or the Node CLI (`src/node/source.js`, a
different adapter entirely) until a phone was pointed at it.

Two traps in that constant. It does **not** match `tauri-sink.js`'s 1 MiB -- the
write side amortises a ~3 ms invoke and flattens after 256 KiB, this amortises a
~79 ms round-trip and is still climbing at 16 MiB -- so "make them the same" is
wrong in both directions. And **raising it is the wrong fix for time spent
reading**, which is what the read-ahead beside it is for: `sender.js` awaits
`slice()` before it seals, so a read at a block boundary stalls the channel, and a
bigger block only makes those stalls fewer and longer for double the memory each
time. `fromFile` instead issues the *next* block's read as soon as the current one
lands, so the round-trip overlaps the ~128 frames still to be transmitted. Peak is
therefore two blocks, and that is the price the constant is chosen against.

Three things in that read-ahead are load-bearing and none are obvious. A frame
straddling a block boundary is **stitched from both blocks**, not refilled from its
own offset -- `CHUNK_SIZE` divides no power of two, so every boundary lands
mid-frame, and refilling there would leave each prefetched window at an offset
nothing ever asks for, discarding the read-ahead at every boundary. The prefetch
promise **swallows its own rejection into a `null`**, because nothing awaits it
until the caller reaches that offset (possibly never, on a cancelled transfer) and
an escaping rejection would surface unhandled, against unrelated work; the call
that actually wants those bytes re-reads them and throws in its own right. And it
returns a copy of the block rather than a subarray view, unlike
`src/node/source.js`, which can hand back a view only because it refills its buffer
on every single `slice()` -- here a view would alias a buffer being replaced by a
read already in flight. `test/web-source.test.mjs` counts the underlying reads and
their offsets, which is the only way to see any of this from Node.

**A slow sink is now throttled by the transport, and that mechanism is a `src/core`
property, not a Tauri one.** `RTCDataChannel` delivers `onmessage` as fast as bytes
arrive and `receiver.js` serialises them into a promise chain; SCTP flow control
never engages, because the receiver never stops reading. Before this was addressed, a
sink that drained slower than the channel filled let that chain accumulate the whole
file in RAM — measured at its worst with the app, the old 1.5 MB/s sink grew the JS
heap by 1 GiB over a 1 GiB transfer. The website ran the same code and was latent
only because the Chromium `showSaveFilePicker` path drains far faster than a WebRTC
transfer usually fills it and the Firefox/Safari Blob path buffers the whole file by
design anyway (see README "Known limitations").

The fix is app-level flow control over the authenticated control stream.
`receiver.js` tracks bytes accepted but not yet through `sink.write()` (exposed as
`receiver.pending`); above `PAUSE_AT` it sends a `{ t: 'pause' }` control message and
below `RESUME_AT` a `{ t: 'resume' }`. `sender.js`'s chunk loop consults
`control.flowGate()` between frames — shaped exactly like `drain()` — and blocks on
pause until resume, or until `PAUSE_TIMEOUT_MS` makes an indefinitely-paused transfer
fail with a diagnostic rather than hang. Both messages are sealed and index-counted
like every other control frame, so "authenticate, then trust" holds and a stranger
cannot forge one. It degrades cleanly in both directions: a sender too old to act on
`pause` drops it as an unrecognised control type and runs as it did before, and a
receiver too old to send it simply never does. `test/backpressure.test.mjs` pins the
bounded backlog under a deliberately slow sink and both old-peer paths.

**A sender that ignores the pause is stopped at `PENDING_LIMIT` (16 × `PAUSE_AT`), in
`receiver.js` and `qrdrop-protocol`'s `transfer.rs` alike.** Without it the pause was a
request and the backlog was bounded only by the peer's good manners. The ceiling is far
past anything a sender that honours `pause` reaches, and every one since npm 0.4.0 does,
so it fails nobody real. Do not lower it toward `PAUSE_AT`: the pause is one control
frame behind the data, and a sender has a channel's worth in flight when it lands.

## Code style

The house style is distinctive and worth matching before writing anything: two-space
indent, no semicolons, single quotes, JSDoc types throughout (`checkJs`, no build step).
Comments are long, explain **why**, and name the alternative that was rejected and the
failure it would have caused. A comment that restates the code is worse than none. Read
neighbouring files and match the register.

Commit subjects follow `type(scope): lowercase clause, and a second clause`. Bodies are
prose paragraphs, not bullets, and explain the reasoning and what was measured or ruled
out.

## Known-flaky and known-broken

`npm run test:e2e:interop` used to fail on most runs (4/4 at `87fb583`, 3/5 at `e8aaf50`):
the file transferred whole, both sides computed the digest, and the sender then reported
`The other device disconnected` and exited 1. This section blamed the receiver's
`room.close()` racing the flush of its `done`, and that was wrong. Trystero's `leave()`
sends its leave message *behind* the `done` on the same ordered channel, and both reach
the sender in order, one microtask apart — but `room.onFrame`'s callback does not await
`handleFrame`, so the `done` was still in AES-GCM decryption when the leave handler
failed the control stream. **A leave handler that fails a control stream must wait on
`receiver.settled()` first**, as `runSend` in `src/cli.js` and both `_startSend` and
`_startReceive` in `src/web/element.js` now do; failing straight away also turns a decline,
or an error the receiver sent before closing, into a disconnect.

The receive side came last (`18a4acc`) and carries two guards the send side does not. Its
leave handler fails the transfer only on `verify` or `transfer`, because a Decline resets
to choose **without** setting `_sessionEnded`, and a late leave must not fail a session
that already ended there. And the Accept handler (`_onOfferAccept`) checks `_sessionEnded` *before* reading a
`null` sink as a dismissed dialog: when the sender left while the dialog was up, the leave
handler has already cancelled the receiver, `accept()` hands back `null` for a file it
released, and reading that as "the save dialog was closed" replaces the real reason with
the wrong one. Without both, the phone opened the error sheet on the thaw, `accept()`
returned 400 ms later, the transfer screen replaced the sheet (a screen change clears a
modal), and "Receiving, 0%" stood there with the file open and nothing left that could
end it. `test/transfer.test.mjs` reproduces it
deterministically (both leave-right-behind tests fail without the wait), and after the
fix the interop suite passed 5/5 against 3/5 failures from the unfixed tree on the same
network in the same half hour.

Both e2e suites also fail for ordinary reasons — a relay being unreachable is expected
weather, not a bug in this code.
