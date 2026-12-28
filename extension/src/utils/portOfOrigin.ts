/**
 * Reads the port of a loopback origin, which always names one.
 * Called by {@link ConfiguredBrowserRun} for a page that another server serves than the one its modules come from.
 * @param origin - The origin.
 * @returns The port.
 * @example portOfOrigin('http://localhost:52011') // => 52011
 */
export function portOfOrigin(origin: string): number {
  return Number(new URL(origin).port)
}
