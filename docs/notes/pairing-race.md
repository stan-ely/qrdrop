# The pairing network race

Found 2026-11-03, while chasing a CI flake. Steps 1 and 2 are built; see Status.
This file is the design and its tracking document. When the fix ships, the behaviour moves
into `docs/protocol.md` and the invariant into CLAUDE.md, and this file records only how it
was found.

## Status

| Step | State | Notes |
|---|---|---|
| Stopgap: session tests on one network | done, then undone in step 3 | `config` in `crates/qrdrop-session/tests/session.rs` pinned Nostr while the race was open |
| Reproduction | done | `both_sides_of_a_raced_pairing_keep_the_same_network`; with the guest's wait taken out it fails in its first or second round |
| 1. Hosts send a pick | built, awaiting release | `HKDF(ECDH, salt=secret, "pick")`, 16 bytes, base64url text on the `pick` action to the paired peer; `Pairing::pick` / `session.pick`, in `test/vectors/session.json`. New senders passed interop against the 0.7.0 Node and Rust receivers, all four pairings, over the public relays |
| 2. Guests follow the pick | built, awaiting release | only when the latched host committed, so an old host costs no wait (**Compatibility**). `joinVia` in room.js and `Attempt::run` in pair.rs; a pick that does not match is dropped. JS: `test/room.test.mjs` forces opposite finishing orders on two fake networks. Rust: `a_guest_waits_for_the_pick_of_a_host_that_committed` |
| 3. Unpin the tests, docs | done | the reproduction is no longer ignored, and `config` races both networks again (12 runs of the file clean on Windows); `docs/protocol.md` describes the pick |

## The bug

`open_room` (`crates/qrdrop-session/src/pair.rs`) and `openRoom` (`src/transport/room.js`,
`Promise.any`) join every network at once, Nostr and BitTorrent. Each attempt makes its own
ECDH keypair, sends its public key when a peer joins, and wins on the first key it receives.
Each side then keeps **its own** first winner and leaves the rest.

Nothing makes the two sides agree. When both networks finish within a few milliseconds of
each other, the host can keep Nostr while the guest keeps BitTorrent. Then:

- **The SASes differ.** They are derived from the session keys, and each network's attempt
  had its own keypair. Both people see a mismatch that no attacker caused.
- **The transfer goes nowhere.** Each side sends into a room the other has just left, and
  the session hangs until a timeout.

The first is the worse one. A mismatch caused by nothing teaches people that a mismatch is
flakiness, which is the lesson the SAS rules (CLAUDE.md, "the SAS gets one roll per
secret") exist to prevent.

## How it was found and measured

The `rust` job failed in 3 of the last 60 `ci` runs, each time in a different session test,
and each time as a timeout or a SAS assertion. Under WSL the whole of `tests/session.rs`
failed 3 runs in 20. A probe that printed which network each side kept found, over 25 runs
(275 pairings), exactly one pairing where host and guest kept different networks. That was
the only run that failed.

It needs load. The stand-in relay serves both networks from one socket, so both finish
almost together, and the order then depends on scheduling. 1000 pairings one after another
on an idle Windows machine never showed it; 24 at once show it in the first round, on
Windows and under WSL. In the field the two networks are separate services with very
different latencies, so it should be much rarer. It is not impossible, and it applies to
every pairing between any two implementations, because the JS and the Rust have the same
design.

## The fix: the host picks, and says so

The host keeps its first winner, as today, and then sends a **pick** on that room: a
message that says "this network". The guest keeps every attempt that completes until a pick
arrives on one of them, then keeps that one and leaves the rest. A guest that sees its own
first winner picked behaves exactly as it does now.

Three properties the pick needs:

- **It arrives before the SAS is shown.** The guest's `open_room` returns only once it
  knows which room it is in, so the SAS it shows comes from the session the host is in.
- **It is authenticated by the session it names.** It is keyed from that attempt's session
  key, so a stranger with the code can name only a session they hold themselves. A stranger
  who keyed in is a man in the middle, and the SAS already catches that. A pick that fails
  its check is dropped, never fatal, for the reason "authenticate, then trust" gives.
- **It stays outside the control index space.** Control index 0 is the first frame after
  the confirm, and both ends rely on it. The pick is its own tryst action, sent before
  either side's session starts.

**Rejected: one keypair per `open_room` instead of one per network.** It makes the SAS agree
whichever network each side kept, because the ECDH would then not depend on the network.
It leaves the delivery half broken: the sides would still be in different rooms. Fixing
that half without a pick means the guest sending on every room it holds, and a room it
adopts late misses the frames it already sent elsewhere, which the host would read as a
fatal out-of-order frame. It would also change an invariant (CLAUDE.md, "one keypair per
`joinVia` call") for no gain once the pick exists.

**Rejected: pinning everyone to one network.** It removes the reason the race exists, which
is that one network or the other is often down or blocked.

## Compatibility

- **A new host and an old guest.** The old guest has no handler for the pick and ignores
  it, so it behaves as it does today. This is why step 1 can ship alone.
- **An old host and a new guest.** The old host never sends a pick. This was going to need
  a fallback, a short wait with no pick and then the first winner, which would have made
  every pairing with an old host slower and is why step 2 was to wait a release.

  The SAS commitment answered it instead. A host from the release that sends picks also
  sends `ecdh-commit` before its key, and an older one sends a bare key. So the commitment
  is the capability flag this section once asked for: a guest latched on a host that
  committed waits for its pick, and one latched on a bare key keeps the first winner at
  once, with no timeout. Steps 1 and 2 can then ship together.

## What changes where

- `crates/qrdrop-session/src/pair.rs`: the host sends the pick after its winner; the guest's
  loop waits for one. Losers still leave in the background.
- `src/transport/room.js`: the same, but the wait is in `joinVia` rather than `openRoom`:
  a guest's attempt resolves only once its pick arrives, so `Promise.any` needed no change
  and takes the attempt the host is in. `pair.rs` does the same in `Attempt::run`.
- `test/room.test.mjs` and `tests/session.rs`: the ignored reproduction comes back on, and
  `config` goes back to racing both networks.
- `docs/protocol.md`: the pick, under pairing.
