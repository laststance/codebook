import { StudyError } from '../errors'
import type { NodeTestPreparationControl } from '../runtime'

/** What the learner does after an `adapter: "bun-test"` start ended before its launch, in place of the general `RUNTIME_FAILED` recovery, which is worded for a browser click. */
const BUN_TEST_PREPARATION_ENDED_RECOVERY =
  "Codebook ended the run before it launched Bun's test runner; no test ran, no stop was recorded and no learning was saved. If Bun answers slowly, check that `bun --version` answers quickly in a terminal. Then start a new run deliberately with a new key; never retry automatically."

/**
 * Ends an `adapter: "bun-test"` start that was stopped, or whose preparation deadline has passed, before the run's history begins.
 *
 * Why it exists: looking up the learner's Bun (`planBunTestExecution`) runs a Bun process and can take up to its own read limit; a start that passed its deadline or was stopped meanwhile must not go on to its history and its run, as a Vitest root listing that outlived the deadline does not.
 * Called by the study environment's pre-history check right before and right after it looks for the learner's Bun, and when that plan fails: a failure that comes once the start was stopped or past its deadline then ends the start with this refusal, not with the plan's own (a late `PREREQUISITE_MISSING` naming Bun), while a failure in time reaches the learner unchanged.
 * @param control - The start's cancellation, its preparation deadline and the clock that deadline is measured on.
 * @param testFile - The configuration's repository-relative test file, which the cause names.
 * @throws A `RUNTIME_FAILED` {@link StudyError} whose cause says whether the start was stopped or ran out of time, with a test-run recovery.
 * @example
 * assertBunTestPreparationActive({ signal, deadlineAt: Date.now() + 60_000, now: Date.now }, 'test/slug.test.ts') // returns while the start goes on
 */
export function assertBunTestPreparationActive(
  control: Pick<NodeTestPreparationControl, 'signal' | 'deadlineAt' | 'now'>,
  testFile: string,
): void {
  const stopped = control.signal.aborted
  if (!stopped && control.now() < control.deadlineAt) return
  throw new StudyError(
    'RUNTIME_FAILED',
    'The node-test run ended before its first stop: its preparation ended while Codebook looked for Bun.',
    // A stop and a passed deadline end the start alike; the cause tells the learner which one it was.
    stopped
      ? `node-test's start of ${testFile} was stopped before Codebook launched Bun.`
      : `node-test's preparation deadline passed before Codebook could plan ${testFile} on Bun.`,
    BUN_TEST_PREPARATION_ENDED_RECOVERY,
  )
}
