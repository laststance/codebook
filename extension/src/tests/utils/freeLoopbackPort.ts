import { randomInt } from 'node:crypto'
import { createSocket, type Socket } from 'node:dgram'
import { createServer } from 'node:net'

/** The first port the helper gives out. Below 25000 stand ports that tests name themselves (24678 of Vite, 24999). */
const FIRST_PORT = 25_000
/** The last one. Linux hands out ports from 32768 by default, macOS and Windows from 49152; a test that names a port of its own keeps out of the helper's. */
const LAST_PORT = 29_499
/** How many numbers are tried before the helper gives up. */
const MAX_TRIES = 100

/** Holds a number for this process with a UDP socket, which no other process can bind meanwhile and which leaves the TCP port of the same number free. @example await holdNumber(25_004) // => undefined while another process holds it */
function holdNumber(port: number): Promise<Socket | undefined> {
  return new Promise((resolve) => {
    const holder = createSocket('udp4')
    holder.once('error', () => {
      holder.close()
      resolve(undefined)
    })
    holder.bind({ port, address: '127.0.0.1', exclusive: true }, () => {
      // The hold ends with the process and never keeps it alive.
      holder.unref()
      resolve(holder)
    })
  })
}

/** Says why a TCP server cannot listen at an address right now. @example await listenErrorAt(4100, '127.0.0.1') // => 'EADDRINUSE', or undefined where one can */
function listenErrorAt(
  port: number,
  host: string,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.once('error', (error: NodeJS.ErrnoException) =>
      resolve(error.code ?? error.message),
    )
    probe.listen(port, host, () => probe.close(() => resolve(undefined)))
  })
}

/**
 * Finds a loopback port for a server that a test starts later, or a port where nothing answers, and keeps it for this test process.
 *
 * Why: a port that the system picked for a probe is free for anyone once the probe closed. Linux picks at random for every server on port 0 and every connection, so another test took 2 of 416 runs' ports in CI (Issue 553). These ports lie where the system never picks by itself, and a UDP socket of the same number holds each one against the other test processes until this one ends.
 * @param nextNumber - Gives the next number to try; random ones of the helper's own range unless a test of the helper names them.
 * @returns The port, a new one for every call.
 * @throws When {@link MAX_TRIES} numbers were all taken.
 * @example await freeLoopbackPort() // => 27311
 */
export async function freeLoopbackPort(
  nextNumber: () => number = () => randomInt(FIRST_PORT, LAST_PORT + 1),
): Promise<number> {
  for (let tries = 0; tries < MAX_TRIES; tries += 1) {
    const port = nextNumber()
    const holder = await holdNumber(port)
    if (!holder) continue
    // The product looks at both addresses; a machine without IPv6 gives another error there, which takes nothing.
    if (
      (await listenErrorAt(port, '127.0.0.1')) === undefined &&
      (await listenErrorAt(port, '::1')) !== 'EADDRINUSE'
    )
      return port
    holder.close()
  }
  throw new Error(`No free port in ${MAX_TRIES} tries.`)
}
