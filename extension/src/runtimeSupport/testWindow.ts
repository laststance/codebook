// The test window: which test or hook of a learner's test process runs now, read at a debugger pause. Shared by the preloads of the runners that run a test in one Node process: `nodeNativeTestBootstrap.ts` (`node --test`), `jestTestBootstrap.ts` and `mochaTestBootstrap.ts`.
// It runs inside the learner's process before the project's code, so it imports only Node's built-in modules.
import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'

import {
  NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE,
  nodeNativeTestWindowGlobalName,
  type NodeNativeTestWindow,
  type NodeNativeTestWindowPhase,
  type NodeNativeTimingDoubt,
} from '../nodeTestNativeConstants'

/** The `node:diagnostics_channel` channel on which Node publishes every connection a `net.Server` accepted, in the server's own async context. */
const ACCEPTED_CONNECTION_CHANNEL = 'net.server.socket'

export type UnknownFn = (...args: unknown[]) => unknown

type WindowEntry = {
  phase: NodeNativeTestWindowPhase
  titlePath: string[]
  open: boolean
  /** The running test's `TestContext.signal`, which Node aborts when it gives the test up (a timeout), although its body never settled. */
  signal?: AbortSignal
}

/** What one test process keeps of its tests and hooks for {@link readWindowState}. */
export type TestWindowState = {
  windowStore: AsyncLocalStorage<WindowEntry>
  registrationsCount: number
  testsEntered: number
  /** The async context of everything the test file starts while it loads ({@link markModuleLoad}), so its timers never read as work without a context. */
  moduleLoadEntry: WindowEntry
  /** The hook and test bodies that run now. */
  openEntries: Set<WindowEntry>
  /** Whether a server that no cited test body opened accepted a connection ({@link noteAcceptedConnection}). */
  hasOtherServerConnection: boolean
  /** Whether a suite, test or hook was registered in work without an async context before the first test, so {@link markModuleLoad} did not reach the loading file. */
  isModuleLoadUnmarked: boolean
  /** The cited test's own timeout, which the bootstrap switched off. */
  ownTimeoutOffMs?: number
}

/**
 * Makes the state of a test process in which no test began.
 * Called once by each test bootstrap before the project's code runs.
 *
 * @returns The fresh state.
 * @example createTestWindowState().testsEntered // => 0
 */
export function createTestWindowState(): TestWindowState {
  return {
    windowStore: new AsyncLocalStorage<WindowEntry>(),
    registrationsCount: 0,
    testsEntered: 0,
    moduleLoadEntry: { phase: 'outside', titlePath: [], open: false },
    openEntries: new Set<WindowEntry>(),
    hasOtherServerConnection: false,
    isModuleLoadUnmarked: false,
  }
}

/**
 * Lets the paused process answer {@link nodeNativeTestWindowExpression}, and follows the connections its servers accept.
 * Called once by each test bootstrap, before the project's code runs.
 *
 * @param token - The run's random token, which names the reader.
 * @param state - The process's state.
 * @param isUntracked - Whether a pause outside every tracked test and hook may lie in a test the bootstrap does not see.
 * @example installTestWindowReader(token, state, () => false) // globalThis holds the reader under the token's name
 */
export function installTestWindowReader(
  token: string,
  state: TestWindowState,
  isUntracked: () => boolean,
): void {
  Object.defineProperty(globalThis, nodeNativeTestWindowGlobalName(token), {
    value: () => readWindowState(state, isUntracked),
    enumerable: false,
    configurable: false,
    writable: false,
  })
  subscribe(ACCEPTED_CONNECTION_CHANNEL, () => noteAcceptedConnection(state))
}

/**
 * Reads and deletes the per-run random window token from `process.env` before user code runs.
 * Called once during preload initialization.
 *
 * @returns The token string, or `undefined` when absent.
 * @example takeWindowToken() // => '0f3c…' and removes the env var
 */
export function takeWindowToken(): string | undefined {
  const token = process.env[NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE]
  Reflect.deleteProperty(process.env, NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE)
  return token || undefined
}

/**
 * Creates a wrapper function delegating to `invoke` while preserving `node:test`'s exact `length === 2` `done`-callback threshold and matching `original.length` for every arity (`0`, `1`, `2`, `3`, ...).
 * Called by {@link wrapWithArity}.
 *
 * @param arity - Original callback `.length`.
 * @param invoke - Invocation handler receiving `(thisArg, args)`.
 * @returns Function matching `original.length` so `arity === 2` stays `done`-style and `arity >= 3` stays synchronous.
 * @example createArityWrapper(3, (self, args) => Reflect.apply(fn, self, args)).length // => 3
 */
function createArityWrapper(
  arity: number,
  invoke: (thisArg: unknown, args: unknown[]) => unknown,
): UnknownFn {
  if (arity === 2)
    return function codebookWrappedDoneCallback(
      this: unknown,
      first: unknown,
      done: unknown,
      ...rest: unknown[]
    ): unknown {
      return invoke(this, [first, done, ...rest])
    }
  if (arity === 1)
    return function codebookWrappedContextCallback(
      this: unknown,
      first: unknown,
      ...rest: unknown[]
    ): unknown {
      return invoke(this, [first, ...rest])
    }
  const wrapped: UnknownFn = function codebookWrappedCallback(
    this: unknown,
    ...args: unknown[]
  ): unknown {
    return invoke(this, args)
  }
  if (arity > 0)
    Object.defineProperty(wrapped, 'length', {
      value: arity,
      configurable: true,
    })
  return wrapped
}

/**
 * Preserves the exact parameter `.length` and function `.name` of a `node:test` test, suite, or hook callback so arity-2 `(t, done)` tests stay `done`-style, arity-3+ callbacks stay synchronous, and named-function titles (`test(function myTest() {})`) keep identical runner semantics.
 * Called when wrapping suite, test, and hook callbacks.
 *
 * @param original - User callback passed to `node:test`.
 * @param invoke - Wrapper invoking `original` inside the desired `AsyncLocalStorage` context.
 * @returns Function whose `.length` and `.name` match `original`.
 * @example wrapWithArity(fn, (self, args) => Reflect.apply(fn, self, args))
 */
export function wrapWithArity(
  original: UnknownFn,
  invoke: (thisArg: unknown, args: unknown[]) => unknown,
): UnknownFn {
  const wrapped = createArityWrapper(original.length, invoke)
  Object.defineProperty(wrapped, 'name', {
    value: original.name,
    configurable: true,
  })
  return wrapped
}

/**
 * Reads a returned callback value's callable `.then` property exactly once so non-idempotent or throwing `.then` getters are never accessed twice.
 * Called by {@link runInWindow} and {@link runWrappedSuiteBody}.
 *
 * @param value - Value returned by a user callback.
 * @returns The callable `.then` function when `value` is a Promise/thenable, or `undefined` for synchronous values.
 * @example readThenMethod(Promise.resolve()) !== undefined // => true
 */
export function readThenMethod(value: unknown): UnknownFn | undefined {
  if (
    (typeof value !== 'object' && typeof value !== 'function') ||
    value === null
  )
    return undefined
  const thenMethod = Reflect.get(value, 'then')
  return typeof thenMethod === 'function'
    ? (thenMethod as UnknownFn)
    : undefined
}

/**
 * Adopts an object/function together with its already-read `.then` method into a native Promise without reading `.then` a second time.
 * Called by {@link settleWindowPromise} and {@link settleSuitePromise}.
 *
 * @param value - Original thenable returned by a user callback.
 * @param thenMethod - Callable `.then` function already retrieved by {@link readThenMethod}.
 * @returns Native Promise settling with `value`'s outcome.
 * @example adoptThenable(thenable, thenFn)
 */
export function adoptThenable(
  value: unknown,
  thenMethod: UnknownFn,
): Promise<unknown> {
  if (value instanceof Promise) return value
  return new Promise<unknown>((resolve, reject) => {
    Reflect.apply(thenMethod, value, [resolve, reject])
  })
}

/**
 * Wraps the `done` callback argument of a test or hook callback so completion runs `onFinish` once before delegating to the runner's real `done`.
 * Called by {@link runInWindow}, and by the `node:test` bootstrap for a suite's body.
 *
 * @param cbArgs - Runtime arguments passed by the runner (`[t, done, ...]` for `node:test`, `[done]` for Jest and Mocha).
 * @param doneIndex - Where `done` stands among them.
 * @param onFinish - Hook notified with `done`'s first error argument before delegating.
 * @returns Cloned argument array with a wrapped `done` callback.
 * @example wrapDoneArgument([t, done], 1, () => { entry.open = false })
 */
export function wrapDoneArgument(
  cbArgs: readonly unknown[],
  doneIndex: number,
  onFinish: (error: unknown) => void,
): unknown[] {
  const originalDone = cbArgs[doneIndex] as UnknownFn
  const nextArgs = [...cbArgs]
  let finished = false
  nextArgs[doneIndex] = function codebookWrappedDone(
    this: unknown,
    ...doneArgs: unknown[]
  ): unknown {
    if (!finished) {
      finished = true
      onFinish(doneArgs[0])
    }
    return Reflect.apply(originalDone, this, doneArgs)
  }
  return nextArgs
}

/**
 * Closes a hook's or test's window: work of it that runs on is outside it, and it no longer runs beside another.
 * Called by {@link runInWindow} and {@link settleWindowPromise} when the callback returned, threw, settled or called `done`.
 *
 * @param state - The process's state.
 * @param entry - The window to close; closing it again changes nothing.
 * @example closeWindow(state, entry) // entry.open === false
 */
export function closeWindow(state: TestWindowState, entry: WindowEntry): void {
  entry.open = false
  state.openEntries.delete(entry)
}

/**
 * Closes a `WindowEntry` once its returned thenable settles, invoking optional `onFailure` on rejection without swallowing the error or re-reading `.then`.
 * Called by {@link runInWindow}.
 *
 * @param state - The process's state.
 * @param value - Promise-like value returned by the test or hook callback.
 * @param thenMethod - Callable `.then` method already read by {@link readThenMethod}.
 * @param entry - Active {@link WindowEntry} to close on settlement.
 * @param onFailure - Optional callback notified on rejection.
 * @returns Promise preserving the original resolution or rejection.
 * @example settleWindowPromise(state, result, thenFn, entry)
 */
function settleWindowPromise(
  state: TestWindowState,
  value: unknown,
  thenMethod: UnknownFn,
  entry: WindowEntry,
  onFailure?: () => void,
): Promise<unknown> {
  return adoptThenable(value, thenMethod).then(
    (resolved) => {
      closeWindow(state, entry)
      return resolved
    },
    (rejection: unknown) => {
      closeWindow(state, entry)
      onFailure?.()
      throw rejection
    },
  )
}

/**
 * Runs a leaf test or hook callback inside `windowStore` and guarantees `entry.open` flips to `false` on sync return/throw, wrapped `done` callback completion, or thenable settlement so dangling timers never inherit an open window.
 * Called by each test bootstrap for every test body and hook it wrapped.
 *
 * @param state - The process's state.
 * @param entry - Newly created open {@link WindowEntry}.
 * @param doneIndex - Where the runner's `done` callback stands among the arguments; `undefined` for a callback that takes none.
 * @param cbArgs - Runtime arguments passed by the runner.
 * @param invokeInStore - Invoker called inside `windowStore.run(entry, ...)`.
 * @param onFailure - Optional callback invoked if the callback throws, rejects, or calls `done(error)`.
 * @returns Original return value (or wrapped settlement promise for thenables).
 * @example runInWindow(state, entry, undefined, cbArgs, (args) => Reflect.apply(fn, thisArg, args))
 */
export function runInWindow(
  state: TestWindowState,
  entry: WindowEntry,
  doneIndex: number | undefined,
  cbArgs: readonly unknown[],
  invokeInStore: (effectiveArgs: readonly unknown[]) => unknown,
  onFailure?: () => void,
): unknown {
  const hasDoneCallback = doneIndex !== undefined
  const effectiveArgs = hasDoneCallback
    ? wrapDoneArgument(cbArgs, doneIndex, (error) => {
        closeWindow(state, entry)
        if (error !== undefined && error !== null) onFailure?.()
      })
    : cbArgs
  let staysOpen = hasDoneCallback
  state.openEntries.add(entry)
  try {
    const result = state.windowStore.run(entry, () =>
      invokeInStore(effectiveArgs),
    )
    const thenMethod = hasDoneCallback ? undefined : readThenMethod(result)
    if (thenMethod !== undefined) {
      staysOpen = true
      return settleWindowPromise(state, result, thenMethod, entry, onFailure)
    }
    return result
  } catch (error) {
    closeWindow(state, entry)
    onFailure?.()
    throw error
  } finally {
    if (!staysOpen) closeWindow(state, entry)
  }
}

/**
 * Counts one suite, test or hook registration, and notes one made in work without an async context: a file that registers there loaded outside {@link markModuleLoad}, so its timers cannot be told from a connection's events.
 * Called by each test bootstrap for each registration it sees.
 *
 * @param state - The process's state.
 * @example noteRegistration(state) // state.registrationsCount grew by one
 */
export function noteRegistration(state: TestWindowState): void {
  state.registrationsCount += 1
  // Once a test began, an event's callback may register a hook of the test (`t.after`), which says nothing about the load.
  if (state.testsEntered === 0 && state.windowStore.getStore() === undefined)
    state.isModuleLoadUnmarked = true
}

/**
 * Tells whether a window's work still belongs to its test or hook.
 *
 * Why it exists: Node aborts a test that ran out of its own timeout and goes on to the hooks after it, while the body stays unsettled: what still runs of it is no longer the test.
 * Called by {@link runningTestEntries} and {@link readWindowState}.
 *
 * @param entry - The window.
 * @returns `true` while it is entered, not settled and not given up by Node.
 * @example isRunning({ phase: 'test', titlePath: ['A'], open: true, signal: AbortSignal.abort() }) // => false
 */
function isRunning(entry: WindowEntry): boolean {
  return entry.open && entry.signal?.aborted !== true
}

/**
 * Lists the test bodies that run now: entered, not settled, and not given up by Node (a timed-out body stays unsettled while the hooks after it run).
 * Called by {@link readRunningTest} and {@link noteAcceptedConnection}.
 *
 * @param state - The process's state.
 * @returns The windows of the running test bodies.
 * @example runningTestEntries(state).length // => 1 while the cited test runs
 */
function runningTestEntries(state: TestWindowState): WindowEntry[] {
  return [...state.openEntries].filter(
    (entry) => entry.phase === 'test' && isRunning(entry),
  )
}

/**
 * Tells why work without an async context cannot be counted for the one running test body, failing closed on every sign of other work.
 * Called by {@link readRunningTest}.
 *
 * @param state - The process's state.
 * @returns The doubt, or `undefined` when only the running test's work can be meant.
 * @example readTimingDoubt(state) // => 'other-server' once a before() hook's server accepted a connection
 */
function readTimingDoubt(
  state: TestWindowState,
): NodeNativeTimingDoubt | undefined {
  if (state.isModuleLoadUnmarked) return 'unmarked-load'
  if (state.openEntries.size > 1) return 'other-work'
  return state.hasOtherServerConnection ? 'other-server' : undefined
}

/**
 * Names the test body that runs while work without an async context of its own is paused.
 *
 * Why it exists: Node 24 makes the handle of an accepted connection in no async context, so its events (`close`, an `end`, a plain socket's `data`) and all they start lose the test that opened the server.
 * Called by {@link readWindowState} at each pause.
 *
 * @param state - The process's state.
 * @returns The running test's title path with the doubt that keeps the pause from counting, if any; `undefined` when the work has a context (a test's, a hook's, the loading file's) or no test body runs.
 * @example readRunningTest(state) // => { titlePath: ['serve', 'aborts'] } in the close event of a connection to the test's server
 */
function readRunningTest(
  state: TestWindowState,
): NodeNativeTestWindow['runningTest'] {
  if (state.windowStore.getStore() !== undefined) return undefined
  const [running] = runningTestEntries(state)
  if (running === undefined) return undefined
  const doubt = readTimingDoubt(state)
  return {
    titlePath: [...running.titlePath],
    ...(doubt === undefined ? {} : { doubt }),
  }
}

/**
 * Notes a connection that a server outside every test body accepted, since its later events have no async context either and would read as the running test's.
 * Triggered by Node's {@link ACCEPTED_CONNECTION_CHANNEL} for each accepted connection, in the async context the server was opened in.
 *
 * @param state - The process's state.
 * @example noteAcceptedConnection(state) // state.hasOtherServerConnection === true for a before() hook's server
 */
function noteAcceptedConnection(state: TestWindowState): void {
  const opener = state.windowStore.getStore()
  // A server opened in work without a context counts as the running test's, as that work itself does.
  const isTestsServer =
    opener === undefined
      ? runningTestEntries(state).length === 1
      : opener.phase === 'test'
  if (!isTestsServer) state.hasOtherServerConnection = true
}

/**
 * Gives the loading test file an async context of its own, which its timers, promises and servers keep.
 *
 * Why it exists: without it, a timer the file set while it loaded and a connection's event both read as work without a context, and only the second may count while the test runs.
 * Called from a `resolve` hook of `registerHooks`, which Node runs in the async flow that then loads the file; entered while a preload runs, the context would end with the preload.
 *
 * @param state - The process's state.
 * @example markModuleLoad(state) // before the first test: state.windowStore.getStore() === state.moduleLoadEntry
 */
export function markModuleLoad(state: TestWindowState): void {
  // Once a test began, a module loaded in an event's callback must not give that callback a context.
  if (state.testsEntered > 0 || state.windowStore.getStore() !== undefined)
    return
  state.windowStore.enterWith(state.moduleLoadEntry)
}

/**
 * Gives the window of the test or hook whose async context the current work runs in.
 * Called by {@link readWindowState}.
 *
 * @param state - The process's state.
 * @returns The window, settled or not; `undefined` for work without a context and for the loading file's, whose context is no test's or hook's window.
 * @example currentWindow(state) // => { phase: 'test', titlePath: ['adds'], open: true } in the body of that test
 */
function currentWindow(state: TestWindowState): WindowEntry | undefined {
  const store = state.windowStore.getStore()
  return store === state.moduleLoadEntry ? undefined : store
}

/**
 * Reads the current synchronous `AsyncLocalStorage` window state for CDP evaluation at a breakpoint pause.
 * Called by `OwnedNodeTestRun` through {@link nodeNativeTestWindowExpression}.
 *
 * @param state - The process's state.
 * @param isUntracked - Whether a pause outside every tracked test and hook may lie in a test the bootstrap does not see.
 * @returns Current {@link NodeNativeTestWindow}.
 * @example readWindowState(state, () => false)
 */
function readWindowState(
  state: TestWindowState,
  isUntracked: () => boolean,
): NodeNativeTestWindow {
  const { registrationsCount, testsEntered, ownTimeoutOffMs } = state
  const processFacts = {
    registrationsCount,
    testsEntered,
    ...(ownTimeoutOffMs === undefined ? {} : { ownTimeoutOffMs }),
  }
  const active = currentWindow(state)
  if (active !== undefined && isRunning(active))
    return {
      ...processFacts,
      phase: active.phase,
      titlePath: [...active.titlePath],
      untracked: false,
    }
  const runningTest = readRunningTest(state)
  // An untracked test's body runs in the loading file's context, so work without one that counts by its timing is never such a body.
  const isTracked =
    active !== undefined ||
    (runningTest !== undefined && runningTest.doubt === undefined)
  return {
    ...processFacts,
    phase: 'outside',
    titlePath: null,
    // A closed tracked window (for example a dangling setTimeout from a finished test) is still tracked, just outside.
    untracked: isTracked ? false : isUntracked(),
    ...(runningTest === undefined ? {} : { runningTest }),
  }
}
