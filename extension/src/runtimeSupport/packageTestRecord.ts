// Shared by the preloads of Jest and Mocha: what a run hands them, the callbacks they follow, and the record of what ran.
// It runs inside the learner's process before the project's code, so it imports only Node's built-in modules.
import { writeFileSync } from 'node:fs'

import type { NodeNativeTestWindowPhase } from '../nodeTestNativeConstants'
import {
  PACKAGE_TEST_RUNNER_SETUP_VARIABLE,
  type PackageTestRunnerSetup,
} from '../packageTestRunnerConstants'

import {
  runInWindow,
  wrapWithArity,
  type TestWindowState,
  type UnknownFn,
} from './testWindow'

/** How a test ended, in the runner's own words: `skipped` and `todo` ran nothing. */
export type RecordedTestOutcome = 'passed' | 'failed' | 'skipped' | 'todo'

/** One test the runner's title pattern selected. */
type RecordedTest = {
  titlePath: string[]
  file: string
  outcome: RecordedTestOutcome
  /** Whether an earlier attempt of the test failed, so a pass belongs to a later attempt than the one Codebook paused. */
  failedBefore: boolean
}

/**
 * Reads and deletes what the run tells its preload, before the project's code runs.
 * Called once by each preload while Node loads it.
 *
 * @returns The setup; `undefined` in a process Codebook did not start for a test.
 * @example takePackageTestRunnerSetup() // => { report: '/tmp/…/report.ndjson', runnerModule: '/repo/node_modules/mocha' }
 */
export function takePackageTestRunnerSetup():
  PackageTestRunnerSetup | undefined {
  const text = process.env[PACKAGE_TEST_RUNNER_SETUP_VARIABLE]
  Reflect.deleteProperty(process.env, PACKAGE_TEST_RUNNER_SETUP_VARIABLE)
  return text ? (JSON.parse(text) as PackageTestRunnerSetup) : undefined
}

/**
 * Wraps a test's or hook's function so its work carries which test or hook it belongs to.
 * Called once per function by each preload, before the runner calls it. The wrapped function keeps its length, by which Jest and Mocha decide whether to hand it a `done`.
 *
 * @param state - The process's test window.
 * @param callback - The function written in the test file.
 * @param phase - What it is.
 * @param titlePath - The titles around it, the test's own last.
 * @returns The function to give the runner instead.
 * @example trackCallback(state, body, 'test', ['basket', 'adds the lines'])
 */
export function trackCallback(
  state: TestWindowState,
  callback: UnknownFn,
  phase: NodeNativeTestWindowPhase,
  titlePath: string[],
): UnknownFn {
  let isEntered = false
  return wrapWithArity(callback, (thisArg, callbackArguments) => {
    // A runner that repeats a failed test calls the same function again: that is no second test.
    if (phase === 'test' && !isEntered) state.testsEntered += 1
    isEntered = true
    const takesDone =
      callback.length > 0 && typeof callbackArguments[0] === 'function'
    return runInWindow(
      state,
      { phase, titlePath, open: true },
      takesDone ? 0 : undefined,
      callbackArguments,
      (effectiveArguments) =>
        Reflect.apply(callback, thisArg, effectiveArguments),
    )
  })
}

/** Collects what the runner ran and writes it once at the end, in the format of the `node --test` report ({@link verifyNodeNativeTestResult}), so one reader serves the three runners. */
export class PackageTestRecord {
  private readonly tests = new Map<object, RecordedTest>()
  private readonly failedHooks: { titlePath: string[]; file: string }[] = []

  /** @param report - The private file to write. */
  constructor(private readonly report: string) {}

  /**
   * Notes how an attempt of a test ended.
   *
   * @param test - The runner's own object of the test, the same one for each attempt.
   * @param titlePath - Its titles, the outermost first.
   * @param file - The test file.
   * @param outcome - How it ended.
   * @example record.noteTest(test, ['basket', 'adds the lines'], '/repo/basket.test.js', 'passed')
   */
  noteTest(
    test: object,
    titlePath: string[],
    file: string,
    outcome: RecordedTestOutcome,
  ): void {
    const earlier = this.tests.get(test)
    this.tests.set(test, {
      titlePath,
      file,
      outcome,
      failedBefore:
        earlier !== undefined &&
        (earlier.failedBefore || earlier.outcome === 'failed'),
    })
  }

  /**
   * Notes a hook that failed outside a test's own result, so a pass beside it is never taken for a clean run.
   *
   * @param titlePath - The titles of the suite it belongs to; empty for the file's own.
   * @param file - The test file.
   * @example record.noteFailedHook([], '/repo/basket.test.js')
   */
  noteFailedHook(titlePath: string[], file: string): void {
    this.failedHooks.push({ titlePath, file })
  }

  /**
   * Writes the report; called once the runner says that every test ended.
   *
   * @example record.write() // the report's last line is the summary
   */
  write(): void {
    const tests = [...this.tests.values()]
    const countOf = (outcome: RecordedTestOutcome): number =>
      tests.filter((test) => test.outcome === outcome).length
    const failed = countOf('failed')
    const lines = [
      ...this.failedHooks.map(({ titlePath, file }) => ({
        type: 'test:fail',
        ...entryOf(titlePath.length ? titlePath : ['<root>'], file, true),
        hasChildren: true,
        failureType: 'hookFailed',
      })),
      ...tests.map(({ titlePath, file, outcome, failedBefore }) => ({
        type: outcome === 'failed' ? 'test:fail' : 'test:pass',
        ...entryOf(titlePath, file, false),
        hasChildren: false,
        ...(outcome === 'skipped' ? { skip: true } : {}),
        ...(outcome === 'todo' ? { todo: true } : {}),
        ...(outcome === 'passed' && failedBefore ? { retried: true } : {}),
      })),
      {
        type: 'test:complete',
        success: failed === 0 && this.failedHooks.length === 0,
        counts: {
          tests: tests.length,
          failed,
          passed: countOf('passed'),
          cancelled: 0,
          skipped: countOf('skipped'),
          todo: countOf('todo'),
          topLevel: tests.filter((test) => test.titlePath.length === 1).length,
          suites: this.failedHooks.length,
        },
      },
    ]
    writeFileSync(
      this.report,
      lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
      { mode: 0o600 },
    )
  }
}

/** The fields every entry of the report has; neither runner tells a test's line. @example entryOf(['a', 'b'], '/repo/a.test.js', false).nesting // => 1 */
function entryOf(titlePath: string[], file: string, isSuite: boolean) {
  return {
    name: titlePath.at(-1)!,
    nesting: titlePath.length - 1,
    titlePath,
    isSuite,
    file,
    line: null,
    column: null,
  }
}
