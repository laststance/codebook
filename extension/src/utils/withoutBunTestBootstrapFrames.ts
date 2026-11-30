import type { DebugProtocol } from '@vscode/debugprotocol'

import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'

import { canonicalFsPath } from './canonicalFsPath'

/** The prefix js-debug names the runtime's own files with. */
const RUNTIME_SOURCE_PREFIX = '<node_internals>/'

/**
 * Tells whether a frame of a paused stack only names where an async part of it begins.
 * Called by {@link withoutBunTestBootstrapFrames}.
 * @param frame - A frame, or nothing past the stack's end.
 * @returns `true` for a label.
 * @example isLabel({ id: 4, name: 'async', line: 0, column: 0, presentationHint: 'label' }) // => true
 */
function isLabel(frame: DebugProtocol.StackFrame | undefined): boolean {
  return frame?.presentationHint === 'label'
}

/**
 * Tells whether a frame of a paused stack runs one of the runtime's own files.
 * Called by {@link withoutBunTestBootstrapFrames}.
 * @param frame - The frame.
 * @returns `true` for such a frame.
 * @example isRuntimeFrame({ id: 5, name: 'run', line: 145, column: 1, source: { path: '<node_internals>/async_hooks' } }) // => true
 */
function isRuntimeFrame(frame: DebugProtocol.StackFrame): boolean {
  return Boolean(frame.source?.path?.startsWith(RUNTIME_SOURCE_PREFIX))
}

/**
 * Tells whether a frame of a paused stack runs the engine's native code: it names no source.
 * Called by {@link withoutBunTestBootstrapFrames}.
 * @param frame - The frame.
 * @returns `true` for such a frame, and `false` for a label.
 * @example isNativeFrame({ id: 5, name: 'setTimeout', line: 1, column: 1 }) // => true
 */
function isNativeFrame(frame: DebugProtocol.StackFrame): boolean {
  return !frame.source?.path && !isLabel(frame)
}

/**
 * Leaves the frames of Codebook's test bootstrap out of a paused Bun test's stack, with the frames of the engine's and the runtime's that only its wrapping makes.
 *
 * Why it exists: the bootstrap runs the timer callbacks of the test process ({@link markOtherTimersWork}), so a stop that the test reaches through its own timer has the bootstrap's frames between the test's. The editor greys them out as skipped ({@link bunTestAttachOptions}); a replay's Call Stack shows every recorded frame alike, so they are not recorded. Bun shows the proxy of a replaced timer function as a nameless frame right below the bootstrap's, and the async context a callback runs in as a frame of `node:async_hooks` beside it.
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
  const isBootstrapFrame = (
    frame: DebugProtocol.StackFrame | undefined,
  ): boolean =>
    Boolean(frame?.source?.path) &&
    canonicalFsPath(frame?.source?.path ?? '') === bootstrapPath
  const stackFrames = stack.stackFrames
    .filter((frame, index, frames) => {
      const isBelowBootstrap = isBootstrapFrame(frames[index - 1])
      const isBesideBootstrap =
        isBelowBootstrap || isBootstrapFrame(frames[index + 1])
      return !(
        isBootstrapFrame(frame) ||
        // The proxy of a replaced timer function.
        (isNativeFrame(frame) && isBelowBootstrap) ||
        // The async context a callback runs in.
        (isRuntimeFrame(frame) && isBesideBootstrap)
      )
    })
    // A label names where an async part of the stack begins; one whose part held only frames left out goes with them.
    .filter(
      (frame, index, frames) => !isLabel(frame) || !isLabel(frames[index + 1]),
    )
  const leftOut = stack.stackFrames.length - stackFrames.length
  return stack.totalFrames === undefined
    ? { stackFrames }
    : { stackFrames, totalFrames: stack.totalFrames - leftOut }
}
