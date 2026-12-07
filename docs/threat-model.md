# Threat model

What qrdrop protects, what it does not, and the limitations worth knowing
before relying on it. The mechanisms referred to here are described in
[protocol.md](protocol.md).

> [!NOTE]
> Everything below describes the **WebRTC path**. [Beam](beam.md) shares
> none of it — see that page.

**Protected**

- Relay operators and TURN servers see ciphertext, timing, and volume only.
- A network attacker without the QR cannot join, read, or MITM the transfer.
- Past transfers stay closed if the code leaks afterwards.
- Truncated, reordered, or altered files are rejected, not silently written.
- Frames are accepted only from the peer this device actually paired with, and
  a frame that fails its authentication tag is dropped rather than treated as a
  fault in the transfer — so somebody else in the rendezvous room cannot
  *interrupt* a transfer they cannot read. This was not true before v0.3.1; see
  the note under [Known limitations](#known-limitations).
- The local-network fast path between two native peers (see
  [protocol.md](protocol.md), "The local-network fast path") carries the same
  sealed frames. It is offered only after the SAS, it dials only private
  addresses the paired peer sealed, and its listener takes one connection that
  presents a one-time token. Someone else on the Wi-Fi who finds the port
  learns that a transfer is happening between two addresses, which they could
  see from the traffic anyway, and cannot put a frame into it. The listener
  answers with a second sealed secret, so someone on the path who takes the
  dialler's connection cannot pose as the listener and swallow the frames.
  Handshakes run concurrently, at most eight from one address, and a full
  listener cuts its oldest handshake for a newcomer rather than turning the
  newcomer away, so a stranger holding connections open does not keep the
  peer out. A stranger who can open connections from many addresses faster
  than an honest handshake completes still can, as anyone able to flood the
  Wi-Fi can, and that is no worse than the fallback: the transfer stays on
  WebRTC. Someone on the path can still drop the traffic, as they can on any
  path.
- The QUIC path between two Rust peers (see [protocol.md](protocol.md), "The
  QUIC path") carries the same sealed frames too, and its addresses and
  certificate fingerprints are sealed in the same way, after the SAS. Its
  public addresses travel only to the paired peer, never in the signalling,
  which anyone holding the code can read. Each end completes a TLS handshake
  only with the certificate the other one named. A stranger who finds the
  receiver's UDP port in the seconds it waits can send it packets, and can
  get no connection out of them.
- An offline pairing (see [protocol.md](protocol.md), "Pairing with no
  internet") opens a listening port before anyone has paired. It is
  defended by a rendezvous keyed on the code, so it is no softer than the
  relay room. Someone on the Wi-Fi without the code who connects is closed
  without latching anything, and spends neither the sender's keypair nor its
  one SAS roll. The handshakes run concurrently, each one cut after five
  seconds, at most 32 at once and eight from one address, and at 32 the
  oldest is cut for a newcomer, so silent connections do not keep the real
  peer out. This is the one place a stranger's flood costs more than a
  fallback, because on a network with no internet there is nothing to fall
  back to: one who can open connections from many addresses faster than an
  honest handshake completes can still deny the pairing, and the app's
  listener, which hands each connection to its page over a socket that is
  slow to open, is easier to deny this way than the CLI's. The handshake's MACs cover both public keys, so nobody
  without the code can substitute one. Someone *with* the code can race the
  real receiver to the port, exactly as they can race it to the relay room,
  and the SAS surfaces that the same way.

**Not protected**

- **A code with an address in it shows that address.** "Pair without
  internet" and `send --offline` put the sender's private IPv4 addresses and
  a port into the QR. Anyone who can read the QR learns where the sender is
  on the local network, as well as the code itself. A private address is
  rarely worth much on its own, and whoever reads the QR already holds the
  stronger credential. But it is information a code without a locator does
  not give away, and it is why the setting is off by default.

- **Anyone with the code can join.** It is the entire credential. Show the QR to
  a person, not to a room. Note the boundary this draws, though: someone
  *without* the code cannot read your file, cannot forge or alter one, and
  cannot stop one being transferred.

  Because the QR *is* the credential, the leak paths stop being network paths:
  a screen share, an OBS scene, a recorded standup, a screenshot that syncs to
  a photo library. A scanned link is one more: the page clears the code from
  the address bar at once, but the browser has already put the visit, code
  and all, in its history, and a browser that syncs history copies it to the
  person's other devices. Unlike a password there is nothing to rotate afterwards. So
  it is worth being precise about how long that code stays useful, which is
  neither "one-shot" nor "live forever":

  - The rendezvous topic is `HKDF(secret, "topic")` — deterministic, and
    stable for the life of the secret. It is not a nonce and it does not
    expire.
  - **Pairing latches on first arrival.** In `joinVia`, the first peer to send
    its ECDH public key sets `settled` and `pairedPeerId`; every later `ecdh`
    message is ignored, and frames from anyone else are dropped.
  - So a code is spent *for pairing purposes* once a pairing settles. But that
    latch is the only thing that closes the window — and first-to-arrive can be
    the attacker rather than the intended phone. The
    [SAS](protocol.md#two-gestures-and-why-neither-is-decorative) is what surfaces that,
    and it is why a mismatch ends the session and asks for a fresh code rather
    than offering to retry: four symbols out of 64 is 24 bits, which holds only
    at one attempt per secret.
  - **There is no TTL.** The window lasts exactly as long as the sender's tab
    sits on the QR screen unpaired.

  Net: a QR in a recording is a *live* code precisely while the sender is still
  waiting for someone to scan — the same moment a screen share is typically
  running.
- **The host serving the page could serve modified code.** No in-browser design
  prevents that. It is mitigated by a strict CSP, no inline scripts, a small
  auditable surface, and shipped source maps — the deployed bundle is readable
  in devtools, so the claims here can be checked against what is actually
  running rather than against this repository. Mitigated, not eliminated.
- **Both peers learn each other's IP.** Inherent to a direct connection. A
  connection that falls back to TURN hides each IP from the other but shows both
  to the relay operator; forcing that path for everyone would need
  `iceTransportPolicy: 'relay'`, left opt-in.
- **Which route the bytes took is now shown, with a caveat.** Both surfaces
  report the path read off the nominated ICE candidate pair: *Local network*
  (both ends on a host candidate), *Direct, over the internet* (reached through
  NAT), *Through a public relay* (TURN), or *Path unknown*. Treat "Local
  network" as evidence, not proof — a host candidate can also belong to a VPN,
  Tailscale, or container interface, which is a local *interface* rather than a
  local *network*, so the copy never promises the transfer is free. The two peers do
  not see the same evidence: Firefox withholds the address of a peer-reflexive
  candidate, so the side that could not resolve the other's mDNS `.local` name
  can only answer "unknown" about a connection the other side describes
  exactly. Each peer therefore classifies its own end, sends the verdict as a
  sealed `path` control message, and both show the combination — evidence beats
  absence (`local` + `unknown` → `local`), and a genuine conflict resolves the
  expensive way (`local` + `direct` → `direct`), because being wrongly warned
  about data cost is an annoyance and being wrongly told a metered transfer is
  free is a bill. A peer that never sends one is not an error; nothing waits on
  it.

  Set `?debug=path` in the query string (never the fragment, which is where the
  secret lives) to see the raw candidate pairs behind a verdict on either
  device. Addresses are reported as a category — `mdns`, `ipv4-rfc1918`,
  `ipv4-cgnat`, `ipv4-public` — rather than as values, so a dump can be shared
  while diagnosing without disclosing anyone's network. "Local"
  describes the file bytes only: pairing always crossed the internet, over a
  public signalling network. "Path unknown" means this device could not read
  the stats — the ordinary answer under `node-datachannel`, and not a fault.
- **Relays and trackers see metadata**: that two throwaway keys met on a room,
  when, and roughly how much moved.
- **Anyone reading a relay can knock on a room.** The room's topic is public
  on the relay, and an announce carries no password, so a stranger who never
  held the code can post announces under fresh peer IDs, and the side with the
  lower ID answers each one by starting a WebRTC connection. They can never
  get a connection that opens or a frame through (the offer is sealed under
  the code), but each one costs CPU and memory. The Rust peer (the Rust CLI,
  and the app's native session) keeps at most eight unanswered offers out, and
  cuts the oldest for a newcomer. It sends at most eight nudges per announce
  interval, and once it has paired it answers nobody but its peer. The website and
  the Node CLI run Trystero's own signalling, which has no such cap, so a
  sustained flood during their pairing or their transfer can slow them down.
- **The app keeps a history, and the names in it rest on the device.** The
  desktop and Android apps list past transfers under History: each file's
  name, its size, which way it went, when, by which route, how it ended, and
  where a received file was saved (the full path or Android document URI,
  which is what lets a row's Open find the file again). It is one file in the app's data
  directory, unencrypted, readable by anything that can read that app's data
  (on a desktop, any program running as you; on Android, the app itself and
  anyone with root). A received file's name was chosen by the peer. It is on by
  default and has an off switch and Clear history in Settings; turning it off
  asks whether to clear what is there. The website keeps no history.

  What it never holds is fixed in code and tested: no pairing code, no key, no
  digest, no SAS, and no message. A typed message is recorded only as
  "Message" with its size, never its text. The record is an explicit list of
  fields on the page's side, and the app's Rust refuses any record with a
  field outside that list, so a field added to one side later fails rather
  than reaching the disk. On Android the app opts out of backup and of
  device-to-device transfer, so History is not copied into a cloud backup or
  onto a new phone.

  The file names of what you received are already on your disk, next to the
  files. What History adds is the names of files you *sent*, and of transfers
  that failed, were declined or were cancelled, which leave nothing else
  behind.
- **The app opens what it received only by its own handle, and never a type that
  would run.** The done screen and History offer Open and, on a desktop, Show in
  folder. The page asks for a file by an id the app's Rust issued when it saved
  that file, never by a path, so a compromised page cannot have the app open an
  arbitrary file. Open is withheld, and refused in Rust if asked anyway, for
  executables, scripts, shortcuts and installers (`.exe`, `.bat`, `.js`, `.lnk`,
  `.msi`, `.app`, `.sh` and similar), because the peer chose the name and one tap
  would run its code. Show in folder still works for those. On Windows every
  received file is marked as downloaded from the internet (Mark-of-the-Web), so
  SmartScreen and Office's Protected View treat it as they would a browser
  download.
- **Beam transfers are in the clear.** No handshake means no key agreement and
  no SAS. Anyone who can see the sender's screen — or a photograph of it, or a
  camera in the room — has the file. It is offered for air-gapped machines,
  where the alternative is a USB stick, not as a private channel.

The CLI avoids the browser-delivery problem entirely: it is a versioned tarball
you can pin, audit, and check the provenance of. Releases are published with
`npm publish --provenance`, so the tarball is tied to the workflow run and
commit that built it.

## Known limitations

- **Firefox and Safari buffer received files in memory** before saving, capping
  practical transfers around a gigabyte. Chromium streams to disk via the File
  System Access API. Closing this needs a Service Worker that fabricates a
  streaming download response. The CLI has no such limit.
- **The streaming save path has no automated test.** Headless Chromium exposes
  `showSaveFilePicker` but has no UI to answer it, so the e2e forces the
  in-memory fallback.
- **The e2e suites depend on public Nostr relays**, so they need a network and
  fail for reasons unrelated to this code. Pointing them at
  `@trystero-p2p/ws-relay` against a local WebSocket server would make them
  deterministic and offline; worth keeping one Nostr run as a smoke test.
- **TURN is free, shared, and metered.** Roughly 10–15% of NAT pairings can't
  connect directly and fall back to the Open Relay Project's public TURN
  (static credentials, no signup). Because that bandwidth isn't ours, a transfer
  that ends up relayed is capped at 100 MB — the sender refuses and the receiver
  auto-declines a larger file. A direct connection has no such limit. There is
  no resume yet, so an interrupted transfer restarts from zero.
- **The metered warning and the TURN cap are different numbers on purpose.**
  Above 25 MB (`METERED_WARN_BYTES`) on a *direct* or *relay* path, both
  surfaces say so before the transfer starts — that threshold protects the
  user's data allowance, where the 100 MB cap protects free infrastructure.
  Collapsing them into one constant looks tidy and would let a 90 MB transfer
  over mobile data go out in silence. The warning is deliberately silent on a
  *local* path, and on *unknown*: warning about a route we've just said we can't
  identify would fire on every large CLI send and train the message into
  wallpaper. It is text beside the existing gestures, never a second click.
- **One file at a time.** The framing supports a file sequence; neither the UI
  nor the CLI exposes it yet.
- **Fixed in v0.3.1: a stranger in the room could end a transfer.** Up to
  v0.3.0, `open()` checked a frame's type, file sequence and chunk index on the
  **cleartext** header, before AES-GCM ran, and the transport accepted frames
  from any peer in the rendezvous room rather than only the paired one. So
  anyone who could get a single packet into that room — with no code, no
  pairing, and never holding a key — could end a live transfer with fourteen
  bytes of well-formed header: the receiver refused the frame, aborted its sink
  and discarded the partial file. It surfaced in the field as
  `Out-of-order frame: expected 0, got 13877` on a sub-1 MB transfer, which has
  only about 64 chunks in it.

  Confidentiality and integrity were never at risk. The attacker could not read,
  forge or alter file contents, and nothing unauthenticated was ever written to
  disk — the tag has always been checked before a byte reached a sink.
  **Availability was**: a transfer could be interrupted by someone who could not
  read it. Both halves are fixed — frames are authenticated before their headers
  are trusted, and inbound frames are filtered by the paired peer — and both are
  covered by regression tests. If you self-host the browser bundle, redeploy.

