import type { DebugProtocol } from '@vscode/debugprotocol'

/**
 * Says whether a breakpoint only pauses: no condition, count or log message, each of which would be code the debuggers of Codebook's own do not run.
 * Called by {@link BashBreakpoints} and {@link PhpBreakpoints} for each breakpoint the editor sends.
 * @param breakpoint - As the editor's `setBreakpoints` names it.
 * @example isPlainBreakpoint({ line: 12, condition: '$sum > 1' }) // => false
 */
export function isPlainBreakpoint({
  condition,
  hitCondition,
  logMessage,
}: DebugProtocol.SourceBreakpoint): boolean {
  return !condition && !hitCondition && !logMessage
}
