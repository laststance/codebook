// Preloaded via `--import` for `adapter: "node-native"` (`node --test --test-isolation=none`).
// Zero third-party or extension dependencies: Node loads this bundle directly into the learner's test process before user code runs.
// Uses Node 24's synchronous `registerHooks` to intercept both ESM `import ... from 'node:test'` and CJS `require('node:test')`, wraps test/hook registrations in `AsyncLocalStorage`, recovers exact caller file/line/column via V8 `CallSite`, and keys its synchronous global reader behind a per-run random env token removed from `process.env` on load.
import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { realpathSync } from 'node:fs'
import { Module, registerHooks } from 'node:module'
import { basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  NODE_NATIVE_TEST_BOOTSTRAP_FILE_NAME,
  NODE_NATIVE_TEST_CALLSITE_SYMBOL,
  NODE_NATIVE_TEST_REPORTER_FILE_NAME,
  NODE_NATIVE_TEST_WINDOW_TOKEN_VARIABLE,
  nodeNativeTestWindowGlobalName,
  type NodeNativeCallSite,
  type NodeNativeCallSiteRegistry,
  type NodeNativeTestWindow,
  type NodeNativeTestWindowPhase,
  type NodeNativeTimingDoubt,
} from './nodeTestNativeConstants'
import { REPOSITORY_RUN_TIMEOUT_MS } from './runtimeSupport/constants'
import { forgetOwnPreloadEntries } from './runtimeSupport/forgetOwnPreloadEntries'

/** Virtual ESM URL returned by `registerHooks.resolve` for intercepted `'node:test'` imports. */
const NODE_NATIVE_TEST_SHIM_ESM_URL = 'node:test?codebook-shim=esm'

/** Virtual CJS URL returned by `registerHooks.resolve` for intercepted `'node:test'` requires so `require.resolve('node:test')` never exposes `__filename`. */
const NODE_NATIVE_TEST_SHIM_CJS_URL = 'node:test?codebook-shim=cjs'

/** Regex literal syntax accepted by Node's `--test-name-pattern` (e.g. `/foo/i`). */
const REGEX_LITERAL_PATTERN = /^\/(.*)\/([a-z]*)$/s

/** The `node:diagnostics_channel` channel on which Node publishes every connection a `net.Server` accepted, in the server's own async context. */
const ACCEPTED_CONNECTION_CHANNEL = 'net.server.socket'

/** Node's own class of a test's abort signal, taken while the bootstrap loads: a DOM library's setup can put its own in the global's place. */
const NativeAbortSignal = globalThis.AbortSignal

type UnknownFn = (...args: unknown[]) => unknown

type WindowEntry = {
  phase: NodeNativeTestWindowPhase
  titlePath: string[]
  open: boolean
  /** The running test's `TestContext.signal`, which Node aborts when it gives the test up (a timeout), although its body never settled. */
  signal?: AbortSignal
}

type PendingSuiteEntry = {
  titlePath: string[]
  location: NodeNativeCallSite | undefined
  parent: PendingSuiteEntry | undefined
  orderPath: readonly number[]
  matchedByPattern: boolean
  promoted: boolean
  /** The shortest timeout that the suite and those around it give their tests ({@link withTimeoutOff}); `Infinity` without one. */
  ownTimeoutMs: number
}

type RegistrationEntry = {
  suitePath: string[]
  inSuiteBody: boolean
  pendingSuite: PendingSuiteEntry | undefined
  matchedByPattern: boolean
}

type QueuedCallSite = {
  orderPath: readonly number[]
  location: NodeNativeCallSite
}

type BootstrapState = {
  realNodeTest: Record<string, unknown> & UnknownFn
  windowStore: AsyncLocalStorage<WindowEntry>
  registrationStore: AsyncLocalStorage<RegistrationEntry>
  callSites: Map<string, QueuedCallSite[]>
  topLevelHookSites: NodeNativeCallSite[]
  failedTopLevelHookSites: NodeNativeCallSite[]
  namePatterns: readonly RegExp[]
  skipFiles: ReadonlySet<string>
  registrationSequence: number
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
  /** The cited test's own timeout, which the bootstrap switched off ({@link withTimeoutOff}). */
  ownTimeoutOffMs?: number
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
 * Matches one CLI flag in `argv` at `index` in either `--flag=value` or spaced `--flag value` form.
 * Called by {@link stripOwnReporterExecArgv} and {@link readTestNamePatterns}.
 *
 * @param argv - Argument array to inspect.
 * @param index - Current entry index.
 * @param flagName - Exact flag prefix including leading dashes (for example `--test-reporter`).
 * @returns Extracted value and consumed entry count (`1` or `2`), or `undefined` when not matched.
 * @example matchExecArgvFlag(['--test-reporter=spec'], 0, '--test-reporter') // => { value: 'spec', consumed: 1 }
 */
function matchExecArgvFlag(
  argv: readonly string[],
  index: number,
  flagName: string,
): { value: string; consumed: number } | undefined {
  const entry = argv[index]
  if (entry === undefined) return undefined
  if (entry.startsWith(`${flagName}=`))
    return { value: entry.slice(flagName.length + 1), consumed: 1 }
  if (entry === flagName && index + 1 < argv.length)
    return { value: argv[index + 1]!, consumed: 2 }
  return undefined
}

/**
 * Tells whether a `--test-reporter` flag value refers to Codebook's own bundled NDJSON reporter file.
 * Called by {@link stripOwnReporterExecArgv}.
 *
 * @param rawValue - Value following `--test-reporter=` or `--test-reporter`.
 * @param reporterFileName - Expected basename (`nodeNativeTestReporter.js`).
 * @returns `true` when `rawValue` points to the bundled reporter.
 * @example isOwnReporterValue('file:///ext/dist/nodeNativeTestReporter.js', 'nodeNativeTestReporter.js') // => true
 */
function isOwnReporterValue(
  rawValue: string,
  reporterFileName: string,
): boolean {
  let normalized = rawValue
  if (rawValue.startsWith('file://')) {
    try {
      normalized = fileURLToPath(rawValue)
    } catch {
      normalized = rawValue
    }
  }
  return basename(normalized) === reporterFileName
}

/**
 * Strips `--test-reporter=<...nodeNativeTestReporter.js>` and its immediately following `--test-reporter-destination=...` entry from `process.execArgv` so forked children never write into the parent's private NDJSON report and user code cannot read the private report or extension path.
 * Called by {@link erasePreloadTraces}.
 *
 * @param reporterFileName - Basename of Codebook's bundled reporter (`nodeNativeTestReporter.js`).
 * @example stripOwnReporterExecArgv('nodeNativeTestReporter.js')
 */
function stripOwnReporterExecArgv(reporterFileName: string): void {
  const argv = process.execArgv
  const kept: string[] = []
  let index = 0
  while (index < argv.length) {
    const reporter = matchExecArgvFlag(argv, index, '--test-reporter')
    if (reporter && isOwnReporterValue(reporter.value, reporterFileName)) {
      index += reporter.consumed
      const destination = matchExecArgvFlag(
        argv,
        index,
        '--test-reporter-destination',
      )
      if (destination) index += destination.consumed
      continue
    }
    kept.push(argv[index]!)
    index += 1
  }
  argv.splice(0, argv.length, ...kept)
}

/**
 * Compiles one `--test-name-pattern` CLI value into a stateless `RegExp`, matching Node 24's `/pattern/flags` and raw string rules.
 * Called by {@link readTestNamePatterns}.
 *
 * @param rawPattern - Raw `--test-name-pattern` argument value.
 * @returns Compiled `RegExp`, or `undefined` when invalid.
 * @example compileNamePattern('^A B$') // => /^A B$/
 */
function compileNamePattern(rawPattern: string): RegExp | undefined {
  const literalMatch = REGEX_LITERAL_PATTERN.exec(rawPattern)
  try {
    if (literalMatch) {
      const safeFlags = literalMatch[2]!.replace(/[gy]/g, '')
      return new RegExp(literalMatch[1]!, safeFlags)
    }
    return new RegExp(rawPattern)
  } catch {
    return undefined
  }
}

/**
 * Reads all `--test-name-pattern` arguments from `argv` so registration call-site tracking matches Node 24's exact filtering.
 * Called once during {@link installBootstrap} before user code runs.
 *
 * @param argv - `process.execArgv` entries.
 * @returns Array of compiled patterns (empty when no pattern filter was passed).
 * @example readTestNamePatterns(['--test-name-pattern=^A B$']) // => [/^A B$/]
 */
function readTestNamePatterns(argv: readonly string[]): RegExp[] {
  const patterns: RegExp[] = []
  let index = 0
  while (index < argv.length) {
    const matched = matchExecArgvFlag(argv, index, '--test-name-pattern')
    if (matched) {
      const compiled = compileNamePattern(matched.value)
      if (compiled) patterns.push(compiled)
      index += matched.consumed
      continue
    }
    index += 1
  }
  return patterns
}

/**
 * Checks whether a space-joined `titlePath` matches at least one active `--test-name-pattern` (or always returns `true` when no pattern was passed).
 * Called by {@link wrapSuiteRegistration} and {@link wrapLeafRegistration}.
 *
 * @param patterns - Compiled `--test-name-pattern` list.
 * @param titlePath - Full enclosing suite + item title path.
 * @returns `true` when Node's runner will include this item by name pattern.
 * @example matchesNamePatterns([/^S cited$/], ['S', 'cited']) // => true
 */
function matchesNamePatterns(
  patterns: readonly RegExp[],
  titlePath: readonly string[],
): boolean {
  if (patterns.length === 0) return true
  const joinedTitle = titlePath.join(' ')
  return patterns.some((pattern) => pattern.test(joinedTitle))
}

/**
 * Removes preload `--import` arguments, private `--test-reporter` / `--test-reporter-destination` arguments, and CJS module cache entries so user code and forked child processes do not see the bootstrap or private report paths.
 * Called once during preload initialization after `registerHooks` is active.
 *
 * @example erasePreloadTraces()
 */
function erasePreloadTraces(): void {
  forgetOwnPreloadEntries(NODE_NATIVE_TEST_BOOTSTRAP_FILE_NAME)
  stripOwnReporterExecArgv(NODE_NATIVE_TEST_REPORTER_FILE_NAME)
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
  const validLine =
    typeof line === 'number' && Number.isInteger(line) && line > 0
  const validColumn =
    typeof column === 'number' && Number.isInteger(column) && column > 0
  return validLine && validColumn ? { file, line, column } : undefined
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
function wrapWithArity(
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
 * Resolves the display title of a `node:test` suite or test from its first non-empty string argument or callback name.
 * Called by {@link extractTestArguments}.
 *
 * @param firstArg - First argument passed to `describe`/`it`/`test`.
 * @param fn - Optional callback function.
 * @returns Title string.
 * @example resolveTestTitle('', function myFn() {}) // => 'myFn'
 */
function resolveTestTitle(
  firstArg: unknown,
  fn: UnknownFn | undefined,
): string {
  if (typeof firstArg === 'string' && firstArg.length > 0) return firstArg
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
 * Switches the timeout off that a registration's options give a test or suite: Node gets the run's limit instead.
 *
 * Why it exists: Node's timer runs on while the learner reads at a stop, so a test that passes without the debugger failed. A suite's timeout is that of its tests, too.
 * Called by {@link wrapSuiteRegistration}, and by {@link wrapLeafRegistration} for the cited test. A hook keeps its timeout.
 *
 * @param args - The call's arguments.
 * @param suite - The suite around the call, if any.
 * @returns The arguments for Node, and the shortest timeout switched off for the call and the suites around it; `Infinity` when none gives one.
 * @example withTimeoutOff(['adds', { timeout: 300 }, body], undefined) // => { args: ['adds', { timeout: 600_000 }, body], ownMs: 300 }
 */
function withTimeoutOff(
  args: readonly unknown[],
  suite: PendingSuiteEntry | undefined,
): {
  args: unknown[]
  ownMs: number
} {
  const aroundMs = suite?.ownTimeoutMs ?? Infinity
  // Node takes the options from the first two arguments only; behind a title and a callback it ignores them.
  const index = args
    .slice(0, 2)
    .findIndex((argument) => typeof argument === 'object' && argument !== null)
  // Node copies the object's own options the same way.
  const options: { timeout?: unknown } = { ...Object(args[index]) }
  const { timeout } = options
  // Node checks any other value itself; a timeout of 0 ends the test at once.
  if (
    typeof timeout !== 'number' ||
    !(timeout >= 0 && timeout < REPOSITORY_RUN_TIMEOUT_MS)
  )
    return { args: [...args], ownMs: aroundMs }
  return {
    args: args.with(index, { ...options, timeout: REPOSITORY_RUN_TIMEOUT_MS }),
    ownMs: Math.min(timeout, aroundMs),
  }
}

/**
 * Reads a returned callback value's callable `.then` property exactly once so non-idempotent or throwing `.then` getters are never accessed twice.
 * Called by {@link runInWindow} and {@link runWrappedSuiteBody}.
 *
 * @param value - Value returned by a user callback.
 * @returns The callable `.then` function when `value` is a Promise/thenable, or `undefined` for synchronous values.
 * @example readThenMethod(Promise.resolve()) !== undefined // => true
 */
function readThenMethod(value: unknown): UnknownFn | undefined {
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
function adoptThenable(
  value: unknown,
  thenMethod: UnknownFn,
): Promise<unknown> {
  if (value instanceof Promise) return value
  return new Promise<unknown>((resolve, reject) => {
    Reflect.apply(thenMethod, value, [resolve, reject])
  })
}

/**
 * Wraps the `done` callback argument (`cbArgs[1]`) of an arity-2 `node:test` callback so completion runs `onFinish` once before delegating to Node's real `done`.
 * Called by {@link runInWindow} and {@link runWrappedSuiteBody}.
 *
 * @param cbArgs - Runtime arguments passed by `node:test` (`[t, done, ...]`).
 * @param onFinish - Hook notified with `done`'s first error argument before delegating.
 * @returns Cloned argument array with a wrapped `done` callback.
 * @example wrapDoneArgument([t, done], () => { entry.open = false })
 */
function wrapDoneArgument(
  cbArgs: readonly unknown[],
  onFinish: (error: unknown) => void,
): unknown[] {
  const originalDone = cbArgs[1] as UnknownFn
  const nextArgs = [...cbArgs]
  let finished = false
  nextArgs[1] = function codebookWrappedDone(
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
 * Lexicographically compares two hierarchical registration order paths so call-site queues always match Node's suite/test emission order even when async `describe` blocks settle out of order.
 * Called by {@link recordCallSite}.
 *
 * @param left - First registration order tuple.
 * @param right - Second registration order tuple.
 * @returns Negative when `left` precedes `right`, positive when it follows, or `0`.
 * @example compareOrderPaths([1, 4], [2, 3]) // => -1
 */
function compareOrderPaths(
  left: readonly number[],
  right: readonly number[],
): number {
  const sharedLength = Math.min(left.length, right.length)
  for (let index = 0; index < sharedLength; index += 1) {
    const difference = left[index]! - right[index]!
    if (difference !== 0) return difference
  }
  return left.length - right.length
}

/**
 * Inserts a recovered caller location into the title-keyed queue in registration order for `nodeNativeTestReporter.ts`.
 * Called by {@link promoteSuiteChain} and {@link wrapLeafRegistration}.
 *
 * @param state - Bootstrap state holding the call-site map.
 * @param titlePath - Full enclosing suite + item title path.
 * @param location - Caller site captured via V8 `CallSite`.
 * @param orderPath - Hierarchical registration sequence tuple.
 * @example recordCallSite(state, ['A', 'B'], { file: '/repo/a.test.mts', line: 10, column: 3 }, [1, 2])
 */
function recordCallSite(
  state: BootstrapState,
  titlePath: readonly string[],
  location: NodeNativeCallSite | undefined,
  orderPath: readonly number[],
): void {
  if (!location) return
  const key = JSON.stringify(titlePath)
  const queue = state.callSites.get(key)
  const queued: QueuedCallSite = { orderPath, location }
  if (!queue) {
    state.callSites.set(key, [queued])
    return
  }
  const insertAt = queue.findIndex(
    (existing) => compareOrderPaths(orderPath, existing.orderPath) < 0,
  )
  if (insertAt === -1) queue.push(queued)
  else queue.splice(insertAt, 0, queued)
}

/**
 * Promotes an enclosing chain of unpromoted suites into `state.callSites` outermost-first when the suite itself matches `--test-name-pattern`, a descendant matches, or the suite callback fails.
 * Called by {@link wrapSuiteRegistration}, {@link runWrappedSuiteBody}, {@link settleSuitePromise}, and {@link wrapLeafRegistration}.
 *
 * @param state - Bootstrap state.
 * @param suite - Innermost suite to promote along with unpromoted ancestors.
 * @example promoteSuiteChain(state, pendingSuite)
 */
function promoteSuiteChain(
  state: BootstrapState,
  suite: PendingSuiteEntry | undefined,
): void {
  const chain: PendingSuiteEntry[] = []
  let cursor = suite
  while (cursor !== undefined && !cursor.promoted) {
    chain.push(cursor)
    cursor = cursor.parent
  }
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const item = chain[index]!
    item.promoted = true
    recordCallSite(state, item.titlePath, item.location, item.orderPath)
  }
}

/**
 * Closes a hook's or test's window: work of it that runs on is outside it, and it no longer runs beside another.
 * Called by {@link runInWindow} and {@link settleWindowPromise} when the callback returned, threw, settled or called `done`.
 *
 * @param state - Bootstrap state.
 * @param entry - The window to close; closing it again changes nothing.
 * @example closeWindow(state, entry) // entry.open === false
 */
function closeWindow(state: BootstrapState, entry: WindowEntry): void {
  entry.open = false
  state.openEntries.delete(entry)
}

/**
 * Closes a `WindowEntry` once its returned thenable settles, invoking optional `onFailure` on rejection without swallowing the error or re-reading `.then`.
 * Called by {@link runInWindow}.
 *
 * @param state - Bootstrap state.
 * @param value - Promise-like value returned by the test or hook callback.
 * @param thenMethod - Callable `.then` method already read by {@link readThenMethod}.
 * @param entry - Active {@link WindowEntry} to close on settlement.
 * @param onFailure - Optional callback notified on rejection.
 * @returns Promise preserving the original resolution or rejection.
 * @example settleWindowPromise(state, result, thenFn, entry)
 */
function settleWindowPromise(
  state: BootstrapState,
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
 * Called by {@link wrapHookArguments} and {@link runWrappedLeafBody}.
 *
 * @param state - Bootstrap state.
 * @param entry - Newly created open {@link WindowEntry}.
 * @param fn - Original user callback.
 * @param cbArgs - Runtime arguments passed by `node:test`.
 * @param invokeInStore - Invoker called inside `windowStore.run(entry, ...)`.
 * @param onFailure - Optional callback invoked if the callback throws, rejects, or calls `done(error)`.
 * @returns Original return value (or wrapped settlement promise for thenables).
 * @example runInWindow(state, entry, fn, cbArgs, (args) => Reflect.apply(fn, thisArg, args))
 */
function runInWindow(
  state: BootstrapState,
  entry: WindowEntry,
  fn: UnknownFn,
  cbArgs: readonly unknown[],
  invokeInStore: (effectiveArgs: readonly unknown[]) => unknown,
  onFailure?: () => void,
): unknown {
  const hasDoneCallback = fn.length === 2 && typeof cbArgs[1] === 'function'
  const effectiveArgs = hasDoneCallback
    ? wrapDoneArgument(cbArgs, (error) => {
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
 * Wraps the callback argument of a hook registration (`args[0]`) in `windowStore` when it is a function.
 * Called by {@link wrapHookRegistration}.
 *
 * @param state - Bootstrap state.
 * @param args - Original hook call arguments.
 * @param phase - Hook phase (`'hook'`, `'beforeEach'`, `'afterEach'`).
 * @param suitePath - Enclosing suite title path.
 * @param onFailure - Optional hook failure recorder for top-level `before`/`after` hooks.
 * @returns Argument array ready to delegate to `node:test`.
 * @example wrapHookArguments(state, args, 'beforeEach', ['A'])
 */
function wrapHookArguments(
  state: BootstrapState,
  args: readonly unknown[],
  phase: 'hook' | 'beforeEach' | 'afterEach',
  suitePath: string[],
  onFailure?: () => void,
): unknown[] {
  const nextArgs = [...args]
  const fn = nextArgs[0]
  if (typeof fn === 'function')
    nextArgs[0] = wrapWithArity(fn as UnknownFn, (thisArg, cbArgs) =>
      runInWindow(
        state,
        { phase, titlePath: suitePath, open: true },
        fn as UnknownFn,
        cbArgs,
        (effectiveArgs) =>
          Reflect.apply(fn as UnknownFn, thisArg, effectiveArgs),
        onFailure,
      ),
    )
  return nextArgs
}

/**
 * Counts one suite, test or hook registration, and notes one made in work without an async context: a file that registers there loaded outside {@link markModuleLoad}, so its timers cannot be told from a connection's events.
 * Called by {@link wrapHookRegistration}, {@link wrapSuiteRegistration} and {@link wrapLeafRegistration} for each registration.
 *
 * @param state - Bootstrap state.
 * @example noteRegistration(state) // state.registrationsCount grew by one
 */
function noteRegistration(state: BootstrapState): void {
  state.registrationsCount += 1
  // Once a test began, an event's callback may register a hook of the test (`t.after`), which says nothing about the load.
  if (state.testsEntered === 0 && state.windowStore.getStore() === undefined)
    state.isModuleLoadUnmarked = true
}

/**
 * Records a top-level `before`/`after` hook caller site and builds a failure callback that pushes that exact site onto `failedTopLevelHookSites` when the hook fails.
 * Called by {@link wrapHookRegistration}.
 *
 * @param state - Bootstrap state.
 * @param phase - Hook phase.
 * @param isTopLevel - `true` when registered at module top level (no `fixedPath` and empty `suitePath`).
 * @returns Failure recorder callback, or `undefined` for non-top-level or per-test hooks.
 * @example registerTopLevelHookSite(state, 'hook', true)
 */
function registerTopLevelHookSite(
  state: BootstrapState,
  phase: 'hook' | 'beforeEach' | 'afterEach',
  isTopLevel: boolean,
): (() => void) | undefined {
  if (phase !== 'hook' || !isTopLevel) return undefined
  const location = captureCallerLocation(state.skipFiles)
  if (!location) return undefined
  state.topLevelHookSites.push(location)
  return (): void => {
    state.failedTopLevelHookSites.push(location)
  }
}

/**
 * Wraps a `before`, `after`, `beforeEach`, or `afterEach` hook registration so the callback runs inside `windowStore` with its hook phase and enclosing suite path, and records top-level `before`/`after` caller sites for `hookFailed` recovery.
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
    noteRegistration(state)
    const suitePath = [
      ...(fixedPath ?? state.registrationStore.getStore()?.suitePath ?? []),
    ]
    const onFailure = registerTopLevelHookSite(
      state,
      phase,
      fixedPath === undefined && suitePath.length === 0,
    )
    const nextArgs = wrapHookArguments(state, args, phase, suitePath, onFailure)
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
 * Clears `entry.inSuiteBody` once an async suite callback settles and promotes `pendingSuite` if it rejects so Node's failure event still recovers caller attribution, without re-reading `.then`.
 * Called by {@link runWrappedSuiteBody}.
 *
 * @param value - Promise-like value returned by the suite callback.
 * @param thenMethod - Callable `.then` method already read by {@link readThenMethod}.
 * @param entry - Suite registration entry whose `inSuiteBody` flag closes on settlement.
 * @param state - Bootstrap state.
 * @param pendingSuite - Suite entry to promote on rejection.
 * @returns Promise preserving the original resolution or rejection.
 * @example settleSuitePromise(result, thenFn, entry, state, pendingSuite)
 */
function settleSuitePromise(
  value: unknown,
  thenMethod: UnknownFn,
  entry: RegistrationEntry,
  state: BootstrapState,
  pendingSuite: PendingSuiteEntry,
): Promise<unknown> {
  return adoptThenable(value, thenMethod).then(
    (resolved) => {
      entry.inSuiteBody = false
      return resolved
    },
    (rejection: unknown) => {
      entry.inSuiteBody = false
      promoteSuiteChain(state, pendingSuite)
      throw rejection
    },
  )
}

/**
 * Executes a `describe`/`suite` callback inside `registrationStore` and flips `entry.inSuiteBody` to `false` when the callback finishes (sync, `done`, or thenable) so child tests created via `process.getBuiltinModule('node:test')` never inherit `inSuiteBody: true`.
 * Called by {@link wrapSuiteArguments}.
 *
 * @param state - Bootstrap state.
 * @param fn - User suite callback.
 * @param thisArg - Receiver `this`.
 * @param cbArgs - Runtime arguments passed by `node:test`.
 * @param pendingSuite - Pending suite registration descriptor.
 * @returns Result returned by `fn`.
 * @example runWrappedSuiteBody(state, fn, thisArg, cbArgs, pendingSuite)
 */
function runWrappedSuiteBody(
  state: BootstrapState,
  fn: UnknownFn,
  thisArg: unknown,
  cbArgs: readonly unknown[],
  pendingSuite: PendingSuiteEntry,
): unknown {
  const entry: RegistrationEntry = {
    suitePath: pendingSuite.titlePath,
    inSuiteBody: true,
    pendingSuite,
    matchedByPattern: pendingSuite.matchedByPattern,
  }
  const hasDoneCallback = fn.length === 2 && typeof cbArgs[1] === 'function'
  const effectiveArgs = hasDoneCallback
    ? wrapDoneArgument(cbArgs, (error) => {
        entry.inSuiteBody = false
        if (error !== undefined && error !== null)
          promoteSuiteChain(state, pendingSuite)
      })
    : cbArgs
  let staysOpen = hasDoneCallback
  try {
    const result = state.registrationStore.run(entry, () =>
      Reflect.apply(fn, thisArg, effectiveArgs),
    )
    const thenMethod = hasDoneCallback ? undefined : readThenMethod(result)
    if (thenMethod !== undefined) {
      staysOpen = true
      return settleSuitePromise(result, thenMethod, entry, state, pendingSuite)
    }
    return result
  } catch (error) {
    entry.inSuiteBody = false
    promoteSuiteChain(state, pendingSuite)
    throw error
  } finally {
    if (!staysOpen) entry.inSuiteBody = false
  }
}

/**
 * Replaces the suite callback in `args` with an arity- and name-preserving wrapper running inside `registrationStore`.
 * Called by {@link wrapSuiteRegistration}.
 *
 * @param state - Bootstrap state.
 * @param args - Original suite registration arguments.
 * @param fnIndex - Index of the suite callback, or `-1`.
 * @param fn - Suite callback if present.
 * @param pendingSuite - Pending suite registration descriptor.
 * @returns Argument array ready to delegate to `node:test`.
 * @example wrapSuiteArguments(state, args, 1, fn, pendingSuite)
 */
function wrapSuiteArguments(
  state: BootstrapState,
  args: readonly unknown[],
  fnIndex: number,
  fn: UnknownFn | undefined,
  pendingSuite: PendingSuiteEntry,
): unknown[] {
  const nextArgs = [...args]
  if (fn !== undefined && fnIndex >= 0)
    nextArgs[fnIndex] = wrapWithArity(fn, (thisArg, cbArgs) =>
      runWrappedSuiteBody(state, fn, thisArg, cbArgs, pendingSuite),
    )
  return nextArgs
}

/**
 * Wraps a `describe` or `suite` registration (including `.only`/`.skip`/`.todo`/`.expectFailure`) to track enclosing suite paths and caller sites lazily (promoting call-sites only when the suite itself matches, a descendant matches, or the suite callback throws) while keeping suite-body execution in phase `'outside'`.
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
    noteRegistration(state)
    const { name, fnIndex, fn } = extractTestArguments(args)
    const parentEntry = state.registrationStore.getStore()
    const parentSuite = parentEntry?.pendingSuite
    const suitePath = [...(parentEntry?.suitePath ?? []), name]
    state.registrationSequence += 1
    const orderPath = [
      ...(parentSuite?.orderPath ?? []),
      state.registrationSequence,
    ]
    const selfMatches =
      parentEntry?.matchedByPattern === true ||
      matchesNamePatterns(state.namePatterns, suitePath)
    const untimed = withTimeoutOff(args, parentSuite)
    const pendingSuite: PendingSuiteEntry = {
      titlePath: suitePath,
      location: captureCallerLocation(state.skipFiles),
      parent: parentSuite,
      orderPath,
      matchedByPattern: selfMatches,
      promoted: false,
      ownTimeoutMs: untimed.ownMs,
    }
    if (selfMatches) promoteSuiteChain(state, pendingSuite)
    const nextArgs = wrapSuiteArguments(
      state,
      untimed.args,
      fnIndex,
      fn,
      pendingSuite,
    )
    return Reflect.apply(original, this, nextArgs)
  }
}

/**
 * Reads the abort signal of a starting test from its `TestContext`, by which a test that Node gave up is told from a running one.
 * Called by {@link runWrappedLeafBody} right before the test body runs.
 *
 * @param context - First argument `node:test` passes to a test callback.
 * @returns The signal, or `undefined` when the context has none.
 * @example readTestSignal(t)?.aborted // => false
 */
function readTestSignal(context: unknown): AbortSignal | undefined {
  if (typeof context !== 'object' || context === null) return undefined
  const signal: unknown = Reflect.get(context, 'signal')
  return signal instanceof NativeAbortSignal ? signal : undefined
}

/**
 * Executes a leaf test callback inside `windowStore` (`phase: 'test'`, `open: true`) and wraps its `TestContext` argument when present.
 * Called by {@link wrapLeafArguments}.
 *
 * @param state - Bootstrap state.
 * @param fn - Original user test callback.
 * @param thisArg - Receiver `this`.
 * @param cbArgs - Arguments passed by `node:test` (`[]`, `[t]`, or `[t, done]`).
 * @param titlePath - Full title path of the test.
 * @param matchedByPattern - Whether this test matched `--test-name-pattern` (so nested `t.test` inherits it).
 * @returns Result of invoking `fn`.
 * @example runWrappedLeafBody(state, fn, thisArg, cbArgs, ['A', 'B'], true)
 */
function runWrappedLeafBody(
  state: BootstrapState,
  fn: UnknownFn,
  thisArg: unknown,
  cbArgs: unknown[],
  titlePath: string[],
  matchedByPattern: boolean,
): unknown {
  state.testsEntered += 1
  if (cbArgs.length > 0) wrapTestContext(state, cbArgs[0], titlePath)
  const registrationEntry: RegistrationEntry = {
    suitePath: titlePath,
    inSuiteBody: false,
    pendingSuite: undefined,
    matchedByPattern,
  }
  const signal = readTestSignal(cbArgs[0])
  return runInWindow(
    state,
    { phase: 'test', titlePath, open: true, ...(signal ? { signal } : {}) },
    fn,
    cbArgs,
    (effectiveArgs) =>
      state.registrationStore.run(registrationEntry, () =>
        Reflect.apply(fn, thisArg, effectiveArgs),
      ),
  )
}

/**
 * Replaces the leaf test callback in `args` with an arity- and name-preserving wrapper invoking {@link runWrappedLeafBody}.
 * Called by {@link wrapLeafRegistration}.
 *
 * @param state - Bootstrap state.
 * @param args - Original test registration arguments.
 * @param fnIndex - Index of the test callback, or `-1`.
 * @param fn - User test callback if present.
 * @param titlePath - Full title path of the test.
 * @param matchedByPattern - Whether this leaf matched `--test-name-pattern`.
 * @returns Argument array ready to delegate to `node:test`.
 * @example wrapLeafArguments(state, args, 1, fn, ['A', 'B'], true)
 */
function wrapLeafArguments(
  state: BootstrapState,
  args: readonly unknown[],
  fnIndex: number,
  fn: UnknownFn | undefined,
  titlePath: string[],
  matchedByPattern: boolean,
): unknown[] {
  const nextArgs = [...args]
  if (fn !== undefined && fnIndex >= 0)
    nextArgs[fnIndex] = wrapWithArity(fn, (thisArg, cbArgs) =>
      runWrappedLeafBody(
        state,
        fn,
        thisArg,
        cbArgs,
        titlePath,
        matchedByPattern,
      ),
    )
  return nextArgs
}

/**
 * Computes the hierarchical registration order path for a leaf test inside an optional parent suite.
 * Called by {@link wrapLeafRegistration}.
 *
 * @param state - Bootstrap state.
 * @param parentEntry - Enclosing suite or test registration entry.
 * @returns Order tuple preserving registration order across suites.
 * @example nextLeafOrderPath(state, parentEntry) // => [1, 2]
 */
function nextLeafOrderPath(
  state: BootstrapState,
  parentEntry: RegistrationEntry | undefined,
): number[] {
  state.registrationSequence += 1
  const prefix = parentEntry?.pendingSuite?.orderPath ?? []
  return [...prefix, state.registrationSequence]
}

/**
 * Checks whether a leaf test matches `--test-name-pattern` (directly or via a matched ancestor) and records its caller site plus any unpromoted enclosing suites when matched.
 * Called by {@link wrapLeafRegistration}.
 *
 * @param state - Bootstrap state.
 * @param parentEntry - Enclosing suite or test registration entry.
 * @param titlePath - Full title path of the leaf test.
 * @returns `true` when this leaf matches `--test-name-pattern`.
 * @example recordMatchedLeafCallSite(state, parentEntry, ['S', 'cited']) // => true
 */
function recordMatchedLeafCallSite(
  state: BootstrapState,
  parentEntry: RegistrationEntry | undefined,
  titlePath: readonly string[],
): boolean {
  const orderPath = nextLeafOrderPath(state, parentEntry)
  const matches =
    parentEntry?.matchedByPattern === true ||
    matchesNamePatterns(state.namePatterns, titlePath)
  if (!matches) return false
  promoteSuiteChain(state, parentEntry?.pendingSuite)
  recordCallSite(
    state,
    titlePath,
    captureCallerLocation(state.skipFiles),
    orderPath,
  )
  return true
}

/**
 * Wraps an `it` or `test` registration (including `.only`/`.skip`/`.todo`/`.expectFailure` and `t.test`) to record caller sites only when matched by `--test-name-pattern`, promote enclosing suites, count entered tests, and run the body inside `windowStore` with `phase: 'test'` and exact `titlePath`.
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
    noteRegistration(state)
    const { name, fnIndex, fn } = extractTestArguments(args)
    const parentEntry = state.registrationStore.getStore()
    const parentPath = fixedParentPath ?? parentEntry?.suitePath ?? []
    const titlePath = [...parentPath, name]
    const matches = recordMatchedLeafCallSite(state, parentEntry, titlePath)
    // A subtest of the cited test keeps its timeout: the stops lie in the test that the learner asked about.
    const isCited = matches && fixedParentPath === undefined
    const untimed = isCited
      ? withTimeoutOff(args, parentEntry?.pendingSuite)
      : { args, ownMs: Infinity }
    if (Number.isFinite(untimed.ownMs)) state.ownTimeoutOffMs = untimed.ownMs
    const nextArgs = wrapLeafArguments(
      state,
      untimed.args,
      fnIndex,
      fn,
      titlePath,
      matches,
    )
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
 * Tells whether Node is executing an untracked `node:test` test/suite outside any tracked test, hook, or suite registration body (for example via `process.getBuiltinModule('node:test')`).
 * Uses `node:test`'s `getTestContext()` on Node 24.19+, and fails closed on Node 24.0–24.18 (where `getTestContext()` is absent) whenever execution pauses outside every tracked test, hook, and suite registration body.
 * Called by {@link readWindowState}.
 *
 * @param state - Bootstrap state.
 * @returns `true` when an untracked test/suite is active or Node lacks `getTestContext()` to rule one out.
 * @example isUntrackedBuiltinContext(state) // => false during normal module init on Node 24.19+
 */
function isUntrackedBuiltinContext(state: BootstrapState): boolean {
  if (state.registrationStore.getStore()?.inSuiteBody === true) return false
  // On Node 24.0–24.18 (`getTestContext` absent), any pause outside tracked windows/suites cannot rule out an untracked `node:test` handle, so fail closed as untracked.
  if (typeof Reflect.get(state.realNodeTest, 'getTestContext') !== 'function')
    return true
  const builtinName = readBuiltinTestContextName(state.realNodeTest)
  return builtinName !== undefined && builtinName !== '<root>'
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
 * @param state - Bootstrap state.
 * @returns The windows of the running test bodies.
 * @example runningTestEntries(state).length // => 1 while the cited test runs
 */
function runningTestEntries(state: BootstrapState): WindowEntry[] {
  return [...state.openEntries].filter(
    (entry) => entry.phase === 'test' && isRunning(entry),
  )
}

/**
 * Tells why work without an async context cannot be counted for the one running test body, failing closed on every sign of other work.
 * Called by {@link readRunningTest}.
 *
 * @param state - Bootstrap state.
 * @returns The doubt, or `undefined` when only the running test's work can be meant.
 * @example readTimingDoubt(state) // => 'other-server' once a before() hook's server accepted a connection
 */
function readTimingDoubt(
  state: BootstrapState,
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
 * @param state - Bootstrap state.
 * @returns The running test's title path with the doubt that keeps the pause from counting, if any; `undefined` when the work has a context (a test's, a hook's, the loading file's) or no test body runs.
 * @example readRunningTest(state) // => { titlePath: ['serve', 'aborts'] } in the close event of a connection to the test's server
 */
function readRunningTest(
  state: BootstrapState,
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
 * @param state - Bootstrap state.
 * @example noteAcceptedConnection(state) // state.hasOtherServerConnection === true for a before() hook's server
 */
function noteAcceptedConnection(state: BootstrapState): void {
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
 * Called by the `resolve` hook of {@link registerNodeTestHooks}, which Node runs in the async flow that then loads the file; entered while this preload runs, the context would end with the preload.
 *
 * @param state - Bootstrap state.
 * @example markModuleLoad(state) // before the first test: state.windowStore.getStore() === state.moduleLoadEntry
 */
function markModuleLoad(state: BootstrapState): void {
  // Once a test began, a module loaded in an event's callback must not give that callback a context.
  if (state.testsEntered > 0 || state.windowStore.getStore() !== undefined)
    return
  state.windowStore.enterWith(state.moduleLoadEntry)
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
  const store = state.windowStore.getStore()
  // The loading file's context is no hook's or test's window.
  const active = store === state.moduleLoadEntry ? undefined : store
  const ownTimeoutOff =
    state.ownTimeoutOffMs === undefined
      ? {}
      : { ownTimeoutOffMs: state.ownTimeoutOffMs }
  if (active !== undefined && isRunning(active))
    return {
      phase: active.phase,
      titlePath: [...active.titlePath],
      registrationsCount: state.registrationsCount,
      testsEntered: state.testsEntered,
      untracked: false,
      ...ownTimeoutOff,
    }
  const runningTest = readRunningTest(state)
  // An untracked test's body runs in the loading file's context, so work without one that counts by its timing is never such a body.
  const isTracked =
    active !== undefined ||
    (runningTest !== undefined && runningTest.doubt === undefined)
  return {
    phase: 'outside',
    titlePath: null,
    registrationsCount: state.registrationsCount,
    testsEntered: state.testsEntered,
    // A closed tracked window (for example a dangling setTimeout from a finished test) is still tracked, just outside.
    untracked: isTracked ? false : isUntrackedBuiltinContext(state),
    ...(runningTest === undefined ? {} : { runningTest }),
    ...ownTimeoutOff,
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
  if (
    specifier !== 'node:test' &&
    specifier !== NODE_NATIVE_TEST_SHIM_CJS_URL &&
    specifier !== NODE_NATIVE_TEST_SHIM_ESM_URL
  )
    return false
  return parentURL === undefined || !ownUrls.has(parentURL)
}

/**
 * Registers Node 24's synchronous `registerHooks` to intercept both ESM `import ... from 'node:test'` and CJS `require('node:test')`.
 * Called once by {@link installBootstrap}.
 *
 * @param state - Bootstrap state, whose module-load context the hook enters ({@link markModuleLoad}).
 * @param selfUrl - `file://` URL of this preload.
 * @param shimEsmUrl - Virtual ESM shim URL.
 * @param shimCjsUrl - Virtual CJS shim URL.
 * @param shimGlobalName - Per-run non-enumerable global name holding the wrapped module.
 * @example registerNodeTestHooks(state, selfUrl, shimEsmUrl, shimCjsUrl, shimGlobalName)
 */
function registerNodeTestHooks(
  state: BootstrapState,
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
      markModuleLoad(state)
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
  const shimEsmUrl = NODE_NATIVE_TEST_SHIM_ESM_URL
  const shimCjsUrl = NODE_NATIVE_TEST_SHIM_CJS_URL
  const skipFiles = collectBootstrapFiles(shimEsmUrl, shimCjsUrl)
  const namePatterns = readTestNamePatterns(process.execArgv)
  // Load genuine node:test BEFORE installing registerHooks so our wrapper always delegates to Node's built-in runner.
  const realNodeTest = require('node:test') as Record<string, unknown> &
    UnknownFn
  const state: BootstrapState = {
    realNodeTest,
    windowStore: new AsyncLocalStorage<WindowEntry>(),
    registrationStore: new AsyncLocalStorage<RegistrationEntry>(),
    callSites: new Map<string, QueuedCallSite[]>(),
    topLevelHookSites: [],
    failedTopLevelHookSites: [],
    namePatterns,
    skipFiles,
    registrationSequence: 0,
    registrationsCount: 0,
    testsEntered: 0,
    moduleLoadEntry: { phase: 'outside', titlePath: [], open: false },
    openEntries: new Set<WindowEntry>(),
    hasOtherServerConnection: false,
    isModuleLoadUnmarked: false,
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
  const callSiteRegistry: NodeNativeCallSiteRegistry = Object.freeze({
    isBootstrapFile: (file: string) => skipFiles.has(file),
    consume: (titlePath: readonly string[]) =>
      state.callSites.get(JSON.stringify(titlePath))?.shift()?.location,
    consumeHookFailure: () =>
      state.failedTopLevelHookSites.shift() ?? state.topLevelHookSites.shift(),
  })
  Object.defineProperty(globalThis, NODE_NATIVE_TEST_CALLSITE_SYMBOL, {
    value: callSiteRegistry,
    enumerable: false,
    configurable: false,
    writable: false,
  })
  subscribe(ACCEPTED_CONNECTION_CHANNEL, () => noteAcceptedConnection(state))
  registerNodeTestHooks(state, selfUrl, shimEsmUrl, shimCjsUrl, shimGlobalName)
  erasePreloadTraces()
}

installBootstrap()
