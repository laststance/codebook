/**
 * Says whether a breakpoint only pauses: no condition, count or log message, each of which would be code the debuggers of Codebook's own do not run.
 * Called by {@link BashBreakpoints} and {@link PhpBreakpoints} for each breakpoint the editor sends, and by {@link VscodeRustLldbDebugger} for one the learner has on a stop's line.
 * @param breakpoint - As the editor's `setBreakpoints` or its list of breakpoints names it.
 * @example isPlainBreakpoint({ line: 12, condition: '$sum > 1' }) // => false
 */
export function isPlainBreakpoint({
  condition,
  hitCondition,
  logMessage,
}: {
  condition?: string
  hitCondition?: string
  logMessage?: string
}): boolean {
  return !condition && !hitCondition && !logMessage
}
