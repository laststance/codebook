import type * as vscode from 'vscode'

import type { OneBasedLine } from '../domainTypes'
import { ownedBreakpointLedger } from '../ownedBreakpointLedger'

import { isSameFileInAnyCase } from './isSameFileInAnyCase'

/** Whether a breakpoint of the editor stands in a source file. */
function isSourceBreakpoint(
  breakpoint: vscode.Breakpoint,
): breakpoint is vscode.SourceBreakpoint {
  return 'location' in breakpoint
}

/**
 * Tells whether the learner has a breakpoint of their own on a line, at any column. One that they switched off pauses nothing and does not count.
 * Asked by {@link ExtensionStopRegistry}, {@link VscodeChromeExtensionDebugger} and {@link ExtensionApiServer} before a pause at that line is let go on by itself.
 * @param breakpoints - The editor's list, `vscode.debug.breakpoints`.
 * @param place - The file and the one-based line.
 * @example hasLearnerBreakpointOn(vscode.debug.breakpoints, { path: '/repo/shared/names.js', line: 3 }) // => false while only Codebook has one there
 */
export function hasLearnerBreakpointOn(
  breakpoints: readonly vscode.Breakpoint[],
  { path, line }: { path: string; line: OneBasedLine },
): boolean {
  return breakpoints.some(
    (breakpoint) =>
      breakpoint.enabled &&
      isSourceBreakpoint(breakpoint) &&
      !ownedBreakpointLedger.holds(breakpoint) &&
      breakpoint.location.range.start.line + 1 === line &&
      isSameFileInAnyCase(breakpoint.location.uri.fsPath, path),
  )
}
