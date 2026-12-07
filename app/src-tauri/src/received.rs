//! Opening a file this app received: the done screen's Open and Show in
//! folder, and the same two on a History row.
//!
//! THE PAGE NEVER NAMES A PATH. `sink.rs`'s `given_path` exists because a page
//! that can name a path is a page that can open, or here launch, anything the
//! user can reach, and the page is the thing a compromise would control. So a
//! file is registered here by `sink::finish`, the one place that knows where
//! the bytes it just wrote went, under an id of 128 random bits, and the page
//! is handed the id and two booleans. Every open and reveal resolves the id on
//! this side: first among the files received since the app started, then in
//! History, which keeps the target beside the entry (`history.rs`). An id the
//! page invented resolves to nothing, in both places.
//!
//! OPEN IS NOT OFFERED FOR WHAT WOULD RUN. Handing a file to the default
//! handler is a double-click, and the default handler for `.exe`, `.bat`,
//! `.js` (Windows Script Host), `.hta` or `.lnk` is to execute it. The name was
//! chosen by the peer, so one tap on a button the app drew would run code the
//! peer chose. `openable` is a denylist of those types and is enforced in
//! `received_open`, not only by the page leaving the button out, for the
//! reason above. Show in folder is still offered: the person then opens it
//! themselves, from a file manager that applies its own warnings, and on
//! Windows `sink::finish` has marked the file as downloaded
//! (`mark_of_the_web`) so SmartScreen and Office's Protected View do.
//!
//! Android has no Show in folder: there is no standard way to point a file
//! manager at one document, and Open there is an `ACTION_VIEW` intent from
//! `StoragePlugin.kt`. An APK is allowed through it, because the system's
//! package installer is a gate of its own and asks before anything installs.

use std::collections::HashMap;
use std::sync::Mutex;

use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};

/// A file this app saved: where, and under what name. `target` is a desktop
/// path or an Android `content://` URI, as `FilePath`'s `Display` writes it;
/// it is kept as a string so History can store it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Saved {
    pub target: String,
    pub name: String,
}

/// What the page is told about a saved file: a handle and what it may ask of
/// it. Never the target.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedFile {
    pub id: String,
    pub openable: bool,
    pub revealable: bool,
}

/// The files received since the app started, by id. Never pruned: one entry
/// is a path and a name, and a person receives a few files a session.
#[derive(Default)]
pub struct ReceivedFiles(Mutex<HashMap<String, Saved>>);

impl ReceivedFiles {
    pub fn register(&self, saved: Saved) -> SavedFile {
        let mut bytes = [0u8; 16];
        OsRng.fill_bytes(&mut bytes);
        let id: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let file = describe(&id, &saved.name);
        self.0.lock().unwrap().insert(id, saved);
        file
    }

    pub fn get(&self, id: &str) -> Option<Saved> {
        self.0.lock().unwrap().get(id).cloned()
    }
}

/// The page's view of `saved` under `id`.
pub fn describe(id: &str, name: &str) -> SavedFile {
    SavedFile { id: id.to_owned(), openable: openable(name), revealable: REVEALABLE }
}

/// Whether this target has a Show in folder at all.
pub const REVEALABLE: bool = cfg!(desktop);

/// Types whose default handler runs them, or installs, registers or follows
/// something. Lower case, without the dot.
const RUNS: &[&str] = &[
    // Windows
    "exe", "com", "scr", "pif", "bat", "cmd", "ps1", "psm1", "psd1", "vbs", "vbe", "js", "jse",
    "wsf", "wsh", "hta", "msi", "msp", "msix", "msixbundle", "appx", "appxbundle", "appinstaller",
    "lnk", "url", "reg", "cpl", "jar", "application", "gadget", "inf", "scf", "msc", "chm",
    "settingcontent-ms", "library-ms", "search-ms", "diagcab", "xll", "website",
    // macOS
    "app", "command", "tool", "pkg", "mpkg", "terminal", "workflow", "scpt", "scptd",
    "fileloc", "webloc", "inetloc",
    // Linux and other Unix desktops
    "sh", "desktop", "appimage", "run",
];

/// Whether Open is offered for a file called `name`. Windows ignores trailing
/// dots and spaces when it resolves a name, so `x.exe.` and `x.exe ` are
/// `x.exe` to it and are to this too. A name with no extension is openable:
/// the OS has no handler that runs one on a double-click.
pub fn openable(name: &str) -> bool {
    let trimmed = name.trim_end_matches(['.', ' ']);
    let Some((_, ext)) = trimmed.rsplit_once('.') else {
        return true;
    };
    let ext = ext.to_ascii_lowercase();
    !RUNS.contains(&ext.as_str())
}

/// Said when an id resolves nowhere or its file is gone.
pub const GONE: &str = "That file is no longer where qrdrop saved it.";

/// Said when the page asks to open what `openable` refuses.
const REFUSED: &str = "qrdrop does not open files that could run as programs. Use Show in folder instead.";

/// The saved file behind `id`: received this session, or kept in History.
fn resolve(app: &tauri::AppHandle, id: &str) -> Result<Saved, String> {
    use tauri::Manager;
    if let Some(saved) = app.state::<ReceivedFiles>().get(id) {
        return Ok(saved);
    }
    crate::history::saved(app, id)?.ok_or_else(|| GONE.to_owned())
}

/// A desktop target that still exists. On Android the Kotlin half checks.
#[cfg(not(target_os = "android"))]
fn existing(saved: &Saved) -> Result<std::path::PathBuf, String> {
    let path = std::path::PathBuf::from(&saved.target);
    if path.is_file() {
        Ok(path)
    } else {
        Err(GONE.to_owned())
    }
}

/// Opens the file behind `id` with its default app.
#[tauri::command]
pub async fn received_open(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let saved = resolve(&app, &id)?;
    if !openable(&saved.name) {
        return Err(REFUSED.to_owned());
    }
    #[cfg(target_os = "android")]
    {
        crate::storage::android::open_file(&app, &saved.target).await
    }
    #[cfg(not(target_os = "android"))]
    {
        use tauri_plugin_opener::OpenerExt;
        let path = existing(&saved)?;
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string())
    }
}

/// Shows the file behind `id` selected in the system file manager. Desktop
/// only; the page never offers it elsewhere (`revealable`).
#[tauri::command]
pub async fn received_reveal(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let saved = resolve(&app, &id)?;
    #[cfg(desktop)]
    {
        use tauri_plugin_opener::OpenerExt;
        let path = existing(&saved)?;
        app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
    }
    #[cfg(not(desktop))]
    {
        let _ = saved;
        Err("Show in folder is only available on a computer.".into())
    }
}

/// Marks a file this app just wrote as downloaded from the internet, which is
/// what a browser does to everything it saves. The peer chose the name and the
/// bytes, so the checks a system owes a downloaded file are owed to this one.
///
/// On Windows that is the `Zone.Identifier` stream. Without it, a received
/// `.exe` double-clicked in Explorer runs with no SmartScreen check, and a
/// Word document skips Protected View.
///
/// On macOS it is `com.apple.quarantine`, which is what makes Gatekeeper check
/// an app or a script the first time it is opened from Finder, and what makes
/// Finder say where it came from. Without it a received `.command`, or a
/// `.app` inside a zip (Archive Utility carries the attribute on to what it
/// unpacks), runs unchecked. A sandboxed app gets the attribute from the
/// system on every file it writes; this one is not sandboxed, so nothing
/// writes it unless we do.
///
/// Best effort on both: the file is complete, and a volume that refuses the
/// mark (FAT32, exFAT, some network shares) is no reason to fail the
/// transfer.
#[cfg(windows)]
pub fn mark_as_downloaded(path: &std::path::Path) {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    let _ = std::fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n");
}

#[cfg(target_os = "macos")]
pub fn mark_as_downloaded(path: &std::path::Path) {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return };
    let value = quarantine_value(std::time::SystemTime::now());
    // SAFETY: both names are NUL-terminated and outlive the call, and the
    // value's pointer and length describe one live buffer. The result is
    // ignored for the reason above.
    unsafe {
        libc::setxattr(
            path.as_ptr(),
            c"com.apple.quarantine".as_ptr(),
            value.as_ptr().cast(),
            value.len(),
            0,
            0,
        );
    }
}

/// `flags;hex-seconds;agent;event-id`, the shape Safari writes. Flags `0083`
/// are Safari's own: downloaded, with the person's approval still to come,
/// which is what puts Gatekeeper's first-open check in front of it. The event
/// id would name a row in the system's quarantine-events database, which only
/// LaunchServices' own API writes; with no row to name it is left empty, a
/// form LaunchServices accepts.
#[cfg(any(target_os = "macos", test))]
fn quarantine_value(now: std::time::SystemTime) -> String {
    let secs = now.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    format!("0083;{secs:08x};qrdrop;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_would_run_is_not_openable() {
        for name in [
            "setup.exe", "SETUP.EXE", "report.PDF.exe", "x.exe.", "x.exe . ", "run.bat", "a.js",
            "invoice.hta", "shortcut.lnk", "Thing.app", "install.sh", "x.desktop", "x.AppImage",
        ] {
            assert!(!openable(name), "{name} is openable");
        }
    }

    #[test]
    fn documents_and_names_without_an_extension_are_openable() {
        for name in ["report.pdf", "photo.JPG", "notes", ".bashrc", "a.tar.gz", "exe", "x.exe.pdf", "app.apk"] {
            assert!(openable(name), "{name} is not openable");
        }
    }

    #[test]
    fn an_id_is_random_and_resolves_only_to_what_was_registered() {
        let files = ReceivedFiles::default();
        let saved = Saved { target: "/tmp/report.pdf".into(), name: "report.pdf".into() };
        let a = files.register(saved.clone());
        let b = files.register(saved.clone());
        assert_ne!(a.id, b.id);
        assert_eq!(a.id.len(), 32);
        assert_eq!(files.get(&a.id), Some(saved));
        assert_eq!(files.get("0123456789abcdef0123456789abcdef"), None);
        assert!(a.openable);
    }

    #[test]
    fn the_page_is_never_told_the_target() {
        let files = ReceivedFiles::default();
        let file = files.register(Saved { target: "/secret/place/x.pdf".into(), name: "x.pdf".into() });
        let json = serde_json::to_string(&file).unwrap();
        assert!(!json.contains("secret"), "{json}");
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn a_file_that_moved_is_reported_gone() {
        let saved = Saved {
            target: std::env::temp_dir().join("qrdrop-no-such-file-here.pdf").to_string_lossy().into_owned(),
            name: "qrdrop-no-such-file-here.pdf".into(),
        };
        assert_eq!(existing(&saved), Err(GONE.to_owned()));
    }

    #[test]
    fn the_quarantine_value_is_the_shape_launch_services_reads() {
        let t = std::time::UNIX_EPOCH + std::time::Duration::from_secs(0x6560_0000);
        assert_eq!(quarantine_value(t), "0083;65600000;qrdrop;");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_received_file_is_quarantined() {
        use std::os::unix::ffi::OsStrExt;
        let path = std::env::temp_dir().join(format!("qrdrop-quarantine-{}.command", std::process::id()));
        std::fs::write(&path, b"#!/bin/sh\n").unwrap();
        mark_as_downloaded(&path);
        let c = std::ffi::CString::new(path.as_os_str().as_bytes()).unwrap();
        let mut buf = [0u8; 128];
        // SAFETY: as in mark_as_downloaded, into a live buffer of buf.len().
        let n = unsafe {
            libc::getxattr(c.as_ptr(), c"com.apple.quarantine".as_ptr(), buf.as_mut_ptr().cast(), buf.len(), 0, 0)
        };
        assert!(n > 0, "no quarantine attribute: {}", std::io::Error::last_os_error());
        let value = std::str::from_utf8(&buf[..n as usize]).unwrap();
        assert!(value.starts_with("0083;") && value.ends_with(";qrdrop;"), "{value}");
        let _ = std::fs::remove_file(path);
    }

    #[cfg(windows)]
    #[test]
    fn a_received_file_is_marked_as_downloaded() {
        let path = std::env::temp_dir().join(format!("qrdrop-motw-{}.exe", std::process::id()));
        std::fs::write(&path, b"MZ").unwrap();
        mark_as_downloaded(&path);
        let mut stream = path.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        let zone = std::fs::read_to_string(stream).unwrap();
        assert!(zone.contains("ZoneId=3"), "{zone}");
        assert_eq!(std::fs::read(&path).unwrap(), b"MZ");
        let _ = std::fs::remove_file(path);
    }
}
