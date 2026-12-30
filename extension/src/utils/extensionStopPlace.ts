import type { OneBasedLine } from '../domainTypes'

import { isLineOfStop } from './isLineOfStop'

/**
 * Tells where a declared stop of an extension run stood, for its capture: the paused line where that belongs to the stop, with the declared line beside it when the debugger put the stop on a later line of its statement.
 *
 * Why it exists: the capture names the line whose values it holds. With the declared line there, a replay found no source for a stop on `return (` that stood on the line below.
 * Called by {@link VscodeChromeExtensionDebugger} for a stop of the page or the worker and by {@link ExtensionApiServer} for one of the extension's own server.
 *
 * @param stop - The declared stop with its file's text.
 * @param pausedLine - The line of the paused top frame.
 * @returns
 * - The declared line for a stop that stands there, and for a frame that is not in its statement
 * - The paused line with `declaredLine` for a moved stop
 * @example extensionStopPlace({ path: 'row.tsx', text: 'return (\n  <tr />\n)', line: 1 }, 2) // => { line: 2, declaredLine: 1 }
 */
export function extensionStopPlace(
  stop: { path: string; text: string; line: OneBasedLine },
  pausedLine: OneBasedLine,
): { line: OneBasedLine; declaredLine?: OneBasedLine } {
  const { path, text, line } = stop
  return pausedLine === line || !isLineOfStop({ path, text, line }, pausedLine)
    ? { line }
    : { line: pausedLine, declaredLine: line }
}
