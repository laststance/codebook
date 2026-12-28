import { connect } from 'node:net'

/**
 * Tries one TCP connection to an address and closes it again; nothing is sent.
 * Called by {@link acceptsLoopbackConnection} for a server of this machine, and by {@link readHotFile} for the address a Vite dev server wrote down.
 * @param host - The host, a name or an address.
 * @param port - The port.
 * @param timeoutMs - How long the connection may take before it counts as refused.
 * @param signal - Aborts the probe: the socket is destroyed and the promise rejects with the signal's reason.
 * @returns
 * - `true` when something accepted the connection
 * - `false` when it was refused, failed or got no answer within `timeoutMs`
 * @throws The signal's reason when it aborts.
 * @example await acceptsConnection('localhost', 5173, 1_000, signal) // => true while a server accepts there
 */
export function acceptsConnection(
  host: string,
  port: number,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const socket = connect({ host, port })
    const finish = (accepted: boolean): void => {
      signal.removeEventListener('abort', onAbort)
      socket.destroy()
      resolve(accepted)
    }
    const onAbort = (): void => {
      socket.destroy()
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    // A refused or unreachable address is an answer, not a failure.
    socket.once('error', () => finish(false))
  })
}
