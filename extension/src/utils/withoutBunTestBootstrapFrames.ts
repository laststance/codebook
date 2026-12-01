import { realpathSync } from 'node:fs'
import { normalize } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'

import type { NodeTestRunPlan } from './planNodeTestExecution'

/** The path js-debug names the runtime's `node:async_hooks` module by, in which the bootstrap runs a marked callback's async context; Bun 1.4.5 announces the module to the debugger because the bootstrap loads it after the debugger attached. */
const ASYNC_CONTEXT_SOURCE = '<node_internals>/async_hooks'

/** The names js-debug gives the async context's `AsyncLocalStorage.prototype.run` (js-debug 1.140.1 on Bun 1.4.5): with the class of the store it runs on in the paused part of a stack, bare in an async part. */
const ASYNC_CONTEXT_FRAME_NAME = /^(?:AsyncLocalStorage\.)?run$/

/** The spellings of each test bootstrap whose real path was resolved, by the path the launch preloads it with ({@link bootstrapSpellingsOf}). */
const spellingsByBootstrap = new Map<string, ReadonlySet<string>>()

/**
 * Tells whether a frame of a paused stack only names where an async part of it begins.
 * Called by {@link withoutBunTestBootstrapFrames} and {@link isEmptiedPart}.
 * @param frame - A frame, or nothing past the stack's end.
 * @returns `true` for a label.
 * @example isLabel({ id: 4, name: 'async', line: 0, column: 0, presentationHint: 'label' }) // => true
 */
function isLabel(frame: DebugProtocol.StackFrame | undefined): boolean {
  return frame?.presentationHint === 'label'
}

/**
 * Tells whether a frame of a paused stack runs `AsyncLocalStorage.prototype.run` of the runtime's `node:async_hooks`, as the async context of a marked callback does; the learner's own stores run the same function.
 * Called by {@link isWrappingFrame}, which tells the bootstrap's context from the learner's by where the frame stands.
 * @param frame - A frame, or nothing above the stack's top.
 * @returns `true` for such a frame.
 * @example isAsyncContextFrame({ id: 5, name: 'AsyncLocalStorage.run', line: 144, column: 29, source: { path: '<node_internals>/async_hooks' } }) // => true
 */
function isAsyncContextFrame(
  frame: DebugProtocol.StackFrame | undefined,
): boolean {
  return (
    frame?.source?.path === ASYNC_CONTEXT_SOURCE &&
    ASYNC_CONTEXT_FRAME_NAME.test(frame.name)
  )
}

/**
 * Tells whether a frame of a paused stack runs the engine's native code: it names no source.
 * Called by {@link isWrappingFrame}.
 * @param frame - The frame.
 * @returns `true` for such a frame, and `false` for a label.
 * @example isNativeFrame({ id: 5, name: 'setTimeout', line: 1, column: 1 }) // => true
 */
function isNativeFrame(frame: DebugProtocol.StackFrame): boolean {
  return !frame.source?.path && !isLabel(frame)
}

/**
 * Tells whether a frame of a paused Bun stack is one that only the test bootstrap's wrapping makes, judged by the two frames above it (its callees), as the debugger answered them.
 *
 * Those frames are the bootstrap's own; the nameless native frame of a replaced timer function's proxy, right below the bootstrap's frame that the proxy calls; and the async context a marked callback runs in: the runtime's `AsyncLocalStorage.prototype.run` right below the bootstrap's frame it runs, and the nameless native frame of the bound function that calls it, right below that one (an async part shows no bound function's frame). Every other frame stays, a frame of the runtime's files that the learner's callback runs included, also right above a frame of the bootstrap's: an emitter's `emit`, the learner's own `AsyncLocalStorage.run`, the function `AsyncResource.bind` made (js-debug 1.140.1 on Bun 1.4.5, Cycle 0157 /gstack-ship pass 2).
 * Called by {@link withoutBunTestBootstrapFrames} for each frame of a Bun stack.
 * @param frame - The frame judged.
 * @param above - The frame right above it, which it called; nothing at the stack's top.
 * @param twoAbove - The frame above that one; nothing near the stack's top.
 * @param isBootstrapFrame - Tells whether a frame runs in the test bootstrap.
 * @returns `true` for a frame that only the bootstrap's wrapping makes.
 * @example isWrappingFrame(boundRunFrame, asyncContextRunFrame, runCallbackFrame, isBootstrapFrame) // => true
 */
function isWrappingFrame(
  frame: DebugProtocol.StackFrame,
  above: DebugProtocol.StackFrame | undefined,
  twoAbove: DebugProtocol.StackFrame | undefined,
  isBootstrapFrame: (frame: DebugProtocol.StackFrame | undefined) => boolean,
): boolean {
  if (isBootstrapFrame(frame)) return true
  // Right below a frame of the bootstrap's: the proxy that called its timer function, or the async context that runs its callback.
  if (isBootstrapFrame(above))
    return isNativeFrame(frame) || isAsyncContextFrame(frame)
  // The bound function that calls that async context.
  return (
    isNativeFrame(frame) &&
    isAsyncContextFrame(above) &&
    isBootstrapFrame(twoAbove)
  )
}

/**
 * Writes a file path in a form in which two spellings of one path compare equal, without reading the file system: normalized, and without letter case on macOS and Windows, whose volumes ignore case (the form of {@link canonicalFsPath}, without its real-path read).
 * Called by {@link bootstrapSpellingsOf} for the bootstrap's spellings and by {@link withoutBunTestBootstrapFrames} for each frame's path.
 * @param fsPath - A file path, as the launch or the debugger names it.
 * @returns The path's comparable form, for equality checks only.
 * @example comparablePath('/Ext/dist/../dist/bunTestBootstrap.js') // => '/ext/dist/buntestbootstrap.js' on macOS
 */
function comparablePath(fsPath: string): string {
  const normalized = normalize(fsPath)
  return process.platform === 'darwin' || process.platform === 'win32'
    ? normalized.toLowerCase()
    : normalized
}

/**
 * Gives the spellings a frame of a paused Bun stack can name the test bootstrap with, in {@link comparablePath}'s form: the path the launch preloads, and its real path, which Bun names the preloaded file by when the extension is reached through a symbolic link (Bun 1.4.5).
 *
 * The real path is read once per bootstrap and remembered for the extension host's life, so capturing a stop reads no file per frame: such a read blocks the extension host, cancellation included, for as long as the file system holding a frame's file takes to answer. The bootstrap is Codebook's own file, which does not move while the host runs. A bootstrap that cannot be resolved is not remembered, so the next stop tries again.
 * Called by {@link withoutBunTestBootstrapFrames} for a Bun stop.
 * @param bootstrap - The test bootstrap the launch preloads.
 * @returns The bootstrap's comparable spellings: its path as given, and its real path when that resolves.
 * @example bootstrapSpellingsOf('/ext/linked/dist/bunTestBootstrap.js') // => Set { '/ext/linked/dist/buntestbootstrap.js', '/volumes/work/codebook/dist/buntestbootstrap.js' } on macOS, when /ext/linked links to /Volumes/work/codebook
 */
function bootstrapSpellingsOf(bootstrap: string): ReadonlySet<string> {
  const remembered = spellingsByBootstrap.get(bootstrap)
  if (remembered) return remembered
  try {
    const spellings = new Set([
      comparablePath(bootstrap),
      comparablePath(realpathSync.native(bootstrap)),
    ])
    spellingsByBootstrap.set(bootstrap, spellings)
    return spellings
  } catch {
    // A bootstrap that does not resolve keeps the spelling it was given, and is resolved again at the next stop.
    return new Set([comparablePath(bootstrap)])
  }
}

/**
 * Tells whether the filter leaves out every frame of the async part that a label begins: the frames after the label, up to the next label or the stack's end.
 * A part that held no frame keeps its label: a stack cut at the levels the run asks for can end in a label whose frames were not fetched. So does the last part of such a cut stack, whose frames go on past those fetched: the frames after the label that the filter leaves out are then only the start of its part.
 * Called by {@link withoutBunTestBootstrapFrames} for each label of a Bun stack.
 * @param frames - The stack's frames, as the debugger answered them.
 * @param isFrameLeftOut - Whether the filter leaves out each of those frames.
 * @param labelIndex - Where the label stands among them.
 * @param isCut - Whether the debugger may have more frames than it answered ({@link totalFramesOf}): a `totalFrames` above the frames' count, or none on a page as long as the levels the run asked for.
 * @returns `true` when the part held frames, the debugger answered it whole, and the filter leaves out every one of them; `false` otherwise.
 * @example
 * ```ts
 * isEmptiedPart([slugify, asyncLabel, runTimerCallback], [false, false, true], 1, false) // => true
 * isEmptiedPart([slugify, asyncLabel, runTimerCallback], [false, false, true], 1, true) // => false
 * ```
 */
function isEmptiedPart(
  frames: readonly DebugProtocol.StackFrame[],
  isFrameLeftOut: readonly boolean[],
  labelIndex: number,
  isCut: boolean,
): boolean {
  const nextLabelIndex = frames.findIndex(
    (frame, index) => index > labelIndex && isLabel(frame),
  )
  // The last part of a cut stack goes on past the frames fetched: the frames after its label are not all of it.
  if (nextLabelIndex === -1 && isCut) return false
  const part = isFrameLeftOut.slice(
    labelIndex + 1,
    nextLabelIndex === -1 ? frames.length : nextLabelIndex,
  )
  return part.length > 0 && part.every(Boolean)
}

/**
 * Gives how many frames a paused stack has, as far as the debugger's answer tells: the `totalFrames` it named, or, when it named none, one more than the frames of a page as long as the levels the run asked for.
 *
 * DAP lets a `stackTrace` answer leave `totalFrames` out; only an answer with fewer frames than were asked for then shows the stack's end, and one that holds as many may have more past them. Counting one frame more for such a page keeps the label of its last async part ({@link isEmptiedPart}) and leaves the total above the frames kept, so the replay says "Call stack is truncated." ({@link captureReplayDebugSnapshot}), as a larger `totalFrames` makes them; the next page is not asked for, which would cost a round trip at every stop.
 * Called by {@link withoutBunTestBootstrapFrames} for a Bun stop.
 * @param stack - The paused thread's stack from its top frame, as the debugger answered it.
 * @param levels - How many frames the run asked the debugger for: the positive `levels` of its `stackTrace` request.
 * @returns
 * - The `totalFrames` the debugger named
 * - Without one, for a page as long as the levels asked for: one more than its frames
 * - Without one, for a shorter page: `undefined`, the stack being whole
 * @example
 * ```ts
 * totalFramesOf({ stackFrames: thirtyTwoFrames }, 32) // => 33
 * totalFramesOf({ stackFrames: [slugify, testBody] }, 32) // => undefined
 * totalFramesOf({ stackFrames: [slugify, testBody], totalFrames: 40 }, 32) // => 40
 * ```
 */
function totalFramesOf(
  stack: DebugProtocol.StackTraceResponse['body'],
  levels: number,
): number | undefined {
  if (stack.totalFrames !== undefined) return stack.totalFrames
  // Without a total, a page that holds as many frames as were asked for may have more past them.
  return stack.stackFrames.length >= levels
    ? stack.stackFrames.length + 1
    : undefined
}

/**
 * Leaves the frames of Codebook's test bootstrap out of a paused Bun test's stack, with the frames of the engine's and the runtime's that only its wrapping makes, and the label of an async part that held only such frames.
 *
 * Why it exists: the bootstrap runs the timer callbacks of the test process ({@link markOtherTimersWork}), so a stop that the test reaches through its own timer has the bootstrap's frames between the test's. The editor greys them out as skipped ({@link bunTestAttachOptions}); a replay's Call Stack shows every recorded frame alike, so they are not recorded. Bun shows the proxy of a replaced timer function as a nameless frame right below the bootstrap's, and the async context a marked callback runs in as the runtime's `AsyncLocalStorage.prototype.run` right below the bootstrap's frame it runs, with the nameless frame of its bound function below it ({@link isWrappingFrame}); a frame of the runtime's files that the learner's callback runs stays. A frame's path is compared with the bootstrap's spellings as written ({@link bootstrapSpellingsOf}), so the filter reads no file per frame. A stop of another runner (Vitest) has none of these frames: its stack is returned as the debugger answered it, without a look at the file system.
 * The stack is the page the run asks for from its top frame; when the debugger may have more frames than it answered (a `totalFrames` above their count, or none on a page as long as the levels asked for, {@link totalFramesOf}), the label of its last async part stays, whose frames go on past those answered ({@link isEmptiedPart}), and the total returned stays above the frames kept, so the replay says that the stack is truncated.
 * Called by {@link OwnedNodeTestRun} when it captures a stop's frames for the replay.
 * @param stack - The paused thread's stack from its top frame, as the debugger answered it.
 * @param runner - The runner of the run's plan ({@link NodeTestRunPlan}); only a `bun-test` run preloads the bootstrap.
 * @param levels - How many frames the run asked the debugger for: the `levels` of the `stackTrace` request that `stack` answers ({@link NODE_TEST_STACK_LEVELS}).
 * @param bootstrap - The test bootstrap the launch preloads ({@link BUN_TEST_BOOTSTRAP}).
 * @returns
 * - For a Bun stop: the stack without those frames, and a total without their count, when the debugger named one or answered as many frames as asked for ({@link totalFramesOf})
 * - For a stop of another runner: the given stack itself
 * @example
 * ```ts
 * withoutBunTestBootstrapFrames({ stackFrames: [slugify, runTimerCallback, testBody], totalFrames: 3 }, 'bun-test', 32)
 * // => { stackFrames: [slugify, testBody], totalFrames: 2 }
 * withoutBunTestBootstrapFrames({ stackFrames: [slugify, runTimerCallback] }, 'bun-test', 2)
 * // => { stackFrames: [slugify], totalFrames: 2 }
 * withoutBunTestBootstrapFrames(vitestStack, 'vitest-node', 32) // => vitestStack
 * ```
 */
export function withoutBunTestBootstrapFrames(
  stack: DebugProtocol.StackTraceResponse['body'],
  runner: NodeTestRunPlan['runner'],
  levels: number,
  bootstrap: string = BUN_TEST_BOOTSTRAP,
): DebugProtocol.StackTraceResponse['body'] {
  // Only a Bun test runs with the bootstrap: another runner's stack is recorded as answered, without a look at the file system.
  if (runner !== 'bun-test') return stack
  const bootstrapSpellings = bootstrapSpellingsOf(bootstrap)
  const isBootstrapFrame = (
    frame: DebugProtocol.StackFrame | undefined,
  ): boolean =>
    Boolean(frame?.source?.path) &&
    bootstrapSpellings.has(comparablePath(frame?.source?.path ?? ''))
  // Each frame is judged by the frames above it as the debugger answered them.
  const isFrameLeftOut = stack.stackFrames.map((frame, index, frames) =>
    isWrappingFrame(
      frame,
      frames[index - 1],
      frames[index - 2],
      isBootstrapFrame,
    ),
  )
  const totalFrames = totalFramesOf(stack, levels)
  const isCut =
    totalFrames !== undefined && totalFrames > stack.stackFrames.length
  const stackFrames = stack.stackFrames.filter((frame, index, frames) =>
    // A label names where an async part of the stack begins; one whose part held only frames left out goes with them.
    isLabel(frame)
      ? !isEmptiedPart(frames, isFrameLeftOut, index, isCut)
      : !isFrameLeftOut[index],
  )
  const leftOutCount = stack.stackFrames.length - stackFrames.length
  return totalFrames === undefined
    ? { stackFrames }
    : { stackFrames, totalFrames: totalFrames - leftOutCount }
}
