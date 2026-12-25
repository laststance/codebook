/**
 * The failure of a declared stop the debugger could not place where it was declared: it bound the breakpoint on another line, or nowhere.
 * Why it exists: while the run stands at an earlier pause nothing was resumed yet, so this failure costs only the stop, never the run (Cycle 0204); every other failure of an arming (a changed source, a lost session) still ends the run. Thrown by {@link OwnedNodeTestRun} and {@link ConfiguredBrowserRun} while they arm a stop, and by {@link OwnedRepositoryBreakpoint.assertBoundAsDeclared}.
 * @example throw new StopNotPlacedError('Declared breakpoint 214:5 is bound at 221:3; …')
 */
export class StopNotPlacedError extends Error {
  /**
   * @param message - The failure's text for a run that ends with it.
   * @param placement - The same for a run that goes on without the stop, when the text of an ended run also says how to start a new one.
   */
  constructor(
    message: string,
    readonly placement: string = message,
  ) {
    super(message)
  }
}

/**
 * Words why a run went on without a declared stop the debugger could not place, for `stopsNotReached`: every kind of run says it the same way.
 * Called by {@link OwnedNodeTestRun} and {@link ConfiguredBrowserRun} once the stop was given up.
 * @param refusal - The failure of the stop's arming, whose text names the positions that would work.
 * @returns The sentence for the run resource and the saved history.
 * @example stopNotPlacedReason(new StopNotPlacedError('Declared breakpoint 9:1 is bound at 11:5; …')) // => 'The debugger could not place this stop, so the run went on without it. Declared breakpoint 9:1 is bound at 11:5; …'
 */
export function stopNotPlacedReason(refusal: StopNotPlacedError): string {
  return `The debugger could not place this stop, so the run went on without it. ${refusal.placement}`
}
