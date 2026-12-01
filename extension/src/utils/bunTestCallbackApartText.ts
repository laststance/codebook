/**
 * Words why a Bun run's stops are attributed to no test although Bun's report confirmed the cited test: Codebook's test bootstrap registered an `onTestFinished` callback of the test apart from the test's async context, so Bun ended it where Bun alone could wait for its `done` and time the test out.
 *
 * Why it exists: Bun 1.4.5 misreads a callback registered in any async context as one that takes a `done`, and the bootstrap's marks are one wherever they ran work, so it registers a callback that the test registers in another timer's work, or in its own timer that fires inside such work, in no async context, where Bun reads it right. A learner who registered it inside an `AsyncLocalStorage` context of their own would see Bun wait for that `done` without Codebook, and their test fail by its timeout; the marks' context cannot be told from theirs, so a pass in Bun's report is not known to be the result Bun alone gives (/gstack-ship pass 3, Codex structured review). The bootstrap writes a marker instead of the count of the tests Bun entered ({@link BUN_TEST_CALLBACK_APART_MARKER}).
 * Called by {@link OwnedNodeTestRun} once Bun's report confirmed the cited test and the marker stands in the count's file, and by {@link nodeTestBunHelp}, which quotes it with a placeholder.
 *
 * @param testFile - The cited test file, repository-relative.
 * @returns The sentence.
 * @example
 * ```ts
 * bunTestCallbackApartText('test/slug.test.ts')
 * // => "Codebook registered an onTestFinished callback that the cited test of test/slug.test.ts registered in another timer's work, or in its own timer that fired inside such work, outside the test's async context (…), so no stop of the run can be attributed to the cited test; Codebook requires a cited test whose onTestFinished callbacks Bun runs as without Codebook."
 * ```
 */
export function bunTestCallbackApartText(testFile: string): string {
  return `Codebook registered an onTestFinished callback that the cited test of ${testFile} registered in another timer's work, or in its own timer that fired inside such work, outside the test's async context (Bun ends such a callback without a done call, where Bun alone could wait for one and fail the test by its timeout, so Bun's report may not show the result Bun alone gives), so no stop of the run can be attributed to the cited test; Codebook requires a cited test whose onTestFinished callbacks Bun runs as without Codebook.`
}
