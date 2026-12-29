import type * as vscode from 'vscode'

/** Whether a breakpoint stands in a file, unlike one on a function's name or on data. */
const isInFile = (
  breakpoint: vscode.Breakpoint,
): breakpoint is vscode.SourceBreakpoint => 'location' in breakpoint

/**
 * Tells whether the editor already holds a breakpoint at the position of a new one.
 *
 * Why it exists: the editor keeps one breakpoint for each file, line and column and drops the other without a word, so a run whose stop is dropped waits for an answer that never comes. A breakpoint on a whole line counts as column 1, as the editor stores both without a column.
 * Called by {@link OwnedRepositoryBreakpoint} before it adds its own.
 * @param wanted - The breakpoint about to be added.
 * @param standing - The editor's breakpoints to look at.
 * @returns `true` when one of them stands at the same position.
 * @example isBreakpointPlaceTaken(stop, vscode.debug.breakpoints) // => false in a file without breakpoints
 */
export function isBreakpointPlaceTaken(
  wanted: vscode.SourceBreakpoint,
  standing: readonly vscode.Breakpoint[],
): boolean {
  const { uri, range } = wanted.location
  return standing
    .filter(isInFile)
    .some(
      ({ location }) =>
        location.uri.fsPath === uri.fsPath &&
        location.range.start.line === range.start.line &&
        location.range.start.character === range.start.character,
    )
}
