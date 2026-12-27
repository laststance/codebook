import { MILLISECONDS_PER_SECOND, NODE_SERVER_LONG_HOLD_MS } from '../constants'

/** The first HTTP status that says the server failed. */
const SERVER_ERROR_STATUS = 500

/**
 * Says whether a request failed after stops held the server for long while it was out.
 *
 * Why it exists: the application's own limits go on while a stop holds the server, so such a failure may be one the application does not have without a debugger. Called by the node-server run for each outcome, by its history, which tells the hold of such a request in every format, and by the replay.
 * @param outcome - The answer's status, absent for a request that broke, and how long stops held the server.
 * @returns `true` for a status of 500 or more, or no status, after {@link NODE_SERVER_LONG_HOLD_MS} or more.
 * @example hasFailedAfterLongHold({ status: 500, heldMs: 14_900 }) // => true
 * @example hasFailedAfterLongHold({ status: 404, heldMs: 14_900 }) // => false
 */
export function hasFailedAfterLongHold({
  status = SERVER_ERROR_STATUS,
  heldMs = 0,
}: {
  status?: number | undefined
  heldMs?: number | undefined
}): boolean {
  return status >= SERVER_ERROR_STATUS && heldMs >= NODE_SERVER_LONG_HOLD_MS
}

/**
 * Words how long stops held the server while a request was out.
 * Called for the run ({@link describeLongHold}) and for the replay's response.
 * @param heldMs - How long, in milliseconds.
 * @returns The words, without a full stop.
 * @example describeHold(14_900) // => 'Stops held the server for 14.9 s of this request'
 */
export function describeHold(heldMs: number): string {
  return `Stops held the server for ${(heldMs / MILLISECONDS_PER_SECOND).toFixed(1)} s of this request`
}

/**
 * Words what a long hold means for a request that failed, without naming a cause: nobody saw one.
 * Called by the node-server run for the chat and the learner, and by the replay.
 * @param heldMs - How long stops held the server.
 * @param options.hasHoldingStop - Whether a declared stop that holds was reached meanwhile, which `hold: "record"` would let go on; the learner's own breakpoint is none.
 * @returns The sentences.
 * @example describeLongHold(14_900, { hasHoldingStop: true }) // => "Stops held the server for 14.9 s of this request, and the application's own limits (timeouts, deadlines) went on meanwhile; Codebook cannot tell whether that changed the outcome. A stop with hold: \"record\" is recorded and lets the server run on."
 */
export function describeLongHold(
  heldMs: number,
  options: { hasHoldingStop: boolean },
): string {
  const advice = options.hasHoldingStop
    ? ' A stop with hold: "record" is recorded and lets the server run on.'
    : ''
  return `${describeHold(heldMs)}, and the application's own limits (timeouts, deadlines) went on meanwhile; Codebook cannot tell whether that changed the outcome.${advice}`
}
