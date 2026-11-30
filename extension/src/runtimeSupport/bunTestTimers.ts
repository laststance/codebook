// Used by the Bun test bootstrap (`../bunTestBootstrap.ts`), which Bun loads into the learner's test process before the test file: it imports only Node's built-in modules, and types.
import { AsyncLocalStorage } from 'node:async_hooks'

import type { BunTestWindow } from './bunTestHold'

/** The functions that run a callback later; Bun keeps the same three on the global object and in `node:timers` (Bun 1.4.5). */
const TIMER_FUNCTION_NAMES = [
  'setTimeout',
  'setInterval',
  'setImmediate',
] as const

/** The entry of a callback no running test set; the first test Bun enters has entry 1. */
const NO_TEST_ENTRY = 0

/** A callback a timer function was given, called as `Reflect.apply` calls it. */
type TimerCallback = Parameters<typeof Reflect.apply>[0]

/** Makes the callback a timer is set with one that tells its own work from another timer's when it fires. */
type CallbackMarker = (callback: TimerCallback) => TimerCallback

/**
 * Replaces one timer function of an object by one that marks the callbacks it is given, and leaves everything else of it as Bun has it: a proxy, so its properties stay (the `util.promisify` form, and the `clock` that Bun's fake timers set and test libraries look for).
 * Called by {@link markOtherTimersWork} for each timer function of each owner.
 * @param owner - The object that holds it: the global object or the `node:timers` module.
 * @param name - The timer function's name.
 * @param mark - Marks a callback.
 * @param replacements - The replacement of each timer function replaced so far, so a function two owners share stays one function.
 * @returns Whether the owner now holds the replacement.
 * @example replaceTimerFunction(globalThis, 'setTimeout', mark, new Map()) // => true, and globalThis.setTimeout marks its callbacks
 */
function replaceTimerFunction(
  owner: object,
  name: string,
  mark: CallbackMarker,
  replacements: Map<unknown, unknown>,
): boolean {
  const timerFunction: unknown = Reflect.get(owner, name)
  if (typeof timerFunction !== 'function') return false
  const replacement =
    replacements.get(timerFunction) ??
    new Proxy(timerFunction, {
      apply: (target, thisArgument, timerArguments: unknown[]) => {
        const [callback, ...rest] = timerArguments
        let timer: unknown
        // A call without a function is refused by the timer function in its own words. The timer is returned apart from both calls, which keeps them out of tail position: Bun's engine drops the frame of a tail call, and its debugger then shows the dropped frame, one of Codebook's, below later and unrelated calls of the test (Bun 1.4.5, where `const timer = call(); return timer` is a tail call too).
        if (typeof callback === 'function')
          timer = Reflect.apply(target, thisArgument, [mark(callback), ...rest])
        else timer = Reflect.apply(target, thisArgument, timerArguments)
        return timer
      },
    })
  replacements.set(timerFunction, replacement)
  try {
    Reflect.set(owner, name, replacement)
  } catch {
    // A property whose setter throws keeps its timer function, and a throw here would end the program before its tests start.
    return false
  }
  return Reflect.get(owner, name) === replacement
}

/**
 * The objects whose timer functions the test's code calls: the global object, and the `node:timers` module where the runtime has one.
 * Called by {@link markOtherTimersWork} unless a test names other owners.
 * @returns The global object, then `node:timers`.
 * @example timerOwners() // => [globalThis, process.getBuiltinModule('node:timers')]
 */
function timerOwners(): object[] {
  return [globalThis, process.getBuiltinModule('node:timers')].filter(
    (owner) => owner !== undefined,
  )
}

/**
 * Replaces the test process's timer functions, so a pause in a callback the running test did not set can be told from the test's own work.
 *
 * Why it exists: the cited test's window says when a test runs, not which work runs. A timer that the test file set while it loaded, that a hook set outside the window, or that an earlier attempt of the test left behind can fire while the test runs, and its pause must not count as the test's (Cycle 0157, crf#08).
 * How it tells: each callback keeps the entry of the test that set it, or none. A callback that fires with another entry than the running test's runs in an async context, which follows it past its awaits and into the timers it sets. The running test's own callbacks run in no context of Codebook's, and neither does a callback that fires while the file loads: Bun misreads how many parameters a test, a hook or an `onTestFinished` callback takes when it is registered in an async context, and such a test or hook never ends (Bun 1.4.5).
 * Not told apart: a promise continuation that began before the test, and an I/O or event callback, which run in the context they began in, as without Codebook.
 * Called once, at preload, by the bootstrap's `keepTestWindow`, before Bun loads the test file.
 *
 * @param testWindow - The cited test's window, as the bootstrap's hooks keep it.
 * @param hasLoaded - Tells whether the test file has loaded (the bootstrap's hold was reached).
 * @param owners - The objects that hold the timer functions ({@link timerOwners} unless a test names others).
 * @returns
 * - Tells, called at a pause or in a hook, whether the work that runs now is of a timer that the running test did not set
 * - `undefined` when a timer function could not be replaced, so no pause could be told apart
 * @example
 * ```ts
 * const isOtherTimersWork = markOtherTimersWork(testWindow, () => hold.reached)
 * // while the cited test runs, in a callback that the test file set while it loaded: isOtherTimersWork?.() === true
 * ```
 */
export function markOtherTimersWork(
  testWindow: Readonly<BunTestWindow>,
  hasLoaded: () => boolean,
  owners: readonly object[] = timerOwners(),
): (() => boolean) | undefined {
  const otherWork = new AsyncLocalStorage<true>()
  const isOtherTimersWork = (): boolean => otherWork.getStore() === true
  /** The entry of the test whose work runs now, for the callbacks that work sets. */
  const runningEntry = (): number =>
    testWindow.insideTest && !isOtherTimersWork()
      ? testWindow.testsEntered
      : NO_TEST_ENTRY
  const mark: CallbackMarker = (callback) => {
    const entry = runningEntry()
    return function runTimerCallback(
      this: unknown,
      ...callbackArguments: unknown[]
    ): unknown {
      const isRunningTests =
        testWindow.insideTest && entry === testWindow.testsEntered
      let result: unknown
      // The running test's own callback, and one that fires while the file's tests are registered, run as without Codebook. The result is returned apart from both calls, as a replaced timer function returns its timer ({@link replaceTimerFunction}).
      if (isRunningTests || !hasLoaded())
        result = Reflect.apply(callback, this, callbackArguments)
      else
        result = otherWork.run(true, () =>
          Reflect.apply(callback, this, callbackArguments),
        )
      return result
    }
  }
  const replacements = new Map<unknown, unknown>()
  const areReplaced = owners.every((owner) =>
    TIMER_FUNCTION_NAMES.every((name) =>
      replaceTimerFunction(owner, name, mark, replacements),
    ),
  )
  return areReplaced ? isOtherTimersWork : undefined
}
