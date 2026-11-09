//! The offline rendezvous's four messages: a port of `src/core/rendezvous.js`,
//! which carries the reasoning, and `test/vectors/rendezvous.json` holds the
//! two to the same bytes.
//!
//! In short: a listener on the local network is open to anyone there before
//! pairing, so every message proves the code under an HMAC key derived from
//! it, and nothing latches on a message that does not verify. A stranger
//! costs a handshake slot and nothing else, where a listener that latched on
//! the first key to arrive would let them force a SAS mismatch and spend the
//! secret's one roll. And the dialler sends only a commitment to its key until
//! the listener has sent its own, so a man in the middle who holds the code
//! cannot see one key and then grind the other until the two SASes match.
//!
//! ```text
//! 1. listener -> dialler  hello   n                                     16
//! 2. dialler -> listener  commit  C || HMAC("commit"  || n || C)        64
//! 3. listener -> dialler  listen  L || HMAC("listen2" || n || C || L)   97
//! 4. dialler -> listener  reveal  D || HMAC("reveal"  || n || D || L)   97
//! ```
//!
//! `C` is [`crate::commitment`] of `D`, and a listener checks the revealed `D`
//! against it as well as the MAC. This is version 2 (the locator's version
//! byte); version 1 is gone from both ends, for the reason the JS gives.
//!
//! The `open_*` methods answer `None` for anything that does not verify and
//! never error: a stranger is the expected case on a shared network. The
//! comparison is `hmac`'s `verify_slice`, which is constant-time.

use std::fmt;

use hmac::{Hmac, Mac};
use rand_core::{OsRng, RngCore};
use sha2::Sha256;

use crate::pairing::{COMMITMENT_BYTES, PUBLIC_KEY_BYTES, commitment};

pub const NONCE_BYTES: usize = 16;
pub const MAC_BYTES: usize = 32;
/// Message 2: the dialler's commitment and its MAC.
pub const COMMIT_BYTES: usize = COMMITMENT_BYTES + MAC_BYTES;
/// Messages 3 and 4: a public key and its MAC.
pub const KEYED_BYTES: usize = PUBLIC_KEY_BYTES + MAC_BYTES;

pub type Nonce = [u8; NONCE_BYTES];
pub type PublicKey = [u8; PUBLIC_KEY_BYTES];
/// A [`crate::commitment`].
pub type Commitment = [u8; COMMITMENT_BYTES];

const COMMIT: &[u8] = b"commit";
const LISTEN: &[u8] = b"listen2";
const REVEAL: &[u8] = b"reveal";

/// A fresh nonce, for the hello.
pub fn nonce() -> Nonce {
    let mut n = [0u8; NONCE_BYTES];
    OsRng.fill_bytes(&mut n);
    n
}

/// The HMAC key, from [`crate::Secret::rendezvous_key`].
#[derive(Clone)]
pub struct RendezvousKey([u8; 32]);

impl fmt::Debug for RendezvousKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("RendezvousKey(..)")
    }
}

impl RendezvousKey {
    pub(crate) fn from_bytes(bytes: [u8; 32]) -> Self {
        RendezvousKey(bytes)
    }

    #[cfg(test)]
    pub(crate) fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }

    fn mac(&self, parts: &[&[u8]]) -> Hmac<Sha256> {
        let mut m =
            <Hmac<Sha256> as Mac>::new_from_slice(&self.0).expect("HMAC takes a key of any length");
        for p in parts {
            m.update(p);
        }
        m
    }

    fn seal_keyed(&self, key: &PublicKey, parts: &[&[u8]]) -> [u8; KEYED_BYTES] {
        let mut out = [0u8; KEYED_BYTES];
        out[..PUBLIC_KEY_BYTES].copy_from_slice(key);
        out[PUBLIC_KEY_BYTES..].copy_from_slice(&self.mac(parts).finalize().into_bytes());
        out
    }

    /// Message 2: the dialler's commitment to its key, and its proof of the
    /// code. The key itself goes out only in message 4.
    pub fn seal_commit(&self, nonce: &Nonce, dial: &PublicKey) -> [u8; COMMIT_BYTES] {
        let c = commitment(dial);
        let mut out = [0u8; COMMIT_BYTES];
        out[..COMMITMENT_BYTES].copy_from_slice(&c);
        out[COMMITMENT_BYTES..]
            .copy_from_slice(&self.mac(&[COMMIT, nonce, &c]).finalize().into_bytes());
        out
    }

    /// The listener's check of message 2: the dialler's commitment, or `None`
    /// for anyone who does not hold the code.
    pub fn open_commit(&self, nonce: &Nonce, message: &[u8]) -> Option<Commitment> {
        if message.len() != COMMIT_BYTES {
            return None;
        }
        let (c, tag) = message.split_at(COMMITMENT_BYTES);
        let c: Commitment = c.try_into().ok()?;
        self.mac(&[COMMIT, nonce, &c])
            .verify_slice(tag)
            .ok()
            .map(|()| c)
    }

    /// Message 3, the listener's key, bound to the dialler's commitment, and
    /// sent before the dialler's key is on the wire.
    pub fn seal_listen(
        &self,
        nonce: &Nonce,
        dial: &Commitment,
        listen: &PublicKey,
    ) -> [u8; KEYED_BYTES] {
        self.seal_keyed(listen, &[LISTEN, nonce, dial, listen])
    }

    /// The dialler's check of message 3: the listener's key, or `None`.
    pub fn open_listen(
        &self,
        nonce: &Nonce,
        dial: &Commitment,
        message: &[u8],
    ) -> Option<PublicKey> {
        let (listen, tag) = split_keyed(message)?;
        self.mac(&[LISTEN, nonce, dial, &listen])
            .verify_slice(tag)
            .ok()
            .map(|()| listen)
    }

    /// Message 4: the dialler's key, now that the listener is bound to its
    /// own, and its agreement on both.
    pub fn seal_reveal(
        &self,
        nonce: &Nonce,
        dial: &PublicKey,
        listen: &PublicKey,
    ) -> [u8; KEYED_BYTES] {
        self.seal_keyed(dial, &[REVEAL, nonce, dial, listen])
    }

    /// The listener's check of message 4: the dialler's key, if it is the one
    /// committed to and the MAC holds. Only after this may it show a SAS.
    pub fn open_reveal(
        &self,
        nonce: &Nonce,
        committed: &Commitment,
        listen: &PublicKey,
        message: &[u8],
    ) -> Option<PublicKey> {
        let (dial, tag) = split_keyed(message)?;
        self.mac(&[REVEAL, nonce, &dial, listen])
            .verify_slice(tag)
            .ok()?;
        (commitment(&dial) == *committed).then_some(dial)
    }
}

fn split_keyed(message: &[u8]) -> Option<(PublicKey, &[u8])> {
    if message.len() != KEYED_BYTES {
        return None;
    }
    let (key, tag) = message.split_at(PUBLIC_KEY_BYTES);
    Some((key.try_into().ok()?, tag))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Secret;

    fn setup() -> (RendezvousKey, Nonce, PublicKey, PublicKey) {
        (
            Secret::generate().rendezvous_key(),
            nonce(),
            [1; PUBLIC_KEY_BYTES],
            [2; PUBLIC_KEY_BYTES],
        )
    }

    #[test]
    fn the_four_messages_go_round() {
        let (k, n, d, l) = setup();
        let c = k.open_commit(&n, &k.seal_commit(&n, &d)).unwrap();
        assert_eq!(c, commitment(&d));
        assert_eq!(k.open_listen(&n, &c, &k.seal_listen(&n, &c, &l)), Some(l));
        assert_eq!(
            k.open_reveal(&n, &c, &l, &k.seal_reveal(&n, &d, &l)),
            Some(d)
        );
    }

    /// The defence against grinding: the dialler's first keyed message
    /// carries no key, so whoever answers it has to commit to L blind.
    #[test]
    fn the_dialler_key_is_not_in_the_commit() {
        let (k, n, d, _) = setup();
        let commit = k.seal_commit(&n, &d);
        assert_eq!(commit.len(), COMMIT_BYTES);
        assert!(commit.len() < PUBLIC_KEY_BYTES);
    }

    /// A reveal of any key but the committed one does not latch, even with a
    /// MAC that holds: that is a man in the middle who ground a new key after
    /// seeing L.
    #[test]
    fn a_reveal_of_another_key_is_refused() {
        let (k, n, d, l) = setup();
        let c = commitment(&d);
        let other = [9; PUBLIC_KEY_BYTES];
        assert_eq!(
            k.open_reveal(&n, &c, &l, &k.seal_reveal(&n, &other, &l)),
            None
        );
    }

    #[test]
    fn a_dialler_without_the_code_is_refused() {
        let (k, n, d, _) = setup();
        let stranger = Secret::generate().rendezvous_key();
        assert_eq!(k.open_commit(&n, &stranger.seal_commit(&n, &d)), None);
    }

    #[test]
    fn a_commit_replayed_from_another_connection_does_not_latch() {
        let (k, n, d, _) = setup();
        assert_eq!(k.open_commit(&nonce(), &k.seal_commit(&n, &d)), None);
    }

    #[test]
    fn a_value_swapped_on_the_path_fails_in_either_direction() {
        let (k, n, d, l) = setup();
        let c = commitment(&d);
        let other = [9; PUBLIC_KEY_BYTES];
        let mut commit = k.seal_commit(&n, &d);
        commit[0] ^= 1;
        assert_eq!(k.open_commit(&n, &commit), None);
        let mut listen = k.seal_listen(&n, &c, &l);
        listen[..PUBLIC_KEY_BYTES].copy_from_slice(&other);
        assert_eq!(k.open_listen(&n, &c, &listen), None);
        assert_eq!(
            k.open_listen(&n, &commitment(&other), &k.seal_listen(&n, &c, &l)),
            None
        );
        assert_eq!(
            k.open_reveal(&n, &c, &other, &k.seal_reveal(&n, &d, &l)),
            None
        );
    }

    #[test]
    fn no_message_reflects_back_as_another() {
        let (k, n, d, l) = setup();
        let c = commitment(&d);
        // A listen and a reveal are the same shape; the labels keep them apart.
        assert_eq!(k.open_reveal(&n, &c, &l, &k.seal_listen(&n, &c, &d)), None);
        assert_eq!(k.open_listen(&n, &c, &k.seal_reveal(&n, &d, &l)), None);
    }

    #[test]
    fn a_message_of_the_wrong_length_is_refused() {
        let (k, n, d, l) = setup();
        let c = commitment(&d);
        let commit = k.seal_commit(&n, &d);
        assert_eq!(k.open_commit(&n, &commit[..COMMIT_BYTES - 1]), None);
        assert_eq!(k.open_commit(&n, &[]), None);
        // A first-version dial, 97 bytes, is refused on its length alone.
        assert_eq!(k.open_commit(&n, &[0; KEYED_BYTES]), None);
        assert_eq!(k.open_listen(&n, &c, &[0; KEYED_BYTES + 1]), None);
        assert_eq!(k.open_reveal(&n, &c, &l, &[0; MAC_BYTES]), None);
    }
}
