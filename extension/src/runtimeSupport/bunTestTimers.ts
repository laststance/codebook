// Used by the Bun test bootstrap (`../bunTestBootstrap.ts`), which Bun loads into the learner's test process before the test file: it imports only Node's built-in modules, and types.
import type { BunTestWindow } from './bunTestHold'

/** The functions the marks call later, taken while the bootstrap loads: a test that spies on them or replaces them reaches neither the marks nor the debugger's read of them. */
const { apply, get, set } = Reflect
const { hasOwn } = Object
/** Queues the reaction that tells whether a marked callback ran the event loop ({@link createMarks}); taken while the bootstrap loads, as the functions above are. */
const { then } = Promise.prototype
/** A promise that is already settled: a reaction to it runs at the next microtask checkpoint, never in the middle of synchronous code. */
const SETTLED = Promise.resolve()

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

/** What marked work is: the work of a timer that the running test did not set (`other`), or work that cannot be told from it (`unknown`). */
type MarkedWork = 'other' | 'unknown'

/** The marks' value in an async context: marked work, or work that the marks run outside their mark (`unmarked`), which keeps the learner's own async context values. */
type WorkMark = MarkedWork | 'unmarked'

/** A marked callback while it runs: what its work is, whether it ran the event loop meanwhile (which can run other work inside it), and whether it returned. */
type MarkedRun = {
  work: MarkedWork
  hasRunEventLoop: boolean
  hasEnded: boolean
}

/** A function that the bootstrap put in an owner's place ({@link replaceFunction}), which {@link restoreFunctions} puts back. */
export type ReplacedFunction = {
  owner: object
  name: string
  original: unknown
  replacement: unknown
}

/** What the bootstrap keeps of the marks ({@link markOtherTimersWork}). */
export type OtherTimersMarks = {
  /** Tells, at a pause or in a hook, whether the work that runs now is, or may be, of a timer that the running test did not set. */
  isOtherTimersWork: () => boolean
  /** Tells whether the marks cannot tell the work that runs now from another timer's: it runs inside such a timer's callback once that callback ran the event loop (Bun's `expect(promise).resolves`), or in a timer set there. */
  isOwnerUnknown: () => boolean
  /** Runs work outside the marks' async context: in the context the bootstrap loaded in, which holds none, while the work that runs now carries the marks' context; as it is otherwise. */
  runUnmarked: (work: () => void) => void
  /** Stops the marks for good: each timer function an owner still holds as replaced gets its original back, and a callback marked before runs as without the marks. */
  stop: () => void
}

/**
 * Replaces one function of an object by a proxy of it, so everything else of the function stays as Bun has it: its name, and properties such as the `util.promisify` form and the `clock` that Bun's fake timers set and test libraries look for.
 * Called by {@link replaceTimerFunction} for the timer functions, and by the bootstrap for `onTestFinished`, `beforeAll` and `afterAll` of `bun:test`.
 * @param owner - The object that holds the function: the global object, the `node:timers` module or the `bun:test` module.
 * @param name - The function's name.
 * @param call - Calls the function in place of a plain call.
 * @param replacements - The replacement of each function replaced so far, so a function two owners share stays one function.
 * @returns What {@link restoreFunctions} needs to put the function back once the owner holds the replacement; `undefined` when the owner holds no function by that name, or still holds its own.
 * @throws What the property's setter throws.
 * @example replaceFunction(globalThis, 'setTimeout', call, new Map()) // => { owner: globalThis, name: 'setTimeout', original, replacement }, and globalThis.setTimeout(…) runs call(setTimeout, globalThis, […])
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
): ReplacedFunction | undefined {
  const original: unknown = get(owner, name)
  if (typeof original !== 'function') return undefined
  const replacement =
    replacements.get(original) ?? new Proxy(original, { apply: call })
  replacements.set(original, replacement)
  set(owner, name, replacement)
  return get(owner, name) === replacement
    ? { owner, name, original, replacement }
    : undefined
}

/**
 * Puts back each function that {@link replaceFunction} replaced and that its owner still holds as replaced; one that the test's code put in its place since stays as the test made it.
 * Called by {@link markOtherTimersWork} when the timer functions could not all be replaced and when the marks stop, and by the bootstrap for the functions of `bun:test` it replaced.
 * @param replaced - The functions replaced, in any order.
 * @example restoreFunctions([{ owner: globalThis, name: 'setTimeout', original, replacement }]) // globalThis.setTimeout === original again
 */
export function restoreFunctions(replaced: readonly ReplacedFunction[]): void {
  for (const { owner, name, original, replacement } of replaced)
    try {
      // A function that the test's code put in the replacement's place is the test's to keep.
      if (get(owner, name) === replacement) set(owner, name, original)
    } catch {
      // A property that refuses to be set back keeps the replacement, which runs as the original once the marks stopped.
    }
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
 * Tells what a timer callback's work is when it fires now, from the entry of the test that set it: marked work while a test runs that is not the one that set it, or while it is but the callback was set in work that could not be told apart; no marked work while no test runs, or in the running test's own callback.
 * Called by the marked callbacks of {@link createMarks} each time one fires.
 * @param testWindow - The cited test's window, as the bootstrap's hooks keep it.
 * @param entry - The entry of the test that set the callback, {@link NO_TEST_ENTRY} for none.
 * @param isOwnerKnown - Whether the work that set the callback could be told apart.
 * @returns The marked work it runs as; `undefined` when it runs as no marked work.
 * @example firesAs({ insideTest: true, testsEntered: 1 }, NO_TEST_ENTRY, true) // => 'other'
 */
function firesAs(
  testWindow: Readonly<BunTestWindow>,
  entry: number,
  isOwnerKnown: boolean,
): MarkedWork | undefined {
  // While no test runs, nothing is marked: a callback then prepares what the tests use (a server, a connection), which would keep the mark for good.
  if (!testWindow.insideTest) return undefined
  if (entry !== testWindow.testsEntered) return 'other'
  return isOwnerKnown ? undefined : 'unknown'
}

/**
 * Makes the marker of the timers' callbacks, what the bootstrap asks of it, and the switch that stops it.
 * Called once by {@link markOtherTimersWork}, which says what the marks are for.
 * @param testWindow - The cited test's window, as the bootstrap's hooks keep it.
 * @returns The marker, what the bootstrap asks of the marks (without `stop`), and `stopMarking`, which makes the marker and every callback it marked run as without the marks.
 * @example const { mark, isOtherTimersWork } = createMarks(testWindow) // setTimeout(mark(callback)) runs the callback as before, told apart while a test runs
 */
function createMarks(testWindow: Readonly<BunTestWindow>): Omit<
  OtherTimersMarks,
  'stop'
> & {
  mark: CallbackMarker
  stopMarking: () => void
} {
  // Loaded here, after the debugger attached, and not by an import: js-debug then knows its code as Node's and skips it, so a Step Into at a line that sets a timer goes on to the test's own code (Bun 1.4.5).
  const { AsyncLocalStorage } = process.getBuiltinModule('node:async_hooks')
  const workMarks = new AsyncLocalStorage<WorkMark>()
  const getStore = workMarks.getStore.bind(workMarks)
  const runInContext = workMarks.run.bind(workMarks)
  // Taken in no async context, so work run through it is in none either.
  const runInNoContext = AsyncLocalStorage.snapshot()
  /** The marked callback that runs now, beside the store: code it calls can run in a context bound earlier (`AsyncResource.bind`, `AsyncLocalStorage.snapshot`), which lacks the store's value. */
  let running: MarkedRun | undefined
  /** Whether the marks stopped for good. */
  let isStopped = false
  /** Tells whose work runs now: a marked callback's own, until it ran the event loop, which can run other work inside it (a continuation of the test that it resolved, Bun 1.4.5); else the work its async context names. */
  const ownerOfWork = (): MarkedWork | 'own' => {
    if (running !== undefined)
      return running.hasRunEventLoop ? 'unknown' : running.work
    const contextMark = getStore()
    return contextMark === 'other' || contextMark === 'unknown'
      ? contextMark
      : 'own'
  }
  /** Runs a callback as the named marked callback, or as none, in the async context the mark names, and sets both back. */
  const runAs = (
    run: MarkedRun | undefined,
    contextMark: WorkMark,
    work: () => void,
  ): void => {
    const before = running
    running = run
    try {
      runInContext(contextMark, work)
    } finally {
      if (run !== undefined) run.hasEnded = true
      running = before
    }
  }
  /** Runs a callback as marked work: its async context follows it past its awaits and into the timers it sets, and a reaction queued first tells whether it ran the event loop, since that runs the reaction before anything the callback queued. */
  const runMarked = (work: MarkedWork, runCallback: () => void): void => {
    const run: MarkedRun = { work, hasRunEventLoop: false, hasEnded: false }
    apply(then, SETTLED, [
      function noteEventLoopRun(): void {
        if (!run.hasEnded) run.hasRunEventLoop = true
      },
    ])
    runAs(run, work, runCallback)
  }
  const mark: CallbackMarker = (callback) => {
    if (isStopped) return callback
    const owner = ownerOfWork()
    // A callback set while no test runs, or in another timer's work, is no running test's; one set in work that cannot be told apart keeps the running test's entry, unconfirmed.
    const entry =
      testWindow.insideTest && owner !== 'other'
        ? testWindow.testsEntered
        : NO_TEST_ENTRY
    const isOwnerKnown = owner !== 'unknown'
    return function runTimerCallback(
      this: unknown,
      ...callbackArguments: unknown[]
    ): unknown {
      let result: unknown
      // The calls down to the callback return nothing, and its result is assigned: none of them is in tail position ({@link replaceTimerFunction}).
      const runCallback = (): void => {
        result = apply(callback, this, callbackArguments)
      }
      const work = isStopped
        ? undefined
        : firesAs(testWindow, entry, isOwnerKnown)
      if (work !== undefined) runMarked(work, runCallback)
      // The test's own callback fires inside another timer's work when that work runs the event loop (Bun's `expect(promise).resolves`), and a callback that another timer's work set can fire once no test runs: both drop only the marks' value.
      else if (!isStopped && ownerOfWork() !== 'own')
        runAs(undefined, 'unmarked', runCallback)
      else result = apply(callback, this, callbackArguments)
      return result
    }
  }
  return {
    mark,
    isOtherTimersWork: () => ownerOfWork() !== 'own',
    isOwnerUnknown: () => ownerOfWork() === 'unknown',
    runUnmarked: (work): void => {
      // Bun misreads a callback registered in any async context, and the marks' is one wherever they ran work, also outside their mark (Bun 1.4.5).
      if (running !== undefined || getStore() !== undefined)
        runInNoContext(work)
      else work()
    },
    stopMarking: (): void => {
      isStopped = true
    },
  }
}

/**
 * Replaces one timer function of an object by one that marks the callbacks it is given.
 * Called by {@link markOtherTimersWork} for each timer function of each owner.
 * @param owner - The object that holds it.
 * @param name - The timer function's name.
 * @param mark - Marks a callback.
 * @param replacements - The replacement of each timer function replaced so far.
 * @param installed - Collects each replacement the owner now holds, which {@link restoreFunctions} puts back.
 * @returns Whether the owner now holds the replacement.
 * @example replaceTimerFunction(globalThis, 'setTimeout', mark, new Map(), installed) // => true, and globalThis.setTimeout marks its callbacks
 */
function replaceTimerFunction(
  owner: object,
  name: (typeof TIMER_FUNCTION_NAMES)[number],
  mark: CallbackMarker,
  replacements: Map<unknown, unknown>,
  installed: ReplacedFunction[],
): boolean {
  const ownersSetTimeout: unknown = get(owner, 'setTimeout')
  /** Whether Bun's fake clock holds the timers this function sets now: it marks `setTimeout` with `clock`, and leaves `setImmediate` real (Bun 1.4.5). */
  const isFaked = (): boolean =>
    name !== 'setImmediate' &&
    typeof ownersSetTimeout === 'function' &&
    hasOwn(ownersSetTimeout, 'clock')
  const replaced = replaceFunction(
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
  if (replaced !== undefined) installed.push(replaced)
  return replaced !== undefined
}

/**
 * Replaces the test process's timer functions, so a pause in a callback the running test did not set can be told from the test's own work.
 *
 * Why it exists: the cited test's window says when a test runs, not which work runs. A timer that the test file set while it loaded, or that a hook set outside the window, can fire while the test runs, and its pause must not count as the test's (Cycle 0157, crf#08).
 * How it tells: each callback keeps the entry of the test that set it, or none. A callback that fires while a test runs, with another entry than that test's, runs in an async context, which follows it past its awaits and into the timers it sets, and as the marked callback that runs now, which covers code it runs in a context bound earlier. The running test's own callbacks run in no marked context, and neither does a callback that fires while no test runs: those that another timer's work set run with only the marks' value dropped, so the learner's own `AsyncLocalStorage` values stay as Bun keeps them without Codebook.
 * What it cannot tell: once a marked callback ran the event loop (Bun's `expect(promise).resolves`), the work inside it may be another's, such as the test's continuation that the callback resolved, so that work, and a timer it sets, reads as unknown instead of as another timer's (/gstack-ship pass 1, Codex structured review).
 * What a context costs: work in it keeps it for what it opens or registers (a server's handlers, a socket's events), and Bun misreads how many parameters a test, a hook or an `onTestFinished` callback takes when it is registered in one, and never ends it (Bun 1.4.5). So nothing is marked while the file registers its tests or a hook prepares them, and the bootstrap registers `onTestFinished` callbacks outside the marks' context.
 * Not told apart: a promise continuation that began before the test, and an I/O or event callback, which run as without Codebook.
 * Called once, at preload, by the bootstrap's `keepTestWindow`, before Bun loads the test file.
 *
 * @param testWindow - The cited test's window, as the bootstrap's hooks keep it.
 * @param owners - The objects that hold the timer functions ({@link timerOwners} unless a test names others).
 * @returns The marks ({@link OtherTimersMarks}); `undefined` when a timer function could not be replaced, so no pause could be told apart: every timer function replaced before the one that failed gets its original back.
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
  const installed: ReplacedFunction[] = []
  let stop = (): void => restoreFunctions(installed)
  try {
    const { mark, stopMarking, ...marks } = createMarks(testWindow)
    stop = (): void => {
      stopMarking()
      restoreFunctions(installed)
    }
    const replacements = new Map<unknown, unknown>()
    const areReplaced = (owners ?? timerOwners()).every((owner) =>
      TIMER_FUNCTION_NAMES.every((name) =>
        replaceTimerFunction(owner, name, mark, replacements, installed),
      ),
    )
    if (areReplaced) return { ...marks, stop }
  } catch {
    // A preload that deleted a timer function keeps Bun from making its `node:timers` (a ReferenceError, Bun 1.4.5), and one can make a property throw; a throw here would end the program before its tests start.
  }
  // A process left partly patched would still mark the callbacks of the functions replaced so far.
  stop()
  return undefined
}
