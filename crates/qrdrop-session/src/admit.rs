//! Which connections a listener runs its handshake on, shared by every
//! listener that is open to a whole network before anyone has paired: the
//! fast path's (`lan.rs`), the offline rendezvous's (`rendezvous.rs`), and the
//! app's relay (`app/src-tauri/src/lan.rs`). JS keeps the same rules in
//! `node/lan-server.js` and `acceptRendezvous` (`transport/rendezvous.js`).
//!
//! **At the limit the oldest handshake is cut, never the newcomer refused.**
//! Refusing the newcomer was the first design, and it handed the port to
//! anyone on the Wi-Fi: 32 silent connections, each reopened as it timed out,
//! and the real dialler arrived into a full house every time. On a network
//! with no internet that is offline pairing failing outright. With eviction a
//! stranger has to replace the whole table inside the few milliseconds an
//! honest handshake takes, and [`PER_SOURCE_HANDSHAKES`] makes that need many
//! addresses rather than one.
//!
//! **A failed `accept()` is one connection's trouble, not the listener's.**
//! The loops used to end on the first error, and accept fails per connection
//! whenever a client resets a queued connection before it is taken
//! (`ECONNABORTED`, `WSAECONNRESET`): one SYN, ACK, RST from anyone on the
//! network closed the port. [`ACCEPT_BACKOFF`] keeps a persistent error, such
//! as running out of descriptors, from becoming a busy loop.

use std::collections::VecDeque;
use std::future::Future;
use std::net::IpAddr;
use std::time::Duration;

use futures_util::future::{AbortHandle, Abortable};

/// Handshakes a listener runs at once.
pub const MAX_HANDSHAKES: usize = 32;
/// Of those, how many one source address may hold; past it a newcomer from
/// that address is refused. Eight because an honest fast-path dialler opens
/// one connection per offered address, up to `lan::MAX_ADDRS`, and every one
/// of them can reach the same listener from the same source.
pub const PER_SOURCE_HANDSHAKES: usize = 8;
/// How long a listener waits after a failed `accept()` before the next.
pub const ACCEPT_BACKOFF: Duration = Duration::from_millis(50);

/// The handshakes a listener is running, oldest first.
pub struct Admission {
    held: VecDeque<(u64, IpAddr, AbortHandle)>,
    next: u64,
    limit: usize,
    per_source: usize,
}

impl Default for Admission {
    fn default() -> Self {
        Admission::new(MAX_HANDSHAKES, PER_SOURCE_HANDSHAKES)
    }
}

impl Admission {
    pub fn new(limit: usize, per_source: usize) -> Self {
        Admission {
            held: VecDeque::new(),
            next: 0,
            limit: limit.max(1),
            per_source: per_source.max(1),
        }
    }

    /// Admit a handshake from `from`, cutting the oldest if the table is
    /// full, or `None` when `from` already holds its share. The future that
    /// comes back resolves with this admission's id and the handshake's
    /// output, or `None` if it was cut; hand the id to [`finished`] then.
    ///
    /// [`finished`]: Admission::finished
    pub fn admit<F: Future>(
        &mut self,
        from: IpAddr,
        handshake: F,
    ) -> Option<impl Future<Output = (u64, Option<F::Output>)> + use<F>> {
        if self.held.iter().filter(|(_, ip, _)| *ip == from).count() >= self.per_source {
            return None;
        }
        if self.held.len() >= self.limit
            && let Some((_, _, oldest)) = self.held.pop_front()
        {
            oldest.abort();
        }
        let (handle, registration) = AbortHandle::new_pair();
        let id = self.next;
        self.next += 1;
        self.held.push_back((id, from, handle));
        let cut = Abortable::new(handshake, registration);
        Some(async move { (id, cut.await.ok()) })
    }

    /// A handshake has ended, however it ended.
    pub fn finished(&mut self, id: u64) {
        self.held.retain(|(i, _, _)| *i != id);
    }

    /// How many are running.
    pub fn len(&self) -> usize {
        self.held.len()
    }

    pub fn is_empty(&self) -> bool {
        self.held.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::stream::{FuturesUnordered, StreamExt};
    use std::net::Ipv4Addr;

    fn ip(n: u8) -> IpAddr {
        IpAddr::V4(Ipv4Addr::new(10, 0, 0, n))
    }

    #[tokio::test]
    async fn at_the_limit_the_oldest_is_cut_and_the_newcomer_runs() {
        let mut slots = Admission::new(2, 8);
        let mut running = FuturesUnordered::new();
        // Two that never finish, then a third that would at once.
        let shake = |n: u8| async move {
            if n < 3 {
                futures_util::future::pending::<()>().await;
            }
            n
        };
        for n in 1..=3 {
            running.push(slots.admit(ip(n), shake(n)).unwrap());
        }
        let mut ended = Vec::new();
        for _ in 0..2 {
            let (id, out) = running.next().await.unwrap();
            slots.finished(id);
            ended.push((id, out));
        }
        ended.sort();
        // Id 0, the oldest, was cut; id 2, the newcomer, finished.
        assert_eq!(ended, vec![(0, None), (2, Some(3))]);
        assert_eq!(slots.len(), 1);
    }

    #[tokio::test]
    async fn one_address_holds_no_more_than_its_share() {
        let mut slots = Admission::new(32, 2);
        let a = slots.admit(ip(1), async {}).unwrap();
        let b = slots.admit(ip(1), async {}).unwrap();
        assert!(slots.admit(ip(1), async {}).is_none());
        assert!(slots.admit(ip(2), async {}).is_some());
        let (id, _) = a.await;
        slots.finished(id);
        assert!(slots.admit(ip(1), async {}).is_some(), "a finished slot is free again");
        drop(b);
    }
}
