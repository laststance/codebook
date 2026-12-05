import assert from 'node:assert/strict'

import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

import { READER_RESULT_BOUND_MS } from './readerResultBound'

/** How often {@link reachHeldPoint} looks at whether the hold started or the operation ended: both are promises of the same process, so a short pause costs a test little. */
const HELD_POINT_POLL_INTERVAL_MS = 5

/**
 * Waits until the editor reaches a step a test holds (`holdNextImage`, `holdNextCommand`), within a budget, and fails the test at once when the operation that should reach it ended first.
 * Why: a bare `await hold.started` never returns when the operation ends without reaching the hold, so the test neither asserts nor runs its `finally` that frees the hold and closes the harness.
 * Called by the replay tests that act while the editor holds a frame or a command.
 * @param started - The hold's `started` promise; it resolves when the editor enters the held step.
 * @param description - What the editor is held at, named in the failure.
 * @param operation - The operation the test started and that should reach the hold, when it has one in flight; its end before the hold fails the wait. A test that has awaited the operation already passes none.
 * @param budgetMs - How long the hold may take to start; the reader's result bound by default.
 * @returns Nothing, once the hold started.
 * @throws The operation's own error when it rejected first; an assertion error when it resolved first; {@link WaitTimeoutError} naming `description` when the budget passed.
 * @example
 * const frame = harness.holdNextImage()
 * const focusing = harness.reader.action('focus-app')
 * await reachHeldPoint(frame.started, 'the frame that shows the moment again', focusing)
 */
export async function reachHeldPoint(
  started: Promise<void>,
  description: string,
  operation?: Promise<unknown>,
  budgetMs = READER_RESULT_BOUND_MS,
): Promise<void> {
  const progress: {
    hasStarted: boolean
    operationEnd?: { error?: unknown; hasFailed: boolean }
  } = { hasStarted: false }
  void started.then(() => {
    progress.hasStarted = true
  })
  // Both outcomes are handled here, so a rejection reaches the test through the throw below, not as an unhandled one.
  void operation?.then(
    () => {
      progress.operationEnd = { hasFailed: false }
    },
    (error: unknown) => {
      progress.operationEnd = { error, hasFailed: true }
    },
  )
  await waitUntil(
    () => progress.hasStarted || progress.operationEnd !== undefined,
    description,
    budgetMs,
    undefined,
    HELD_POINT_POLL_INTERVAL_MS,
  )
  // A hold that started counts even when the operation ended in the same turn.
  if (progress.hasStarted) return
  if (progress.operationEnd?.hasFailed) throw progress.operationEnd.error
  assert.fail(`The operation ended before it reached ${description}`)
}
