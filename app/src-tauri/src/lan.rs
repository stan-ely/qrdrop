//! The app's listening end of the local-network fast path
//! (src/transport/lan.js), for the one thing a webview cannot do: accept a
//! connection.
//!
//! `lan_listen` binds two sockets: one on every interface, for the peer, and
//! one on 127.0.0.1, for this app's own page. Each takes the first WebSocket
//! whose first message is the session's token, and stops listening once it has
//! it. Then this task forwards whole messages between the two until either
//! side closes, and ACKs the page once both have arrived. Nothing here parses
//! a frame, sees a key or holds plaintext. The frames are sealed end to end,
//! the token is the only secret Rust is handed, and it authorises one
//! connection.
//!
//! WHY A RELAY AND NOT IPC. The page could hand Rust its frames through
//! `invoke`, and Rust could write them to a raw socket. On Android an invoke's
//! body travels as base64 inside JSON (src/sink.rs has that finding), and
//! nothing carries bytes from Rust back to a page at all, so the fast path would
//! give back its own speed to get there. The page's WebSocket to 127.0.0.1 is
//! plain TCP. Measured on the phone (app/CAPABILITIES.md, "The Rust relay, on
//! both ends"): forwarding through this shape cost nothing measurable against a
//! direct connection.
//!
//! THE ANSWER. The peer is owed proof that it reached this relay and not
//! whoever took its connection, so a peer that presents the token followed by
//! `KEYED` gets the offer's answer back instead of ACK (src/transport/lan.js,
//! "THE ANSWER"). The page generates the answer with the token and hands both
//! here. A peer that sends the bare token is an older build, and gets ACK.
//!
//! WHY THE PAGE PRESENTS THE TOKEN TOO. The local port is reachable by every
//! process on this machine. A local process that got there first would sit
//! between the page and its peer: it could not read or forge a frame, but it
//! could swallow the transfer. Asking the page for the token costs nothing and
//! closes that.
//!
//! One transfer at a time, like `SinkState`, so one slot: a second
//! `lan_listen` aborts the first.
//!
//! OFFLINE PAIRING. `offline_listen` is the same relay for a different
//! question (docs/notes/offline-pairing.md). The fast path's listener is
//! proved by a token the page hands Rust, so Rust can decide which
//! connection is the peer. The offline listener is proved by the rendezvous,
//! which is keyed on the secret, and Rust is never handed that. So this one
//! decides nothing: it hands the page every connection that arrives, each on
//! a page socket of its own, and the page runs the handshake on each and keeps
//! the first that proves the code (`acceptRendezvous` in
//! src/transport/rendezvous.js). The page still presents the token on each of
//! its sockets, for the local-process reason above.

use std::collections::VecDeque;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

/// The listener's answer to a good token. Mirrors `ACK` in src/transport/lan.js.
const ACK: u8 = 0x06;
/// After the token, from a peer that holds the answer. Mirrors `KEYED`.
const KEYED: u8 = 0x01;
const TOKEN_BYTES: usize = 16;

/// How long one connection gets to present its token.
const HANDSHAKE: Duration = Duration::from_secs(5);
/// Handshakes run at once. They used to run one at a time, and a stranger
/// who connected and said nothing held the port for HANDSHAKE, longer than
/// the peer waits to be answered, so the peer never got in.
const MAX_HANDSHAKES: usize = qrdrop_session::admit::MAX_HANDSHAKES;

/// Whether listening is quiet here. Mirrors node/lan.js for the CLI: Android
/// and Linux have no per-application prompt for an inbound connection. Windows
/// Defender Firewall asks on the first listen, and so does macOS's application
/// firewall for an app that, like this one, is unsigned. So on those two the
/// app says 'prompt', never listens, and dials out instead, which prompts
/// nobody.
const MODE: &str = if cfg!(any(target_os = "android", target_os = "linux")) {
    "quiet"
} else {
    "prompt"
};

#[derive(Default)]
pub struct LanState(Mutex<Option<tauri::async_runtime::JoinHandle<()>>>);

/// The offline listener's accept loop. Only the loop: each connection it has
/// handed the page runs in a task of its own, so stopping the listener once
/// one has won does not cut the session riding it.
///
/// Each listener has an id, and `offline_close` names the one it means:
/// the page closes a listener when its session ends, which can be after the
/// next send has bound another, and a close that stopped whichever was
/// current would take that one down instead.
#[derive(Default)]
pub struct OfflineState(Mutex<(u32, Option<tauri::async_runtime::JoinHandle<()>>)>);

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineListening {
    id: u32,
    #[serde(flatten)]
    listening: Listening,
}

/// Most addresses a locator carries. Mirrors `LOCATOR_ADDRESSES` in
/// src/transport/rendezvous.js and qrdrop-protocol's locator.
const LOCATOR_ADDRESSES: usize = 4;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listening {
    port: u16,
    local_port: u16,
    addrs: Vec<String>,
}

#[tauri::command]
pub fn lan_mode() -> &'static str {
    MODE
}

#[tauri::command]
pub async fn lan_listen(
    state: tauri::State<'_, LanState>,
    token: String,
    answer: Option<String>,
) -> Result<Listening, String> {
    let token = parse_token(&token)?;
    let answer = answer.as_deref().map(parse_token).transpose()?;
    let lan = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).await.map_err(|e| e.to_string())?;
    let local = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.map_err(|e| e.to_string())?;
    let listening = Listening {
        port: lan.local_addr().map_err(|e| e.to_string())?.port(),
        local_port: local.local_addr().map_err(|e| e.to_string())?.port(),
        addrs: offered_addresses(),
    };
    let task = tauri::async_runtime::spawn(relay(lan, local, token, answer));
    if let Some(previous) = state.0.lock().unwrap().replace(task) {
        previous.abort();
    }
    Ok(listening)
}

/// Binds the offline listener: every interface for the peer, 127.0.0.1 for
/// the page, and the addresses that go in the locator. Binding before the
/// code is shown is the point, since the code says where this is.
#[tauri::command]
pub async fn offline_listen(
    state: tauri::State<'_, OfflineState>,
    token: String,
) -> Result<OfflineListening, String> {
    let token = parse_token(&token)?;
    let lan = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).await.map_err(|e| e.to_string())?;
    let local = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.map_err(|e| e.to_string())?;
    let mut addrs = offered_addresses();
    addrs.truncate(LOCATOR_ADDRESSES);
    let listening = Listening {
        port: lan.local_addr().map_err(|e| e.to_string())?.port(),
        local_port: local.local_addr().map_err(|e| e.to_string())?.port(),
        addrs,
    };
    let task = tauri::async_runtime::spawn(hand_over(lan, local, token));
    let mut slot = state.0.lock().unwrap();
    slot.0 = slot.0.wrapping_add(1);
    if let Some(previous) = slot.1.replace(task) {
        previous.abort();
    }
    Ok(OfflineListening { id: slot.0, listening })
}

/// Stops taking connections. The page calls it once a pairing has won, or
/// the session ended without one, and either way the winner's link is
/// untouched: it runs in its own task.
#[tauri::command]
pub fn offline_close(state: tauri::State<'_, OfflineState>, id: u32) {
    let mut slot = state.0.lock().unwrap();
    if slot.0 != id {
        return;
    }
    if let Some(task) = slot.1.take() {
        task.abort();
    }
}

/// Stops a listener nobody reached. After both ends have arrived the page
/// ends the link by closing its own socket, which ends the relay task.
#[tauri::command]
pub fn lan_close(state: tauri::State<'_, LanState>) {
    if let Some(task) = state.0.lock().unwrap().take() {
        task.abort();
    }
}

fn parse_token(hex: &str) -> Result<[u8; TOKEN_BYTES], String> {
    if hex.len() != TOKEN_BYTES * 2 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("lan_listen: malformed token".into());
    }
    let mut token = [0u8; TOKEN_BYTES];
    for (i, byte) in token.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).map_err(|e| e.to_string())?;
    }
    Ok(token)
}

/// Most addresses one offer carries. Mirrors `MAX_ADDRS` in
/// src/transport/lan.js, which drops any past it, so a ninth would never be
/// dialled.
const MAX_ADDRS: usize = 8;

/// This machine's private IPv4 addresses, for the offer: the default route's
/// first, then every other interface's. The peer dials them all at once and
/// keeps whichever answers (`dial` in src/transport/lan.js), so an address
/// that leads nowhere costs one failed connect and nothing else.
///
/// Every interface and not only the default route's, because the default
/// route is exactly the wrong one on a phone running a VPN: it goes through
/// the tunnel, whose address is often private (10.x), so that address alone
/// was offered and the Wi-Fi one the peer could reach never was, and the
/// session stayed on WebRTC without a word. src/node/lan-server.js has always
/// offered every interface.
fn offered_addresses() -> Vec<String> {
    offer_list(default_route_address(), interface_addresses())
}

/// The filter, kept apart from the OS calls so a desktop host can test it.
/// Private only, as `parseOffer` on the other end demands. A mobile-data
/// address is CGNAT and not private, so a phone with no Wi-Fi offers nothing
/// and the session stays on WebRTC, which is the right answer for that phone.
fn offer_list(primary: Option<Ipv4Addr>, all: Vec<Ipv4Addr>) -> Vec<String> {
    let mut out: Vec<Ipv4Addr> = Vec::new();
    for ip in primary.into_iter().chain(all) {
        if ip.is_private() && !out.contains(&ip) {
            out.push(ip);
        }
    }
    out.truncate(MAX_ADDRS);
    out.into_iter().map(|ip| ip.to_string()).collect()
}

/// The address the routing table would use to reach the internet, the
/// likeliest to work and so first in the offer. A connected UDP socket sends
/// nothing: `connect` only asks the routing table, and 192.0.2.1 is
/// TEST-NET-1, reserved never to be routed anywhere real.
fn default_route_address() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) => Some(ip),
        IpAddr::V6(_) => None,
    }
}

/// Every up interface's IPv4 address, through `getifaddrs`. libc is already
/// in the build through tokio, and bionic has had `getifaddrs` since API 24,
/// which is this app's minSdk. Unix only: the relay listens on Android and
/// Linux alone (`MODE`), so elsewhere the default route is all there is.
#[cfg(unix)]
fn interface_addresses() -> Vec<Ipv4Addr> {
    let mut out = Vec::new();
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `head` with a list that is only read here and
    // then handed back to freeifaddrs exactly once. Each ifa_addr is checked
    // for null and for AF_INET before it is read as a sockaddr_in.
    unsafe {
        if libc::getifaddrs(&mut head) != 0 {
            return out;
        }
        let mut cursor = head;
        while let Some(ifa) = cursor.as_ref() {
            let up = ifa.ifa_flags & (libc::IFF_UP as libc::c_uint) != 0;
            if up
                && !ifa.ifa_addr.is_null()
                && (*ifa.ifa_addr).sa_family as libc::c_int == libc::AF_INET
            {
                let sin = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                out.push(Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr)));
            }
            cursor = ifa.ifa_next;
        }
        libc::freeifaddrs(head);
    }
    out
}

#[cfg(not(unix))]
fn interface_addresses() -> Vec<Ipv4Addr> {
    Vec::new()
}

/// No early exit, so how long a comparison takes says nothing about how much
/// of a guessed token was right. Mirrors `equalBytes` in lan.js.
fn same_token(candidate: &[u8], token: &[u8; TOKEN_BYTES]) -> bool {
    candidate.len() == TOKEN_BYTES && candidate.iter().zip(token).fold(0u8, |d, (a, b)| d | (a ^ b)) == 0
}

/// How `authenticated` answers a connection that presents the token.
#[derive(Clone, Copy)]
enum Reply {
    /// The page, whose answer waits until its peer has arrived too.
    Later,
    /// The peer, owed one at once: the answer if it asked with KEYED and
    /// this side has one, ACK otherwise.
    Now(Option<[u8; TOKEN_BYTES]>),
}

/// Takes connections, up to MAX_HANDSHAKES at once and `per_source` from one
/// address, until one presents the token, and returns it. At the limit the
/// oldest handshake is cut for the newcomer (qrdrop_session's `admit` says
/// why it is not the newcomer that is refused).
async fn authenticated(
    listener: &TcpListener,
    token: [u8; TOKEN_BYTES],
    reply: Reply,
    per_source: usize,
) -> Option<WebSocketStream<TcpStream>> {
    use futures_util::stream::FuturesUnordered;
    use qrdrop_session::admit::{ACCEPT_BACKOFF, Admission};

    let mut slots = Admission::new(MAX_HANDSHAKES, per_source);
    let mut pending = FuturesUnordered::new();
    loop {
        tokio::select! {
            r = listener.accept() => {
                let Ok((tcp, from)) = r else {
                    tokio::time::sleep(ACCEPT_BACKOFF).await;
                    continue;
                };
                let shake = tokio::time::timeout(HANDSHAKE, handshake(tcp, token, reply));
                if let Some(admitted) = slots.admit(from.ip(), shake) {
                    pending.push(admitted);
                }
            }
            Some((id, r)) = pending.next(), if !pending.is_empty() => {
                slots.finished(id);
                if let Some(Ok(Some(ws))) = r {
                    return Some(ws);
                }
            }
        }
    }
}

async fn handshake(
    tcp: TcpStream,
    token: [u8; TOKEN_BYTES],
    reply: Reply,
) -> Option<WebSocketStream<TcpStream>> {
    let _ = tcp.set_nodelay(true);
    let mut ws = tokio_tungstenite::accept_async(tcp).await.ok()?;
    let Ok(Message::Binary(bytes)) = ws.next().await? else { return None };
    let answer = match reply {
        Reply::Now(a) => a,
        Reply::Later => None,
    };
    let keyed = answer.is_some() && bytes.len() == TOKEN_BYTES + 1 && bytes[TOKEN_BYTES] == KEYED;
    if !same_token(if keyed { &bytes[..TOKEN_BYTES] } else { &bytes[..] }, &token) {
        return None;
    }
    if let Reply::Now(_) = reply {
        let out = match answer {
            Some(a) if keyed => a.to_vec(),
            _ => vec![ACK],
        };
        ws.send(Message::Binary(out.into())).await.ok()?;
    }
    Some(ws)
}

async fn relay(
    lan: TcpListener,
    local: TcpListener,
    token: [u8; TOKEN_BYTES],
    answer: Option<[u8; TOKEN_BYTES]>,
) {
    let (page, peer) = tokio::join!(
        // Every page socket comes from 127.0.0.1, and so does any local
        // stranger, so a per-source cap there would be a cap on the page.
        authenticated(&local, token, Reply::Later, MAX_HANDSHAKES),
        authenticated(&lan, token, Reply::Now(answer), qrdrop_session::admit::PER_SOURCE_HANDSHAKES),
    );
    // Both listeners close here: one connection each, and no more.
    drop(lan);
    drop(local);
    let (Some(mut page), Some(peer)) = (page, peer) else { return };
    if page.send(Message::Binary(vec![ACK].into())).await.is_err() {
        return;
    }
    pipe(page, peer).await;
}

/// The offline listener's loop: page sockets that presented the token wait
/// in `idle`, peers that completed a WebSocket upgrade wait in `arrived`,
/// and each time there is one of each they are joined and handed to a task
/// of their own. The page is told with ACK and the peer's IPv4 address, five
/// bytes, which is its cue to start the rendezvous and to open the next page
/// socket.
///
/// The page keeps at most `MAX_HANDSHAKES` handshakes running, so it is the
/// page that bounds them; this side bounds what it holds at the same number,
/// upgrades in flight and peers waiting for a page socket each, cutting the
/// oldest rather than refusing the newest and holding no more than
/// `PER_SOURCE_HANDSHAKES` from one address, and a peer that has waited
/// `HANDSHAKE` is dropped rather than handed over late.
///
/// What this cannot stop: every handoff costs the page a fresh socket to
/// this relay, which took 1.6 to 2.2 s to open on an emulator, so a stranger
/// on several addresses can still queue arrivals faster than the page takes
/// them. The fix for that is the page keeping more sockets open ahead, and
/// it is recorded as open rather than claimed here.
async fn hand_over(lan: TcpListener, local: TcpListener, token: [u8; TOKEN_BYTES]) {
    use futures_util::stream::FuturesUnordered;
    use qrdrop_session::admit::{ACCEPT_BACKOFF, Admission, PER_SOURCE_HANDSHAKES};

    // The page's sockets all come from 127.0.0.1, as a local stranger's
    // would, so they are cut oldest first with no per-source share.
    let mut page_slots = Admission::new(MAX_HANDSHAKES, MAX_HANDSHAKES);
    let mut upgrade_slots = Admission::new(MAX_HANDSHAKES, PER_SOURCE_HANDSHAKES);
    let mut pages = FuturesUnordered::new();
    let mut upgrades = FuturesUnordered::new();
    let mut idle: VecDeque<WebSocketStream<TcpStream>> = VecDeque::new();
    let mut arrived: VecDeque<(WebSocketStream<TcpStream>, Ipv4Addr, Instant)> = VecDeque::new();
    loop {
        tokio::select! {
            r = local.accept() => {
                let Ok((tcp, from)) = r else {
                    tokio::time::sleep(ACCEPT_BACKOFF).await;
                    continue;
                };
                let shake = tokio::time::timeout(HANDSHAKE, handshake(tcp, token, Reply::Later));
                if let Some(admitted) = page_slots.admit(from.ip(), shake) {
                    pages.push(admitted);
                }
            }
            r = lan.accept() => {
                let Ok((tcp, from)) = r else {
                    tokio::time::sleep(ACCEPT_BACKOFF).await;
                    continue;
                };
                // The locator carries IPv4 only, so a peer reaching this any
                // other way is not one the code sent.
                let IpAddr::V4(ip) = from.ip() else { continue };
                // Its share counts the connections it has waiting for a page
                // as well as those still upgrading.
                if arrived.iter().filter(|(_, at, _)| *at == ip).count() >= PER_SOURCE_HANDSHAKES {
                    continue;
                }
                let upgrade = tokio::time::timeout(HANDSHAKE, async move {
                    let _ = tcp.set_nodelay(true);
                    tokio_tungstenite::accept_async(tcp).await.ok().map(|ws| (ws, ip))
                });
                if let Some(admitted) = upgrade_slots.admit(from.ip(), upgrade) {
                    upgrades.push(admitted);
                }
            }
            Some((id, r)) = pages.next(), if !pages.is_empty() => {
                page_slots.finished(id);
                if let Some(Ok(Some(ws))) = r {
                    idle.push_back(ws);
                }
            }
            Some((id, r)) = upgrades.next(), if !upgrades.is_empty() => {
                upgrade_slots.finished(id);
                if let Some(Ok(Some((ws, ip)))) = r {
                    // Full, the oldest waiting is dropped for this one, for
                    // the reason the handshakes are.
                    if arrived.len() >= MAX_HANDSHAKES {
                        arrived.pop_front();
                    }
                    arrived.push_back((ws, ip, Instant::now()));
                }
            }
        }
        arrived.retain(|(_, _, at)| at.elapsed() < HANDSHAKE);
        while !idle.is_empty() && !arrived.is_empty() {
            let (Some(page), Some((peer, ip, _))) = (idle.pop_front(), arrived.pop_front()) else { break };
            tokio::spawn(join(page, peer, ip));
        }
    }
}

async fn join(mut page: WebSocketStream<TcpStream>, peer: WebSocketStream<TcpStream>, ip: Ipv4Addr) {
    let mut cue = vec![ACK];
    cue.extend_from_slice(&ip.octets());
    if page.send(Message::Binary(cue.into())).await.is_err() {
        return;
    }
    pipe(page, peer).await;
}

/// Forwards between the page and its peer until either side closes.
async fn pipe(page: WebSocketStream<TcpStream>, peer: WebSocketStream<TcpStream>) {
    let (mut page_tx, mut page_rx) = page.split();
    let (mut peer_tx, mut peer_rx) = peer.split();
    // Whole messages, binary only, in order. A close from either side is
    // passed on as a close to the other, so each end's WebSocket sees the
    // link end the way it would have without this hop in the middle -- and
    // then the relay ends, rather than waiting for the other side to answer
    // that close. Everything the closing side sent before its close has been
    // forwarded by then, because a WebSocket delivers in order, and a peer
    // that has vanished would otherwise hold this task until TCP gave up on
    // it.
    let outbound = async {
        while let Some(Ok(message)) = page_rx.next().await {
            if message.is_close() {
                break;
            }
            if message.is_binary() && peer_tx.send(message).await.is_err() {
                break;
            }
        }
        let _ = peer_tx.close().await;
    };
    let inbound = async {
        while let Some(Ok(message)) = peer_rx.next().await {
            if message.is_close() {
                break;
            }
            if message.is_binary() && page_tx.send(message).await.is_err() {
                break;
            }
        }
        let _ = page_tx.close().await;
    };
    tokio::select! {
        _ = outbound => {}
        _ = inbound => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_parse_and_compare() {
        let token = parse_token("000102030405060708090a0b0c0d0e0f").unwrap();
        assert_eq!(token[15], 15);
        assert!(same_token(&token, &token));
        let mut other = token;
        other[3] ^= 1;
        assert!(!same_token(&other, &token));
        assert!(!same_token(&token[..15], &token));
        assert!(parse_token("short").is_err());
        assert!(parse_token("zz0102030405060708090a0b0c0d0e0f").is_err());
    }

    #[test]
    fn offers_every_private_address_default_route_first() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        // A phone on a VPN: the default route is the tunnel, and the Wi-Fi
        // address must still be offered.
        let interfaces = ["127.0.0.1", "10.8.0.2", "192.168.1.7", "100.72.1.9", "169.254.3.3"];
        let got = offer_list(Some(ip("10.8.0.2")), interfaces.iter().map(|s| ip(s)).collect());
        assert_eq!(got, vec!["10.8.0.2", "192.168.1.7"]);
        // Mobile data only: CGNAT is not private, so nothing is offered.
        assert!(offer_list(Some(ip("100.72.1.9")), vec![ip("100.72.1.9")]).is_empty());
        let many = (1..=20).map(|n| Ipv4Addr::new(10, 0, 0, n)).collect();
        assert_eq!(offer_list(None, many).len(), MAX_ADDRS);
        // Whatever this host has, the real call keeps to the same rules.
        assert!(offered_addresses().iter().all(|a| ip(a).is_private()));
    }

    /// The whole relay, over loopback: the page and the peer each present the
    /// token, a stranger who does not is skipped, one who says nothing does
    /// not hold the port, the peer that asks for the answer gets it, and
    /// messages cross both ways in order.
    #[tokio::test]
    async fn relays_between_the_page_and_its_peer() {
        use tokio_tungstenite::connect_async;
        let token = [7u8; TOKEN_BYTES];
        let answer = [9u8; TOKEN_BYTES];
        let lan = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let local = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let lan_url = format!("ws://{}/", lan.local_addr().unwrap());
        let local_url = format!("ws://{}/", local.local_addr().unwrap());
        let task = tokio::spawn(relay(lan, local, token, Some(answer)));

        let (_silent, _) = connect_async(&lan_url).await.unwrap();
        let (mut stranger, _) = connect_async(&lan_url).await.unwrap();
        stranger.send(Message::Binary(vec![0u8; TOKEN_BYTES].into())).await.unwrap();

        let (mut peer, _) = connect_async(&lan_url).await.unwrap();
        let mut keyed = token.to_vec();
        keyed.push(KEYED);
        peer.send(Message::Binary(keyed.into())).await.unwrap();
        let (mut page, _) = connect_async(&local_url).await.unwrap();
        page.send(Message::Binary(token.to_vec().into())).await.unwrap();

        let heard = tokio::time::timeout(Duration::from_secs(2), peer.next()).await.unwrap();
        assert_eq!(heard.unwrap().unwrap(), Message::Binary(answer.to_vec().into()));
        assert_eq!(page.next().await.unwrap().unwrap(), Message::Binary(vec![ACK].into()));

        for n in [14usize, 16414, 70000] {
            page.send(Message::Binary(vec![1u8; n].into())).await.unwrap();
            peer.send(Message::Binary(vec![2u8; n].into())).await.unwrap();
        }
        for n in [14usize, 16414, 70000] {
            assert_eq!(peer.next().await.unwrap().unwrap(), Message::Binary(vec![1u8; n].into()));
            assert_eq!(page.next().await.unwrap().unwrap(), Message::Binary(vec![2u8; n].into()));
        }

        page.close(None).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), task).await.unwrap().unwrap();
    }

    /// The offline listener over loopback: a page socket without the token is
    /// never handed a peer, each peer goes to its own page socket with the
    /// cue and its address, both links carry, and stopping the loop leaves
    /// a joined link running.
    #[tokio::test]
    async fn hands_every_peer_to_a_page_socket_of_its_own() {
        use tokio_tungstenite::connect_async;
        let token = [7u8; TOKEN_BYTES];
        let lan = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let local = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let lan_url = format!("ws://{}/", lan.local_addr().unwrap());
        let local_url = format!("ws://{}/", local.local_addr().unwrap());
        let task = tokio::spawn(hand_over(lan, local, token));
        let wait = Duration::from_secs(2);

        let (mut impostor, _) = connect_async(&local_url).await.unwrap();
        impostor.send(Message::Binary(vec![0u8; TOKEN_BYTES].into())).await.unwrap();
        let (mut first, _) = connect_async(&local_url).await.unwrap();
        first.send(Message::Binary(token.to_vec().into())).await.unwrap();
        let (mut second, _) = connect_async(&local_url).await.unwrap();
        second.send(Message::Binary(token.to_vec().into())).await.unwrap();
        // Let both page sockets be checked before any peer arrives, so the
        // order they are handed out in is the order they connected in.
        tokio::time::sleep(Duration::from_millis(200)).await;
        let cue = Message::Binary(vec![ACK, 127, 0, 0, 1].into());

        let (mut a, _) = connect_async(&lan_url).await.unwrap();
        assert_eq!(tokio::time::timeout(wait, first.next()).await.unwrap().unwrap().unwrap(), cue);
        let (mut b, _) = connect_async(&lan_url).await.unwrap();
        assert_eq!(tokio::time::timeout(wait, second.next()).await.unwrap().unwrap().unwrap(), cue);

        first.send(Message::Binary(vec![1u8; 16].into())).await.unwrap();
        b.send(Message::Binary(vec![2u8; 97].into())).await.unwrap();
        assert_eq!(a.next().await.unwrap().unwrap(), Message::Binary(vec![1u8; 16].into()));
        assert_eq!(second.next().await.unwrap().unwrap(), Message::Binary(vec![2u8; 97].into()));

        // The impostor was closed at its handshake, never handed a peer.
        match tokio::time::timeout(wait, impostor.next()).await {
            Ok(None | Some(Err(_)) | Some(Ok(Message::Close(_)))) => {}
            other => panic!("a page socket without the token got {other:?}"),
        }

        task.abort();
        let _ = task.await;
        a.send(Message::Binary(vec![3u8; 70000].into())).await.unwrap();
        assert_eq!(first.next().await.unwrap().unwrap(), Message::Binary(vec![3u8; 70000].into()));
        assert!(connect_async(&lan_url).await.is_err(), "still listening after the loop stopped");
    }

    /// An older peer sends the bare token and is answered ACK, as before.
    #[tokio::test]
    async fn an_older_peer_still_gets_ack() {
        use tokio_tungstenite::connect_async;
        let token = [7u8; TOKEN_BYTES];
        let lan = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let local = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let lan_url = format!("ws://{}/", lan.local_addr().unwrap());
        let local_url = format!("ws://{}/", local.local_addr().unwrap());
        let task = tokio::spawn(relay(lan, local, token, Some([9u8; TOKEN_BYTES])));
        let (mut peer, _) = connect_async(&lan_url).await.unwrap();
        peer.send(Message::Binary(token.to_vec().into())).await.unwrap();
        assert_eq!(peer.next().await.unwrap().unwrap(), Message::Binary(vec![ACK].into()));
        let (mut page, _) = connect_async(&local_url).await.unwrap();
        page.send(Message::Binary(token.to_vec().into())).await.unwrap();
        assert_eq!(page.next().await.unwrap().unwrap(), Message::Binary(vec![ACK].into()));
        page.close(None).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), task).await.unwrap().unwrap();
    }
}
