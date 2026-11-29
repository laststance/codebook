import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'

/**
 * Tells whether something an arming wait ended with is the arming deadline (the wait's own budget or the signal's timeout) rather than the run ending the arming.
 *
 * Why it exists: a Bun run arms its stops late (a server once it listens, a test once its file has loaded), and a stop the debugger still has not verified when the deadline passes is reported as unbound, while any other end of the wait (an exit, a cancellation) belongs to the run.
 * Called by `VscodeNodeServerDebugger.armStops` and its helpers for a `loader: "bun"` server, and by {@link OwnedNodeTestRun} for an `adapter: "bun-test"` test.
 * @param reason - The error a wait threw, or the arming signal's abort reason.
 * @returns `true` for a {@link WaitTimeoutError} or a `TimeoutError` DOMException; `false` for anything else.
 * @example
 * isArmingDeadline(new DOMException('x', 'TimeoutError')) // => true
 * isArmingDeadline(new Error('the run was stopped')) // => false, the run's own end
 */
export function isArmingDeadline(reason: unknown): boolean {
  return (
    reason instanceof WaitTimeoutError ||
    (reason instanceof DOMException && reason.name === 'TimeoutError')
  )
}
