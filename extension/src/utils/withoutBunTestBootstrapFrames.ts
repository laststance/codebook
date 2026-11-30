import type { DebugProtocol } from '@vscode/debugprotocol'

import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'

import { canonicalFsPath } from './canonicalFsPath'

/**
 * Leaves the frames of Codebook's test bootstrap out of a paused Bun test's stack.
 *
 * Why it exists: the bootstrap runs each timer callback of the test process ({@link markOtherTimersWork}), so a stop that the test reaches through its own timer has the bootstrap's frames between the test's. The editor greys them out as skipped ({@link bunTestAttachOptions}); a replay's Call Stack shows every recorded frame alike, so they are not recorded.
 * Called by {@link OwnedNodeTestRun} when it captures a stop's frames for the replay; a Vitest run's stack has none of them.
 * @param stack - The paused thread's stack, as the debugger answered it.
 * @param bootstrap - The test bootstrap the launch preloads ({@link BUN_TEST_BOOTSTRAP}).
 * @returns The stack without those frames, and `totalFrames` (when the debugger named one) without their count.
 * @example
 * ```ts
 * withoutBunTestBootstrapFrames({ stackFrames: [slugify, runTimerCallback, testBody], totalFrames: 3 })
 * // => { stackFrames: [slugify, testBody], totalFrames: 2 }
 * ```
 */
export function withoutBunTestBootstrapFrames(
  stack: DebugProtocol.StackTraceResponse['body'],
  bootstrap: string = BUN_TEST_BOOTSTRAP,
): DebugProtocol.StackTraceResponse['body'] {
  const bootstrapPath = canonicalFsPath(bootstrap)
  const stackFrames = stack.stackFrames.filter(
    ({ source }) =>
      !source?.path || canonicalFsPath(source.path) !== bootstrapPath,
  )
  const leftOut = stack.stackFrames.length - stackFrames.length
  return stack.totalFrames === undefined
    ? { stackFrames }
    : { stackFrames, totalFrames: stack.totalFrames - leftOut }
}
