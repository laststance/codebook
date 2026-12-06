/**
 * Makes the queue that runs one editor setup's steps (setup, refresh at window load, removal) of this window one after the other, so no two of them touch the skill, the launcher or the record at once; the storage lock keeps other windows apart.
 * Called once at the top of the Claude Code setup and of the Antigravity setup, each with a queue of its own.
 * @returns A function that runs one step after every earlier step of its queue ended, whatever its outcome, and answers what the step returned or throws what it threw; a failed step never blocks the next.
 * @example
 * const inStepOrder = createStepOrder()
 * await inStepOrder(() => setUpInOrder(input))
 */
export function createStepOrder(): <Value>(
  step: () => Promise<Value>,
) => Promise<Value> {
  let tail: Promise<unknown> = Promise.resolve()
  return <Value>(step: () => Promise<Value>): Promise<Value> => {
    const run = tail.then(step, step)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
}
