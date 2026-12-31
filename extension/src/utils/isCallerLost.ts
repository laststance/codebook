/** How many asynchronous stacks js-debug lets V8 keep below a pause. */
const KEPT_ASYNC_STACKS = 32

/** The stacks below a pause across every `await`, as `Debugger.paused` gives them; `description` names what ran the one above. */
interface AsyncStack {
  description?: string
  parent?: AsyncStack
}

/**
 * Whether the code that called a paused function can have fallen off the end of the stacks that the debugger keeps: the function goes on behind an `await`, and as many stacks stand below it as are kept.
 *
 * Why it exists: a request that is read part by part (`for await`) adds a stack with each part, until Next's function is gone; what Next's stores say then tells for whom the line runs. A timer, an event, `setImmediate` or `then` names itself in the first stack, and a shorter chain is whole: whoever stands in neither was never called by Next, although its stores answer there too (measured with Node 24.24 in fourteen forms).
 * Called by {@link executionOfTurbopackServerPause} and {@link routeHandlerWithoutCaller} where no caller is known.
 * @example isCallerLost({ description: 'Timeout' }) // => false for a timer that a page started
 */
export function isCallerLost(stack: AsyncStack | undefined): boolean {
  if (stack?.description !== 'await') return false
  let kept = 0
  for (let below: AsyncStack | undefined = stack; below; below = below.parent)
    kept += 1
  return kept >= KEPT_ASYNC_STACKS
}
