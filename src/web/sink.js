/**
 * Where received bytes land.
 *
 * Two implementations, because browsers disagree on whether a web page may
 * stream to disk:
 *
 *  - File System Access (Chromium): bytes go straight to the chosen file, so
 *    memory stays flat and size is bounded only by the disk.
 *  - Blob fallback (Firefox, Safari): the whole file accumulates in memory
 *    before it can be handed over, capping practical transfers at roughly a
 *    gigabyte, and failing well below that on a low-memory device.
 *
 * The gap is closable with a Service Worker that fabricates a streaming
 * download response, which is how StreamSaver-style libraries do it. That is
 * worth doing and is not done yet; `streaming: false` is surfaced so the UI can
 * warn rather than let someone start a 4 GB transfer that dies at 90%.
 */

export const canStreamToDisk = () =>
  typeof window !== 'undefined' && 'showSaveFilePicker' in window

import { DECEPTIVE } from '../core/format.js'

// CON, PRN and friends are device names on Windows with or without an
// extension, and a file cannot be created using one. COM and LPT take 0-9
// and the superscripts 1-3, CONIN$ and CONOUT$ are consoles, and spaces
// before the dot do not save a name, since Win32 strips them: "con .txt" is
// CON. The superscripts, 0, the consoles and the spaces were all missed
// before. windows_reserved in qrdrop-session's io.rs is the same rule.
const WINDOWS_RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(\.|$)/i

/**
 * The filename arrives from the peer, so it is untrusted input heading for a
 * save dialog.
 *
 * This takes the basename rather than escaping separators. A peer offering
 * "docs/report.pdf" means report.pdf, and reducing to the final segment
 * disposes of every "../" prefix as a side effect, instead of mangling
 * "../../.bashrc" into "_.._.bashrc" the way escaping does.
 *
 * The browser would not let a page escape the directory the user picked in any
 * case. The risk being closed here is social: a traversal-flavoured or
 * device-flavoured name sitting prefilled in a save dialog is the kind of thing
 * a hurried user clicks straight through.
 */
/**
 * @param {unknown} name Whatever the peer put in the manifest. Any type at all.
 * @param {string} [fallback]
 * @returns {string}
 */
export function safeFilename(name, fallback = 'received.bin') {
  // DECEPTIVE rather than C0 alone: C1 controls and the bidi overrides were
  // kept, so U+202E could make "invoice" + U+202E + "fdp.exe" read as
  // "invoiceexe.pdf" in the save dialog, the done screen and a file manager.
  const base = String(name ?? '')
    .replace(DECEPTIVE, '')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop() ?? ''

  const trimmed = base
    .replace(/^\.+/, '')         // no dotfiles, and no bare ".." surviving
    .replace(/[<>:"|?*]/g, '_')  // reserved on Windows, awkward everywhere
    .trim()
  // 180 UTF-16 units, cut on a code point: slice() could split a surrogate
  // pair and leave half an emoji at the end of the name.
  let cut = ''
  for (const c of trimmed) {
    if (cut.length + c.length > 180) break
    cut += c
  }
  // Windows drops trailing dots and spaces without a word, so "a.pdf." would
  // be saved as something other than what was shown; the cut can expose them.
  const cleaned = cut.replace(/[. ]+$/, '')

  if (cleaned === '' || WINDOWS_RESERVED.test(cleaned)) return fallback
  return cleaned
}

/**
 * Must be called from a user gesture: showSaveFilePicker requires one.
 *
 * Resolves null when the person closes the picker without choosing, and
 * rejects only when saving actually failed -- the contract app/src/tauri-sink.js
 * already kept and core/receiver.js's accept() reads. showSaveFilePicker
 * reports a dismissal as an AbortError, and passing that through as a
 * rejection is what forced accept() to read every rejection as a dismissal:
 * a picker refused for want of a user activation said "the save dialog was
 * closed" exactly as a cancelled one did.
 *
 * @param {Manifest} manifest
 * @returns {Promise<Sink | null>}
 */
export async function createSink(manifest) {
  const name = safeFilename(manifest.name)

  if (canStreamToDisk()) {
    // showSaveFilePicker is File System Access, which lib.dom does not declare
    // -- it is Chromium-only and not on a standards track every engine has
    // signed up to. canStreamToDisk() above is the real guard; this cast is
    // only telling the checker what that guard already established.
    /** @type {any} */
    let handle
    try {
      handle = await /** @type {any} */ (window).showSaveFilePicker({ suggestedName: name })
    } catch (error) {
      if (/** @type {any} */ (error)?.name === 'AbortError') return null
      throw error
    }
    const writable = await handle.createWritable()
    return {
      streaming: true,
      name,
      write: chunk => writable.write(chunk),
      close: () => writable.close(),
      abort: () => writable.abort().catch(() => {}),
    }
  }

  /** @type {Bytes[]} */
  let parts = []
  return {
    streaming: false,
    name,
    async write(chunk) { parts.push(chunk) },
    async close() {
      const blob = new Blob(parts, { type: manifest.mime || 'application/octet-stream' })
      parts = []
      const url = URL.createObjectURL(blob)
      const a = Object.assign(document.createElement('a'), { href: url, download: name })
      document.body.append(a)
      a.click()
      a.remove()
      // Revoked late: revoking immediately can cancel the download in Safari.
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    },
    async abort() { parts = [] },
  }
}
