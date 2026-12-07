/**
 * Gives the operation window a page request belongs to: the last operation whose input was sent no later than the request's own start.
 *
 * Why it exists: a request is placed in a window by when the page sent it and not by when its event arrived (E-3), and two trackers need that one answer: {@link RouteHandlerRequests} (which route-handler stop a request is for) and {@link PageRequestLog} (which pause's `pageRequests` fact lists it). Called by both, once per request start.
 * @param dispatchedAtMs - The wall time, in epoch milliseconds, at which Codebook sent each operation's input, by operation order (index 0 is operation 1); an operation whose time was never noted is `undefined` or a hole.
 * @param receiptWindow - The operations dispatched when the request's event arrived: the window is never larger.
 * @param wallTimeMs - The request's own start in epoch milliseconds; `undefined` when the event carried none.
 * @returns
 * - `receiptWindow` when no wall time is known
 * - 0 for a request sent before the first operation's input
 * - the number (1-based) of the last operation sent at or before the request, otherwise; an operation without a noted time counts as sent before the request, since it was dispatched before the event arrived
 * @example
 * operationWindowOf([1_000, 2_000], 2, 1_500) // => 1
 * operationWindowOf([1_000, 2_000], 2, 2_000) // => 2 (a request exactly at an input belongs to that operation)
 * operationWindowOf([1_000, 2_000], 2, 900)   // => 0
 * operationWindowOf([1_000, 2_000], 2, undefined) // => 2
 */
export function operationWindowOf(
  dispatchedAtMs: readonly (number | undefined)[],
  receiptWindow: number,
  wallTimeMs: number | undefined,
): number {
  if (wallTimeMs === undefined) return receiptWindow
  let window = 0
  // Operations are sent in order, so the first one known to be sent after the request ends the count; one without a noted time was dispatched before the event arrived.
  for (let index = 0; index < receiptWindow; index++) {
    const sentAtMs = dispatchedAtMs[index]
    if (sentAtMs !== undefined && sentAtMs > wallTimeMs) break
    window = index + 1
  }
  return window
}
