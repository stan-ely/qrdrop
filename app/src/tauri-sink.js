/**
 * Tauri's answer to src/web/sink.js: where received bytes land inside the
 * desktop/mobile shell.
 *
 * Neither of sink.js's two implementations is used here, and not because both
 * are missing. showSaveFilePicker is File System Access: WebKitGTK and
 * WKWebView lack it, but WebView2 and the Android WebView both expose it (see
 * app/CAPABILITIES.md), so "absent from every webview Tauri embeds" -- which
 * this comment used to say -- was never true. Present is not the same as the
 * right answer: one native sink on every platform, with one set of measured
 * byte paths below, beats a per-platform choice of sink. The Blob-download
 * fallback needs a browser's own download manager behind the `<a download>`
 * click, which a Tauri window does not have.
 *
 * The destination is NOT picked here, and nothing asks at Accept. sink_open
 * chooses it Rust-side (src-tauri/src/storage.rs): a new file in
 * Downloads/qrdrop, or a new document in the folder the person granted once on
 * Android -- never an existing file in either. The save dialog this used to
 * open was, on Android, the window in which ColorOS froze the app and lost the
 * sender. The one Android case with nowhere to write (7 to 9, before a folder
 * is granted) is settled by prepareReceive below, before pairing, where a
 * picker cannot cost a transfer. iOS alone still asks, through
 * @tauri-apps/plugin-dialog's save(), whose result reaches sink_open as an
 * opaque string -- nothing here may parse or rewrite it, because a URI mangled
 * into a path fails at sink_open.
 *
 * A failure to open reaches the screen as itself; until 2026-09-12
 * receiver.js read every createSink rejection as a dismissed dialog, and this
 * module's null is still the only way to say one. The bytes,
 * though, go through this crate's own sink_open / sink_write / sink_close
 * commands (app/src-tauri/src/sink.rs), NOT plugin-fs's write(): on WebView2
 * plugin-fs moves bytes across the IPC boundary at ~2 MB/s whatever the block
 * size, where sink_write -- bytes in the invoke request's raw body -- reaches
 * ~40 MB/s once frames are coalesced to 1 MiB. app/bench/ measured both. The
 * comment this file used to carry ("plugin-fs write() carries its Uint8Array
 * over Tauri's binary IPC path, not JSON") was true on paper and false on
 * WebView2, which is exactly the kind of trap CLAUDE.md's invariants section
 * is for.
 *
 * Android has no raw body at all -- Tauri's IPC goes through postMessage there
 * and every invoke arrives as JSON -- so on Android the same coalesced block
 * travels as base64 instead. sink_open's result says which of the two to send;
 * see sink.rs's module comment for how that was found on a device.
 *
 * This module is NOT part of src/web/ and never reaches the deployed
 * website's bundle: it imports @tauri-apps/* packages that exist only under
 * app/node_modules. src/web/platform.js is the seam that keeps the two apart
 * -- see registerPlatform() in app/src/main.js, the only caller.
 */
import { save } from '@tauri-apps/plugin-dialog'
import { invoke } from '@tauri-apps/api/core'

import { safeFilename } from '../../src/web/sink.js'

/**
 * How much to buffer before crossing the JS<->Rust boundary. element.js hands
 * this sink one write() per CHUNK_SIZE (16 KiB) transfer frame; at that size
 * even the raw-body path only manages ~5 MB/s, because ~3 ms of per-invoke
 * cost dominates. At 256 KiB it is ~34 MB/s and at 1 MiB ~42 MB/s, then it
 * flattens -- so 1 MiB is the knee. The buffer this holds is bounded to this
 * many bytes; it is not the whole-file accumulation the Blob fallback does.
 */
const FLUSH_BYTES = 1024 * 1024

/**
 * Concatenates the pending frames into one exact-length block. Exact-length
 * matters: `invoke` serialises a Uint8Array by its underlying ArrayBuffer, so
 * a view over a larger buffer would send the slack too.
 *
 * @param {Bytes[]} parts
 * @param {number} total
 * @returns {Uint8Array}
 */
function joinChunks(parts, total) {
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/**
 * Base64 for the one platform whose IPC cannot carry bytes. The native
 * `Uint8Array.prototype.toBase64` where the webview has it (Chromium 140+, so
 * any Android device whose WebView has updated this year); otherwise btoa over
 * a binary string built in 32 KiB slices, because `String.fromCharCode` with a
 * whole megabyte spread into its arguments overflows the call stack.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function toBase64(bytes) {
  const native = /** @type {any} */ (bytes).toBase64
  if (typeof native === 'function') return native.call(bytes)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, /** @type {any} */ (bytes.subarray(i, i + 0x8000)))
  }
  return btoa(binary)
}

/** @type {Promise<'fixed' | 'android' | 'dialog'> | null} */
let mode = null

/**
 * How this target chooses a destination -- see storage.rs's MODE. Asked of
 * the Rust side once, which knows its own target, rather than guessed from a
 * user agent here.
 */
export const saveMode = () => (mode ??= invoke('save_mode'))

/**
 * @param {{ name: unknown, mime?: string }} manifest
 * @returns {Promise<Sink | null>}
 */
export async function createTauriSink(manifest) {
  const name = safeFilename(manifest.name)

  /** @type {string | null} */
  let path = null
  if (await saveMode() === 'dialog') {
    // null means "dismissed", exactly like a cancelled showSaveFilePicker.
    // element.js already handles this by tearing the session down with an
    // explanation, so this sink does not need a second copy of that message.
    path = await save({ defaultPath: name })
    if (!path) return null
  }

  // rawBody is true where the IPC carries a raw request body, false on
  // Android. name is what the file was saved as, `report (1).pdf` when
  // `report.pdf` was taken, and location what the done screen says.
  /** @type {{ rawBody: boolean, name: string, location: string | null }} */
  const opened = await invoke('sink_open', { name, mime: manifest.mime ?? null, path })
  const rawBody = opened.rawBody
  let closed = false

  /** @type {Bytes[]} */
  let pending = []
  let pendingBytes = 0

  const flush = async () => {
    if (!pendingBytes) return
    const block = joinChunks(pending, pendingBytes)
    pending = []
    pendingBytes = 0
    // The Uint8Array as the sole argument is what puts it in the raw request
    // body -- see sink_write in src-tauri/src/sink.rs. Where there is no raw
    // body, the same block as base64 under `data`, never as the bare array,
    // which the JSON path would spell out one number at a time.
    await (rawBody
      ? invoke('sink_write', block)
      : invoke('sink_write', { data: toBase64(block) }))
  }

  /** @type {Sink} */
  const sink = {
    streaming: true,
    name: opened.name,
    location: opened.location ?? undefined,
    write: async chunk => {
      pending.push(chunk)
      pendingBytes += chunk.length
      if (pendingBytes >= FLUSH_BYTES) await flush()
    },
    close: async () => {
      closed = true
      await flush()
      // A MediaStore download is named for good only when it is published, so
      // a second report.pdf becomes report (1).pdf here and not at open (see
      // finishDownload in StoragePlugin.kt). receiver.js and the beam path
      // both read the name and location after close() for this reason.
      /** @type {{ name: string | null, location: string | null, file: SavedFile | null } | null} */
      const final = await invoke('sink_close')
      if (final?.name) sink.name = final.name
      if (final?.location) sink.location = final.location
      // The handle Open and Show in folder take (src-tauri/src/received.rs):
      // an id, never the path, which stays on the Rust side.
      if (final?.file) sink.savedFile = final.file
    },
    // Deletes the partial file, Rust-side (sink_abort), on Android's granted
    // folder as well as a path. The File System Access writable this mirrors
    // cannot do that -- element.js's beam teardown comment spells out why an
    // abandoned web transfer leaves an empty file on disk with no handle able
    // to remove it.
    abort: async () => {
      pending = []
      pendingBytes = 0
      if (!closed) {
        closed = true
        await invoke('sink_abort').catch(() => {
          // already torn down
        })
      }
    },
  }
  return sink
}

/**
 * Makes sure a receive has somewhere to go, before it pairs. A no-op
 * everywhere but Android 7 to 9 with no folder granted yet, where it opens
 * the folder picker -- the one moment a picker cannot lose a sender, since
 * there is none. Resolves false when the person dismissed it.
 *
 * @returns {Promise<boolean>}
 */
export const prepareReceive = () => invoke('save_prepare')

/**
 * The done screen's "Change folder", Android only. Resolves to the new
 * folder's name, or null when the picker was dismissed and nothing changed.
 *
 * @returns {Promise<string | null>}
 */
export const changeSaveLocation = () => invoke('save_change_folder')

/**
 * The folder received files go to now, for Settings to say. Null when Android
 * has been given none yet, which only versions 7 to 9 can be.
 *
 * @returns {Promise<string | null>}
 */
export const saveLocation = () => invoke('save_location')

/**
 * The done screen's and History's Open: the file a sink saved, in its default
 * app. By id; received.rs refuses an id it did not issue and a type that
 * would run.
 *
 * @param {string} id
 * @returns {Promise<void>}
 */
export const openReceived = id => invoke('received_open', { id })

/**
 * Show in folder, desktop only.
 *
 * @param {string} id
 * @returns {Promise<void>}
 */
export const revealReceived = id => invoke('received_reveal', { id })

/**
 * Always true: sink_write streams straight to disk, so there is no
 * buffer-in-memory fallback here and no capability note to show for it.
 */
export const canStreamToDisk = () => true
