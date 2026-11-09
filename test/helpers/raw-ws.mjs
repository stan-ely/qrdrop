/**
 * A WebSocket client written by hand on node:net, for the tests that need to
 * behave the way no real client would: keep writing after it has been told
 * to go, never send its own FIN, or open a connection and say nothing.
 * Node's WebSocket closes itself politely, and a polite client cannot show
 * what a listener does with an impolite one.
 */

import { connect } from 'node:net'
import { once } from 'node:events'

/**
 * Connects and asks for the upgrade. Resolves once the response's status
 * line is in, with whatever the server said after it left unread.
 *
 * @param {number} port
 * @param {{ allowHalfOpen?: boolean }} [options] `allowHalfOpen` keeps this
 *   side writing after the server's FIN, which is what an attacker does and
 *   what Node's default (end in reply) would hide.
 * @returns {Promise<{ socket: import('node:net').Socket, status: string }>}
 */
export async function rawUpgrade(port, { allowHalfOpen = false } = {}) {
  const socket = connect({ host: '127.0.0.1', port, allowHalfOpen })
  socket.on('error', () => {})
  await once(socket, 'connect')
  socket.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n'
    + 'Upgrade: websocket\r\nConnection: Upgrade\r\n'
    + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n')
  const status = await new Promise((resolve, reject) => {
    let text = ''
    /** @param {Buffer} chunk */
    const onData = chunk => {
      text += chunk.toString('latin1')
      const end = text.indexOf('\r\n')
      if (end < 0) return
      socket.off('data', onData)
      socket.off('close', onClose)
      resolve(text.slice(0, end))
    }
    const onClose = () => reject(new Error('closed before a status line'))
    socket.on('data', onData)
    socket.on('close', onClose)
  })
  return { socket, status }
}

/**
 * One masked binary frame, as a client must send. The mask is zero, which
 * RFC 6455 permits and which leaves the payload as it is.
 *
 * @param {Uint8Array} payload
 */
export function maskedBinary(payload) {
  const n = payload.length
  /** @type {number[]} */
  const head = [0x82]
  if (n < 126) head.push(0x80 | n)
  else if (n < 65536) head.push(0x80 | 126, n >> 8, n & 0xff)
  else throw new Error('longer than this helper writes')
  return Buffer.concat([Buffer.from(head), Buffer.alloc(4), payload])
}

/**
 * Resolves true if `socket` fully closes within `ms`, false otherwise.
 *
 * @param {import('node:net').Socket} socket
 * @param {number} ms
 */
export function closesWithin(socket, ms) {
  if (socket.destroyed) return Promise.resolve(true)
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), ms)
    socket.once('close', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}
