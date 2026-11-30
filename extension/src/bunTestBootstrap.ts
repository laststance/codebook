// Preloaded by Bun for an `adapter: "bun-test"` node-test run (`bun test --no-install --preload <this file> … ./<test file>`, launched by `launchNodeTest`).
// It must stay free of extension imports: Bun loads it into the learner's test process before the test file. It imports only Node's built-in modules, the inspector preload it shares with the server's bootstrap and the marks of the timers' work, which import only Node's built-in modules, and the hold's names, which import nothing. It reads `bun:test` with `process.getBuiltinModule`; its one `import()` of `bun:test` only compares the functions the test file imports.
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
  restoreFunctions,
  type OtherTimersMarks,
  type ReplacedFunction,
} from './runtimeSupport/bunTestTimers'

/** The environment variable that names the one process this bootstrap opened an inspector in; a child the test starts through `node:child_process` (a `fork()` too) inherits it and so recognises it is not that process. `Bun.spawn` or `Bun.spawnSync` without `env`, and a global `Worker`, get the environment Bun started with instead, which lacks it (Bun 1.4.5); none of them runs this bootstrap anyway, since `bun test` hands its `--preload` to no child and no Worker. It differs from the server bootstrap's, so neither bootstrap mistakes the other's process for its own. */
const INSPECTOR_OWNER_ENV = 'CODEBOOK_BUN_TEST_INSPECTOR_PID'

/** The file name this bootstrap is bundled as; its own `--preload`-style entries are found by it. */
const BOOTSTRAP_FILE_NAME = 'bunTestBootstrap.js'

/** Writes the count of the tests Bun entered; taken from `node:fs` while the bootstrap loads, before the test file runs, so a test file that replaces that module's functions (`mock.module`) does not replace this one. */
const writeTestsEnteredFile = writeFileSync

/** Calls a function of the test process; taken while the bootstrap loads, so a test that spies on `Reflect` does not reach it. */
const callFunction = Reflect.apply

/** The module the test file imports Bun's test functions from; named apart from the `import()` that compares them ({@link importsReplacedFunctions}), so the bundle keeps that import as it is and adds no module to the bootstrap. */
const BUN_TEST_MODULE = 'bun:test'

/** The cited test's window the bootstrap keeps, and the check, once the test file loaded, that keeps it only while the test file imports the functions of `bun:test` that the bootstrap replaced ({@link keepTestWindow}). */
type TestWindowKeeper = {
  testWindow: KeptBunTestWindow
  /** Answers whether the test file imports the bootstrap's replacements; when it does not, the marks have stopped and the functions are back, so the window must be dropped. */
  confirmImports: () => Promise<boolean>
}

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
 * Replaces three functions of `bun:test` for the window: `onTestFinished` registers its callback outside the marks' async context, and `beforeAll` and `afterAll` register, right before each hook of the test file, the guard that closes a window that a failed `afterEach` hook left open.
 *
 * Why `onTestFinished`: Bun 1.4.5 misreads how many parameters a callback takes that is registered in an async context, and then waits for a `done` call that never comes, so a test whose `onTestFinished` runs in another timer's work (a listener of the test that a timer of the file calls, for example) would never end.
 * Why `beforeAll` and `afterAll`: when an `afterEach` hook of the test file fails, Bun 1.4.5 skips the preload's `afterEach` and the test's `onTestFinished` callbacks, so nothing of the bootstrap's runs before the file's next `beforeAll` or `afterAll` hook, which Bun runs in a scope in the order they were registered: the guard registered right before a hook runs right before it (/gstack-ship pass 1, Codex structured review).
 * A `bun:test` without `onTestFinished` has none that the test could call in another timer's work, and keeps its other functions replaced.
 * Each replacement assigns the result of the call it makes and returns it afterwards, so no call is in tail position: Bun's engine drops a tail call's frame, and its debugger then shows Codebook's frame below the test's later, unrelated calls, as it did after every `onTestFinished` call (Bun 1.4.5, /gstack-ship pass 1, red team).
 * Called once, at preload, by {@link keepTestWindow}, after the window's own hooks were registered.
 * @param bunTest - The `bun:test` module.
 * @param marks - The marks of the timers' work.
 * @param closeLeftOpenWindow - The guard.
 * @returns The functions replaced; `undefined` when one of them could not be replaced (a `bunfig.toml` preload made it a property that refuses to be set, or one that throws), with those replaced before it put back.
 * @example replaceBunTestFunctions(process.getBuiltinModule('bun:test'), marks, closeLeftOpenWindow) // => three replaced functions under bun test
 */
function replaceBunTestFunctions(
  bunTest: object,
  { runUnmarked }: OtherTimersMarks,
  closeLeftOpenWindow: () => void,
): ReplacedFunction[] | undefined {
  const replaced: ReplacedFunction[] = []
  /** Registers a hook of the test file behind the guard; a registration without a function is refused by Bun in its own words, without the guard. */
  const registerGuarded = (
    register: Parameters<typeof callFunction>[0],
    thisArgument: unknown,
    registration: unknown[],
  ): unknown => {
    let result: unknown
    if (typeof registration[0] === 'function') {
      callFunction(register, thisArgument, [closeLeftOpenWindow])
      result = callFunction(register, thisArgument, registration)
    } else result = callFunction(register, thisArgument, registration)
    return result
  }
  const calls = {
    onTestFinished: (
      register: Parameters<typeof callFunction>[0],
      thisArgument: unknown,
      registration: unknown[],
    ): unknown => {
      let result: unknown
      runUnmarked(() => {
        result = callFunction(register, thisArgument, registration)
      })
      return result
    },
    beforeAll: registerGuarded,
    afterAll: registerGuarded,
  }
  try {
    const areReplaced = Object.entries(calls).every(([name, call]) => {
      const installed = replaceFunction(bunTest, name, call, new Map())
      if (installed !== undefined) replaced.push(installed)
      // Only onTestFinished may be missing: the hold and the window registered the other two.
      return (
        installed !== undefined ||
        (name === 'onTestFinished' &&
          typeof Reflect.get(bunTest, name) !== 'function')
      )
    })
    if (areReplaced) return replaced
  } catch {
    // A module property that throws when it is set refuses the replacement as one that keeps its function does.
  }
  restoreFunctions(replaced)
  return undefined
}

/**
 * Tells whether the test file imports the functions of `bun:test` that the bootstrap replaced: the module that a dynamic `import()` returns once the test file loaded is the one its import declarations bound.
 * Why it exists: Bun 1.4.5 makes that module from `bun:test`'s functions the first time a file imports it, so a `bunfig.toml` test preload that imports `bun:test` before the bootstrap loads hands every later import Bun's own functions, not the replacements (/gstack-ship pass 1, Codex outside voice); `require('bun:test')` reads the module object, which holds them.
 * Called by the check of {@link keepTestWindow}, from the hold's `beforeAll`, once the test file loaded and before any test runs.
 * @param replaced - The functions the bootstrap replaced.
 * @returns `true` when the module holds every replacement; `false` when one is Bun's own, or the import failed.
 * @example await importsReplacedFunctions(replaced) // => false once a bunfig.toml preload ran `import { expect } from 'bun:test'`
 */
async function importsReplacedFunctions(
  replaced: readonly ReplacedFunction[],
): Promise<boolean> {
  try {
    const imported: unknown = await import(BUN_TEST_MODULE)
    return (
      typeof imported === 'object' &&
      imported !== null &&
      replaced.every(
        ({ name, replacement }) => Reflect.get(imported, name) === replacement,
      )
    )
  } catch {
    return false
  }
}

/**
 * Keeps the cited test's window in a preload `beforeEach` and `afterEach`: open from the first, which also counts the test Bun entered, to the second, so the run can tell at a pause whether the cited test was running; a preload `afterAll` writes the count into the file the run's release named once the tests ended.
 *
 * Why it exists: a `beforeAll` or `afterAll` hook of the test file, or of a describe, can run a declared stop's line while Bun's report still shows that the cited test passed, and such a pause must not count as the test's observation. Bun runs the preload's `beforeEach` before the test file's own and its `afterEach` after the file's own (Bun 1.4.5), so the file's `beforeEach` and `afterEach` run inside the window and its `beforeAll` and `afterAll` outside it. A working folder's `bunfig.toml` test preload loads before this one, so its global `beforeEach` runs before the window opens and its `afterEach` inside it (Bun 1.4.5, Cycle 0156 /gstack-ship pass 3, red team): a pause in that `beforeEach` is outside the cited test too.
 * Work that another timer started can run while the window is open, such as a timer that the test file set while it loaded: the window's `read` answers it as outside the test ({@link markOtherTimersWork}, Cycle 0157, crf#08). A test that itself began in such work (that timer calls the `done` of the test's earlier attempt with an error, or throws in it, and Bun 1.4.5 enters the next attempt within that call) reads as that work does, so `read` then answers nothing and the run attributes no stop to the test; so does work that the marks cannot tell from another timer's, such as the test's continuation that runs inside such a timer's callback once that callback ran the event loop (/gstack-ship pass 1). An `onTestFinished` callback registered in such work is registered outside the marks' context, since Bun would never end it otherwise.
 * The count at the end exists because Bun's report shows a test that its `retry` or `repeats` option ran again as one test case with its last attempt's result: each attempt enters the test once more, so the run learns from the count that Bun ran the test again (Cycle 0156 /gstack-ship pass 3). Bun runs the preload's `afterAll` after the test file's own (Bun 1.4.5). When an `afterEach` hook of the file fails, Bun skips the preload's, and the test's `onTestFinished` callbacks too, so the window stays open until the guard registered before the file's next `beforeAll` or `afterAll` hook closes it ({@link replaceBunTestFunctions}): a pause there reads outside the test, and no count is written, so the run attributes none of its stops (Cycle 0157, review round and /gstack-ship pass 1).
 * The window is kept only while the bootstrap can make sure of three functions of `bun:test`: it replaces them at preload, and the check it returns confirms, once the test file loaded, that the test file imports the replacements. Otherwise the marks stop, so no callback can register an `onTestFinished` callback in their context, which Bun would never end, and the run reads no window.
 * When it runs: once, at preload, from {@link holdTestsUntilReleased}, after the hold's `beforeAll` was registered; the hooks then run around every test Bun runs, and the `afterAll` once after the last.
 *
 * @param bunTest - The `bun:test` module, `undefined` outside Bun.
 * @param entriesFile - Gives the file the run's release named for the count; `undefined` while the hold was not released with one, and then no count is written.
 * @returns The window the hooks keep, with the check of the test file's imports ({@link TestWindowKeeper}); `undefined` when Bun refused one of the hooks, or a timer function or one of the three functions of `bun:test` could not be replaced, so the run reads no window and attributes no stop of the run to the cited test.
 * @example
 * ```ts
 * keepTestWindow(bunTest, () => entriesFile)?.testWindow // => { insideTest: false, testsEntered: 0, read }; { insideTest: true, testsEntered: 1, read } while the first test runs; the release's file holds '2' once a test that ran twice ended
 * ```
 */
function keepTestWindow(
  bunTest: object | undefined,
  entriesFile: () => string | undefined,
): TestWindowKeeper | undefined {
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const marks = markOtherTimersWork(testWindow)
  // Without the marks a pause in another timer's work would read as the cited test's, so no window is kept.
  if (marks === undefined) return undefined
  const { isOtherTimersWork, isOwnerUnknown } = marks
  /** Whether the running test itself began in another timer's work, which its own work then reads as. */
  let beganInOtherWork = false
  /** Whether a window stayed open past its test, since an `afterEach` hook of the file failed and Bun skipped the preload's. */
  let wasLeftOpen = false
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
      // A hold never released with a file let no stop pause that the run could attribute, and a window an afterEach hook's failure left open told no pause after the test from the test's own until the guard closed it.
      if (file === undefined || testWindow.insideTest || wasLeftOpen) return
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
  // Registered after the window's own hooks, so the preload's hooks get Bun's own functions; a beforeAll or afterAll hook runs while no test does.
  const replaced =
    areRegistered && bunTest !== undefined
      ? replaceBunTestFunctions(bunTest, marks, function closeLeftOpenWindow() {
          wasLeftOpen ||= testWindow.insideTest
          testWindow.insideTest = false
        })
      : undefined
  // A hook Bun refused leaves a window that could open without closing, or a count never written, and a function the bootstrap could not replace leaves a hook it cannot guard or a callback Bun would never end, so none is kept.
  if (replaced === undefined) {
    marks.stop()
    return undefined
  }
  return {
    testWindow: Object.assign(testWindow, {
      read: (): BunTestWindow | undefined =>
        testWindow.insideTest && (beganInOtherWork || isOwnerUnknown())
          ? undefined
          : {
              insideTest: testWindow.insideTest && !isOtherTimersWork(),
              testsEntered: testWindow.testsEntered,
            },
    }),
    confirmImports: async () => {
      const isConfirmed = await importsReplacedFunctions(replaced)
      // A test file that imports Bun's own functions could register a callback in the marks' context, which Bun would never end, or a hook the guard misses.
      if (!isConfirmed) {
        marks.stop()
        restoreFunctions(replaced)
      }
      return isConfirmed
    },
  }
}

/**
 * Holds the test file's tests in a preload `beforeAll` until the debugger releases them, and keeps the hold under the run's own global name ({@link bunTestHoldGlobalName}), not enumerable, so the test's code neither lists nor sets it. The hold also keeps the cited test's window ({@link keepTestWindow}), whose count of the tests Bun entered is written into the file the release names once the tests ended.
 *
 * Why it exists: Bun has no paused entry like Node's `--inspect-brk`, and a stop armed before Bun loads its file can silently never pause ("Breakpoint for given location already exists", Cycle 0156 probe). The hook runs once Bun has loaded the test file and the library code it imports, before its first test: the run arms the first declared stop then, and calls the hold's `release` through the debugger once the stop is verified.
 * When it runs: once, at preload, in the launched process, after the debugger attached. `bun test` exposes its hooks through `bun:test`, which is read with `process.getBuiltinModule` so the bundle imports no module Node lacks. Outside `bun test` nothing is held and no hold is installed: Node has no `bun:test`, and Bun's `bun run` has it but refuses its hooks.
 * The wait is a promise the release settles, never a timer: a test file that installs fake timers while it loads cannot stop the release, and the test's own timeout (`--timeout`) still bounds a hold nobody releases.
 * Before the hold reads as reached, the hook confirms that the loaded test file imports the functions of `bun:test` that the window needs replaced, and drops the window otherwise ({@link keepTestWindow}), so the run never reads a window that check refused.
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
  /** The window kept from the preload on, set once the hook below is registered. */
  let keeper: TestWindowKeeper | undefined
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
    async function holdUntilReleased(): Promise<void> {
      // The test file has loaded and no test has run, so nothing is marked yet: a window the check refuses is dropped before the run can read it.
      if (keeper !== undefined && !(await keeper.confirmImports()))
        hold.testWindow = undefined
      hold.reached = true
      await released
    },
  )
  // No test runs in Node or outside `bun test`, so there is none to hold.
  if (!isHeld) return
  keeper = keepTestWindow(bunTest, () => entriesFile)
  hold.testWindow = keeper?.testWindow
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
