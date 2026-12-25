import { z } from 'zod'

import type { NodeNativeTestWindow } from '../nodeTestNativeConstants'

const titlePathSchema = z.array(z.string())

const nodeNativeTestWindowSchema = z.object({
  phase: z.enum(['outside', 'hook', 'beforeEach', 'afterEach', 'test']),
  titlePath: titlePathSchema.nullable(),
  registrationsCount: z.number(),
  testsEntered: z.number(),
  untracked: z.boolean(),
  runningTest: z
    .object({
      titlePath: titlePathSchema,
      doubt: z.enum(['other-server', 'other-work', 'unmarked-load']).optional(),
    })
    .optional(),
  ownTimeoutOffMs: z.number().nonnegative().optional(),
})

/**
 * Validates what the test bootstrap answered for {@link nodeNativeTestWindowExpression} over CDP at a `node-native` pause.
 * Called by {@link OwnedNodeTestRun} for each read; the value comes from the learner's test process, so nothing of it is trusted unchecked.
 *
 * @param value - The raw evaluation result.
 * @returns The window, or `undefined` when it is missing or malformed.
 * @example parseNodeNativeTestWindow({ phase: 'test', titlePath: ['A', 'B'], registrationsCount: 2, testsEntered: 1, untracked: false }) // => the same window
 * @example parseNodeNativeTestWindow(null) // => undefined
 */
export function parseNodeNativeTestWindow(
  value: unknown,
): NodeNativeTestWindow | undefined {
  const parsed = nodeNativeTestWindowSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
