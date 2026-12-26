/** What a test run was asked for and did not get. */
type TestRunGaps = {
  /** Each declared stop the debugger could not place, as `<path>:<line>`. */
  stops: readonly string[]
  /** Each required fact the debugger could not read, as `<mode>:<path> at <path>:<line>`. */
  facts?: readonly string[]
}

/**
 * Words what a test run went on without, as a clause for the reason of its partial history.
 *
 * Why it exists: the replay numbers the stops it holds, so a stop that was left out cannot be seen there; the reason is the one text the run resource, the replay and the Learning Library share, however the test ended. Called by {@link StudyService.nodeHistorySealOutcome} at the seal, and by {@link withUnsealedGaps} for a history that never got one.
 *
 * @param gaps - The stops and the facts the run lacks.
 * @returns The clause, without a capital or a period; `undefined` for a run that got everything it asked for.
 * @example
 * describeTestRunGaps({ stops: ['src/slug.ts:9'], facts: ['value:next at src/slug.ts:12'] })
 * // => 'the run has no pause at src/slug.ts:9, and the debugger could not read the required fact value:next at src/slug.ts:12'
 * describeTestRunGaps({ stops: [] }) // => undefined
 */
export function describeTestRunGaps({
  stops,
  facts = [],
}: TestRunGaps): string | undefined {
  const clauses = [
    ...(stops.length ? [`the run has no pause at ${stops.join(', ')}`] : []),
    ...(facts.length
      ? [
          `the debugger could not read the required ${facts.length === 1 ? 'fact' : 'facts'} ${facts.join(', ')}`,
        ]
      : []),
  ]
  return clauses.length ? clauses.join(', and ') : undefined
}

/**
 * Puts what a run went on without in front of the reason its history is partial for, so a surface that cuts a long reason still names it.
 * Called by {@link StudyService.nodeHistorySealOutcome} for a test that did not pass, and by {@link withUnsealedGaps}.
 * @param gaps - The clause of {@link describeTestRunGaps}.
 * @param reason - Why the history is partial.
 * @returns The two sentences; the reason alone without gaps.
 * @example reasonAfterGaps('the run has no pause at src/slug.ts:9', 'The test did not pass: Test failed · exit code 1.') // => 'The run has no pause at src/slug.ts:9. The test did not pass: Test failed · exit code 1.'
 */
export function reasonAfterGaps(
  gaps: string | undefined,
  reason: string,
): string {
  return gaps
    ? `${gaps.charAt(0).toUpperCase()}${gaps.slice(1)}. ${reason}`
    : reason
}
