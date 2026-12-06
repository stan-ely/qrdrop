mod history;
mod lan;
mod native;
mod received;
mod share;
mod sink;
mod storage;

use tauri::Manager;

/// The app shell. `run()` is the mobile entry point too -- Android and iOS
/// load this crate as a library rather than exec'ing a binary, so this
/// function (not main.rs) is where anything shared across all five targets
/// belongs.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // Windows and Linux hand a deep link to the app by launching a second
    // process with the URL in argv. single-instance (its `deep-link` feature
    // links it to tauri-plugin-deep-link) forwards that argv to the already
    // running instance and drops the duplicate; without it a scanned
    // `qrdrop:` link would spawn a second window instead of acting on the
    // first. macOS and mobile deliver the URL to the live process directly,
    // so this plugin is desktop-Windows/Linux only (see Cargo.toml's cfg).
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
        }));
    }

    // The Kotlin half of src/storage.rs: a folder the person grants once on
    // Android, and the documents created in it. Without this registration
    // gen/.../StoragePlugin.kt is compiled into the APK and never loaded, and
    // no Android receive has anywhere to save -- MediaStore inserts go
    // through it as well as the granted folder.
    #[cfg(target_os = "android")]
    {
        builder = builder.plugin(storage::android::init());
    }

    builder
        // plugin-fs's Rust API opens a received file's destination. That
        // registration is load-bearing, not left over: a folder granted on
        // Android hands back content:// URIs that only plugin-fs can resolve,
        // so without it the app cannot receive there. plugin-dialog is iOS's
        // save() now, every other target choosing Downloads/qrdrop or the
        // granted folder without asking (src/storage.rs). The bytes still go
        // through this crate's own sink_* commands rather than plugin-fs's
        // JS write() -- see src/sink.rs for both halves of that.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        // The `qrdrop` custom scheme and the share.stan-ely.com app-link
        // domain (both declared in tauri.conf.json's plugins.deep-link). The
        // JS side subscribes via @tauri-apps/plugin-deep-link in
        // app/src/main.js.
        .plugin(tauri_plugin_deep_link::init())
        // About's Source and Feedback links, and the two docs links. A webview
        // has nowhere to open target="_blank": Android navigates the app itself
        // to the page. Scoped to this repository in capabilities/default.json.
        // received.rs opens and reveals received files through its Rust API,
        // which that scope does not govern and which takes no path from the page.
        .plugin(tauri_plugin_opener::init())
        .manage(sink::SinkState::default())
        .manage(lan::LanState::default())
        .manage(lan::OfflineState::default())
        .manage(native::NativeState::default())
        .manage(received::ReceivedFiles::default())
        .invoke_handler(tauri::generate_handler![
            sink::sink_open,
            sink::sink_write,
            sink::sink_close,
            sink::sink_abort,
            // The native session: a transfer run by qrdrop-session, with the
            // page drawing what it reports. See src/native.rs.
            native::native_session_default,
            native::native_stat,
            native::native_send,
            native::native_send_text,
            native::native_receive,
            native::native_control,
            // Where a received file goes, and the Android folder grant
            // behind it. Every target, for share.rs's reason below; the ones
            // that mean nothing off Android say so rather than not existing.
            storage::save_mode,
            storage::save_prepare,
            storage::save_change_folder,
            storage::save_location,
            // Open and Show in folder for a received file, by an id the sink
            // issued and never by a path the page names. See src/received.rs.
            received::received_open,
            received::received_reveal,
            // The Android share sheet's pickup end. Registered on every
            // target, not gated on #[cfg(target_os = "android")]: it is
            // std::fs on the app's own cache directory, it returns Ok(None)
            // everywhere nothing has been shared, and a command that exists
            // only on one platform is a command whose absence the JS side has
            // to special-case. See src/share.rs.
            share::take_shared_file,
            // The launcher shortcuts' and the Quick Settings tile's pickup
            // end, the same shape and registered everywhere for the same
            // reasons. See src/share.rs.
            share::take_launch_action,
            // The app's History: one file in the app data directory, and the
            // switch that says whether to add to it. Every target, for
            // share.rs's reason. See src/history.rs for what it never holds.
            history::history_list,
            history::history_append,
            history::history_clear,
            history::history_set_enabled,
            // The local-network fast path's relay: whether listening is
            // quiet here, and a listener for one peer and one page. Every
            // target, for share.rs's reason; on a target that says 'prompt'
            // the JS side never calls lan_listen. See src/lan.rs.
            lan::lan_mode,
            lan::lan_listen,
            lan::lan_close,
            lan::offline_listen,
            lan::offline_close,
        ])
        .setup(|app| {
            // Desktop dev has no installer to have registered the `qrdrop`
            // scheme, so do it at runtime. Harmless when an installed build
            // already registered it (it rewrites the same HKCU / .desktop
            // entry); a no-op on macOS, where schemes come from Info.plist.
            #[cfg(desktop)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = app.deep_link().register_all();
            }

            // WebView2 refuses getUserMedia outright, with no OS prompt, until
            // the host grants camera to our origin (app/CAPABILITIES.md, Windows
            // section). The QR scanner and Beam both need it, and the user has
            // already chosen Receive / Scan by the time it matters, so grant it
            // up front and let the OS camera-privacy setting be the real gate.
            // macOS/iOS route through Info.plist instead; Linux/WebKitGTK has no
            // exposed hook yet (and no WebRTC either -- see CAPABILITIES.md).
            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                windows_camera::allow(&window);
                #[cfg(not(debug_assertions))]
                windows_keys::disable(&window);
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running qrdrop");
}

/// WebView2's camera / microphone permission gate. Isolated in its own module
/// so the COM-heavy imports do not leak into `run()` and so a non-Windows
/// build never names any of it.
#[cfg(target_os = "windows")]
mod windows_camera {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile4, ICoreWebView2_13, ICoreWebView2PermissionRequestedEventArgs,
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::{PermissionRequestedEventHandler, SetPermissionStateCompletedHandler};
    use windows::core::{Interface, HSTRING};

    /// The web content's origin inside the WebView2 window. Tauri serves the
    /// bundle from the `http://tauri.localhost` custom-scheme origin on Windows
    /// -- macOS and Linux differ, but this module is Windows-only. If a future
    /// `tauri.conf.json` opts into the https scheme this string has to change
    /// with it.
    const ORIGIN: &str = "http://tauri.localhost";

    /// Grants camera + microphone to our origin in the window's WebView2.
    ///
    /// The obvious approach -- a `PermissionRequested` handler that answers
    /// ALLOW -- does **not** work here: WebView2's default content setting for
    /// camera on this origin is "deny", and a denied default is resolved
    /// *without* raising `PermissionRequested` at all (only the "ask" state
    /// routes through the event). Verified from the field: with a correctly
    /// installed handler the event never fired and `getUserMedia` still threw
    /// `NotAllowedError`. `ICoreWebView2Profile4::SetPermissionState` writes the
    /// content setting directly, which is what actually unblocks the call.
    ///
    /// The reactive handler is still installed as a forward-compatible
    /// fallback: if a later runtime moves the default to "ask", the event will
    /// start firing and we answer it rather than regressing to a silent deny.
    ///
    /// Best effort throughout -- every failure degrades to "the scanner does
    /// not work on Windows", logged, never fatal.
    pub fn allow(window: &tauri::WebviewWindow) {
        let reached = window.with_webview(|webview| unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                eprintln!("qrdrop: no CoreWebView2 to grant camera permission on");
                return;
            };

            // Proactive grant. Needs ICoreWebView2Profile4 (WebView2 Runtime
            // >= 1.0.2210, mid-2023); an older runtime falls through to the
            // reactive handler below.
            match core
                .cast::<ICoreWebView2_13>()
                .and_then(|w| w.Profile())
                .and_then(|p| p.cast::<ICoreWebView2Profile4>())
            {
                Ok(profile) => {
                    let origin = HSTRING::from(ORIGIN);
                    for kind in [
                        COREWEBVIEW2_PERMISSION_KIND_CAMERA,
                        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                    ] {
                        let done = SetPermissionStateCompletedHandler::create(Box::new(
                            |hr: windows::core::Result<()>| {
                                if let Err(e) = hr {
                                    eprintln!("qrdrop: SetPermissionState reported {e}");
                                }
                                Ok(())
                            },
                        ));
                        if let Err(e) = profile.SetPermissionState(
                            kind,
                            &origin,
                            COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                            &done,
                        ) {
                            eprintln!("qrdrop: SetPermissionState call failed: {e}");
                        }
                    }
                }
                Err(e) => eprintln!("qrdrop: no ICoreWebView2Profile4 for camera permission: {e}"),
            }

            let mut token = Default::default();
            let handler = PermissionRequestedEventHandler::create(Box::new(
                |_sender, args: Option<ICoreWebView2PermissionRequestedEventArgs>| {
                    let Some(args) = args else { return Ok(()) };
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                    args.PermissionKind(&mut kind)?;
                    if kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA
                        || kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                    {
                        args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                    }
                    Ok(())
                },
            ));
            if let Err(e) = core.add_PermissionRequested(&handler, &mut token) {
                eprintln!("qrdrop: add_PermissionRequested failed: {e}");
            }
        });
        if let Err(e) = reached {
            eprintln!("qrdrop: could not reach the platform webview for camera permission: {e}");
        }
    }
}

/// WebView2's browser keys: F5 and Ctrl+R reload, Ctrl+P prints, Ctrl+F finds,
/// F12 and Ctrl+Shift+I open devtools, and Alt+Left goes back. A reload is the
/// one that matters, because it ends a transfer with nothing on screen to say
/// why, and the rest only say that this is a browser. Editing keys, Tab and
/// Escape are not browser keys and still reach the page.
///
/// Release builds only. A debug build has no context menu left to reach
/// devtools from (app/src/main.js), so F12 is how a developer gets in.
///
/// Tauri has no setting for it, which is why this goes through the controller
/// as the camera grant does. Best effort: an older runtime without
/// `ICoreWebView2Settings3` (before 1.0.864) keeps the keys, logged.
#[cfg(all(target_os = "windows", not(debug_assertions)))]
mod windows_keys {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows::core::Interface;

    pub fn disable(window: &tauri::WebviewWindow) {
        let reached = window.with_webview(|webview| unsafe {
            let settings = webview
                .controller()
                .CoreWebView2()
                .and_then(|core| core.Settings())
                .and_then(|s| s.cast::<ICoreWebView2Settings3>());
            match settings {
                Ok(settings) => {
                    if let Err(e) = settings.SetAreBrowserAcceleratorKeysEnabled(false.into()) {
                        eprintln!("qrdrop: could not turn off the browser keys: {e}");
                    }
                }
                Err(e) => eprintln!("qrdrop: no ICoreWebView2Settings3 for the browser keys: {e}"),
            }
        });
        if let Err(e) = reached {
            eprintln!("qrdrop: could not reach the platform webview for the browser keys: {e}");
        }
    }
}
