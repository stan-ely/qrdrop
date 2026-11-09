/**
 * Formatting helpers shared by every surface that reports transfer sizes.
 *
 * This used to be pasted twice -- once in src/web/element.js, once in
 * src/cli.js -- byte-identical both times. Both the e2e suites parse this
 * output ("Sent 80 KB of 300 KB", the CLI's progress line), so a fork between
 * the two copies would have been a silent behaviour change for whichever one
 * drifted. One copy, imported by both, makes that impossible instead of just
 * unlikely.
 */

/**
 * A rough, human duration -- "about 2 min", not "1m 47s".
 *
 * Deliberately coarse. This is used to tell someone how long they have to keep
 * a phone pointed at a laptop, and a figure to the second reads as a promise
 * the transfer cannot keep: the real rate depends on how steady a hand is and
 * how well the camera is focusing, and it changes while they watch. Rounding
 * to something obviously approximate is the honest register, and it stops the
 * number flickering distractingly on every progress tick.
 *
 * @param {number} seconds
 * @returns {string}
 */
export function duration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return ''
  if (seconds < 20) return 'a few seconds'
  if (seconds < 90) return `about ${Math.round(seconds / 10) * 10} seconds`
  const mins = Math.round(seconds / 30) / 2 // nearest half-minute
  if (mins < 10) return `about ${mins % 1 === 0 ? mins : Math.floor(mins) + '½'} min`
  return `about ${Math.round(seconds / 60)} min`
}

/**
 * @param {number} n
 * @returns {string}
 */
export function bytes(n) {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}

/**
 * The characters a peer can use to make text say something other than what
 * it is: C0 and C1 controls and DEL, which a terminal acts on (cursor moves,
 * erasing a line, OSC 52 writing the clipboard), and the invisible and
 * bidirectional formatting characters, which reorder or hide what is drawn
 * around them anywhere text is shown. U+202E between "invoice" and
 * "fdp.exe" makes the name read as "invoiceexe.pdf".
 *
 * One list, used by printable() below and by safeFilename (web/sink.js), and
 * spelled out again in Rust as qrdrop-session's `io::is_deceptive`, which
 * must stay the same set.
 */
export const DECEPTIVE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu

/**
 * Peer-supplied text made safe to show: every DECEPTIVE character written
 * out as a visible `\u{…}` escape rather than dropped, so the trick is
 * visible where it would otherwise have worked. For the manifest's name and
 * the peer's own error message, on the CLI's terminal and in the web view
 * alike -- both printed them raw, and the Accept prompt is exactly the line a
 * peer would want to redraw.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function printable(text) {
  return String(text).replace(DECEPTIVE, c => `\\u{${c.codePointAt(0)?.toString(16)}}`)
}
