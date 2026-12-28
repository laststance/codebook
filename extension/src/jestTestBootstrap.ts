// Preloaded with `--require` into the Jest process of an `adapter: "jest"` run, and named as its `--testRunner`: it stands in front of the project's own jest-circus, follows which test or hook runs, and writes what ran.
// Jest documents both places it uses: the signature of a `testRunner` module, and the `handleTestEvent` method of a test environment.
// It imports only Node's built-in modules and Codebook's own zero-dependency parts, because Node loads it into the project's process.
import type { NodeNativeTestWindowPhase } from './nodeTestNativeConstants'
import {
  JEST_TEST_BOOTSTRAP_FILE_NAME,
  type PackageTestRunnerSetup,
} from './packageTestRunnerConstants'
import { REPOSITORY_RUN_TIMEOUT_MS } from './runtimeSupport/constants'
import { forgetOwnPreloadEntries } from './runtimeSupport/forgetOwnPreloadEntries'
import {
  PackageTestRecord,
  takePackageTestRunnerSetup,
  trackCallback,
  type RecordedTestOutcome,
} from './runtimeSupport/packageTestRecord'
import {
  closeWindow,
  createTestWindowState,
  installTestWindowReader,
  noteRegistration,
  takeWindowToken,
  type TestWindowState,
  type UnknownFn,
} from './runtimeSupport/testWindow'

/** What jest-circus keeps of one test, as far as this file reads or changes it. */
type CircusTest = {
  type: 'test'
  name: string
  fn?: UnknownFn
  mode?: string | null
  timeout?: number
  errors: unknown[]
}
/** One hook of a describe block. */
type CircusHook = { type: string; fn: UnknownFn }
/** One `describe` block; the outermost one is the file. */
type CircusBlock = {
  type: 'describeBlock'
  name: string
  hooks: CircusHook[]
  children: (CircusTest | CircusBlock)[]
}
/** jest-circus's own state. */
type CircusState = {
  rootDescribeBlock: CircusBlock
  testNamePattern?: RegExp | null
  testTimeout: number
  unhandledErrors: unknown[]
}
/** One event jest-circus sends its environment's `handleTestEvent`. */
type CircusEvent = {
  name: string
  test?: CircusTest
}
/** The part of a test environment this file adds to. */
type JestEnvironment = {
  handleTestEvent?: (event: CircusEvent, state: CircusState) => unknown
}
/** The function a Jest `testRunner` module exports. */
type JestTestRunner = (
  globalConfig: unknown,
  config: unknown,
  environment: JestEnvironment,
  runtime: unknown,
  testPath: string,
  ...rest: unknown[]
) => Promise<unknown>

/**
 * Wraps a generator test or hook, which Jest runs through `co`, so each of its steps carries which test or hook it belongs to.
 * Called by {@link track}: Jest looks at the kind of a function before it calls it, so the wrapped one is a generator function too.
 *
 * @param state - The process's test window.
 * @param callback - The generator function written in the test file.
 * @param phase - What it is.
 * @param titlePath - The titles around it.
 * @returns The generator function to give Jest instead.
 * @example trackGenerator(window, function* () { yield later() }, 'test', ['adds later'])
 */
function trackGenerator(
  state: TestWindowState,
  callback: UnknownFn,
  phase: NodeNativeTestWindowPhase,
  titlePath: string[],
): UnknownFn {
  let isEntered = false
  return function* (this: unknown, ...callbackArguments: unknown[]) {
    if (phase === 'test' && !isEntered) state.testsEntered += 1
    isEntered = true
    const entry = { phase, titlePath, open: true }
    state.openEntries.add(entry)
    const enter = <Result>(step: () => Result): Result =>
      state.windowStore.run(entry, step)
    try {
      const steps = enter(
        () =>
          Reflect.apply(callback, this, callbackArguments) as Generator<
            unknown,
            unknown,
            unknown
          >,
      )
      let step = enter(() => steps.next())
      while (!step.done) {
        let answer: unknown
        try {
          answer = yield step.value
        } catch (error) {
          step = enter(() => steps.throw(error))
          continue
        }
        step = enter(() => steps.next(answer))
      }
      return step.value
    } finally {
      closeWindow(state, entry)
    }
  }
}

/** Wraps one function of the test file by its kind. Called by {@link followBlock} once for each test and hook, before the first of them runs. @example test.fn = track(window, test.fn, 'test', ['adds the lines']) */
function track(
  state: TestWindowState,
  callback: UnknownFn,
  phase: NodeNativeTestWindowPhase,
  titlePath: string[],
): UnknownFn {
  const isGenerator =
    Object.prototype.toString.call(callback) === '[object GeneratorFunction]'
  return isGenerator
    ? trackGenerator(state, callback, phase, titlePath)
    : trackCallback(state, callback, phase, titlePath)
}

/** The phase of each hook kind; `beforeAll` and `afterAll` stand around tests, not in one. */
const HOOK_PHASES: Readonly<Record<string, NodeNativeTestWindowPhase>> = {
  beforeEach: 'beforeEach',
  afterEach: 'afterEach',
}

/** Follows one test file from the event that its tests begin to the event that they ended. */
class FollowedTestFile {
  private readonly titlesOf = new Map<CircusTest, string[]>()

  constructor(
    private readonly state: TestWindowState,
    private readonly record: PackageTestRecord,
    private readonly testPath: string,
  ) {}

  /**
   * Takes one event of jest-circus. Called before the project's own `handleTestEvent`.
   * @param event - The event.
   * @param circus - jest-circus's state.
   * @example followed.onEvent({ name: 'run_start' }, circus) // every test and hook is wrapped
   */
  onEvent(event: CircusEvent, circus: CircusState): void {
    if (event.name === 'run_start') {
      this.followBlock(circus.rootDescribeBlock, [], circus)
      // The file's own jest.setTimeout() took the place of the run's limit; Jest reads this value before each test and hook.
      circus.testTimeout = REPOSITORY_RUN_TIMEOUT_MS
    } else if (event.name === 'run_finish') {
      // An afterAll that failed, or an error nobody caught, belongs to no test.
      if (circus.unhandledErrors.length > 0)
        this.record.noteFailedHook([], this.testPath)
      this.record.write()
    } else if (event.test) this.onTestEvent(event.name, event.test, circus)
  }

  /** Notes how a test ended; one that the title pattern left out is no test of this run. @example this.onTestEvent('test_done', test, circus) */
  private onTestEvent(
    name: string,
    test: CircusTest,
    circus: CircusState,
  ): void {
    const titlePath = this.titlesOf.get(test)
    if (titlePath === undefined || !isSelected(titlePath, circus)) return
    const outcome = {
      test_done: test.errors.length > 0 ? 'failed' : 'passed',
      test_skip: 'skipped',
      test_todo: 'todo',
    }[name] as RecordedTestOutcome | undefined
    if (outcome !== undefined)
      this.record.noteTest(test, titlePath, this.testPath, outcome)
  }

  /** Wraps the tests and hooks of a block and of the blocks in it. @example this.followBlock(circus.rootDescribeBlock, [], circus) */
  private followBlock(
    block: CircusBlock,
    titlePath: string[],
    circus: CircusState,
  ): void {
    for (const hook of block.hooks) {
      noteRegistration(this.state)
      hook.fn = track(
        this.state,
        hook.fn,
        HOOK_PHASES[hook.type] ?? 'hook',
        titlePath,
      )
    }
    for (const child of block.children) {
      const childPath = [...titlePath, child.name]
      if (child.type === 'describeBlock')
        this.followBlock(child, childPath, circus)
      else this.followTest(child, childPath, circus)
    }
  }

  /** Wraps one test's body, and switches the timeout off that the test, or its file with `jest.setTimeout()`, gives the cited test. @example this.followTest(test, ['adds the lines'], circus) */
  private followTest(
    test: CircusTest,
    titlePath: string[],
    circus: CircusState,
  ): void {
    noteRegistration(this.state)
    this.titlesOf.set(test, titlePath)
    if (test.fn) test.fn = track(this.state, test.fn, 'test', titlePath)
    if (!isSelected(titlePath, circus)) return
    const ownTimeoutMs = test.timeout ?? circus.testTimeout
    if (ownTimeoutMs >= REPOSITORY_RUN_TIMEOUT_MS) return
    this.state.ownTimeoutOffMs = ownTimeoutMs
    test.timeout = REPOSITORY_RUN_TIMEOUT_MS
  }
}

/** Whether Jest's own title pattern selects a test. @example isSelected(['basket', 'adds the lines'], circus) // => true */
function isSelected(titlePath: string[], circus: CircusState): boolean {
  return circus.testNamePattern?.test(titlePath.join(' ')) ?? true
}

/**
 * Makes the `testRunner` that runs the project's own jest-circus in the test window.
 * Called once by {@link installBootstrap}.
 *
 * @param state - The process's test window.
 * @param setup - What the run told this preload.
 * @returns The function Jest calls for the cited test file.
 * @example createTestRunner(window, setup)(globalConfig, config, environment, runtime, '/repo/basket.test.ts')
 */
function createTestRunner(
  state: TestWindowState,
  setup: PackageTestRunnerSetup,
): JestTestRunner {
  const record = new PackageTestRecord(setup.report)
  return (globalConfig, config, environment, runtime, testPath, ...rest) => {
    const followed = new FollowedTestFile(state, record, testPath)
    const { handleTestEvent } = environment
    environment.handleTestEvent = (event, circus) => {
      followed.onEvent(event, circus)
      return (
        handleTestEvent &&
        Reflect.apply(handleTestEvent, environment, [event, circus])
      )
    }
    const loaded = require(setup.runnerModule) as
      JestTestRunner | { default: JestTestRunner }
    const projectRunner = 'default' in loaded ? loaded.default : loaded
    // Everything the file starts while it loads keeps this context, and so is no test's work.
    return state.windowStore.run(state.moduleLoadEntry, () =>
      projectRunner(
        globalConfig,
        config,
        environment,
        runtime,
        testPath,
        ...rest,
      ),
    )
  }
}

/** Installs the window and the test runner in a Jest process that Codebook started; does nothing in any other. Runs once, as Node loads this preload. @example installBootstrap() */
function installBootstrap(): void {
  const token = takeWindowToken()
  const setup = takePackageTestRunnerSetup()
  forgetOwnPreloadEntries(JEST_TEST_BOOTSTRAP_FILE_NAME)
  if (token === undefined || setup === undefined) return
  const state = createTestWindowState()
  installTestWindowReader(token, state, () => false)
  // Jest asks for this file again as its test runner; Node then answers what this preload left, without the project's transform compiling the file.
  Reflect.set(module, 'exports', createTestRunner(state, setup))
}

installBootstrap()
