import { NEXT_SCRIPT } from '../constants'

/** A frame of a pause, with the address of its script where that is known. */
type Frame = { functionName?: string; url?: string }

/** The stacks below a pause across every `await`, as `Debugger.paused` gives them; `description` names what ran the one above. */
type AsyncStack = {
  description?: string
  callFrames: readonly Frame[]
  parent?: AsyncStack
}

/** The functions of Node that run what a settled promise let go on: whoever stands below them started something else. */
const CONTINUATION = /(?:^|\.)(?:processTicksAndRejections|runNextTicks)$/
/** What the runtime calls a stack that a promise left behind; a timer's or an event's has the name of what started it. */
const OF_A_PROMISE = /^(?:await$|Promise\.)/

/** Whether a stack shows who ran the function on top of it: Next, or a timer or an event of Node's. Called by {@link isAsyncChainCut}. */
function showsStart(frames: readonly Frame[]): boolean {
  const goesOnAt = frames.findIndex(({ functionName }) =>
    CONTINUATION.test(functionName ?? ''),
  )
  const callers = goesOnAt < 0 ? frames : frames.slice(0, goesOnAt)
  return (
    callers.some(({ url }) => NEXT_SCRIPT.test(url ?? '')) ||
    callers.at(-1)?.url?.startsWith('node:') === true
  )
}

/**
 * Whether the runtime has thrown away the part of a pause's stacks in which the caller stood, so that its absence says nothing.
 *
 * Why it exists: V8 keeps 128 × 1024 asynchronous stacks in all and drops the older half once there are more. A development server makes that many in a minute, and a page's part that waited meanwhile, such as one behind a slow query, comes back with no stack below it, or with those of its last awaits alone (measured with Node 24.24). A chain that is whole ends in what started it: a call of Next's, a timer or an event. One that ends in a function that only goes on after an `await` was cut.
 * Called by {@link executionOfTurbopackServerPause} where no caller is known.
 * @param pause - The paused stack, top first, and the stacks below it.
 * @returns `false` for a chain that shows its start, and for a function that `then`, a timer or an event called, which names itself in the first stack.
 * @example isAsyncChainCut({ callFrames: [{ functionName: 'Orders', url: chunk }] }) // => true: nothing says who ran it
 */
export function isAsyncChainCut({
  callFrames,
  asyncStackTrace,
}: {
  callFrames: readonly Frame[]
  asyncStackTrace?: AsyncStack
}): boolean {
  if (asyncStackTrace && asyncStackTrace.description !== 'await') return false
  if (showsStart(callFrames)) return false
  for (let stack = asyncStackTrace; stack; stack = stack.parent)
    if (
      !OF_A_PROMISE.test(stack.description ?? '') ||
      showsStart(stack.callFrames)
    )
      return false
  return true
}
