// Shared by the Bun test bootstrap (`../bunTestBootstrap.ts`), which runs inside the learner's `bun test`, and the node-test run that launches it, releases its hold and reads the cited test's window through the debugger. It imports nothing.

/** The environment variable an `adapter: "bun-test"` launch names its hold token in. The bootstrap reads it once and removes it from `process.env`, so the test's code and a child started through `node:child_process` no longer see it; `Bun.spawn` or `Bun.spawnSync` without `env`, and a global `Worker`, still do, since Bun hands them the environment it started with (Bun 1.4.5). */
export const BUN_TEST_HOLD_TOKEN_VARIABLE = 'CODEBOOK_BUN_TEST_HOLD'

/** What the bootstrap keeps of the cited test's window: whether a test runs now (from the preload's `beforeEach` to its `afterEach`), and how many tests Bun entered so far, a count its `afterAll` also writes into the file the run's release named once the tests ended. */
export type BunTestWindow = {
  insideTest: boolean
  testsEntered: number
}

/** What the bootstrap keeps one run's hold as: whether the test reached it, the release the debugger calls (with the file the bootstrap writes how many tests Bun entered into once the tests ended), and the cited test's window, absent when Bun refused the hooks that keep it. */
export type BunTestHold = {
  reached: boolean
  release: (entriesFile?: string) => void
  testWindow?: BunTestWindow
}

/**
 * Names the global the Bun test bootstrap keeps one run's hold under.
 *
 * Why it exists: the hold lives in the test process's global object, where the test's own code runs too; a name made of the run's random token cannot be one the test sets or clears by accident.
 * Called by the bootstrap when it installs the hold, and by {@link bunTestHoldReachedExpression}, {@link bunTestHoldReleaseExpression} and {@link bunTestWindowExpression}, which the run evaluates through the debugger.
 * @param token - The run's hold token (32 lowercase hexadecimal digits).
 * @returns The global's property name.
 * @example bunTestHoldGlobalName('0f3c9a1e2b4d4c6e8a0b1c2d3e4f5a6b') // => '__codebookBunTestHold_0f3c9a1e2b4d4c6e8a0b1c2d3e4f5a6b'
 */
export function bunTestHoldGlobalName(token: string): string {
  return `__codebookBunTestHold_${token}`
}

/**
 * The expression a run evaluates in the test process to learn whether its Bun test reached the hold: the preload's `beforeAll` marks it reached once the test file has loaded and before the first test runs.
 * Called by the node-test run while it waits for the hold, before it arms the first declared stop.
 * @param token - The run's hold token.
 * @returns An expression that evaluates to `true` once the hold is reached, `false` before (also while the bootstrap has not installed it yet).
 * @example bunTestHoldReachedExpression('0f3c…') // => 'globalThis["__codebookBunTestHold_0f3c…"]?.reached === true'
 */
export function bunTestHoldReachedExpression(token: string): string {
  return `globalThis[${JSON.stringify(bunTestHoldGlobalName(token))}]?.reached === true`
}

/**
 * The expression a run evaluates in the test process to release its Bun test's hold, once the first declared stop is armed; it names the file the bootstrap writes how many tests Bun entered into once the tests ended, which tells the run whether Bun ran the cited test again after a stop (its `retry` or `repeats` option), since Bun's report shows only the last attempt.
 * Called by the node-test run after the first stop verified, and by the real-Bun tests.
 * @param token - The run's hold token.
 * @param entriesFile - The file for that count, in the run's private report folder; without it the bootstrap writes no count.
 * @returns An expression that releases the hold and evaluates to `true`, or to `false` when the process holds no such hold.
 * @example bunTestHoldReleaseExpression('0f3c…', '/tmp/codebook-bun-test-report-x/tests-entered') // => '(() => { const hold = globalThis["__codebookBunTestHold_0f3c…"]; … hold.release("/tmp/codebook-bun-test-report-x/tests-entered"); return true })()'
 */
export function bunTestHoldReleaseExpression(
  token: string,
  entriesFile?: string,
): string {
  const namedFile = entriesFile === undefined ? '' : JSON.stringify(entriesFile)
  return `(() => { const hold = globalThis[${JSON.stringify(bunTestHoldGlobalName(token))}]; if (hold === undefined) return false; hold.release(${namedFile}); return true })()`
}

/**
 * The expression a run evaluates at a Bun test's pause on a declared stop to learn whether the cited test was running when it paused: the preload's `beforeEach` opens the window and counts the test Bun entered, its `afterEach` closes it. It only reads the hold's fields, so the paused test runs nothing of its own.
 * Called by the node-test run for each pause at a declared stop's place, before it captures the stop.
 * @param token - The run's hold token.
 * @returns An expression that evaluates to `{ insideTest, testsEntered }`, or to `null` when the process keeps no window of the run (no hold, or Bun refused the hooks).
 * @example bunTestWindowExpression('0f3c…') // => '(() => { const testWindow = globalThis["__codebookBunTestHold_0f3c…"]?.testWindow; … })()'
 */
export function bunTestWindowExpression(token: string): string {
  return `(() => { const testWindow = globalThis[${JSON.stringify(bunTestHoldGlobalName(token))}]?.testWindow; return testWindow === undefined ? null : { insideTest: testWindow.insideTest, testsEntered: testWindow.testsEntered } })()`
}
