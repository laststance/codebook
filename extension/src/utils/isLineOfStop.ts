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
