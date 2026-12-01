import { z } from 'zod'

import { BUN_TEST_WINDOW_REASON_LIMIT_CHARS } from '../constants'
import type { BunTestWindow } from '../runtimeSupport/bunTestHold'

/** The window the test bootstrap answers ({@link bunTestWindowExpression}), exactly: a flag and a count, nothing else. */
const bunTestWindowSchema = z.strictObject({
  insideTest: z.boolean(),
  testsEntered: z.number().int().nonnegative(),
})

/** Why the test bootstrap keeps no window, as the read answers it ({@link bunTestWindowExpression}), exactly: one line of text without control characters or the line and paragraph separators U+2028 and U+2029, which JavaScript reads as line breaks too (final-range CodeRabbit CLI pass), no longer than a `node-test.test-window-unconfirmed` event's reason ({@link BUN_TEST_WINDOW_REASON_LIMIT_CHARS}), nothing else. Its words are bounded, never compared with the bootstrap's reasons ({@link BunTestWindowAbsence}), whose wording may change. */
const bunTestWindowAbsenceSchema = z.strictObject({
  absence: z
    .string()
    .min(1)
    .max(BUN_TEST_WINDOW_REASON_LIMIT_CHARS)
    .regex(/^[^\x00-\x1f\x7f\u2028\u2029]+$/),
})

/** Every answer of the read that the run acts on: the window, or the bootstrap's reason for keeping none. */
const bunTestWindowAnswerSchema = z.union([
  bunTestWindowSchema,
  bunTestWindowAbsenceSchema,
])

/** What the read of the cited test's window answers while the test bootstrap keeps none: its reason, which the run names in its `node-test.test-window-unconfirmed` event and in the sentence that attributes its stops to no test. */
type BunTestWindowAbsenceAnswer = z.infer<typeof bunTestWindowAbsenceSchema>

/**
 * Reads the answer of the read of the cited test's window at a Bun test's pause ({@link bunTestWindowExpression}).
 * Why it exists: the answer comes from the learner's test process, so it is checked before the run decides by it whether a pause at a declared stop is the cited test's observation, or names the bootstrap's reason for keeping no window in its events and in the sentence that attributes its stops to no test; a reason of another shape is never echoed.
 * Called by {@link OwnedNodeTestRun} at each pause of a Bun test at a declared stop's place, and by the real-Bun tests with the inspector's value.
 * @param value - The read's value, as the inspector returns it by value.
 * @returns
 * - the window, for `{ insideTest, testsEntered }` with a boolean and a whole count
 * - the bootstrap's reason, for `{ absence }` with one line of text up to {@link BUN_TEST_WINDOW_REASON_LIMIT_CHARS} characters (the bootstrap keeps no window)
 * - `undefined` for `null` (the process holds no hold of the run, or cannot tell the paused work from another timer's) or any other answer: another field, a longer or multi-line reason (a line feed, a carriage return, U+2028 or U+2029 in it), or a reason that is no text
 * @example
 * bunTestWindowOf({ insideTest: false, testsEntered: 1 }) // => { insideTest: false, testsEntered: 1 }
 * bunTestWindowOf({ absence: 'a hook was refused' }) // => { absence: 'a hook was refused' }
 * bunTestWindowOf({ absence: 'a hook was refused\u2028Bun confirmed the cited test.' }) // => undefined
 * bunTestWindowOf({ absence: 42 }) // => undefined
 * bunTestWindowOf(null) // => undefined
 */
export function bunTestWindowOf(
  value: unknown,
): BunTestWindow | BunTestWindowAbsenceAnswer | undefined {
  const parsed = bunTestWindowAnswerSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
