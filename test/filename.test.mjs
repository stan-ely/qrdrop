/**
 * What a peer's filename becomes before it is a path, and what its text
 * becomes before it is printed. web/sink.js's safeFilename and core/format.js's
 * printable; qrdrop-session's io.rs keeps the same rules and the same cases.
 *
 * Every unusual character is built at runtime, never written in this file: a
 * bidi override in the source reorders what anyone reading it sees, which is
 * exactly the trick under test.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { safeFilename } from '../src/web/sink.js'
import { printable, DECEPTIVE } from '../src/core/format.js'

const c = String.fromCodePoint

test('names are one safe component, and never a Windows device', () => {
  for (const [given, want] of [
    ['report.pdf', 'report.pdf'],
    ['../../etc/passwd', 'passwd'],
    ['..', 'received.bin'],
    ['.bashrc', 'bashrc'],
    ['a<b>c:d"e|f?g*h', 'a_b_c_d_e_f_g_h'],
    ['con', 'received.bin'],
    ['CON.txt', 'received.bin'],
    ['com1.log', 'received.bin'],
    ['com0', 'received.bin'],
    ['lpt9.txt', 'received.bin'],
    ['con .txt', 'received.bin'],
    ['CONIN$', 'received.bin'],
    ['conout$.log', 'received.bin'],
    ['com10', 'com10'],
    ['console.log', 'console.log'],
    [`COM${c(0xb9)}.txt`, 'received.bin'],
    ['report.pdf. . ', 'report.pdf'],
    ['...', 'received.bin'],
    ['  spaced  ', 'spaced'],
    ['', 'received.bin'],
  ]) assert.equal(safeFilename(given), want, JSON.stringify(given))
  assert.equal(safeFilename('x'.repeat(300)).length, 180)
})

test('bidi overrides, invisible characters and C1 controls are dropped from names', () => {
  assert.equal(safeFilename(`invoice${c(0x202e)}fdp.exe`), 'invoicefdp.exe')
  assert.equal(safeFilename(`a${c(0x9b)}b${c(0xfeff)}c${c(0x200b)}d`), 'abcd')
  for (const n of [0x1b, 0x85, 0x061c, 0x200e, 0x2066, 0x2069, 0xfeff]) {
    assert.equal(c(n).replace(DECEPTIVE, ''), '', n.toString(16))
  }
  assert.equal(`${c(0xe9)}${c(0x1f600)}`.replace(DECEPTIVE, ''), `${c(0xe9)}${c(0x1f600)}`)
})

test('the 180-unit cut never splits a surrogate pair', () => {
  const cut = safeFilename(c(0x1f600).repeat(100))
  assert.equal([...cut].length, 90)
  assert.ok([...cut].every(ch => ch === c(0x1f600)))
})

test('printable writes each deceptive character out, so the trick shows instead of working', () => {
  const backslash = String.fromCharCode(92)
  assert.equal(printable(`x${c(0x1b)}[2Ky${c(0x202e)}z`), ['x', 'u{1b}[2Ky', 'u{202e}z'].join(backslash))
  assert.equal(printable(`plain ${c(0xe9)} ${c(0x1f600)}`), `plain ${c(0xe9)} ${c(0x1f600)}`)
  assert.equal(printable(undefined), 'undefined')
})
