// Shared by the Bun test bootstrap (`../bunTestBootstrap.ts`), which runs inside the learner's `bun test`, and the node-test run that launches it, releases its hold and reads the cited test's window through the debugger. It imports nothing.

/** The environment variable an `adapter: "bun-test"` launch names its hold token in. The bootstrap reads it once and removes it from `process.env`, so the test's code and a child started through `node:child_process` no longer see it; `Bun.spawn` or `Bun.spawnSync` without `env`, and a global `Worker`, still do, since Bun hands them the environment it started with (Bun 1.4.5). */
export const BUN_TEST_HOLD_TOKEN_VARIABLE = 'CODEBOOK_BUN_TEST_HOLD'

/** What the bootstrap's `afterAll` writes into the count's file instead of the count once the marks registered an `onTestFinished` callback of the test apart (`registerOutsideMarks` in `bunTestTimers.ts`): Bun then ends that callback where Bun alone could wait for its `done` and time the test out, so the run cannot confirm the result Bun's report shows. No whole number, so no count reads as it, and within the count's 16 bytes. */
export const BUN_TEST_CALLBACK_APART_MARKER = 'callback-apart'

/** What the bootstrap keeps of the cited test's window: whether a test runs now (from the preload's `beforeEach` to its `afterEach`), and how many tests Bun entered so far, a count its `afterAll` also writes into the file the run's release named once the tests ended. */
export type BunTestWindow = {
  insideTest: boolean
  testsEntered: number
}

/** The cited test's window in the test process: what the bootstrap's hooks keep, and the read of it for the work that runs now. `read` answers `insideTest` false also while the test runs, in work of a timer that the running test did not set (`markOtherTimersWork` in `bunTestTimers.ts`), and `undefined` while a test runs whose own work cannot be told from such work: the running test itself began in it, or inside the callback of a timer that fired before the test once that callback ran the event loop, or the work runs inside another timer's callback after it ran the event loop, or in a timer set there. */
export type KeptBunTestWindow = BunTestWindow & {
  read: () => BunTestWindow | undefined
}

/**
 * Why the bootstrap keeps no window of the cited test, so the run's reads find none:
 * - `a module loaded before the bootstrap names bun:test`: a `bunfig.toml` test preload, or a module it loaded, names `bun:test` in its source, so it could have taken Bun's own `onTestFinished`, `beforeAll` or `afterAll` before the bootstrap replaced them;
 * - `a module loaded before the bootstrap names Bun's jest`: one of those modules names `jest` while one of them names `Bun` or the `bun` module, and Bun's `jest` hands out the same functions under any name the module gives it;
 * - `a module loaded before the bootstrap cannot be read`: the source of one of those modules, or the list of them, cannot be read, so it may name either;
 * - `bun:test imported before the bootstrap`: the test file imports Bun's own functions, since code that ran before the bootstrap made Bun's import of `bun:test` (a preload that uses Bun's test functions as globals, for example);
 * - `a timer function could not be replaced`, `a hook was refused`, `a bun:test function could not be replaced`: what the window needs could not be set up.
 */
export type BunTestWindowAbsence =
  | 'a module loaded before the bootstrap names bun:test'
  | "a module loaded before the bootstrap names Bun's jest"
  | 'a module loaded before the bootstrap cannot be read'
  | 'bun:test imported before the bootstrap'
  | 'a timer function could not be replaced'
  | 'a hook was refused'
  | 'a bun:test function could not be replaced'

/** What the bootstrap keeps one run's hold as: whether the test reached it, the release the debugger calls (with the file the bootstrap writes how many tests Bun entered into once the tests ended), the cited test's window, and, while it keeps none, why ({@link BunTestWindowAbsence}); the run reads the window, or, while none is kept, that reason ({@link bunTestWindowExpression}), which it names in its `node-test.test-window-unconfirmed` event and in the sentence that attributes its stops to no test. */
export type BunTestHold = {
  reached: boolean
  release: (entriesFile?: string) => void
  testWindow?: KeptBunTestWindow
  testWindowAbsence?: BunTestWindowAbsence
  /** Tells what became of the timeout that the test of these titles gives itself ({@link switchOffOwnTimeouts}), or why Bun kept every timeout. */
  ownTimeoutOf?: (
    titles: readonly string[],
  ) =>
    | { offMs: number }
    | { countsPauses: true }
    | BunTestWindowAbsence
    | undefined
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
 * The expression a run evaluates in the test process, once its Bun test reached the hold, to learn what became of the cited test's own timeout.
 * Called by the node-test run before it releases the hold.
 * @param token - The run's hold token.
 * @param titles - The cited test's describes, outermost first, and its title.
 * @returns An expression that evaluates to the fact, to why Bun kept every timeout ({@link BunTestWindowAbsence}), or to `null` for a test without a timeout of its own.
 * @example bunTestOwnTimeoutExpression('0f3c…', ['cart', 'adds']) // => 'globalThis["__codebookBunTestHold_0f3c…"]?.ownTimeoutOf?.(["cart","adds"]) ?? null'
 */
export function bunTestOwnTimeoutExpression(
  token: string,
  titles: readonly string[],
): string {
  return `globalThis[${JSON.stringify(bunTestHoldGlobalName(token))}]?.ownTimeoutOf?.(${JSON.stringify(titles)}) ?? null`
}

/**
 * The expression a run evaluates in the test process to release its Bun test's hold, once the first declared stop is armed; it names the file the bootstrap writes how many tests Bun entered into once the tests ended, which tells the run whether Bun ran the cited test again after a stop (its `retry` or `repeats` option), since Bun's report shows only the last attempt, and the folder the run found the test process in once the hold was reached, which it compares with the folder the process runs in now before it releases anything.
 * Why the folder is compared here: the hold keeps the tests waiting, not the program, so a timer of the loaded file can call `process.chdir()` after the run's read at the hold, while the first stop is armed or a pause holds the test; compared in the evaluation that releases, no code of the test runs between the comparison and the release (crf#07).
 * Called by the node-test run after the first stop verified, and by the real-Bun tests.
 * @param token - The run's hold token.
 * @param entriesFile - The file for that count, in the run's private report folder; without it the bootstrap writes no count.
 * @param workingFolder - What the test process's `process.cwd()` named once the hold was reached, as the run confirmed it; the run always names it, and without it the release compares no folder (the real-Bun tests of the hold's other parts).
 * @returns An expression that evaluates to:
 * - `true` once it released the hold;
 * - `false` when the process holds no such hold;
 * - the folder the process runs in now when that is not `workingFolder`, having released nothing.
 * @example
 * bunTestHoldReleaseExpression('0f3c…', '/tmp/codebook-bun-test-report-x/tests-entered', '/repo/packages/app') // => '(() => { const hold = globalThis["__codebookBunTestHold_0f3c…"]; … if (workingFolder !== "/repo/packages/app") return workingFolder; hold.release("/tmp/codebook-bun-test-report-x/tests-entered"); return true })()'
 */
export function bunTestHoldReleaseExpression(
  token: string,
  entriesFile?: string,
  workingFolder?: string,
): string {
  const namedFile = entriesFile === undefined ? '' : JSON.stringify(entriesFile)
  // A release that names the folder releases nothing in another one, in the same evaluation, so no code of the test can move the process in between.
  const folderCheck =
    workingFolder === undefined
      ? ''
      : ` const workingFolder = process.cwd(); if (workingFolder !== ${JSON.stringify(workingFolder)}) return workingFolder;`
  return `(() => { const hold = globalThis[${JSON.stringify(bunTestHoldGlobalName(token))}]; if (hold === undefined) return false;${folderCheck} hold.release(${namedFile}); return true })()`
}

/**
 * The expression a run evaluates at a Bun test's pause on a declared stop to learn whether the paused work is the cited test's: the preload's `beforeEach` opens the window and counts the test Bun entered, its `afterEach` closes it, and work of a timer that the running test did not set reads as outside it. It calls only the bootstrap's own read of the window, or reads the reason the hold records while the bootstrap keeps none, so the paused test runs nothing of its own.
 * Why the reason: the run names it when it then attributes no stop to the cited test, so a learner whose `bunfig.toml` test preload names `bun:test` learns that the preload is the cause, not a hook or a timer (/gstack-ship pass 3, red team). A kept window is read first, so its answer never turns into a reason.
 * Called by the node-test run for each pause at a declared stop's place, before it captures the stop, and by the real-Bun tests.
 * @param token - The run's hold token.
 * @returns An expression that evaluates to:
 * - `{ insideTest, testsEntered }` while the bootstrap keeps the window and can tell the paused work apart;
 * - `{ absence }` with the hold's reason ({@link BunTestWindowAbsence}) while it keeps no window;
 * - `null` while it keeps the window but cannot tell the paused work from another timer's, or when the process holds no hold of the run.
 * @example bunTestWindowExpression('0f3c…') // => '(() => { const hold = globalThis["__codebookBunTestHold_0f3c…"]; if (hold?.testWindow !== undefined) return hold.testWindow.read() ?? null; const absence = hold?.testWindowAbsence; return typeof absence === "string" ? { absence } : null })()'
 */
export function bunTestWindowExpression(token: string): string {
  return `(() => { const hold = globalThis[${JSON.stringify(bunTestHoldGlobalName(token))}]; if (hold?.testWindow !== undefined) return hold.testWindow.read() ?? null; const absence = hold?.testWindowAbsence; return typeof absence === "string" ? { absence } : null })()`
}
