import type { OneBasedColumn, OneBasedLine } from '../domainTypes'

import {
  createStatementLineRule,
  type StatementLineRule,
} from './createStatementLineRule'

/**
 * Makes the rule for the lines a debugger may bind a declared stop on, from the source the article cites for that stop.
 *
 * Why it exists: servers, scripts and tests take a stop that moved within its statement (`return (` whose element begins on the next line) and refuse every other line. One place finds the source, so that no kind of run judges the stop by another text than the one whose hash it checked.
 * Called by {@link OwnedNodeTestRun} and by the debugger of a server or script run as either sets a stop.
 *
 * @param citedSources - The article's text of every source the run cites.
 * @param declared - Where the stop was declared, with the hash of its file.
 * @returns The rule; a stop whose source is not among the cited ones may stand on its declared line alone.
 * @example citedStatementLineRule(sources, { path: 'src/row.tsx', hash, line: 2, column: 3 }).accepts(3) // => true for `return (` on line 2 and `<tr>` on line 3
 */
export function citedStatementLineRule(
  citedSources: readonly { path: string; hash: string; text: string }[],
  declared: {
    path: string
    hash: string
    line: OneBasedLine
    column: OneBasedColumn
  },
): StatementLineRule {
  return createStatementLineRule(
    citedSources.find(
      ({ path, hash }) => path === declared.path && hash === declared.hash,
    ),
    declared,
  )
}
