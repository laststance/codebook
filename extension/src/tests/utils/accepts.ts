import { createConnection } from 'node:net'

/**
 * Says whether a loopback address accepts a connection on the port now, also from a server that listens on all addresses.
 * @param host - The address.
 * @param port - The port.
 * @returns `true` when it accepts; `false` where the machine lacks the address.
 * @example await accepts('127.0.0.1', 4100) // => true
 */
export function accepts(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}
