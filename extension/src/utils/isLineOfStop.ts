import type { OneBasedLine } from '../domainTypes'

import { createStatementLineRule } from './createStatementLineRule'

/**
 * Tells whether a paused line is where a debugger may have put a stop: its own line, or a later one of the same statement.
 * Why: a file that an extension and its server both load pauses both at a stop of either; the side it does not belong to has to know the stop, also where `const link =` was declared and the value on the next line pauses.
 * Called by {@link ExtensionApiServer} and by the debugger of an extension run for a pause that is none of their own stops.
 * @param stop - The stop with its file's text.
 * @param paused - The line on which the thread stands.
 * @example isLineOfStop({ path: 'a.js', text: 'const link =\n  read()\n', line: 1 }, 2) // => true
 */
export function isLineOfStop(
  { line, ...source }: { path: string; text: string; line: OneBasedLine },
  paused: OneBasedLine,
): boolean {
  return (
    paused === line ||
    createStatementLineRule(source, { line, column: 1 }).accepts(paused)
  )
}

/** Whether a line holds nothing that runs: blank, or a comment behind whose end no code follows. */
const BLANK_OR_COMMENT = /^\s*(?:$|\/\/|(?!.*\*\/\s*(?:[^\s/]|\/[^/*]))\/?\*)/

/**
 * Tells whether a thread can stand on a line for a breakpoint of the learner: one on it, one on an earlier line of the same statement, or one on a blank or comment line right above.
 * Why: a debugger moves a breakpoint that stands where nothing runs, and one that Codebook set can move to the same place. Such a pause is the learner's, and nobody else may let it go. Where both stand in one statement and only the debugger knows which was hit, it counts as the learner's too.
 * Called by {@link ExtensionApiServer} and by the debugger of an extension run before either lets a pause go by itself.
 * @param source - The file's text.
 * @param paused - The line on which the thread stands.
 * @param hasBreakpointOn - Whether the learner has a breakpoint on a line of the file.
 * @example isLineOfLearner({ path: 'a.js', text: 'const link =\n  // data\n  read()\n' }, 3, (line) => line === 2) // => true
 */
export function isLineOfLearner(
  source: { path: string; text: string },
  paused: OneBasedLine,
  hasBreakpointOn: (line: OneBasedLine) => boolean,
): boolean {
  const lines = source.text.split('\n')
  // Where a breakpoint on each line begins to look for code: the nearest line from it on that holds any.
  let nextCode = paused
  for (let line = paused; line >= 1; line--) {
    if (!BLANK_OR_COMMENT.test(lines[line - 1] ?? '')) nextCode = line
    if (
      hasBreakpointOn(line) &&
      isLineOfStop({ ...source, line: nextCode }, paused)
    )
      return true
  }
  return false
}
