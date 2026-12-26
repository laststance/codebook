import { z } from 'zod'

import { MILLISECONDS_PER_SECOND } from '../constants'
import { NODE_TEST_PAUSES_COUNT_TEXT } from '../nodeTestNativeConstants'

/** What a run did with the timeout its test gives itself: `offMs` when Codebook switched a timeout of that many milliseconds off, `countsPauses` when it could not, or cannot say that it did. A stop without the fact belongs to a test without such a timeout. */
export const ownTimeoutFactSchema = z.union([
  // Node ends a test with a timeout of 0 at once.
  z.strictObject({ offMs: z.number().nonnegative() }),
  z.strictObject({ countsPauses: z.literal(true) }),
])

export type OwnTimeoutFact = z.infer<typeof ownTimeoutFactSchema>

/**
 * Says what became of the test's own timeout, so a pass is never read as fast enough, nor a timeout after a pause as code that fails.
 * Called by {@link testStopNotesOf} for the run's answers and the saved history's, and by {@link projectNodeTestSection} for the test replay.
 *
 * @param fact - What the stop holds.
 * @returns The sentence.
 * @example ownTimeoutText({ offMs: 30_000 }) // => "This test's own timeout of 30 s was off while Codebook ran it; a test that is too slow does not fail by it here."
 * @example ownTimeoutText({ countsPauses: true }) // => "Pauses count towards this test's own timeout in this run."
 */
export function ownTimeoutText(fact: OwnTimeoutFact): string {
  if (!('offMs' in fact)) return NODE_TEST_PAUSES_COUNT_TEXT
  const duration =
    fact.offMs < MILLISECONDS_PER_SECOND
      ? `${fact.offMs} ms`
      : `${fact.offMs / MILLISECONDS_PER_SECOND} s`
  return `This test's own timeout of ${duration} was off while Codebook ran it; a test that is too slow does not fail by it here.`
}
