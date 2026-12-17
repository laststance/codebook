// Preloaded via `--import` for `adapter: "node-native"` (`node --test --test-isolation=none`).
// Zero third-party or extension dependencies: Node loads this bundle directly into the learner's test process before user code runs.
// Uses Node 24's synchronous `registerHooks` to intercept both ESM `import ... from 'node:test'` and CJS `require('node:test')`, wraps test/hook registrations in `AsyncLocalStorage`, recovers exact caller file/line/column via V8 `CallSite`, and keys its synchronous global reader behind a per-run random env token removed from `process.env` on load.
import { AsyncLocalStorage } from 'node:async_hooks'
import { realpathSync } from 'node:fs'
import { Module, registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  NODE_NATIVE_TEST_BOOTSTRAP_FILE_NAME,
  NODE_NATIVE_TEST_CALLSITE_SYMBOL,
  NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE,
  nodeNativeTestWindowGlobalName,
  type NodeNativeCallSite,
  type NodeNativeCallSiteRegistry,
  type NodeNativeTestWindow,
  type NodeNativeTestWindowPhase,
} from './nodeTestNativeConstants'
import { forgetOwnPreloadEntries } from './runtimeSupport/forgetOwnPreloadEntries'

type UnknownFn = (...args: unknown[]) => unknown

type WindowEntry = {
  phase: NodeNativeTestWindowPhase
  titlePath: string[]
}

type RegistrationEntry = {
  suitePath: string[]
  inSuiteBody: boolean
}

type BootstrapState = {
  realNodeTest: Record<string, unknown> & UnknownFn
  windowStore: AsyncLocalStorage<WindowEntry>
  registrationStore: AsyncLocalStorage<RegistrationEntry>
  callSites: Map<string, NodeNativeCallSite[]>
  skipFiles: ReadonlySet<string>
  registrationsCount: number
  testsEntered: number
}

/**
 * Reads and deletes the per-run random window token from `process.env` before user code runs.
 * Called once during preload initialization.
 *
 * @returns The token string, or `undefined` when absent.
 * @example takeWindowToken() // => '0f3c…' and removes the env var
 */
function takeWindowToken(): string | undefined {
  const token = process.env[NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE]
  Reflect.deleteProperty(process.env, NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE)
  return token || undefined
}

/**
 * Collects all path and `file://` URL spellings of this preload and its virtual shims so V8 `CallSite` recovery skips bootstrap frames.
 * Called once during preload initialization.
 *
 * @param shimEsmUrl - Virtual URL for intercepted ESM `'node:test'`.
 * @param shimCjsUrl - Virtual URL for intercepted CJS `'node:test'`.
 * @returns Set of file paths and URLs belonging to the preload.
 * @example collectBootstrapFiles(esmUrl, cjsUrl)
 */
function collectBootstrapFiles(
  shimEsmUrl: string,
  shimCjsUrl: string,
): ReadonlySet<string> {
  const files = new Set<string>([
    __filename,
    pathToFileURL(__filename).href,
    shimEsmUrl,
    shimCjsUrl,
  ])
  try {
    const canonical = realpathSync(__filename)
    files.add(canonical)
    files.add(pathToFileURL(canonical).href)
  } catch {
    // Keep the given path when realpath is unavailable.
  }
  return files
}

/**
 * Deletes every `_pathCache` key whose cached target matches one of `filenames`.
 * Called by {@link erasePreloadTraces}.
 *
 * @param filenames - Set of preload module filenames to hide.
 * @example clearModulePathCache(filenames)
 */
function clearModulePathCache(filenames: ReadonlySet<unknown>): void {
  const cache: Record<string, unknown> = Object(
    Reflect.get(Module, '_pathCache'),
  )
  for (const key of Object.keys(cache))
    if (filenames.has(cache[key])) delete cache[key]
}

/**
 * Removes preload `--import` arguments and CJS module cache entries so user code and child processes do not see the bootstrap path.
 * Called once during preload initialization after `registerHooks` is active.
 *
 * @example erasePreloadTraces()
 */
function erasePreloadTraces(): void {
  forgetOwnPreloadEntries(NODE_NATIVE_TEST_BOOTSTRAP_FILE_NAME)
  const preloadEntries = [module, ...module.children]
  const filenames = new Set<unknown>()
  for (const entry of preloadEntries) {
    filenames.add(entry.filename)
    delete require.cache[entry.id]
  }
  clearModulePathCache(filenames)
}

/**
 * Converts a `file://` URL to a local filesystem path, leaving ordinary paths unchanged.
 * Called by {@link userFileOfFrame}.
 *
 * @param rawFile - Raw filename returned by `CallSite.getFileName()`.
 * @returns Filesystem path.
 * @example toFileSystemPath('file:///repo/a.test.mts') // => '/repo/a.test.mts'
 */
function toFileSystemPath(rawFile: string): string {
  return rawFile.startsWith('file://') ? fileURLToPath(rawFile) : rawFile
}

/**
 * Checks whether a frame path belongs to a bootstrap preload or shim module that should be skipped during caller recovery.
 * Called by {@link userFileOfFrame}.
 *
 * @param rawFile - Raw `CallSite.getFileName()` string.
 * @param fsPath - Normalized filesystem path.
 * @param skipFiles - Preload paths and shim URLs to skip.
 * @returns `true` when the frame should be skipped.
 * @example isSkippedFile(rawFile, fsPath, skipFiles)
 */
function isSkippedFile(
  rawFile: string,
  fsPath: string,
  skipFiles: ReadonlySet<string>,
): boolean {
  return skipFiles.has(rawFile) || skipFiles.has(fsPath)
}

/**
 * Normalizes a V8 `CallSite` filename into a filesystem path when it represents user code outside `node:` internals and outside the bootstrap shims.
 * Called by {@link callSiteFromFrame}.
 *
 * @param rawFile - Raw filename returned by `CallSite.getFileName()`.
 * @param skipFiles - Preload paths and shim URLs to skip.
 * @returns User filesystem path, or `undefined` when internal or bootstrap-owned.
 * @example userFileOfFrame('file:///repo/a.test.mts', skipFiles) // => '/repo/a.test.mts'
 */
function userFileOfFrame(
  rawFile: string | null | undefined,
  skipFiles: ReadonlySet<string>,
): string | undefined {
  if (!rawFile || rawFile.startsWith('node:')) return undefined
  const fsPath = toFileSystemPath(rawFile)
  return isSkippedFile(rawFile, fsPath, skipFiles) ? undefined : fsPath
}

/**
 * Converts one V8 `CallSite` frame into a {@link NodeNativeCallSite} if it points to user code with valid 1-based line and column numbers.
 * Called by {@link firstUserCallSite}.
 *
 * @param frame - One V8 stack frame.
 * @param skipFiles - Preload paths and shim URLs to skip.
 * @returns `{ file, line, column }` or `undefined`.
 * @example callSiteFromFrame(frame, skipFiles)
 */
function callSiteFromFrame(
  frame: NodeJS.CallSite,
  skipFiles: ReadonlySet<string>,
): NodeNativeCallSite | undefined {
  const file = userFileOfFrame(frame.getFileName(), skipFiles)
  if (file === undefined) return undefined
  const line = frame.getLineNumber()
  const column = frame.getColumnNumber()
  return line === null || column === null ? undefined : { file, line, column }
}

/**
 * Extracts the first non-internal, non-bootstrap `CallSite` from a V8 stack array.
 * Called by {@link captureCallerLocation}.
 *
 * @param frames - Structured V8 call sites.
 * @param skipFiles - Preload paths and URLs to skip.
 * @returns Normalized `{ file, line, column }` or `undefined`.
 * @example firstUserCallSite(frames, skipFiles)
 */
function firstUserCallSite(
  frames: unknown,
  skipFiles: ReadonlySet<string>,
): NodeNativeCallSite | undefined {
  if (!Array.isArray(frames)) return undefined
  for (const frame of frames as NodeJS.CallSite[]) {
    const location = callSiteFromFrame(frame, skipFiles)
    if (location !== undefined) return location
  }
  return undefined
}

/**
 * Captures the first user-code caller file, 1-based line, and 1-based column using V8's `Error.prepareStackTrace` (`CallSite`).
 *
 * Why it exists: wrapping `describe`/`it`/`test` shifts `node:test`'s own internal caller capture to this shim file; recording the caller here lets `nodeNativeTestReporter.ts` report exact user source positions.
 * Called on each wrapped suite or test registration.
 *
 * @param skipFiles - Preload file paths and shim URLs to ignore.
 * @returns The caller site, or `undefined` when unavailable.
 * @example captureCallerLocation(skipFiles) // => { file: '/repo/a.test.mts', line: 12, column: 3 }
 */
function captureCallerLocation(
  skipFiles: ReadonlySet<string>,
): NodeNativeCallSite | undefined {
  const previousPrepare = Error.prepareStackTrace
  const previousLimit = Error.stackTraceLimit
  try {
    Error.stackTraceLimit = 20
    Error.prepareStackTrace = (_error, structured) => structured
    const holder: { stack?: NodeJS.CallSite[] } = {}
    Error.captureStackTrace(holder, captureCallerLocation)
    return firstUserCallSite(holder.stack, skipFiles)
  } catch {
    return undefined
  } finally {
    Error.prepareStackTrace = previousPrepare
    Error.stackTraceLimit = previousLimit
  }
}

/**
 * Preserves the exact parameter arity (`0`, `1`, or `2`) of a `node:test` test or hook callback so callback-style `(t, done)` tests keep identical runner semantics.
 * Called when wrapping suite, test, and hook callbacks.
 *
 * @param original - User callback passed to `node:test`.
 * @param invoke - Wrapper invoking `original` inside the desired `AsyncLocalStorage` context.
 * @returns Function whose `.length` matches `node:test`'s arity thresholds (`0`, `1`, or `2`).
 * @example wrapWithArity(fn, (self, args) => Reflect.apply(fn, self, args))
 */
function wrapWithArity(
  original: UnknownFn,
  invoke: (thisArg: unknown, args: unknown[]) => unknown,
): UnknownFn {
  if (original.length >= 2)
    return function codebookWrappedDoneCallback(
      this: unknown,
      first: unknown,
      done: unknown,
      ...rest: unknown[]
    ): unknown {
      return invoke(this, [first, done, ...rest])
    }
  if (original.length === 1)
    return function codebookWrappedContextCallback(
      this: unknown,
      first: unknown,
      ...rest: unknown[]
    ): unknown {
      return invoke(this, [first, ...rest])
    }
  return function codebookWrappedCallback(
    this: unknown,
    ...args: unknown[]
  ): unknown {
    return invoke(this, args)
  }
}

/**
 * Finds the index of the callback argument in `node:test`'s overloaded `(name?, options?, fn?)` call.
 * Called by {@link extractTestArguments}.
 *
 * @param args - Raw call arguments.
 * @returns Index `0..2` of the last function argument, or `-1`.
 * @example findCallbackIndex(['adds', () => {}]) // => 1
 */
function findCallbackIndex(args: readonly unknown[]): number {
  for (let index = Math.min(args.length - 1, 2); index >= 0; index -= 1)
    if (typeof args[index] === 'function') return index
  return -1
}

/**
 * Resolves the display title of a `node:test` suite or test from its first argument or callback name.
 * Called by {@link extractTestArguments}.
 *
 * @param firstArg - First argument passed to `describe`/`it`/`test`.
 * @param fn - Optional callback function.
 * @returns Title string.
 * @example resolveTestTitle('adds', undefined) // => 'adds'
 */
function resolveTestTitle(
  firstArg: unknown,
  fn: UnknownFn | undefined,
): string {
  if (typeof firstArg === 'string') return firstArg
  if (fn?.name) return fn.name
  return '<anonymous>'
}

/**
 * Extracts the resolved title and callback index from `node:test`'s overloaded `(name?, options?, fn?)` arguments.
 * Called when wrapping `describe`, `suite`, `it`, `test`, and `t.test`.
 *
 * @param args - Raw call arguments.
 * @returns Title string, callback index (`-1` when absent), and callback function if present.
 * @example extractTestArguments(['adds', () => {}]) // => { name: 'adds', fnIndex: 1, fn }
 */
function extractTestArguments(args: readonly unknown[]): {
  name: string
  fnIndex: number
  fn: UnknownFn | undefined
} {
  const fnIndex = findCallbackIndex(args)
  const fn = fnIndex >= 0 ? (args[fnIndex] as UnknownFn) : undefined
  return { name: resolveTestTitle(args[0], fn), fnIndex, fn }
}

/**
 * Appends a recovered caller location to the FIFO queue keyed by `titlePath` for `nodeNativeTestReporter.ts`.
 * Called by {@link wrapSuiteRegistration} and {@link wrapLeafRegistration}.
 *
 * @param state - Bootstrap state holding the call-site map.
 * @param titlePath - Full enclosing suite + item title path.
 * @param location - Caller site captured via V8 `CallSite`.
 * @example recordCallSite(state, ['A', 'B'], { file: '/repo/a.test.mts', line: 10, column: 3 })
 */
function recordCallSite(
  state: BootstrapState,
  titlePath: readonly string[],
  location: NodeNativeCallSite | undefined,
): void {
  if (!location) return
  const key = JSON.stringify(titlePath)
  const queue = state.callSites.get(key)
  if (queue) queue.push(location)
  else state.callSites.set(key, [location])
}

/**
 * Wraps the callback argument of a hook registration (`args[0]`) in `windowStore` when it is a function.
 * Called by {@link wrapHookRegistration}.
 *
 * @param state - Bootstrap state.
 * @param args - Original hook call arguments.
 * @param phase - Hook phase (`'hook'`, `'beforeEach'`, `'afterEach'`).
 * @param suitePath - Enclosing suite title path.
 * @returns Argument array ready to delegate to `node:test`.
 * @example wrapHookArguments(state, args, 'beforeEach', ['A'])
 */
function wrapHookArguments(
  state: BootstrapState,
  args: readonly unknown[],
  phase: 'hook' | 'beforeEach' | 'afterEach',
  suitePath: string[],
): unknown[] {
  const nextArgs = [...args]
  const fn = nextArgs[0]
  if (typeof fn === 'function')
    nextArgs[0] = wrapWithArity(fn as UnknownFn, (thisArg, cbArgs) =>
      state.windowStore.run({ phase, titlePath: suitePath }, () =>
        Reflect.apply(fn as UnknownFn, thisArg, cbArgs),
      ),
    )
  return nextArgs
}

/**
 * Wraps a `before`, `after`, `beforeEach`, or `afterEach` hook registration so the callback runs inside `windowStore` with its hook phase and enclosing suite path.
 * Called for top-level hooks and `TestContext` hooks (`t.before`, `t.after`, `t.beforeEach`, `t.afterEach`).
 *
 * @param state - Bootstrap state.
 * @param original - Real `node:test` hook registration function.
 * @param phase - Hook phase (`'hook'`, `'beforeEach'`, or `'afterEach'`).
 * @param fixedPath - Enclosing title path when wrapping a `TestContext` hook; omitted for module-level hooks.
 * @returns Wrapped hook registration function.
 * @example wrapHookRegistration(state, realNodeTest.beforeEach, 'beforeEach')
 */
function wrapHookRegistration(
  state: BootstrapState,
  original: UnknownFn,
  phase: 'hook' | 'beforeEach' | 'afterEach',
  fixedPath?: readonly string[],
): UnknownFn {
  return function codebookHookRegister(
    this: unknown,
    ...args: unknown[]
  ): unknown {
    state.registrationsCount += 1
    const suitePath = [
      ...(fixedPath ?? state.registrationStore.getStore()?.suitePath ?? []),
    ]
    const nextArgs = wrapHookArguments(state, args, phase, suitePath)
    return Reflect.apply(original, this, nextArgs)
  }
}

/**
 * Defines a non-enumerable wrapped method override on a `TestContext` instance, ignoring frozen/non-extensible contexts.
 * Called by {@link wrapTestContext} and {@link wrapContextHookMethods}.
 *
 * @param context - Running `TestContext` object.
 * @param name - Method name to override.
 * @param wrapped - Wrapped replacement function.
 * @example defineHiddenMethod(t, 'test', wrappedTest)
 */
function defineHiddenMethod(
  context: object,
  name: string,
  wrapped: UnknownFn,
): void {
  try {
    Object.defineProperty(context, name, {
      value: wrapped,
      configurable: true,
      writable: true,
      enumerable: false,
    })
  } catch {
    // Non-extensible or frozen context objects stay untouched.
  }
}

const CONTEXT_HOOK_METHODS: ReadonlyArray<
  readonly [string, 'hook' | 'beforeEach' | 'afterEach']
> = [
  ['before', 'hook'],
  ['after', 'hook'],
  ['beforeEach', 'beforeEach'],
  ['afterEach', 'afterEach'],
]

/**
 * Wraps `t.before`, `t.after`, `t.beforeEach`, and `t.afterEach` on a running `TestContext`.
 * Called by {@link wrapTestContext}.
 *
 * @param state - Bootstrap state.
 * @param context - Running `TestContext` object.
 * @param parentTitlePath - Full title path of the running test.
 * @example wrapContextHookMethods(state, t, ['A', 'B'])
 */
function wrapContextHookMethods(
  state: BootstrapState,
  context: object,
  parentTitlePath: readonly string[],
): void {
  for (const [name, phase] of CONTEXT_HOOK_METHODS) {
    const hookMethod = Reflect.get(context, name)
    if (typeof hookMethod === 'function')
      defineHiddenMethod(
        context,
        name,
        wrapHookRegistration(
          state,
          hookMethod as UnknownFn,
          phase,
          parentTitlePath,
        ),
      )
  }
}

/**
 * Wraps `TestContext` methods (`t.test`, `t.before`, `t.after`, `t.beforeEach`, `t.afterEach`) on a running test context so imperative subtests and context-level hooks stay tracked in `AsyncLocalStorage`.
 * Called inside each wrapped test body right before invoking user code.
 *
 * @param state - Bootstrap state.
 * @param context - First argument passed to a test callback (`TestContext`).
 * @param parentTitlePath - Full title path of the running test.
 * @example wrapTestContext(state, t, ['A', 'B'])
 */
function wrapTestContext(
  state: BootstrapState,
  context: unknown,
  parentTitlePath: readonly string[],
): void {
  if (typeof context !== 'object' || context === null) return
  const testMethod = Reflect.get(context, 'test')
  if (typeof testMethod === 'function')
    defineHiddenMethod(
      context,
      'test',
      wrapLeafRegistration(state, testMethod as UnknownFn, parentTitlePath),
    )
  wrapContextHookMethods(state, context, parentTitlePath)
}

/**
 * Replaces the suite callback in `args` with an arity-preserving wrapper running inside `registrationStore`.
 * Called by {@link wrapSuiteRegistration}.
 *
 * @param state - Bootstrap state.
 * @param args - Original suite registration arguments.
 * @param fnIndex - Index of the suite callback, or `-1`.
 * @param fn - Suite callback if present.
 * @param suitePath - Enclosing suite title path including this suite.
 * @returns Argument array ready to delegate to `node:test`.
 * @example wrapSuiteArguments(state, args, 1, fn, ['A'])
 */
function wrapSuiteArguments(
  state: BootstrapState,
  args: readonly unknown[],
  fnIndex: number,
  fn: UnknownFn | undefined,
  suitePath: string[],
): unknown[] {
  const nextArgs = [...args]
  if (fn !== undefined && fnIndex >= 0)
    nextArgs[fnIndex] = wrapWithArity(fn, (thisArg, cbArgs) =>
      state.registrationStore.run({ suitePath, inSuiteBody: true }, () =>
        Reflect.apply(fn, thisArg, cbArgs),
      ),
    )
  return nextArgs
}

/**
 * Wraps a `describe` or `suite` registration (including `.only`/`.skip`/`.todo`/`.expectFailure`) to track enclosing suite paths and caller sites while keeping suite-body execution in phase `'outside'`.
 * Called when building the wrapped `node:test` namespace.
 *
 * @param state - Bootstrap state.
 * @param original - Real `node:test` suite registration function.
 * @returns Wrapped suite registration function.
 * @example wrapSuiteRegistration(state, realNodeTest.describe)
 */
function wrapSuiteRegistration(
  state: BootstrapState,
  original: UnknownFn,
): UnknownFn {
  return function codebookSuiteRegister(
    this: unknown,
    ...args: unknown[]
  ): unknown {
    state.registrationsCount += 1
    const { name, fnIndex, fn } = extractTestArguments(args)
    const suitePath = [
      ...(state.registrationStore.getStore()?.suitePath ?? []),
      name,
    ]
    recordCallSite(state, suitePath, captureCallerLocation(state.skipFiles))
    const nextArgs = wrapSuiteArguments(state, args, fnIndex, fn, suitePath)
    return Reflect.apply(original, this, nextArgs)
  }
}

/**
 * Executes a leaf test callback inside `windowStore` (`phase: 'test'`) and wraps its `TestContext` argument when present.
 * Called by {@link wrapLeafArguments}.
 *
 * @param state - Bootstrap state.
 * @param fn - Original user test callback.
 * @param thisArg - Receiver `this`.
 * @param cbArgs - Arguments passed by `node:test` (`[]`, `[t]`, or `[t, done]`).
 * @param titlePath - Full title path of the test.
 * @returns Result of invoking `fn`.
 * @example runWrappedLeafBody(state, fn, thisArg, cbArgs, ['A', 'B'])
 */
function runWrappedLeafBody(
  state: BootstrapState,
  fn: UnknownFn,
  thisArg: unknown,
  cbArgs: unknown[],
  titlePath: string[],
): unknown {
  state.testsEntered += 1
  if (cbArgs.length > 0) wrapTestContext(state, cbArgs[0], titlePath)
  return state.windowStore.run({ phase: 'test', titlePath }, () =>
    state.registrationStore.run(
      { suitePath: titlePath, inSuiteBody: false },
      () => Reflect.apply(fn, thisArg, cbArgs),
    ),
  )
}

/**
 * Replaces the leaf test callback in `args` with an arity-preserving wrapper invoking {@link runWrappedLeafBody}.
 * Called by {@link wrapLeafRegistration}.
 *
 * @param state - Bootstrap state.
 * @param args - Original test registration arguments.
 * @param fnIndex - Index of the test callback, or `-1`.
 * @param fn - User test callback if present.
 * @param titlePath - Full title path of the test.
 * @returns Argument array ready to delegate to `node:test`.
 * @example wrapLeafArguments(state, args, 1, fn, ['A', 'B'])
 */
function wrapLeafArguments(
  state: BootstrapState,
  args: readonly unknown[],
  fnIndex: number,
  fn: UnknownFn | undefined,
  titlePath: string[],
): unknown[] {
  const nextArgs = [...args]
  if (fn !== undefined && fnIndex >= 0)
    nextArgs[fnIndex] = wrapWithArity(fn, (thisArg, cbArgs) =>
      runWrappedLeafBody(state, fn, thisArg, cbArgs, titlePath),
    )
  return nextArgs
}

/**
 * Wraps an `it` or `test` registration (including `.only`/`.skip`/`.todo`/`.expectFailure` and `t.test`) to record caller sites, count entered tests, and run the body inside `windowStore` with `phase: 'test'` and exact `titlePath`.
 * Called when building the wrapped `node:test` namespace and by {@link wrapTestContext}.
 *
 * @param state - Bootstrap state.
 * @param original - Real `node:test` leaf test registration function.
 * @param fixedParentPath - Enclosing path when called from `t.test`; omitted for module-level registrations.
 * @returns Wrapped test registration function.
 * @example wrapLeafRegistration(state, realNodeTest.it)
 */
function wrapLeafRegistration(
  state: BootstrapState,
  original: UnknownFn,
  fixedParentPath?: readonly string[],
): UnknownFn {
  return function codebookLeafRegister(
    this: unknown,
    ...args: unknown[]
  ): unknown {
    state.registrationsCount += 1
    const { name, fnIndex, fn } = extractTestArguments(args)
    const parentPath =
      fixedParentPath ?? state.registrationStore.getStore()?.suitePath ?? []
    const titlePath = [...parentPath, name]
    recordCallSite(state, titlePath, captureCallerLocation(state.skipFiles))
    const nextArgs = wrapLeafArguments(state, args, fnIndex, fn, titlePath)
    return Reflect.apply(original, this, nextArgs)
  }
}

/**
 * Copies modifier sub-functions (`.only`, `.skip`, `.todo`, `.expectFailure`) wrapped with the same suite or leaf wrapper onto a wrapped registration function.
 * Called by {@link buildWrappedNodeTest}.
 *
 * @param target - Wrapped registration function receiving modifier properties.
 * @param source - Original `node:test` function whose modifiers are copied.
 * @param wrapModifier - Factory wrapping each present modifier function.
 * @example attachModifiers(wrappedIt, realIt, (fn) => wrapLeafRegistration(state, fn))
 */
function attachModifiers(
  target: UnknownFn,
  source: object,
  wrapModifier: (fn: UnknownFn) => UnknownFn,
): void {
  for (const key of ['only', 'skip', 'todo', 'expectFailure'] as const) {
    const candidate = Reflect.get(source, key)
    if (typeof candidate === 'function')
      Reflect.set(target, key, wrapModifier(candidate as UnknownFn))
  }
}

/**
 * Builds the complete wrapped `node:test` export function/namespace mirroring all Node 24 CJS and ESM exports (`test`, `it`, `describe`, `suite`, hooks, modifiers, `mock`, `snapshot`, `assert`, `run`, `getTestContext`).
 * Called once during preload initialization.
 *
 * @param state - Bootstrap state holding the genuine `node:test` module.
 * @returns Callable wrapped `test` function carrying all `node:test` properties.
 * @example const wrapped = buildWrappedNodeTest(state)
 */
function buildWrappedNodeTest(
  state: BootstrapState,
): Record<string, unknown> & UnknownFn {
  const real = state.realNodeTest
  const wrappedTest = wrapLeafRegistration(state, real) as Record<
    string,
    unknown
  > &
    UnknownFn
  const wrappedIt = wrapLeafRegistration(
    state,
    (Reflect.get(real, 'it') as UnknownFn) ?? real,
  ) as Record<string, unknown> & UnknownFn
  const wrappedDescribe = wrapSuiteRegistration(
    state,
    Reflect.get(real, 'describe') as UnknownFn,
  )
  const wrappedSuite = wrapSuiteRegistration(
    state,
    Reflect.get(real, 'suite') as UnknownFn,
  )
  attachModifiers(wrappedTest, real, (fn) => wrapLeafRegistration(state, fn))
  attachModifiers(wrappedIt, Reflect.get(real, 'it') as object, (fn) =>
    wrapLeafRegistration(state, fn),
  )
  attachModifiers(
    wrappedDescribe,
    Reflect.get(real, 'describe') as object,
    (fn) => wrapSuiteRegistration(state, fn),
  )
  attachModifiers(wrappedSuite, Reflect.get(real, 'suite') as object, (fn) =>
    wrapSuiteRegistration(state, fn),
  )
  const props: Record<string, unknown> = {
    test: wrappedTest,
    it: wrappedIt,
    describe: wrappedDescribe,
    suite: wrappedSuite,
    before: wrapHookRegistration(
      state,
      Reflect.get(real, 'before') as UnknownFn,
      'hook',
    ),
    after: wrapHookRegistration(
      state,
      Reflect.get(real, 'after') as UnknownFn,
      'hook',
    ),
    beforeEach: wrapHookRegistration(
      state,
      Reflect.get(real, 'beforeEach') as UnknownFn,
      'beforeEach',
    ),
    afterEach: wrapHookRegistration(
      state,
      Reflect.get(real, 'afterEach') as UnknownFn,
      'afterEach',
    ),
    mock: Reflect.get(real, 'mock'),
    snapshot: Reflect.get(real, 'snapshot'),
    assert: Reflect.get(real, 'assert'),
    run: Reflect.get(real, 'run'),
    getTestContext: Reflect.get(real, 'getTestContext'),
  }
  for (const [key, value] of Object.entries(props)) {
    Reflect.set(wrappedTest, key, value)
    Reflect.set(wrappedIt, key, value)
  }
  return wrappedTest
}

/**
 * Safely invokes `node:test`'s `getTestContext()` if available, returning `undefined` on any error.
 * Called by {@link readBuiltinTestContextName}.
 *
 * @param realNodeTest - Genuine `node:test` module.
 * @returns The returned context object or `undefined`.
 * @example callGetTestContext(realNodeTest)
 */
function callGetTestContext(
  realNodeTest: Record<string, unknown>,
): { name?: unknown } | undefined {
  const getter = Reflect.get(realNodeTest, 'getTestContext')
  if (typeof getter !== 'function') return undefined
  try {
    return Reflect.apply(getter, realNodeTest, []) as
      { name?: unknown } | undefined
  } catch {
    return undefined
  }
}

/**
 * Reads the current active test context name from Node 24's built-in `getTestContext()`.
 * Called by {@link isUntrackedBuiltinContext}.
 *
 * @param realNodeTest - Genuine `node:test` module.
 * @returns The active test/suite name (or `'<root>'`), or `undefined`.
 * @example readBuiltinTestContextName(realNodeTest) // => '<root>'
 */
function readBuiltinTestContextName(
  realNodeTest: Record<string, unknown>,
): string | undefined {
  const context = callGetTestContext(realNodeTest)
  return typeof context?.name === 'string' ? context.name : undefined
}

/**
 * Tells whether Node's built-in `getTestContext()` reports an active non-root test/suite outside any tracked test, hook, or suite registration body (indicating an untracked `node:test` handle such as `process.getBuiltinModule('node:test')`).
 * Called by {@link readWindowState}.
 *
 * @param state - Bootstrap state.
 * @returns `true` when an untracked test/suite is active.
 * @example isUntrackedBuiltinContext(state) // => false during normal module init
 */
function isUntrackedBuiltinContext(state: BootstrapState): boolean {
  if (state.registrationStore.getStore()?.inSuiteBody === true) return false
  const builtinName = readBuiltinTestContextName(state.realNodeTest)
  return builtinName !== undefined && builtinName !== '<root>'
}

/**
 * Reads the current synchronous `AsyncLocalStorage` window state for CDP evaluation at a breakpoint pause.
 * Called by `OwnedNodeTestRun` through {@link nodeNativeTestWindowExpression}.
 *
 * @param state - Bootstrap state.
 * @returns Current {@link NodeNativeTestWindow}.
 * @example readWindowState(state)
 */
function readWindowState(state: BootstrapState): NodeNativeTestWindow {
  const active = state.windowStore.getStore()
  if (active !== undefined)
    return {
      phase: active.phase,
      titlePath: [...active.titlePath],
      registrationsCount: state.registrationsCount,
      testsEntered: state.testsEntered,
      untracked: false,
    }
  return {
    phase: 'outside',
    titlePath: null,
    registrationsCount: state.registrationsCount,
    testsEntered: state.testsEntered,
    untracked: isUntrackedBuiltinContext(state),
  }
}

/**
 * Generates the virtual ESM shim module source that re-exports all wrapped `node:test` bindings.
 * Called once by {@link installBootstrap} for Node 24's synchronous `registerHooks`.
 *
 * @param shimGlobalName - Non-enumerable per-run global name holding the wrapped namespace.
 * @returns Valid ESM module source string.
 * @example buildEsmShimSource('__codebookNodeNativeTestShim_abc')
 */
function buildEsmShimSource(shimGlobalName: string): string {
  return [
    `const m = globalThis[${JSON.stringify(shimGlobalName)}];`,
    'export const {',
    '  after, afterEach, assert, before, beforeEach, describe, expectFailure,',
    '  getTestContext, it, mock, only, run, skip, snapshot, suite, test, todo,',
    '} = m;',
    'export default m.test;',
  ].join('\n')
}

/**
 * Tells whether `registerHooks.resolve` should redirect a module specifier to our `node:test` shim, skipping self-recursion from the preload and shim URLs.
 * Called by {@link registerNodeTestHooks}.
 *
 * @param specifier - Requested module specifier.
 * @param parentURL - Importer/requirer URL.
 * @param ownUrls - Preload and shim URLs exempt from interception.
 * @returns `true` for user imports/requires of `'node:test'`.
 * @example shouldInterceptNodeTest('node:test', 'file:///repo/a.test.mts', ownUrls) // => true
 */
function shouldInterceptNodeTest(
  specifier: string,
  parentURL: string | undefined,
  ownUrls: ReadonlySet<string>,
): boolean {
  if (specifier !== 'node:test') return false
  return parentURL === undefined || !ownUrls.has(parentURL)
}

/**
 * Registers Node 24's synchronous `registerHooks` to intercept both ESM `import ... from 'node:test'` and CJS `require('node:test')`.
 * Called once by {@link installBootstrap}.
 *
 * @param selfUrl - `file://` URL of this preload.
 * @param shimEsmUrl - Virtual ESM shim URL.
 * @param shimCjsUrl - Virtual CJS shim URL.
 * @param shimGlobalName - Per-run non-enumerable global name holding the wrapped module.
 * @example registerNodeTestHooks(selfUrl, shimEsmUrl, shimCjsUrl, shimGlobalName)
 */
function registerNodeTestHooks(
  selfUrl: string,
  shimEsmUrl: string,
  shimCjsUrl: string,
  shimGlobalName: string,
): void {
  const ownUrls: ReadonlySet<string> = new Set([
    selfUrl,
    shimEsmUrl,
    shimCjsUrl,
  ])
  const esmShimSource = buildEsmShimSource(shimGlobalName)
  const cjsShimSource = `module.exports = globalThis[${JSON.stringify(shimGlobalName)}];\n`
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!shouldInterceptNodeTest(specifier, context.parentURL, ownUrls))
        return nextResolve(specifier, context)
      const isRequire = context.conditions.includes('require')
      return {
        shortCircuit: true,
        url: isRequire ? shimCjsUrl : shimEsmUrl,
        format: isRequire ? 'commonjs' : 'module',
      }
    },
    load(url, context, nextLoad) {
      if (url === shimEsmUrl)
        return { shortCircuit: true, format: 'module', source: esmShimSource }
      if (url === shimCjsUrl)
        return {
          shortCircuit: true,
          format: 'commonjs',
          source: cjsShimSource,
        }
      return nextLoad(url, context)
    },
  })
}

/**
 * Installs the synchronous `registerHooks` interceptor, global window reader, and call-site registry for this `node-native` run.
 * Triggered once when Node imports this preload with {@link NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE} set.
 *
 * @example installBootstrap()
 */
function installBootstrap(): void {
  const token = takeWindowToken()
  if (token === undefined) {
    erasePreloadTraces()
    return
  }
  const selfUrl = pathToFileURL(__filename).href
  const shimEsmUrl = `${selfUrl}?codebook-shim=esm`
  const shimCjsUrl = `${selfUrl}?codebook-shim=cjs`
  const skipFiles = collectBootstrapFiles(shimEsmUrl, shimCjsUrl)
  // Load genuine node:test BEFORE installing registerHooks so our wrapper always delegates to Node's built-in runner.
  const realNodeTest = require('node:test') as Record<string, unknown> &
    UnknownFn
  const state: BootstrapState = {
    realNodeTest,
    windowStore: new AsyncLocalStorage<WindowEntry>(),
    registrationStore: new AsyncLocalStorage<RegistrationEntry>(),
    callSites: new Map<string, NodeNativeCallSite[]>(),
    skipFiles,
    registrationsCount: 0,
    testsEntered: 0,
  }
  const wrappedNodeTest = buildWrappedNodeTest(state)
  const shimGlobalName = `__codebookNodeNativeTestShim_${token}`
  Object.defineProperty(globalThis, shimGlobalName, {
    value: wrappedNodeTest,
    enumerable: false,
    configurable: false,
    writable: false,
  })
  Object.defineProperty(globalThis, nodeNativeTestWindowGlobalName(token), {
    value: () => readWindowState(state),
    enumerable: false,
    configurable: false,
    writable: false,
  })
  const callSiteRegistry: NodeNativeCallSiteRegistry = {
    bootstrapFiles: skipFiles,
    consume: (titlePath) =>
      state.callSites.get(JSON.stringify(titlePath))?.shift(),
  }
  Object.defineProperty(globalThis, NODE_NATIVE_TEST_CALLSITE_SYMBOL, {
    value: callSiteRegistry,
    enumerable: false,
    configurable: true,
    writable: false,
  })
  registerNodeTestHooks(selfUrl, shimEsmUrl, shimCjsUrl, shimGlobalName)
  erasePreloadTraces()
}

installBootstrap()
