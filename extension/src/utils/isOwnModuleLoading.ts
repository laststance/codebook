import type { Protocol } from 'devtools-protocol'

import type { CdpScriptId } from '../domainTypes'

import { isWithin, offsetOfPlace } from './placedText'
import type { PlacedText, TextRange } from './placedText'

/** The function of Turbopack's runtime that runs a module's code, at its first import (measured with nine versions of Next, 15.5.9 to 16.6 canary). */
const MODULE_LOADER = 'instantiateModule'
/** The function of the same runtime in which a module that waits for another one, or has an `await` at its top, runs on. */
const WAITING_MODULE = 'asyncModule'
/** What the runtime calls a stack that an `await` left behind; one behind a timer or a callback has the name of what started it. */
const BEHIND_AWAIT = 'await'

/** Where one module's code stands: the script that paused, its text, and the range of the function that holds the module. */
export type ModulePlace = {
  scriptId: CdpScriptId
  script: PlacedText
  range: TextRange
}

/** A frame as either list of a pause gives it: the stack that stands, or one that led there across an `await`. */
type StackFrame = {
  functionName: string
  scriptId: CdpScriptId
  line: number
  column: number
}

const isLoader = ({ functionName }: StackFrame): boolean =>
  functionName === MODULE_LOADER

/** Lists the stacks of a pause that can hold the loading of a module: the one that stands, then each one that only an `await` parts from it and in which a module waited. */
function loadingStacksOf({
  callFrames,
  asyncStackTrace,
}: Pick<
  Protocol.Debugger.PausedEvent,
  'callFrames' | 'asyncStackTrace'
>): StackFrame[][] {
  const stacks: StackFrame[][] = [
    callFrames.map(({ functionName, location }) => ({
      functionName,
      scriptId: location.scriptId,
      line: location.lineNumber,
      column: location.columnNumber ?? 0,
    })),
  ]
  // A timer or a callback keeps the stack that started it for as long as the server runs: what it runs is no loading any more.
  for (
    let stack = asyncStackTrace;
    stack?.description === BEHIND_AWAIT;
    stack = stack.parent
  )
    if (stack.callFrames[0]?.functionName === WAITING_MODULE)
      stacks.push(
        stack.callFrames.map((frame) => ({
          functionName: frame.functionName,
          scriptId: frame.scriptId,
          line: frame.lineNumber,
          column: frame.columnNumber,
        })),
      )
  return stacks
}

/** Finds the module's frame that the nearest loader of a stack called: the first one above it that is not of the runtime itself, which has up to three functions of its own in between (Next 16.2 to 16.4). A loader further down only waits for the nearer one. */
function loadedFrameOf(frames: readonly StackFrame[]): StackFrame | undefined {
  const loaderAt = frames.findIndex(isLoader)
  return frames
    .slice(0, Math.max(0, loaderAt))
    .findLast(({ scriptId }) => scriptId !== frames[loaderAt]?.scriptId)
}

/**
 * Tells whether a pause in a Turbopack server stands in the first run of the paused module itself, and not in a function of it that another file calls as that one loads, nor in a timer or a callback that it started.
 *
 * Why it exists: a line that runs as its file is loaded runs once and belongs to no page, so a stop there counts by itself. The nearest frame of the loader says that a module is being loaded; which one is said by the first frame above it that is not the loader's, whose place lies in that module. A module that waits for another one runs on after an `await`, and the frame is found in the stack before it.
 * Called by {@link TurbopackModules} once Turbopack's loader is known to stand below a pause.
 * @param module - Where the paused module's code stands.
 * @param pause - The pause, as the runtime reported it.
 * @returns `true` for a line at the top of the module, and for one in a function that the module itself calls while it loads.
 * @example
 * // counts.map(…) at the top of lib/tables.ts: `module evaluation` (in lib/tables.ts) above `instantiateModule`
 * isOwnModuleLoading(module, held.event) // => true
 */
export function isOwnModuleLoading(
  { scriptId, script, range }: ModulePlace,
  pause: Parameters<typeof loadingStacksOf>[0],
): boolean {
  const loading = loadingStacksOf(pause).find((frames) => frames.some(isLoader))
  const frame = loading && loadedFrameOf(loading)
  const offset =
    frame?.scriptId === scriptId ? offsetOfPlace(script, frame) : undefined
  return offset !== undefined && isWithin(range, offset)
}
