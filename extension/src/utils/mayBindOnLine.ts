import type { OneBasedLine } from '../domainTypes'

import type { LldbGateStop } from './lldbSessionGate'

/**
 * Says whether a stop's breakpoint may stand on the line the debugger bound it on.
 *
 * Why it exists: a declared stop is shown on its own line and nowhere else, but the first statement of a test is only waited for, unseen; a later line that is sure to run next does as well ({@link LldbGateStop.lastLine}). Not a line another stop stands on: the program would already have passed that stop when it is armed.
 * Called by {@link LldbSessionGate} before the program starts, and by {@link LldbBreakpointTables} when the stops were written again.
 *
 * @param stop - The stop.
 * @param line - The line its breakpoint is bound on.
 * @param stops - All stops of the launch.
 * @returns `true` when the breakpoint may stay there.
 * @example mayBindOnLine({ index: 1, realPath: '/r/T.swift', line: 4, lastLine: 6 }, 6, []) // => true
 */
export function mayBindOnLine(
  stop: LldbGateStop,
  line: OneBasedLine | undefined,
  stops: readonly LldbGateStop[],
): boolean {
  if (line === undefined || line === stop.line) return line === stop.line
  return (
    line > stop.line &&
    line <= (stop.lastLine ?? stop.line) &&
    !stops.some(
      (other) =>
        other.index !== stop.index &&
        other.realPath === stop.realPath &&
        other.line === line,
    )
  )
}
