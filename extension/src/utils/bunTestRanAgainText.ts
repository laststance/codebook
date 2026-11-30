/**
 * Words why a Bun run's stops are attributed to no test although Bun's report confirmed the cited test: Bun ran the cited test more than once through its `retry` or `repeats` option, or Codebook could not read how many times it ran it.
 *
 * Why it exists: Bun's JUnit report shows a retried or repeated test as one test case with its last attempt's result, so a stop that paused in an earlier attempt observed no part of the run that result describes (Cycle 0156 /gstack-ship pass 3, native adversarial review). A stop that paused in the last attempt is no surer: work that an earlier attempt left behind (a promise it was waiting for, after its own timeout failed it, for example) runs on in the later one, in the same process, and nothing at the pause tells it from the later attempt's work (Cycle 0157, review round). Only the test bootstrap's count of the tests Bun entered, written once the tests ended, tells that Bun ran the test again.
 * Called by {@link OwnedNodeTestRun} once Bun's report confirmed the cited test, and by {@link nodeTestBunHelp}, which quotes it with placeholders.
 *
 * @param testFile - The cited test file, repository-relative.
 * @param attempts - How many times Bun ran the cited test: how many tests Bun entered by the end; `undefined` when Codebook could not read that count.
 * @returns The sentence.
 * @example
 * ```ts
 * bunTestRanAgainText('test/slug.test.ts', 2)
 * // => "Bun ran the cited test of test/slug.test.ts 2 times (its retry or repeats option ran it again), and work of an earlier attempt can run on in a later one, while Bun's report shows only the last attempt's result, so no stop of the run can be attributed to the cited test; Codebook requires a cited test that Bun ran once."
 * bunTestRanAgainText('test/slug.test.ts', undefined)
 * // => "Codebook could not read how many times Bun ran the cited test of test/slug.test.ts (…), so no stop of the run can be attributed to the cited test; …"
 * ```
 */
export function bunTestRanAgainText(
  testFile: string,
  attempts: number | string | undefined,
): string {
  const withdrawal =
    'so no stop of the run can be attributed to the cited test; Codebook requires a cited test that Bun ran once.'
  // Without the count, the test is not known to have run once.
  if (attempts === undefined)
    return `Codebook could not read how many times Bun ran the cited test of ${testFile} (its retry or repeats option can run it again, and Bun's report shows only the last attempt's result), ${withdrawal}`
  return `Bun ran the cited test of ${testFile} ${attempts} times (its retry or repeats option ran it again), and work of an earlier attempt can run on in a later one, while Bun's report shows only the last attempt's result, ${withdrawal}`
}
