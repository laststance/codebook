import { acceptsConnection } from './acceptsConnection'

/**
 * A loopback address that Codebook reaches a server it started at: a Node server run's own, or the API of a page's run.
 * Made by {@link waitForServerReadiness}, which tries both and keeps the one the server accepts on.
 * @example '::1' // a server that listens on IPv6 only
 */
export type LoopbackHost = '127.0.0.1' | '::1'

/**
 * Tries one TCP connection to a loopback address and port and closes it again, so that readiness can tell which loopback address a server accepts on.
 * Called by {@link waitForServerReadiness} once per address and round.
 * @param host - The loopback address to connect to.
 * @param port - The declared port.
 * @param timeoutMs - How long the connection may take before it counts as refused.
 * @param signal - Aborts the probe: the socket is destroyed and the promise rejects with the signal's reason.
 * @returns
 * - `true` when the address accepted the connection
 * - `false` when it refused, failed or did not answer within `timeoutMs`
 * @throws The signal's reason when it aborts.
 * @example
 * await acceptsLoopbackConnection('127.0.0.1', 4100, 250, signal) // => true while a server accepts on 127.0.0.1:4100
 */
export function acceptsLoopbackConnection(
  host: LoopbackHost,
  port: number,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  return acceptsConnection(host, port, timeoutMs, signal)
}
