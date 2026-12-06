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
/// what a browser does to everything it saves. Without it, a received `.exe`
/// double-clicked in Explorer runs with no SmartScreen check, and a Word
/// document skips Protected View. Best effort: the file is complete, and a
/// volume without alternate data streams (FAT32, some network shares) refuses
/// the stream, which is no reason to fail the transfer.
#[cfg(windows)]
pub fn mark_of_the_web(path: &std::path::Path) {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    let _ = std::fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n");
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

    #[cfg(windows)]
    #[test]
    fn a_received_file_is_marked_as_downloaded() {
        let path = std::env::temp_dir().join(format!("qrdrop-motw-{}.exe", std::process::id()));
        std::fs::write(&path, b"MZ").unwrap();
        mark_of_the_web(&path);
        let mut stream = path.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        let zone = std::fs::read_to_string(stream).unwrap();
        assert!(zone.contains("ZoneId=3"), "{zone}");
        assert_eq!(std::fs::read(&path).unwrap(), b"MZ");
        let _ = std::fs::remove_file(path);
    }
}
