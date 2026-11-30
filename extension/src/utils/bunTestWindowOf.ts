import { z } from 'zod'

import type { BunTestWindow } from '../runtimeSupport/bunTestHold'

/** The window the test bootstrap answers ({@link bunTestWindowExpression}), exactly: a flag and a count, nothing else. */
const bunTestWindowSchema = z.strictObject({
  insideTest: z.boolean(),
  testsEntered: z.number().int().nonnegative(),
})

/**
 * Reads the answer of the read of the cited test's window at a Bun test's pause ({@link bunTestWindowExpression}).
 * Why it exists: the answer comes from the learner's test process, so it is checked before the run decides by it whether a pause at a declared stop is the cited test's observation.
 * Called by {@link OwnedNodeTestRun} at each pause of a Bun test at a declared stop's place, and by the real-Bun tests with the inspector's value.
 * @param value - The read's value, as the inspector returns it by value.
 * @returns
 * - the window, for `{ insideTest, testsEntered }` with a boolean and a whole count
 * - `undefined` for `null` (the process keeps no window of the run, or cannot tell the paused work from another timer's) or any other answer
 * @example
 * bunTestWindowOf({ insideTest: false, testsEntered: 1 }) // => { insideTest: false, testsEntered: 1 }
 * bunTestWindowOf(null) // => undefined
 */
export function bunTestWindowOf(value: unknown): BunTestWindow | undefined {
  const parsed = bunTestWindowSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
