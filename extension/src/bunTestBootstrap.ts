// Preloaded by Bun for an `adapter: "bun-test"` node-test run (`bun test --no-install --preload <this file> … ./<test file>`, launched by `launchNodeTest`).
// It must stay free of extension imports: Bun loads it into the learner's test process before the test file. It imports only Node's built-in modules, the inspector preload it shares with the server's bootstrap and the marks of the timers' work, which import only Node's built-in modules, and the hold's names, which import nothing.
import { writeFileSync } from 'node:fs'

import {
  claimLaunchedProcess,
  openInspectorAndWait,
} from './runtimeSupport/bunInspectorPreload'
import {
  BUN_TEST_HOLD_TOKEN_VARIABLE,
  bunTestHoldGlobalName,
  type BunTestHold,
  type BunTestWindow,
  type KeptBunTestWindow,
} from './runtimeSupport/bunTestHold'
import {
  markOtherTimersWork,
  replaceFunction,
  type OtherTimersMarks,
} from './runtimeSupport/bunTestTimers'

/** The environment variable that names the one process this bootstrap opened an inspector in; a child the test starts through `node:child_process` (a `fork()` too) inherits it and so recognises it is not that process. `Bun.spawn` or `Bun.spawnSync` without `env`, and a global `Worker`, get the environment Bun started with instead, which lacks it (Bun 1.4.5); none of them runs this bootstrap anyway, since `bun test` hands its `--preload` to no child and no Worker. It differs from the server bootstrap's, so neither bootstrap mistakes the other's process for its own. */
const INSPECTOR_OWNER_ENV = 'CODEBOOK_BUN_TEST_INSPECTOR_PID'

/** The file name this bootstrap is bundled as; its own `--preload`-style entries are found by it. */
const BOOTSTRAP_FILE_NAME = 'bunTestBootstrap.js'

/** Writes the count of the tests Bun entered; taken from `node:fs` while the bootstrap loads, before the test file runs, so a test file that replaces that module's functions (`mock.module`) does not replace this one. */
const writeTestsEnteredFile = writeFileSync

/** Calls a function of the test process; taken while the bootstrap loads, so a test that spies on `Reflect` does not reach it. */
const callFunction = Reflect.apply

/**
 * Reads the run's hold token from the launch's environment and removes it from `process.env`, so the test's code does not find it there, nor does a child it starts through `node:child_process`.
 * `Bun.spawn` or `Bun.spawnSync` without `env`, and a global `Worker`, still get it: Bun hands them the environment it started with, which no change to `process.env` reaches (Bun 1.4.5). The hold stays safe all the same: it lives in this process's global object, which no child process or Worker reaches.
 * Called once, at preload, by the launched process only.
 * @returns The token, or `undefined` when the launch named none (then nothing is held).
 * @example takeHoldToken() // => '0f3c9a1e2b4d4c6e8a0b1c2d3e4f5a6b', and process.env no longer holds it
 */
function takeHoldToken(): string | undefined {
  const token = process.env[BUN_TEST_HOLD_TOKEN_VARIABLE]
  Reflect.deleteProperty(process.env, BUN_TEST_HOLD_TOKEN_VARIABLE)
  return token || undefined
}

/**
 * Registers one hook of `bun:test` from the preload, for every test Bun runs.
 * Called once each, at preload, by {@link holdTestsUntilReleased} (`beforeAll`) and by {@link keepTestWindow} (`beforeEach`, `afterEach` and `afterAll`).
 * @param bunTest - The `bun:test` module, `undefined` outside Bun.
 * @param name - The hook's name.
 * @param hook - What Bun runs there.
 * @returns Whether Bun accepted the hook: `false` in Node, which has no `bun:test`, and outside `bun test`, where Bun refuses its hooks ("Cannot use beforeAll() outside of the test runner.", Bun 1.4.5); a throw there would end the program before it starts.
 * @example registerTestHook(process.getBuiltinModule('bun:test'), 'afterEach', leaveTest) // => true under `bun test`
 */
function registerTestHook(
  bunTest: object | undefined,
  name: string,
  hook: () => unknown,
): boolean {
  const register: unknown = bunTest && Reflect.get(bunTest, name)
  if (typeof register !== 'function') return false
  try {
    Reflect.apply(register, bunTest, [hook])
    return true
  } catch {
    return false
  }
}

/**
 * Makes `onTestFinished` of `bun:test` register its callback outside the marks' async context.
 * Why it exists: Bun 1.4.5 misreads how many parameters a callback takes that is registered in an async context, and then waits for a `done` call that never comes, so a test whose `onTestFinished` runs in another timer's work (a listener of the test that a timer of the file calls, for example) would never end. A `bun:test` without the function, or with one that cannot be replaced, stays as it is.
 * Called once, at preload, by {@link keepTestWindow}.
 * @param bunTest - The `bun:test` module, `undefined` outside Bun.
 * @param marks - The marks of the timers' work.
 * @example registerFinishedCallbacksUnmarked(process.getBuiltinModule('bun:test'), marks)
 */
function registerFinishedCallbacksUnmarked(
  bunTest: object | undefined,
  { isOtherTimersWork, runUnmarked }: OtherTimersMarks,
): void {
  if (bunTest === undefined) return
  try {
    replaceFunction(
      bunTest,
      'onTestFinished',
      (register, thisArgument, registration) => {
        const registerCallback = (): unknown =>
          callFunction(register, thisArgument, registration)
        let result: unknown
        if (isOtherTimersWork()) result = runUnmarked(registerCallback)
        else result = registerCallback()
        return result
      },
      new Map(),
    )
  } catch {
    // A module property that refuses to be set keeps its function; the marks work without it.
  }
}

/**
 * Keeps the cited test's window in a preload `beforeEach` and `afterEach`: open from the first, which also counts the test Bun entered, to the second, so the run can tell at a pause whether the cited test was running; a preload `afterAll` writes the count into the file the run's release named once the tests ended.
 *
 * Why it exists: a `beforeAll` or `afterAll` hook of the test file, or of a describe, can run a declared stop's line while Bun's report still shows that the cited test passed, and such a pause must not count as the test's observation. Bun runs the preload's `beforeEach` before the test file's own and its `afterEach` after the file's own (Bun 1.4.5), so the file's `beforeEach` and `afterEach` run inside the window and its `beforeAll` and `afterAll` outside it. A working folder's `bunfig.toml` test preload loads before this one, so its global `beforeEach` runs before the window opens and its `afterEach` inside it (Bun 1.4.5, Cycle 0156 /gstack-ship pass 3, red team): a pause in that `beforeEach` is outside the cited test too.
 * Work that another timer started can run while the window is open, such as a timer that the test file set while it loaded: the window's `read` answers it as outside the test ({@link markOtherTimersWork}, Cycle 0157, crf#08). A test that itself began in such work (that timer calls the `done` of the test's earlier attempt with an error, or throws in it, and Bun 1.4.5 enters the next attempt within that call) reads as that work does, so `read` then answers nothing and the run attributes no stop to the test. An `onTestFinished` callback registered in such work is registered unmarked, since Bun would never end it otherwise.
 * The count at the end exists because Bun's report shows a test that its `retry` or `repeats` option ran again as one test case with its last attempt's result: each attempt enters the test once more, so the run learns from the count that Bun ran the test again (Cycle 0156 /gstack-ship pass 3). Bun runs the preload's `afterAll` after the test file's own (Bun 1.4.5). When an `afterEach` hook of the file fails, Bun skips the preload's and the window stays open through the file's `afterAll`: no count is written then, so the run attributes none of its stops (Cycle 0157, review round).
 * When it runs: once, at preload, from {@link holdTestsUntilReleased}, after the hold's `beforeAll` was registered; the hooks then run around every test Bun runs, and the `afterAll` once after the last.
 *
 * @param bunTest - The `bun:test` module, `undefined` outside Bun.
 * @param entriesFile - Gives the file the run's release named for the count; `undefined` while the hold was not released with one, and then no count is written.
 * @returns The window the hooks keep; `undefined` when Bun refused one of the hooks or a timer function could not be replaced, so the run reads no window and attributes no stop of the run to the cited test.
 * @example
 * ```ts
 * keepTestWindow(bunTest, () => entriesFile) // => { insideTest: false, testsEntered: 0, read }; { insideTest: true, testsEntered: 1, read } while the first test runs; the release's file holds '2' once a test that ran twice ended
 * ```
 */
function keepTestWindow(
  bunTest: object | undefined,
  entriesFile: () => string | undefined,
): KeptBunTestWindow | undefined {
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const marks = markOtherTimersWork(testWindow)
  // Without the marks a pause in another timer's work would read as the cited test's, so no window is kept.
  if (marks === undefined) return undefined
  const { isOtherTimersWork } = marks
  registerFinishedCallbacksUnmarked(bunTest, marks)
  /** Whether the running test itself began in another timer's work, which its own work then reads as. */
  let beganInOtherWork = false
  const hooks = {
    beforeEach: function enterTest(): void {
      beganInOtherWork = isOtherTimersWork()
      testWindow.insideTest = true
      testWindow.testsEntered += 1
    },
    afterEach: function leaveTest(): void {
      testWindow.insideTest = false
    },
    afterAll: function writeTestsEntered(): void {
      const file = entriesFile()
      // A hold never released with a file let no stop pause that the run could attribute, and a window an afterEach hook's failure left open told no pause after the test from the test's own.
      if (file === undefined || testWindow.insideTest) return
      try {
        writeTestsEnteredFile(file, String(testWindow.testsEntered))
      } catch {
        // A count that was not written is one the run cannot read, and it then attributes no stop of the run to the cited test.
      }
    },
  }
  const areRegistered = Object.entries(hooks).every(([name, hook]) =>
    registerTestHook(bunTest, name, hook),
  )
  // A hook Bun refused leaves a window that could open without closing, or a count never written, so none is kept.
  if (!areRegistered) return undefined
  return Object.assign(testWindow, {
    read: (): BunTestWindow | undefined =>
      beganInOtherWork && testWindow.insideTest
        ? undefined
        : {
            insideTest: testWindow.insideTest && !isOtherTimersWork(),
            testsEntered: testWindow.testsEntered,
          },
  })
}

/**
 * Holds the test file's tests in a preload `beforeAll` until the debugger releases them, and keeps the hold under the run's own global name ({@link bunTestHoldGlobalName}), not enumerable, so the test's code neither lists nor sets it. The hold also keeps the cited test's window ({@link keepTestWindow}), whose count of the tests Bun entered is written into the file the release names once the tests ended.
 *
 * Why it exists: Bun has no paused entry like Node's `--inspect-brk`, and a stop armed before Bun loads its file can silently never pause ("Breakpoint for given location already exists", Cycle 0156 probe). The hook runs once Bun has loaded the test file and the library code it imports, before its first test: the run arms the first declared stop then, and calls the hold's `release` through the debugger once the stop is verified.
 * When it runs: once, at preload, in the launched process, after the debugger attached. `bun test` exposes its hooks through `bun:test`, which is read with `process.getBuiltinModule` so the bundle imports no module Node lacks. Outside `bun test` nothing is held and no hold is installed: Node has no `bun:test`, and Bun's `bun run` has it but refuses its hooks.
 * The wait is a promise the release settles, never a timer: a test file that installs fake timers while it loads cannot stop the release, and the test's own timeout (`--timeout`) still bounds a hold nobody releases.
 *
 * @param token - The run's hold token.
 * @example
 * ```ts
 * holdTestsUntilReleased('0f3c…') // the first test waits until globalThis.__codebookBunTestHold_0f3c….release() runs
 * ```
 */
function holdTestsUntilReleased(token: string): void {
  // The promise's executor runs at once, so the resolver is set before anything can call the release.
  let releaseTests: (() => void) | undefined
  /** The file the run's release named for the count of the tests Bun entered, which the window's `afterAll` writes ({@link keepTestWindow}). */
  let entriesFile: string | undefined
  const released = new Promise<void>((resolve) => {
    releaseTests = resolve
  })
  const hold: BunTestHold = {
    reached: false,
    release: (countFile) => {
      entriesFile ??= countFile
      releaseTests?.()
    },
  }
  const bunTest = process.getBuiltinModule('bun:test')
  const isHeld = registerTestHook(
    bunTest,
    'beforeAll',
    function holdUntilReleased(): Promise<void> {
      hold.reached = true
      return released
    },
  )
  // No test runs in Node or outside `bun test`, so there is none to hold.
  if (!isHeld) return
  hold.testWindow = keepTestWindow(bunTest, () => entriesFile)
  // Installed only once the hook is, so a process that holds nothing has no hold for the run's release to find.
  Object.defineProperty(globalThis, bunTestHoldGlobalName(token), {
    value: hold,
    enumerable: false,
    configurable: true,
  })
}

// Only the launched process opens the inspector and holds its tests: a process the test starts that inherited INSPECTOR_OWNER_ENV naming another pid does neither.
if (claimLaunchedProcess(INSPECTOR_OWNER_ENV)) {
  const token = takeHoldToken()
  openInspectorAndWait(BOOTSTRAP_FILE_NAME)
  if (token !== undefined) holdTestsUntilReleased(token)
}
