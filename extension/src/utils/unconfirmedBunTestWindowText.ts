import type { StopNumber } from '../domainTypes'

/**
 * Words why a Bun run's stops are attributed to no test once a declared stop paused while Codebook could not read the cited test's window: the pause may have come from a `beforeAll` or `afterAll` hook or from another timer's work, and Bun's report shows which test ran, never where a pause came from, so no report makes the stops citable again. When the test bootstrap kept no window at all, the sentence names its reason (a `bunfig.toml` test preload that names `bun:test`, for example), which the learner can change, besides the hooks and timers it then cannot tell apart (/gstack-ship pass 3, red team).
 *
 * Why it exists: on Bun a hook, or the work of a timer that the running test did not set, can run the declared line while the cited test passes, and only the test bootstrap's window ({@link bunTestWindowExpression}) tells such a pause from the test's; a read of it that timed out, or that answered no window (none is kept, or it cannot tell the test's work from another timer's), leaves the pause's place unknown, so the run withdraws its stops' attribution instead of replaying the pause as the test's observation.
 * Called by {@link OwnedNodeTestRun} at such a pause, with the bootstrap's reason when the read answered one, and by {@link nodeTestBunHelp}, which quotes both forms with placeholders.
 *
 * @param testFile - The cited test file, repository-relative.
 * @param stopNumber - The one-based number of the declared stop that paused.
 * @param absence - Why the test bootstrap kept no window, as the read answered it, already bounded to one line ({@link bunTestWindowOf}); `undefined` when it kept one that could not tell the paused work apart, or the read failed or answered nothing else it accepts.
 * @returns The sentence.
 * @example
 * ```ts
 * unconfirmedBunTestWindowText('test/slug.test.ts', 1)
 * // => "Codebook could not read whether the cited test of test/slug.test.ts was running when declared stop 1 paused (…), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test."
 * unconfirmedBunTestWindowText('test/slug.test.ts', 1, 'a hook was refused')
 * // => "Codebook could not read whether the cited test of test/slug.test.ts was running when declared stop 1 paused, since Codebook's test bootstrap kept no test window (a hook was refused): … Codebook requires a pause inside the cited test."
 * ```
 */
export function unconfirmedBunTestWindowText(
  testFile: string,
  stopNumber: StopNumber | string,
  absence?: string,
): string {
  // A bootstrap that kept no window names its reason, the cause the learner can change, before the hooks and timers it then cannot tell apart.
  if (absence !== undefined)
    return `Codebook could not read whether the cited test of ${testFile} was running when declared stop ${stopNumber} paused, since Codebook's test bootstrap kept no test window (${absence}): a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show, so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.`
  return `Codebook could not read whether the cited test of ${testFile} was running when declared stop ${stopNumber} paused (a beforeAll or afterAll hook, or the work of a timer that the running test did not set, may have run the stop's line, which Bun's report cannot show), so no stop of the run can be attributed to the cited test; Codebook requires a pause inside the cited test.`
}
