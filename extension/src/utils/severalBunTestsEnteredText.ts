import type { StopNumber } from '../domainTypes'

/**
 * Words why a Bun run's stops are attributed to no test once a declared stop paused after Bun had entered a second test, before Bun's report is read: the run-time variant of the report's several-tests refusal ({@link BUN_REPORT_REFUSAL}).
 *
 * Why it exists: Bun has no listing, so a title pattern that matches two tests runs both, and a learner who saves at the second test's pause ends the run before Bun writes the report that would refuse it; the test bootstrap's count of the tests Bun entered ({@link bunTestWindowExpression}) shows it at that pause already. The count also grows when the cited test runs again through its own `retry` or `repeats` option, which only the report tells apart, so the sentence names both.
 * Called by {@link OwnedNodeTestRun} at such a pause, and by {@link nodeTestBunHelp}, which quotes it with placeholders.
 *
 * @param testsEntered - How many tests Bun had entered.
 * @param testFile - The cited test file, repository-relative.
 * @param stopNumber - The one-based number of the declared stop that paused.
 * @returns The sentence.
 * @example
 * ```ts
 * severalBunTestsEnteredText(2, 'test/slug.test.ts', 1)
 * // => 'Bun had entered 2 tests of test/slug.test.ts when declared stop 1 paused (…), so before Bun\'s report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.'
 * ```
 */
export function severalBunTestsEnteredText(
  testsEntered: number | string,
  testFile: string,
  stopNumber: StopNumber | string,
): string {
  return `Bun had entered ${testsEntered} tests of ${testFile} when declared stop ${stopNumber} paused (another test whose titles join like the cited test's, or the cited test again through its retry or repeats option), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.`
}
