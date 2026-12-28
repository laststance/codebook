// Preloaded with `--require` into the Mocha process of an `adapter: "mocha"` run, and named as its `--reporter`: it follows which test or hook runs, hands the printing to Mocha's own `spec` reporter, and writes what ran.
// Mocha documents what it uses: a reporter named by its path, the runner's events, and the `reporters` of the `mocha` package.
// It imports only Node's built-in modules and Codebook's own zero-dependency parts, because Node loads it into the project's process.
import { registerHooks } from 'node:module'

import type { NodeNativeTestWindowPhase } from './nodeTestNativeConstants'
import {
  MOCHA_TEST_BOOTSTRAP_FILE_NAME,
  type PackageTestRunnerSetup,
} from './packageTestRunnerConstants'
import { forgetOwnPreloadEntries } from './runtimeSupport/forgetOwnPreloadEntries'
import {
  PackageTestRecord,
  takePackageTestRunnerSetup,
  trackCallback,
} from './runtimeSupport/packageTestRecord'
import {
  createTestWindowState,
  installTestWindowReader,
  markModuleLoad,
  noteRegistration,
  takeWindowToken,
  type TestWindowState,
  type UnknownFn,
} from './runtimeSupport/testWindow'

/** One test or hook of Mocha, as far as this file reads or changes it. */
type MochaRunnable = {
  type: 'test' | 'hook'
  title: string
  fn?: UnknownFn
  file?: string
  parent?: { file?: string; titlePath: () => string[] }
  titlePath: () => string[]
  timeout: (milliseconds?: number | string) => unknown
  /** The first attempt's own object, on a test Mocha runs again. */
  retriedTest?: () => MochaRunnable | undefined
}
/** Mocha's runner: it emits the events this file follows. */
type MochaRunner = {
  on: (event: string, listener: (runnable: MochaRunnable) => void) => unknown
  total: number
}
/** A reporter class of the `mocha` package. */
type MochaReporter = new (runner: MochaRunner, options: unknown) => object
/** What `require('mocha')` gives: the class itself up to version 11, a module with a default export from 12 on. */
type MochaPackage = {
  reporters: { Spec: MochaReporter }
  default?: { reporters: { Spec: MochaReporter } }
}

/**
 * Tells a hook's phase from the title Mocha gives it (`"before each" hook: opens the store`).
 * Called by {@link followRunner} right before a hook runs.
 *
 * @param title - The hook's title.
 * @returns `beforeEach` or `afterEach` for a hook around each test, else `hook`.
 * @example hookPhaseOf('"before each" hook') // => 'beforeEach'
 */
function hookPhaseOf(title: string): NodeNativeTestWindowPhase {
  if (title.startsWith('"before each" hook')) return 'beforeEach'
  return title.startsWith('"after each" hook') ? 'afterEach' : 'hook'
}

/**
 * Switches off the timeout that a test, or a suite around it, gives the test, also one set in its body with `this.timeout()`.
 * Why it exists: Mocha's clock runs on while the learner reads at a stop, so a test that passes without the debugger failed.
 * Called by {@link followRunner} before the test runs; a hook keeps its timeout.
 *
 * @param state - Keeps the timeout switched off, which the run tells the learner.
 * @param test - The test.
 * @example switchTimeoutOff(window, test) // test.timeout() is 0, and this.timeout(200) in its body leaves it so
 */
function switchTimeoutOff(state: TestWindowState, test: MochaRunnable): void {
  const { timeout } = test
  const keepAndClear = (): void => {
    const milliseconds = Reflect.apply(timeout, test, [])
    if (typeof milliseconds !== 'number' || milliseconds <= 0) return
    state.ownTimeoutOffMs = milliseconds
    Reflect.apply(timeout, test, [0])
  }
  keepAndClear()
  test.timeout = (...given) => {
    if (given.length === 0) return 0
    Reflect.apply(timeout, test, given)
    keepAndClear()
    return test
  }
}

/**
 * Follows Mocha's runner: each test's and hook's function runs in its own window, and every test's end is noted.
 * Called once by the reporter below, before the first hook runs.
 *
 * @param state - The process's test window.
 * @param record - What ran.
 * @param runner - Mocha's runner.
 * @example followRunner(window, record, runner)
 */
function followRunner(
  state: TestWindowState,
  record: PackageTestRecord,
  runner: MochaRunner,
): void {
  const tracked = new WeakSet<UnknownFn>()
  /** Wraps a function once: Mocha calls one hook around every test, and hands a retried test's function on. */
  const trackOnce = (
    runnable: MochaRunnable,
    phase: NodeNativeTestWindowPhase,
    titlePath: string[],
  ): void => {
    if (!runnable.fn || tracked.has(runnable.fn)) return
    runnable.fn = trackCallback(state, runnable.fn, phase, titlePath)
    tracked.add(runnable.fn)
  }
  const fileOf = (runnable: MochaRunnable): string =>
    runnable.file ?? runnable.parent?.file ?? ''
  const noteEnd = (
    runnable: MochaRunnable,
    outcome: 'passed' | 'failed' | 'skipped',
  ): void =>
    record.noteTest(
      runnable.retriedTest?.() ?? runnable,
      runnable.titlePath(),
      fileOf(runnable),
      outcome,
    )
  noteRegistration(state)
  runner.on('hook', (hook) => {
    trackOnce(hook, hookPhaseOf(hook.title), hook.parent?.titlePath() ?? [])
  })
  runner.on('test', (test) => {
    trackOnce(test, 'test', test.titlePath())
    switchTimeoutOff(state, test)
  })
  runner.on('pass', (test) => noteEnd(test, 'passed'))
  // Mocha drops the function of an it.skip(), so nothing tells it from an it() that never had one.
  runner.on('pending', (test) => noteEnd(test, 'skipped'))
  runner.on('retry', (test) => noteEnd(test, 'failed'))
  runner.on('fail', (runnable) => {
    if (runnable.type === 'hook')
      record.noteFailedHook(
        runnable.parent?.titlePath() ?? [],
        fileOf(runnable),
      )
    else noteEnd(runnable, 'failed')
  })
  runner.on('end', () => record.write())
}

/**
 * Makes the reporter class Mocha starts: the project's own `spec` reporter, with Codebook following the same runner.
 * Called once by {@link installBootstrap}.
 *
 * @param state - The process's test window.
 * @param setup - What the run told this preload.
 * @returns The class.
 * @example new (createReporter(window, setup))(runner, options) // prints as `mocha --reporter spec` does
 */
function createReporter(
  state: TestWindowState,
  setup: PackageTestRunnerSetup,
): (runner: MochaRunner, options: unknown) => object {
  return function CodebookMochaReporter(runner, options): object {
    const loaded = require(setup.runnerModule) as MochaPackage
    const { Spec } = (loaded.default ?? loaded).reporters
    followRunner(state, new PackageTestRecord(setup.report), runner)
    // A constructor that returns an object gives that object: Mocha holds its own reporter.
    return new Spec(runner, options)
  }
}

/** Installs the window and the reporter in a Mocha process that Codebook started; does nothing in any other. Runs once, as Node loads this preload. @example installBootstrap() */
function installBootstrap(): void {
  const token = takeWindowToken()
  const setup = takePackageTestRunnerSetup()
  forgetOwnPreloadEntries(MOCHA_TEST_BOOTSTRAP_FILE_NAME)
  if (token === undefined || setup === undefined) return
  const state = createTestWindowState()
  installTestWindowReader(token, state, () => false)
  registerHooks({
    resolve(specifier, context, nextResolve) {
      markModuleLoad(state)
      return nextResolve(specifier, context)
    },
  })
  // Mocha asks for this file again as its reporter; Node then answers what this preload left.
  Reflect.set(module, 'exports', createReporter(state, setup))
}

installBootstrap()
