// Used by the Bun test bootstrap (`../bunTestBootstrap.ts`), which Bun loads into the learner's test process before the test file: it imports only Node's built-in modules, and types.
import type { BunTestWindow } from './bunTestHold'

/** The functions the marks call later, taken while the bootstrap loads: a test that spies on them or replaces them reaches neither the marks nor the debugger's read of them. */
const { apply, get, set } = Reflect
const { defineProperty, hasOwn } = Object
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
  /** Tells, as a test begins (the bootstrap's `beforeEach`), whether it begins inside other work: another timer's work, or the callback of a timer that fired while no test ran and still runs, since it ran the event loop and Bun began the test there. */
  beginsInOtherWork: () => boolean
  /** Runs work in no async context at all, the context the bootstrap loaded in: Bun 1.4.5 reads how many parameters a hook or callback registered there takes, which it misreads in any other. */
  runInNoContext: (work: () => void) => void
  /** Registers a callback of the test (an `onTestFinished` callback) as Bun reads it without Codebook: with the registration it is given, where the marks never ran work; else apart, in no async context, through a function with the callback's `length` that runs it in the async context of the work that registers it, with the marks' value set to unmarked. A registration apart that Bun accepted is noted ({@link OtherTimersMarks.hasRegisteredApart}). */
  registerOutsideMarks: (
    registration: unknown[],
    register: (registration: unknown[]) => void,
  ) => void
  /** Tells, once the tests ended (the bootstrap's `afterAll`), whether {@link OtherTimersMarks.registerOutsideMarks} registered a callback apart that Bun accepted: Bun ends such a callback also without a `done` call, where Bun alone, reading it in the context the test registered it in, could wait for one and time the test out (Bun 1.4.5), and the marks' context cannot be told from the learner's own there, so the result Bun's report shows is unconfirmed (/gstack-ship pass 3, Codex structured review). */
  hasRegisteredApart: () => boolean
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
  /** Takes the async context of the work that runs now, as a function that runs work in it; taken here, as the functions above are. */
  const takeContext = AsyncLocalStorage.snapshot.bind(AsyncLocalStorage)
  // Taken in no async context, so work run through it is in none either.
  const runInNoContext = takeContext()
  /** The marked callback that runs now, beside the store: code it calls can run in a context bound earlier (`AsyncResource.bind`, `AsyncLocalStorage.snapshot`), which lacks the store's value. */
  let running: MarkedRun | undefined
  /** How many timer callbacks that fired while no test ran still run (they are on the stack): a test that Bun begins inside one, once it ran the event loop, cannot be told from its work. Counted synchronously only, never in an async context: such a callback prepares what the tests use (a server, a connection), which would keep the context for good. */
  let callbacksFiredOutsideTests = 0
  /** Whether the marks stopped for good. */
  let isStopped = false
  /** Whether a callback of the test was registered apart and Bun accepted it ({@link OtherTimersMarks.hasRegisteredApart}); never unset, since Bun keeps that registration. */
  let hasRegisteredCallbackApart = false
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
  /** Makes a function with the callback's `length` that runs the callback in the async context of the work that makes it, with only the marks' value set to unmarked: what the callback reads of the learner's own stores stays as Bun gives it without Codebook. */
  const inCallersContext = (callback: AnyFunction): AnyFunction => {
    const callersContext = runInContext('unmarked', takeContext)
    const runInCallersContext = function (
      this: unknown,
      ...callArguments: unknown[]
    ): unknown {
      let result: unknown
      // The callback's result is assigned and returned afterwards, so no call down to it is in tail position ({@link replaceTimerFunction}).
      callersContext(() => {
        result = apply(callback, this, callArguments)
      })
      return result
    }
    // Bun 1.4.5 reads from a callback's length whether it waits for a done call: a callback with a done parameter gets it, passed through.
    defineProperty(runInCallersContext, 'length', { value: callback.length })
    return runInCallersContext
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
      /** Whether it fires while no test runs: a test that Bun begins before it returned begins inside it ({@link beginsInOtherWork}). */
      const firesOutsideTests = !isStopped && !testWindow.insideTest
      if (firesOutsideTests) callbacksFiredOutsideTests += 1
      try {
        if (work !== undefined) runMarked(work, runCallback)
        // The test's own callback fires inside another timer's work when that work runs the event loop (Bun's `expect(promise).resolves`), and a callback that another timer's work set can fire once no test runs: both drop only the marks' value.
        else if (!isStopped && ownerOfWork() !== 'own')
          runAs(undefined, 'unmarked', runCallback)
        else result = apply(callback, this, callbackArguments)
      } finally {
        if (firesOutsideTests) callbacksFiredOutsideTests -= 1
      }
      return result
    }
  }
  return {
    mark,
    isOtherTimersWork: () => ownerOfWork() !== 'own',
    isOwnerUnknown: () => ownerOfWork() === 'unknown',
    beginsInOtherWork: () =>
      callbacksFiredOutsideTests > 0 || ownerOfWork() !== 'own',
    runInNoContext: (work): void => {
      runInNoContext(work)
    },
    registerOutsideMarks: (registration, register): void => {
      const [callback, ...rest] = registration
      // Where the marks never ran work, the async context is the learner's alone, which Bun reads as without Codebook; a registration without a function is refused by Bun in its own words.
      if (
        typeof callback !== 'function' ||
        (running === undefined && getStore() === undefined)
      )
        register(registration)
      else {
        // Bun misreads a callback registered in any async context, and the marks' is one wherever they ran work, also outside their mark (Bun 1.4.5): taken where the test registers it, run where Bun reads it right.
        const registered = inCallersContext(callback)
        runInNoContext(() => {
          register([registered, ...rest])
        })
        // Noted only once Bun accepted it: a registration Bun refused (outside a test, for example) ends nothing differently.
        hasRegisteredCallbackApart = true
      }
    },
    hasRegisteredApart: () => hasRegisteredCallbackApart,
    stopMarking: (): void => {
      isStopped = true
    },
  }
}

/**
 * Takes, while the bootstrap loads, the check of whether Bun's fake clock holds the timers that one timer function of an owner sets: for `setTimeout` and `setInterval`, `jest.isFakeTimers` of `bun:test`, which reads Bun's fake clock itself, for the global object's timer functions and `node:timers`' alike (Bun 1.4.4 and 1.4.5, also after `vi.useFakeTimers()`); for `setImmediate`, which the clock leaves real, never.
 *
 * Why it exists: the `clock` property that Bun's fake timers set does not tell. `jest.useFakeTimers()` sets it on the `setTimeout` that the global object holds then, and `jest.useRealTimers()` deletes it from the one the global object holds then, so a spy on `setTimeout` in between leaves it on Bun's own function while the clock is real again, also once the spy is restored (Bun 1.4.5), and a timer set after it would pass on unmarked (/gstack-ship pass 3, Codex outside voice).
 * Where `bun:test` has no `jest.isFakeTimers` (Node, where the marks' own tests run), the check reads the `clock` property on the owner's `setTimeout` as it stands when the timer is set, as test libraries look for Bun's fake timers.
 * Called by {@link replaceTimerFunction} for each timer function it replaces. It reads `bun:test` with `process.getBuiltinModule`, as the bootstrap does, which imports nothing.
 * @param owner - The object that holds the timer function: the global object or the `node:timers` module.
 * @param name - The timer function's name.
 * @returns Tells, each time a timer is set, whether Bun's fake clock holds it now; it calls only functions taken while the bootstrap loads, so a test that spies on `jest.isFakeTimers` counts none of its calls.
 * @example takeFakeClockCheck(globalThis, 'setTimeout')() // => true after the test's jest.useFakeTimers(), false again after its jest.useRealTimers(), with or without a spy on setTimeout in between; always false for 'setImmediate'
 */
function takeFakeClockCheck(
  owner: object,
  name: (typeof TIMER_FUNCTION_NAMES)[number],
): () => boolean {
  // Bun's fake clock leaves setImmediate real (Bun 1.4.4 and 1.4.5).
  if (name === 'setImmediate') return () => false
  const bunTest = process.getBuiltinModule('bun:test')
  const jest: unknown = bunTest === undefined ? undefined : get(bunTest, 'jest')
  const isFakeTimers: unknown =
    typeof jest === 'object' && jest !== null
      ? get(jest, 'isFakeTimers')
      : undefined
  // Bun's own answer, through the function taken now; compared, so the call is in no tail position, whose frame Bun's engine would drop ({@link replaceTimerFunction}).
  if (typeof isFakeTimers === 'function')
    return () => apply(isFakeTimers, jest, []) === true
  return () => {
    const ownersSetTimeout: unknown = get(owner, 'setTimeout')
    return (
      typeof ownersSetTimeout === 'function' &&
      hasOwn(ownersSetTimeout, 'clock')
    )
  }
}

/**
 * Replaces one timer function of an object by one that marks the callbacks it is given; a timer that Bun's fake clock holds when it is set is passed on unmarked, since it fires only inside the work that advances the clock.
 * Called by {@link markOtherTimersWork} for each timer function of each owner.
 * @param owner - The object that holds it.
 * @param name - The timer function's name.
 * @param mark - Marks a callback.
 * @param replacements - The replacement of each timer function replaced so far.
 * @param installed - Collects each replacement the owner now holds, which {@link restoreFunctions} puts back.
 * @returns Whether the owner now holds the replacement.
 * @example replaceTimerFunction(globalThis, 'setTimeout', mark, new Map(), installed) // => true, and globalThis.setTimeout marks its callbacks while Bun's fake clock is off
 */
function replaceTimerFunction(
  owner: object,
  name: (typeof TIMER_FUNCTION_NAMES)[number],
  mark: CallbackMarker,
  replacements: Map<unknown, unknown>,
  installed: ReplacedFunction[],
): boolean {
  /** Whether Bun's fake clock holds the timer this function sets now, read as it stands each time a timer is set ({@link takeFakeClockCheck}). */
  const isFaked = takeFakeClockCheck(owner, name)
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
 * What it cannot tell: once a marked callback ran the event loop (Bun's `expect(promise).resolves`), the work inside it may be another's, such as the test's continuation that the callback resolved, so that work, and a timer it sets, reads as unknown instead of as another timer's (/gstack-ship pass 1, Codex structured review). Nor can it tell a test that Bun begins inside a callback that fired while no test ran, once that callback ran the event loop, from the callback's work: such a callback is counted while it runs, and the bootstrap asks the count as the test begins (/gstack-ship pass 2, Codex structured review).
 * What a context costs: work in it keeps it for what it opens or registers (a server's handlers, a socket's events), and Bun misreads how many parameters a test, a hook or an `onTestFinished` callback takes when it is registered in one, and never ends a callback without a done parameter (Bun 1.4.5). So nothing is marked while the file registers its tests or a hook prepares them, and the bootstrap registers its own hooks in no context, and an `onTestFinished` callback that the test registers where the marks ran work in none either, through a function that runs it in the context the test registered it in.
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
