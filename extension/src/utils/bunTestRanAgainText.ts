/**
 * Words why a Bun run's stops are attributed to no test although Bun's report confirmed the cited test: Bun ran the cited test again through its `retry` or `repeats` option after a declared stop paused (or the stops paused in different attempts), and the report shows only the last attempt's result; or Codebook could not read how many times Bun ran it.
 *
 * Why it exists: Bun's JUnit report shows a retried or repeated test as one test case with its last attempt's result, so a stop that paused in an earlier attempt observed no part of the run that result describes (Cycle 0156 /gstack-ship pass 3, native adversarial review); only the test bootstrap's count of the tests Bun entered, written once the tests ended, tells it, and the report cannot make such stops citable again.
 * Called by {@link OwnedNodeTestRun} once Bun's report confirmed the cited test, and by {@link nodeTestBunHelp}, which quotes it with placeholders.
 *
 * @param testFile - The cited test file, repository-relative.
 * @param stopNumber - The one-based number of the first declared stop that did not pause in the last attempt.
 * @param stopAttempt - The attempt that stop paused in: how many tests Bun had entered at its pause.
 * @param attempts - How many times Bun ran the cited test: how many tests Bun entered by the end; `undefined` when Codebook could not read that count.
 * @returns The sentence.
 * @example
 * ```ts
 * bunTestRanAgainText('test/slug.test.ts', 1, 1, 2)
 * // => "Bun ran the cited test of test/slug.test.ts 2 times (its retry or repeats option ran it again), and declared stop 1 paused in attempt 1, while Bun's report shows only the last attempt's result, so no stop of the run can be attributed to the cited test; Codebook requires every stop to pause in the attempt whose result Bun's report shows."
 * bunTestRanAgainText('test/slug.test.ts', 1, 1, undefined)
 * // => "Codebook could not read how many times Bun ran the cited test of test/slug.test.ts (…), so no stop of the run can be attributed to the cited test; …"
 * ```
 */
export function bunTestRanAgainText(
  testFile: string,
  stopNumber: number | string,
  stopAttempt: number | string,
  attempts: number | string | undefined,
): string {
  const withdrawal =
    "so no stop of the run can be attributed to the cited test; Codebook requires every stop to pause in the attempt whose result Bun's report shows."
  // Without the count, no stop is known to have paused in the attempt the report shows.
  if (attempts === undefined)
    return `Codebook could not read how many times Bun ran the cited test of ${testFile} (its retry or repeats option can run it again after a declared stop paused, and Bun's report shows only the last attempt's result), ${withdrawal}`
  return `Bun ran the cited test of ${testFile} ${attempts} times (its retry or repeats option ran it again), and declared stop ${stopNumber} paused in attempt ${stopAttempt}, while Bun's report shows only the last attempt's result, ${withdrawal}`
}
