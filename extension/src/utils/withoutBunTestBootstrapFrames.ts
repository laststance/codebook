import { realpathSync } from 'node:fs'
import { normalize } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'

import type { NodeTestRunPlan } from './planNodeTestExecution'

/** The prefix js-debug names the runtime's own files with. */
const RUNTIME_SOURCE_PREFIX = '<node_internals>/'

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
 * A part that held no frame keeps its label: a stack cut at the levels the run asks for can end in a label whose frames were not fetched.
 * Called by {@link withoutBunTestBootstrapFrames} for each label of a Bun stack.
 * @param frames - The stack's frames, as the debugger answered them.
 * @param isFrameLeftOut - Whether the filter leaves out each of those frames.
 * @param labelIndex - Where the label stands among them.
 * @returns `true` when the part held frames and the filter leaves out every one of them; `false` otherwise.
 * @example isEmptiedPart([slugify, asyncLabel, runTimerCallback], [false, false, true], 1) // => true
 */
function isEmptiedPart(
  frames: readonly DebugProtocol.StackFrame[],
  isFrameLeftOut: readonly boolean[],
  labelIndex: number,
): boolean {
  const nextLabelIndex = frames.findIndex(
    (frame, index) => index > labelIndex && isLabel(frame),
  )
  const part = isFrameLeftOut.slice(
    labelIndex + 1,
    nextLabelIndex === -1 ? frames.length : nextLabelIndex,
  )
  return part.length > 0 && part.every(Boolean)
}

/**
 * Leaves the frames of Codebook's test bootstrap out of a paused Bun test's stack, with the frames of the engine's and the runtime's that only its wrapping makes, and the label of an async part that held only such frames.
 *
 * Why it exists: the bootstrap runs the timer callbacks of the test process ({@link markOtherTimersWork}), so a stop that the test reaches through its own timer has the bootstrap's frames between the test's. The editor greys them out as skipped ({@link bunTestAttachOptions}); a replay's Call Stack shows every recorded frame alike, so they are not recorded. Bun shows the proxy of a replaced timer function as a nameless frame right below the bootstrap's, and the async context a callback runs in as a frame of `node:async_hooks` beside it. A frame's path is compared with the bootstrap's spellings as written ({@link bootstrapSpellingsOf}), so the filter reads no file per frame. A stop of another runner (Vitest) has none of these frames: its stack is returned as the debugger answered it, without a look at the file system.
 * Called by {@link OwnedNodeTestRun} when it captures a stop's frames for the replay.
 * @param stack - The paused thread's stack, as the debugger answered it.
 * @param runner - The runner of the run's plan ({@link NodeTestRunPlan}); only a `bun-test` run preloads the bootstrap.
 * @param bootstrap - The test bootstrap the launch preloads ({@link BUN_TEST_BOOTSTRAP}).
 * @returns
 * - For a Bun stop: the stack without those frames, and `totalFrames` (when the debugger named one) without their count
 * - For a stop of another runner: the given stack itself
 * @example
 * ```ts
 * withoutBunTestBootstrapFrames({ stackFrames: [slugify, runTimerCallback, testBody], totalFrames: 3 }, 'bun-test')
 * // => { stackFrames: [slugify, testBody], totalFrames: 2 }
 * withoutBunTestBootstrapFrames(vitestStack, 'vitest-node') // => vitestStack
 * ```
 */
export function withoutBunTestBootstrapFrames(
  stack: DebugProtocol.StackTraceResponse['body'],
  runner: NodeTestRunPlan['runner'],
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
  // Each frame is judged beside its neighbours as the debugger answered them.
  const isFrameLeftOut = stack.stackFrames.map((frame, index, frames) => {
    const isBelowBootstrap = isBootstrapFrame(frames[index - 1])
    const isBesideBootstrap =
      isBelowBootstrap || isBootstrapFrame(frames[index + 1])
    return (
      isBootstrapFrame(frame) ||
      // The proxy of a replaced timer function.
      (isNativeFrame(frame) && isBelowBootstrap) ||
      // The async context a callback runs in.
      (isRuntimeFrame(frame) && isBesideBootstrap)
    )
  })
  const stackFrames = stack.stackFrames.filter((frame, index, frames) =>
    // A label names where an async part of the stack begins; one whose part held only frames left out goes with them.
    isLabel(frame)
      ? !isEmptiedPart(frames, isFrameLeftOut, index)
      : !isFrameLeftOut[index],
  )
  const leftOutCount = stack.stackFrames.length - stackFrames.length
  return stack.totalFrames === undefined
    ? { stackFrames }
    : { stackFrames, totalFrames: stack.totalFrames - leftOutCount }
}
