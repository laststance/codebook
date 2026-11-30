// Used by the Bun test bootstrap (`../bunTestBootstrap.ts`), which Bun loads into the learner's test process before the test file: it imports only Node's built-in modules, and types.
import type { BunTestWindow } from './bunTestHold'

/** The functions the marks call later, taken while the bootstrap loads: a test that spies on them or replaces them reaches neither the marks nor the debugger's read of them. */
const { apply, get, set } = Reflect
const { hasOwn } = Object

/** The functions that run a callback later; Bun keeps the same three on the global object and in `node:timers` (Bun 1.4.5). */
const TIMER_FUNCTION_NAMES = [
  'setTimeout',
  'setInterval',
  'setImmediate',
] as const

/** The entry of a callback no running test set; the first test Bun enters has entry 1. */
const NO_TEST_ENTRY = 0

/** A function of the test process, called as `Reflect.apply` calls it. */
type AnyFunction = Parameters<typeof Reflect.apply>[0]

/** Makes the callback a timer is set with one that tells its own work from another timer's when it fires. */
type CallbackMarker = (callback: AnyFunction) => AnyFunction

/** What the bootstrap keeps of the marks ({@link markOtherTimersWork}). */
export type OtherTimersMarks = {
  /** Tells, at a pause or in a hook, whether the work that runs now is of a timer that the running test did not set. */
  isOtherTimersWork: () => boolean
  /** Runs work outside the marks' async context, in the context the bootstrap loaded in. */
  runUnmarked: (work: () => unknown) => unknown
}

/**
 * Replaces one function of an object by a proxy of it, so everything else of the function stays as Bun has it: its name, and properties such as the `util.promisify` form and the `clock` that Bun's fake timers set and test libraries look for.
 * Called by {@link replaceTimerFunction} for the timer functions, and by the bootstrap for `onTestFinished`.
 * @param owner - The object that holds the function: the global object, the `node:timers` module or the `bun:test` module.
 * @param name - The function's name.
 * @param call - Calls the function in place of a plain call.
 * @param replacements - The replacement of each function replaced so far, so a function two owners share stays one function.
 * @returns Whether the owner now holds the replacement.
 * @throws What the property's setter throws.
 * @example replaceFunction(globalThis, 'setTimeout', call, new Map()) // => true, and globalThis.setTimeout(…) runs call(setTimeout, globalThis, […])
 */
export function replaceFunction(
  owner: object,
  name: string,
  call: (
    target: AnyFunction,
    thisArgument: unknown,
    callArguments: unknown[],
  ) => unknown,
  replacements: Map<unknown, unknown>,
): boolean {
  const original: unknown = get(owner, name)
  if (typeof original !== 'function') return false
  const replacement =
    replacements.get(original) ?? new Proxy(original, { apply: call })
  replacements.set(original, replacement)
  set(owner, name, replacement)
  return get(owner, name) === replacement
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
 * Makes the marker of the timers' callbacks, and what the bootstrap asks of it.
 * Called once by {@link markOtherTimersWork}, which says what the marks are for.
 * @param testWindow - The cited test's window, as the bootstrap's hooks keep it.
 * @returns The marker, and {@link OtherTimersMarks}.
 * @example const { mark, isOtherTimersWork } = createMarks(testWindow) // setTimeout(mark(callback)) runs the callback as before, told apart while a test runs
 */
function createMarks(
  testWindow: Readonly<BunTestWindow>,
): OtherTimersMarks & { mark: CallbackMarker } {
  // Loaded here, after the debugger attached, and not by an import: js-debug then knows its code as Node's and skips it, so a Step Into at a line that sets a timer goes on to the test's own code (Bun 1.4.5).
  const { AsyncLocalStorage } = process.getBuiltinModule('node:async_hooks')
  const otherWork = new AsyncLocalStorage<true>()
  const getStore = otherWork.getStore.bind(otherWork)
  const runInContext = otherWork.run.bind(otherWork)
  // Taken in no async context, so work run through it is in none either.
  const runUnmarked: OtherTimersMarks['runUnmarked'] =
    AsyncLocalStorage.snapshot()
  /** Whether a marked callback runs now, beside the store: code it calls can run in a context bound earlier (`AsyncResource.bind`, `AsyncLocalStorage.snapshot`), which lacks the store's value. */
  let isMarkedCallbackRunning = false
  const isOtherTimersWork = (): boolean =>
    isMarkedCallbackRunning || getStore() === true
  /** Runs a callback with the flag as named, and sets it back. */
  const runFlagged = (isMarked: boolean, work: () => void): void => {
    const before = isMarkedCallbackRunning
    isMarkedCallbackRunning = isMarked
    try {
      work()
    } finally {
      isMarkedCallbackRunning = before
    }
  }
  const mark: CallbackMarker = (callback) => {
    const entry =
      testWindow.insideTest && !isOtherTimersWork()
        ? testWindow.testsEntered
        : NO_TEST_ENTRY
    return function runTimerCallback(
      this: unknown,
      ...callbackArguments: unknown[]
    ): unknown {
      let result: unknown
      // The calls down to the callback return nothing, and its result is assigned: none of them is in tail position ({@link replaceTimerFunction}).
      const runCallback = (): void => {
        result = apply(callback, this, callbackArguments)
      }
      const isOthers =
        testWindow.insideTest && entry !== testWindow.testsEntered
      // While no test runs, nothing is marked: a callback then prepares what the tests use (a server, a connection), which would keep the mark for good.
      if (isOthers)
        runFlagged(true, () => {
          runInContext(true, runCallback)
        })
      // The test's own callback fires inside another timer's work when that work runs the event loop (Bun's `expect(promise).resolves`).
      else if (isOtherTimersWork())
        runFlagged(false, () => {
          runUnmarked(runCallback)
        })
      else result = apply(callback, this, callbackArguments)
      return result
    }
  }
  return { mark, isOtherTimersWork, runUnmarked }
}

/**
 * Replaces one timer function of an object by one that marks the callbacks it is given.
 * Called by {@link markOtherTimersWork} for each timer function of each owner.
 * @param owner - The object that holds it.
 * @param name - The timer function's name.
 * @param mark - Marks a callback.
 * @param replacements - The replacement of each timer function replaced so far.
 * @returns Whether the owner now holds the replacement.
 * @example replaceTimerFunction(globalThis, 'setTimeout', mark, new Map()) // => true, and globalThis.setTimeout marks its callbacks
 */
function replaceTimerFunction(
  owner: object,
  name: (typeof TIMER_FUNCTION_NAMES)[number],
  mark: CallbackMarker,
  replacements: Map<unknown, unknown>,
): boolean {
  const ownersSetTimeout: unknown = get(owner, 'setTimeout')
  /** Whether Bun's fake clock holds the timers this function sets now: it marks `setTimeout` with `clock`, and leaves `setImmediate` real (Bun 1.4.5). */
  const isFaked = (): boolean =>
    name !== 'setImmediate' &&
    typeof ownersSetTimeout === 'function' &&
    hasOwn(ownersSetTimeout, 'clock')
  return replaceFunction(
    owner,
    name,
    (target, thisArgument, timerArguments) => {
      const [callback, ...rest] = timerArguments
      let timer: unknown
      // A call without a function is refused by the timer function in its own words, and a fake timer fires only inside the work that advances its clock. The timer is returned apart from both calls, which keeps them out of tail position: Bun's engine drops the frame of a tail call, and its debugger then shows the dropped frame, one of Codebook's, below later and unrelated calls of the test (Bun 1.4.5, where `const timer = call(); return timer` is a tail call too).
      if (typeof callback === 'function' && !isFaked())
        timer = apply(target, thisArgument, [mark(callback), ...rest])
      else timer = apply(target, thisArgument, timerArguments)
      return timer
    },
    replacements,
  )
}

/**
 * Replaces the test process's timer functions, so a pause in a callback the running test did not set can be told from the test's own work.
 *
 * Why it exists: the cited test's window says when a test runs, not which work runs. A timer that the test file set while it loaded, or that a hook set outside the window, can fire while the test runs, and its pause must not count as the test's (Cycle 0157, crf#08).
 * How it tells: each callback keeps the entry of the test that set it, or none. A callback that fires while a test runs, with another entry than that test's, runs in an async context, which follows it past its awaits and into the timers it sets, and under a flag, which covers code it runs in a context bound earlier. The running test's own callbacks run in no context of Codebook's, and neither does a callback that fires while no test runs.
 * What a context costs: work in it keeps it for what it opens or registers (a server's handlers, a socket's events), and Bun misreads how many parameters a test, a hook or an `onTestFinished` callback takes when it is registered in one, and never ends it (Bun 1.4.5). So nothing is marked while the file registers its tests or a hook prepares them, and the bootstrap registers `onTestFinished` callbacks unmarked.
 * Not told apart: a promise continuation that began before the test, and an I/O or event callback, which run as without Codebook.
 * Called once, at preload, by the bootstrap's `keepTestWindow`, before Bun loads the test file.
 *
 * @param testWindow - The cited test's window, as the bootstrap's hooks keep it.
 * @param owners - The objects that hold the timer functions ({@link timerOwners} unless a test names others).
 * @returns The marks ({@link OtherTimersMarks}); `undefined` when a timer function could not be replaced, so no pause could be told apart.
 * @example
 * ```ts
 * const marks = markOtherTimersWork(testWindow)
 * // while the cited test runs, in a callback that the test file set while it loaded: marks?.isOtherTimersWork() === true
 * ```
 */
export function markOtherTimersWork(
  testWindow: Readonly<BunTestWindow>,
  owners?: readonly object[],
): OtherTimersMarks | undefined {
  try {
    const { mark, ...marks } = createMarks(testWindow)
    const replacements = new Map<unknown, unknown>()
    const areReplaced = (owners ?? timerOwners()).every((owner) =>
      TIMER_FUNCTION_NAMES.every((name) =>
        replaceTimerFunction(owner, name, mark, replacements),
      ),
    )
    return areReplaced ? marks : undefined
  } catch {
    // A preload that deleted a timer function keeps Bun from making its `node:timers` (a ReferenceError, Bun 1.4.5), and one can make a property throw; a throw here would end the program before its tests start.
    return undefined
  }
}
