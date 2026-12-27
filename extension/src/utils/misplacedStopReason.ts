import type { OneBasedColumn, OneBasedLine } from '../domainTypes'

/**
 * Says why a declared stop that the debugger put elsewhere holds when it is hit, and what to declare instead.
 *
 * Why it exists: such a hit is no pause of the learner's, and its values are not those of the declared line, so nothing of it is recorded; the chat has to know both. Called by {@link VscodeNodeServerDebugger} for a stop whose place its rule refuses ({@link createStatementLineRule}), for the run's `stops` and for the pause.
 * @param declared - Where the stop was declared.
 * @param bound - Where the debugger put it.
 * @param isReadable - Whether the source could be parsed, so that the other place is known to be another statement.
 * @returns The reason, as the end of a sentence with "because" and without its full stop.
 * @example misplacedStopReason({ line: 20 }, { line: 24, column: 3 }, true) // => 'its declared line 20 holds no code the debugger can stop at, and the debugger put it at 24:3, in another statement; nothing is recorded here, so declare 24:3 or another statement in a new run'
 */
export function misplacedStopReason(
  declared: { line: OneBasedLine },
  bound: { line: OneBasedLine; column: OneBasedColumn },
  isReadable: boolean,
): string {
  const place = `${bound.line}:${bound.column}`
  const where = isReadable
    ? `at ${place}, in another statement`
    : `at ${place}, and Codebook cannot read this source to tell whether that is the same statement`
  return `its declared line ${declared.line} holds no code the debugger can stop at, and the debugger put it ${where}; nothing is recorded here, so declare ${place} or another statement in a new run`
}
