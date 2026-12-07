# Changelog — the qrdrop app

Notable changes to the desktop and mobile shell, newest first. This is a
different sequence from the root `CHANGELOG.md`: that one tracks the npm
package and moves on `v*` tags, this one tracks the app and moves on `app-v*`.
The two version numbers are deliberately unrelated — a webview-permission fix
should ship an app release without republishing an unchanged library.

Write the next entry under a `## Unreleased` heading. `cargo release` stamps it
with the version and the date at the moment the version is decided, and stops
if there is no such heading — the notes are written before the tag, never
generated from commit subjects afterwards.

## 1.5.0 -- 2026-12-07

**Security: someone who had seen the code could make the four symbols match.** The four
symbols both devices show are what proves nobody is sitting between them, and that
proof rested on an attacker getting one try at them. They got far more. Each device
sent its key as soon as the other one appeared, so someone who had seen or photographed
the code could join, collect a key, and then try keys of their own, millions a second,
until the symbols on both screens agreed. The check then passed with them in the middle,
able to read the file. Each device now first sends a commitment to its key, and sends
the key itself only to the device that committed first. A key that does not match its
commitment ends the attempt before any symbols are shown. An attacker therefore has to
fix their key before seeing anyone else's, and is back to one guess in sixteen million.
Codes made with **Pair without internet** on now carry their address in a new format
for the same reason.

Both devices need this version for the protection: the app 1.5.0 or later, the command
line 0.8.0 or later, or the website once it is updated. With an older version on the
other end, pairing over the internet still works and is as strong as it was before, no
stronger. Pairing without internet between this version and 1.4.0 does not work: each
ignores the other's address and pairs over the internet instead, which needs a network.

**Security: a device on the same Wi-Fi could block pairing without internet.** Before
anyone has paired, the app's listener for pairing without internet, and the one for the
faster local connection, is open to the whole network. It accepted at most 32
connections still proving the code and turned the 33rd away, so anyone on the Wi-Fi
could hold all 32 with silent connections and keep the real device out. A full listener
now drops its oldest connection for the newcomer, and one address can hold at most
eight.

**Security: the app opens and sends only files you gave it.** On a computer, the parts
of the app that save, send and look up a file took a path from the page and used it
as given. Something able to run script in the app's page could therefore overwrite any
file you can write, or send any file you can read. A path is now used only if it came
from a file you picked, dropped on the window, or shared into the app. The page has
also lost its read access to the app's own folders, which it never used.

**Security: a received file always lands in the qrdrop folder on Windows.** On Windows,
a file received through the native session (not the default there) with a name like
`C:evil.dll` was saved relative to the drive's current folder, not in
Downloads\qrdrop. A name that pointed at a hidden part of a file, or at a device such
as `CON`, got through too. Every received name now goes through the same cleaning the
other paths use, so that file arrives as `C_evil.dll` in the qrdrop folder.

**Security: on Android, another app can no longer share qrdrop's own files into it.** A
share is read with qrdrop's permissions, so an app on the same phone could share a path
inside qrdrop's private storage, or a file in the folder you let qrdrop save to, and have
it put on the send screen, though it still needed you to pair and confirm before anything
left the phone. Those shares are now refused; sharing a file from another app works as before.

**Security: a paired device could send a file with no size, or change the offer just
before Accept.** The app accepted an offer without checking its fields. One with no
size skipped the 64 MB limit for relayed transfers and the size check while receiving,
so a file could be written without limit. A second offer sent while the first was on
screen replaced it, so Accept could answer one you had not read. A malformed offer now
ends the transfer, and a second offer is refused.

**Security: names from the other device can no longer disguise themselves.** A
right-to-left override (U+202E) between `invoice` and `fdp.exe` made a name read as
`invoiceexe.pdf`, on the offer, the done screen, in History and in the saved file's
name. Control and invisible formatting characters are now shown as visible escapes
wherever a name is displayed, and are removed from the name a file is saved under.

**Security: a qrdrop link opened during a transfer is no longer kept for later.** A
link that arrived while a transfer was running was ignored, but its code was kept, and
the app could join it later without anyone asking. It is now dropped at once, with a
note to finish the current transfer first.

**Less work for strangers watching the relays.** Anyone reading a signalling relay could
post fake arrivals on a pairing's topic, without the code, and the native session (the
default on Linux) built and kept a connection offer for every one, with no limit. It now
keeps at most eight unanswered offers and drops the oldest for a newcomer.

**Smaller limits on what the other end can make this one do.** A paired device that
went on sending after being asked to pause filled the app's memory for as long as it
kept going; once 64 MB are waiting the transfer now ends and says why. Every qrdrop
since npm 0.4.0, and every app release, pauses when asked, so no real sender reaches
that. Frames that arrive before the app is ready for them are held at no more than a
frame's size each. When pairing finishes, every network it did not keep is left,
including when it paired without internet. An error the other device sent is now quoted
and said to be theirs, and beam calls its hash a file checksum, which is all it is: it
shows the file arrived whole, not who sent it.

**How the Android app is signed.** The release APKs and the Play bundle are now signed
in a separate step that runs none of the build's tools or dependencies, so the signing
key is never on the machine while third-party build code runs. The certificate is the
same one as before, so updates install over earlier versions as usual.

**Open what you received.** The done screen now has **Open**, which opens the file in
the app your device uses for that kind of file. On a computer, **Show in folder**
beside where it was saved points your file manager straight at it. History's rows offer
the same two, for as long as the file stays where qrdrop saved it. Files that could run
as programs (`.exe`, `.bat`, `.msi`, `.sh`, `.app` and the like) are never opened
straight from qrdrop; use Show in folder and open them yourself if you trust them. On
Windows and macOS, received files are now marked as downloaded from the internet, as a
browser marks them, so Windows warns before running one and macOS checks an app or script
the first time it is opened.

**Pair with no internet.** Settings has a new switch, **Pair without internet**. With it
on, the code you show carries this device's address on the local network, and a device
on the same Wi-Fi with the qrdrop app or command line pairs with you directly, with no
internet at all: on a phone hotspot with no data, a plane, or a network that blocks the
relays. Scanning works the other way round whatever the switch says: a code made by
`qrdrop send --offline`, or by another app with the switch on, is tried at its address
first. You still check the same four symbols, and the file goes over that one
connection, still encrypted end to end. Only a device holding the code can complete the
connection, so another device on the Wi-Fi that finds it gets nowhere. When the address
in a scanned code does not answer, the scanner says so while it tries the internet
instead. The No network? sheet on the home screen points to the switch, before the
animated QR code, which is now for when the two devices share no network at all.

The switch is off to begin with. A version of the app older than 1.4.0 cannot read a
code with an address in it, and on Windows and macOS the first such send makes the
firewall ask whether qrdrop may accept connections, which the switch says. The code
also shows your local address to anyone who can see it. The website ignores the
address and pairs over the internet as before.

**Fixed: the four symbols could disagree with nobody interfering.** Pairing looks for the
other device on two networks at once, and each device used to keep whichever answered first
for it. Very occasionally the two devices kept different ones, and then the four symbols did
not match even though nothing was wrong, and a transfer started anyway would hang. The
device showing the code now tells the other which network it kept, and the device that
scanned waits to hear it before showing anything. Paired with a device on an older version,
it pairs as it did before, with no extra wait.

**Fixed: rough edges seen on a phone.** Dragging a sheet down by its handle now closes it.
On a phone the drag was taken for a scroll and the sheet sprang back. A code opened while the
done screen is up now starts the next transfer, where it was refused with "Finish this
transfer first." If the other device goes away while the four symbols are on screen, the
sending side now ends on "Transfer failed". It used to stay on the symbols, with a button
that would try to send into a connection that was gone. The short notice that says how the
devices are connected now appears at the top of the screen, not over the buttons, where it
had been covering "They don't match".

History no longer says **Received** or **Sent** of a transfer that did not finish. Those
rows say **Incoming** or **Outgoing**, beside the outcome.

## 1.4.0 -- 2026-11-03

1.3.0 was tagged but never released, because its Android build failed, so its changes
are in this release as well: from "Ready for codes that work without the internet" on.

**The app behaves less like a web page.** Pressing or long-pressing a button no longer
selects its label or flashes grey, and the pointer is an arrow, not a hand or a text
cursor. The browser's right-click menu, with Back, Refresh and Print, is gone; text boxes
still have Cut, Copy and Paste, and so does text you can select, such as the pairing code,
the verification digest, a received message and where a file was saved. On Windows, F5,
Ctrl+R, Ctrl+P and Ctrl+F no longer reload, print or search the window, so a stray key can
no longer end a transfer. **Escape** closes Settings, About and History.

**A wider window on a computer.** The app now opens at 900 by 640, with the screen's
picture beside its words, and can be made as narrow as a phone.

**On Android, the keyboard no longer covers the message box.** Send text's box and its
Send button now sit above the keyboard. In dark mode the start-up screen and the strip
under the navigation buttons are dark instead of white, and switching dark mode on or off
with the app open now updates the status bar too. On Android 13 and later, the back
gesture from the first screen previews going back to the home screen.

**Pressing Back twice during a transfer now cancels it, as the message says.** Pressed
quickly, the second press could close the app instead.

**The app is now a window of its own, not a web page.** The first screen has a top bar
with **History** and **Settings**, and the transfer screens fill the window. The bar goes
away while a transfer is running. **Settings** shows where received files are saved, with
**Change folder** on Android. **About**, reached from Settings, has How it works, What this
does and does not protect, the version, and the Source and Feedback links, which now open
in your browser.

**History lists your past transfers.** Each file you send or receive is listed, newest
first, with its size, when, how it travelled, and where a received file was saved.
Transfers that were declined, cancelled or failed are listed too, and say so. A typed
message is listed as "Message", never with its text, and no pairing code is ever kept.
History stays on this device. On Android it is not included in a backup or copied to a
new phone, and nothing else the app keeps is either. It is on by default. Settings
has a switch to stop it and **Clear history**, and turning it off asks whether to
clear what is already there. It keeps the latest 200 transfers.

**The connection badge can show a direct QUIC connection.** The app does not use QUIC
yet, so you will not see this until a later version turns it on.

**Ready for codes that work without the internet.** A pairing code may now carry a
short suffix after its key: where the other device can be reached on the local network.
Nothing makes such a code yet. This release teaches every place that reads a code to
accept one, so that when a later version starts printing them, the version you have
still pairs with it, over the internet as before.

**Send text, not just files.** "Send text" on the first screen opens a box to type or
paste into. The receiving device shows the text with **Copy** and **Save as file**
rather than saving it. The text appears only after it has been checked, and it is not
written to disk unless you choose **Save as file**. This works on Linux too, where the
app's transfers run on its native session.

**Received files are saved straight away, with no save dialog.** Accept now saves the
file, and the done screen says where it went. On a computer that is a `qrdrop` folder
in Downloads. On Android 10 and later it is `Download/qrdrop`. Android 7 to 9 asks you
to choose a folder once, the first time you tap Receive, and saves there after that.
On Android you can pick a different folder with **Change folder** on the screen after
a file arrives.

Received files never replace a file that is already there. A second `report.pdf` is
saved as `report (1).pdf`.

This also fixes receives failing on some Android phones, Realme and other ColorOS
phones among them. While the save dialog was open, the phone paused qrdrop. If choosing
a location took more than about half a minute, the other device gave up and the
transfer failed.

Cancelling a receive now removes the unfinished file on Android, too. Before, it left an
empty file behind.

**The direct local-network connection checks the device it reached.** Someone else on the
network who could intercept the connection could pose as the other device and stall a
transfer. They could not read the file or change it, since it is encrypted either way.
The device that accepts the connection now proves it holds a secret that only the paired
device was sent. Also, one bad message from someone else on that connection could make the
receiving device fail a transfer that was still arriving whole by another route. It no
longer can. A version older than this one on the other end still connects, the way it did
before.

**Receiving works after the app has been in the background.** After about a minute out of
sight, for example behind the folder picker, every later receive used to fail with "Timed
out waiting for the other device" until the app was force-stopped. Android cuts a
background app off the network, and the signalling library gave up on every relay for good
once that had lasted long enough. Relays now reconnect as soon as a pairing needs them.

## 1.2.1 -- 2026-09-28

**No changes to the app.** This is 1.2.0 under a new number. Google Play never lets a
version code be used twice, and 1.2.0's was taken by an upload that was interrupted, so the
first Google Play release needs a number of its own. It is released everywhere, so that the
copy on Google Play has the same version as every other one. If you have 1.2.0, there is
nothing new here.

## 1.2.0 -- 2026-09-28

**Much faster between the app and another native device on the same Wi-Fi.** When the
other end is the qrdrop app or the command line, the file now moves over a direct
connection on the local network instead of WebRTC. Measured on a Realme phone with a
Windows desktop running the command line, a 128 MiB file went from 5.5 MB/s to 13.0
sending from the phone. Receiving went from 4.3 MB/s to 5.8, where Android's save path,
not the network, is now the limit. The file is encrypted exactly as before, and the connection is offered only after the four
symbols are confirmed. The Android and Linux apps accept the connection. The Windows and
macOS apps never listen, because that is where a firewall dialog would appear, but they
connect out to a phone or a Linux machine that does. Two Windows machines, and anything
paired with the website, stay on WebRTC. A phone offers every address it has on the
network, so a VPN running on it does not hide its Wi-Fi address from the other device. While the file is moving that
way, the connection badge on the transfer screen reads "Local network, direct".

**Sending from a phone is faster on that connection.** The progress bar used to redraw the
whole screen after every 16 KB of the file, and on a phone that was a real part of the time
spent per piece. It now redraws at most ten times a second. The same phone's sends to the
command line went from about 12 MB/s to a median of 15.5 over eight runs, with a wide spread
between runs.

**Beam's code fills the screen.** The sending screen used to stack a heading, a two-sentence
warning and three more lines under the animated code, and the code was what gave way, often
shrinking to its smallest size. The warning that Beam is not encrypted is now said once, in
full, before each end's decision: on a sheet after the sender picks a file, where Start
beaming is the only way to begin, and on the receiver's sheet before Accept saves anything.
The live screens carry a "Not encrypted" tag beside the filename instead. Tapping the code
enlarges it to the largest square the screen holds; tapping again, Back or Escape shrinks it.

**One of the pairing relays had moved.** relay.mostr.pub now redirects every connection to
relay.ditto.pub, which a WebSocket does not follow, so it had been tried and discarded on
every pairing. The app uses relay.ditto.pub directly.

**Small phones fit.** On a 360x640 screen, the smallest Android still ships, the send
screen's text scrolled by a couple of pixels. The spacing there is tighter now.

## 1.1.0 -- 2026-09-17

**A smaller Android download.** Each release now has an APK per processor type beside the
universal one, and the F-Droid repository offers a phone only its own: about 14 MB for a
typical phone instead of 45. The universal APK is still on the Release page for anyone not
sure which they need. 32-bit x86, which only emulators use, is no longer built.

**Android receives files.** 1.0.0 could send from Android and could not receive at
all — and it said the wrong thing about why: pressing Save created an empty file and
then reported that the save dialog had been closed. Two things were wrong, and a phone
found them one after the other. The save dialog hands back a `content://` address
rather than a path, which the app could not open; it now opens it through Android's
own content resolver. And Android's bridge between the app's page and its native half
cannot carry raw bytes, so the file's blocks now cross it as base64 there, while
Windows, macOS and Linux keep the faster raw path. Measured on a Realme phone running
Android 16: a 64 MiB file received at about 3.4 MB/s, byte-identical to the original,
with the sender and the phone computing the same verification digest.

*On some Android phones, take less than about 20 seconds to choose where to save.*
ColorOS (Oppo, Realme, OnePlus) freezes an app about 11 seconds after it leaves the
screen, and the save dialog counts as leaving it. A frozen phone cannot answer the
sender, and a sender that hears nothing for 30 seconds gives up. Measured on that
phone: saving after 2 or 20 seconds received the file whole, and saving after 45
seconds lost the sender. Taking 45 seconds with qrdrop allowed to run in the background
also received the file whole, because Android then wakes qrdrop briefly each time data
arrives.

**A receive whose sender has gone now says so.** If the sender left while the save
dialog was open, the app went on to show "Receiving, 0%" once a location was chosen,
and stayed there with nothing but Cancel. It now lands on "Transfer failed", says the
other device disconnected, and empties the file it had just created. On phones that
freeze apps in the background this was the usual way a slow choice showed up; the fix
is in the code the app shares with the website, so both get it.

**A file received on Android shows its real size in the Files app.** Every received
file was listed as 0 B there, and by anything else that asks Android's media index,
while the file itself was complete. Android indexed it at the moment the app opened it
for writing, before a byte had arrived, and was never asked to look again. The app now
asks, once the file is closed. This applies to files received over the network and by
Beam alike.

**A transfer could fail before it started, with "Out-of-order frame: expected 0, got
1".** Seen once on that phone receiving from the command line, and gone on the retry.
Two short messages that set a transfer up could leave in the wrong order when they
were sent at the same moment, and the receiving side rightly refuses that. They now
always leave in order. The fault was in the transfer code the app shares with the
website and the command line, so all three get the fix.

**A receive that fails says why.** If the app could not write to the place you chose,
it said the save dialog had been closed without choosing a location — which is how
Android's receive bug above stayed hidden. It now shows the real error, and the
sending device is told the transfer failed and why, rather than that it was declined.
And when something went wrong partway through, every piece of the file still on its
way failed again and replaced the message, so the reason on screen was almost never
the reason. The first failure now ends the receive, and it is the one you see.

**Cancel abandons the partial file.** Cancelling a receive used to close the
connection and keep what had arrived under the name you saved it as: 15.9 MB of a
64 MiB file, on the phone above. On Windows, macOS and Linux it is now deleted. On
Android it is emptied rather than deleted — the save dialog creates that document and
the app is not allowed to remove it — so a cancelled receive leaves an empty file
behind.

**A send whose receiver leaves partway through says so, and stops.** When the other
device cancelled or went away mid-file, the send kept going to nobody and then waited
forever for a reply: a command-line sender printed "Sent 64 MB of 64 MB" after that
phone cancelled and was still running two minutes later, and the app showed the
disconnect while the send carried on underneath it. It now ends at the next piece of
the file with "The other device disconnected", in the app, the website and the
command line alike.

**A finished send is no longer reported as a disconnect.** The receiving device sends
"done" and closes the connection, and both arrive in that order — but the "done"
still had to be decrypted when the close was handled, so a file that had arrived
whole could end on the sender with "The other device disconnected". Between two
command lines on one machine it happened on the first try. The sender now finishes
reading what has already arrived first, which also means a decline, or an error the
receiver reported just before closing, is shown as what it was.

## 1.0.0 -- 2026-09-11

**Packaged for the Microsoft Store, and 1.0.0 because of it.** This is the first
release built as an MSIX for the Microsoft Store, where Microsoft signs the copy it
serves — the only Windows build of qrdrop signed by anyone. The listing appears once
the Store has certified it. Nothing on this page changes: the installer and the zip
are still unsigned, and still say so below. The version goes from 0.1.0 straight to
1.0.0 because the Store will not carry a version beginning with 0, and a listing
showing a different number from this page would be worse than the jump.

**"They don't match" is a button now.** The verify screen asked whether both devices
showed the same four symbols and offered only "They match" and Cancel, so a mismatch
had nothing to press that meant what you were seeing. It now ends the pairing, says
that something is relaying between the two devices and that nothing about the file
left yours, and asks for a fresh code. Deliberately no retry: four symbols is 24
bits, which holds only at one attempt per code. Sender side for now.

**qrdrop is on F-Droid — this project's own repository, not f-droid.org.** Add
`https://share.stan-ely.com/fdroid/repo?fingerprint=889603b768cd2ca50f6c553086827880aa1aad5bbf0098a3028a7f1b7fd47582`
in F-Droid, Neo Store or Droid-ify once, and every later release turns up as an
ordinary update instead of an APK to find and sideload. It serves the same file
this Release does, signed with the same key: an app rebuilt by F-Droid would carry
F-Droid's certificate instead, which is not the one this site publishes for app
links, and a scanned pairing code would then open a browser tab rather than the
app with nothing anywhere to explain why. The fingerprint in that URL is what your
client pins, and it will not change. Android can still send and not yet receive.

**Shortcuts and the Quick Settings tile now work while the app is already open.**
They worked from cold and did nothing at all warm — the intent was recorded and then
sat there, unread, with the app in front of you. The web layer had been waiting for
the window to regain focus, and this webview never reports that it lost it: measured
on a device, a background-and-return produces no focus event, no visibility change,
and a page that believes it was visible the entire time. It checks on a short timer
instead. A shortcut arriving mid-transfer is still declined with a word about why,
rather than being saved up and sprung on you when the transfer ends.

**The app works in landscape, and now uses it.** Turning the phone sideways used to
draw the scanner panel and the camera frame over the top of the buttons, and cut the
heading and the encryption warning off the beam screen entirely. That is fixed — and
beyond fixed: the page title, "How it works" and the security disclosure share one
line instead of three, the card puts the camera or the code down the left at full
height with the words and buttons beside it, and beam's speed control sits next to
Cancel. The viewfinder went from 128 pixels to 258 on a 360-pixel-tall screen.
Nothing is hidden and nothing moved behind a tap. "Take a photo" is the one thing
that steps out of the way while the phone is sideways, and it comes straight back.

**Long-press the icon, or pull down the shade.** Two launcher shortcuts, "Scan a
code" and "Send a file", and a Quick Settings tile that opens straight onto the
scanner. Receiving starts with a code already on someone else's screen and a person
waiting, so the taps before the camera opens are spent while they wait; from the
shade it is one pull and one tap without leaving the app you were in.

Both travel the share sheet's own chain, carrying an action string where a share
carries a file — the activity writes a small file into the app cache, Rust takes and
deletes it, and the web layer starts the screen it names. One mechanism for both
entry points rather than a second one to keep in step. A shortcut that arrives while
a transfer is running is declined and says so, exactly as a share is.

**The back gesture no longer closes the app mid-transfer.** It did, silently, and
that was never a feature this app added — the gesture is the platform's and the
generated activity forwards it. The first press now says what a second one will do.
It cannot dismiss the SAS confirmation or beam's Accept.

**The screen stays awake while a transfer or a beam is running**, which matters most
on the mode where the phone is held up to another camera for minutes with nothing
touching it.

**The Android share sheet opens qrdrop.** Tapping Share in Photos or Files and
choosing qrdrop lands the file on the send screen with its own name on it, instead
of opening the app and picking the same file again by hand. It handles a share into
an app that is already running as well as a cold start — the activity is
`singleTask`, so a warm share never calls `onCreate`, and handling only the cold
path would have worked exactly once per launch.

The file is read through Tauri's asset protocol rather than `plugin-fs`, so it stays
disk-backed and the sender's existing 2 MiB block reads work on it unchanged. Going
through `plugin-fs` would have pulled the whole file into memory at ~2 MB/s first,
which is eight minutes and a gigabyte of heap for a 1 GB share before the first
frame goes out.

**The app installs from Homebrew and Scoop.** `brew install --cask
stan-ely/tap/qrdrop-app` on Apple silicon, `scoop install stan-ely/qrdrop-app` on
Windows; both are written by the release workflow and point at the same files the
Releases page carries. The name is `qrdrop-app` rather than `qrdrop` because the CLI
already holds that name in both places, and a formula and a cask sharing one token
makes `brew install qrdrop` resolve to the formula with only a warning.

The cask is Apple silicon only and refuses to install on Intel. One `.dmg` is built,
on an arm64 runner, so the alternative was not an Intel install but a broken one.
Its caveats repeat the unsigned-binary warning and the `xattr` line, because
`brew install --cask` quarantines what it installs and that dialog should not arrive
without explanation.

Windows releases now also carry `qrdrop-<version>-x86_64-windows.zip`, the same
binary the installer contains with no installer around it. It is what Scoop
installs, and it is a reasonable direct download for anyone who would rather not run
an unsigned setup program. Unlike the `.exe` it cannot fetch the Evergreen WebView2
runtime, which matters only on Windows older than 10 21H2.

## 0.1.0

The first release of the app. It is a shell around the same code the website
runs, which is the point: `src/` is shared verbatim, and the app exists to add
the three things a browser cannot give — a native file sink that is not bounded
by a download, a camera the OS trusts, and a `qrdrop:` link the system knows how
to open.

**What works, measured on real hardware rather than expected.** Windows and
macOS send and receive. A 3 MiB transfer from the Windows app to a phone browser
over one WiFi network went device to device with matching digests at both ends
and a "Local network" badge, so the bytes never left the LAN. The native sink
writes at ~40 MB/s where the obvious `plugin-fs` implementation managed ~2, and
a 1 GiB transfer now costs ~72 MB of heap rather than growing by the whole file.
Android sends: a 64 MiB file at 4.03 MB/s, after a read-ahead that took the same
transfer from about eleven minutes to 16.8 seconds.

**What does not work, stated plainly rather than left to be discovered.**

*Android cannot receive.* Its save dialog returns a `content://` URI from the
Storage Access Framework and the sink opens a filesystem path, so the write
fails immediately. Android can send to anything; receiving needs the browser or
another device for now.

*Linux has no WebRTC transfer.* WebKitGTK ships no `RTCPeerConnection`, so the
Linux build pairs and then cannot open a peer connection. Beam — the offline
mode that moves a file as a sequence of QR codes across a camera, with no
network at all — works there, and so does the CLI.

*iOS is not here.* It compiles on every change and is proven to link, but
shipping it needs an Apple Developer account, which this project does not have.

**Signing, and what it means for these files.** The Android APK is signed with a
release key. Everything else is not: macOS will refuse the `.dmg` until it is
released from quarantine, and Windows SmartScreen will warn about the installer.
Those warnings are correct and you should read them — an unsigned build is one
whose publisher no one has checked, and a tool that asks you to trust a peer is
the wrong place to learn to click through that dialog. The release notes carry
the exact incantation for each, and the checksums to verify against.

Signing the APK does one further thing worth naming: its certificate fingerprint
is what `.well-known/assetlinks.json` has been waiting for since deep links were
added, so a scanned pairing code can open the installed app rather than bouncing
into a browser.
