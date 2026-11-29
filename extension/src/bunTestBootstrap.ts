// Preloaded by Bun for an `adapter: "bun-test"` node-test run (`bun test --no-install --preload <this file> … ./<test file>`, launched by `launchNodeTest`).
// It must stay free of extension imports: Bun loads it into the learner's test process before the test file. It imports only the inspector preload it shares with the server's bootstrap, which imports only Node's built-in modules, and the hold's names, which import nothing.
import {
  claimLaunchedProcess,
  openInspectorAndWait,
} from './runtimeSupport/bunInspectorPreload'
import {
  BUN_TEST_HOLD_TOKEN_VARIABLE,
  bunTestHoldGlobalName,
  type BunTestHold,
} from './runtimeSupport/bunTestHold'

/** The environment variable that names the one process this bootstrap opened an inspector in; a child the test starts through `node:child_process` (a `fork()` too) inherits it and so recognises it is not that process. `Bun.spawn` or `Bun.spawnSync` without `env`, and a global `Worker`, get the environment Bun started with instead, which lacks it (Bun 1.4.5); none of them runs this bootstrap anyway, since `bun test` hands its `--preload` to no child and no Worker. It differs from the server bootstrap's, so neither bootstrap mistakes the other's process for its own. */
const INSPECTOR_OWNER_ENV = 'CODEBOOK_BUN_TEST_INSPECTOR_PID'

/** The file name this bootstrap is bundled as; its own `--preload`-style entries are found by it. */
const BOOTSTRAP_FILE_NAME = 'bunTestBootstrap.js'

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
 * Holds the test file's tests in a preload `beforeAll` until the debugger releases them, and keeps the hold under the run's own global name ({@link bunTestHoldGlobalName}), not enumerable, so the test's code neither lists nor sets it.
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
  const released = new Promise<void>((resolve) => {
    releaseTests = resolve
  })
  const hold: BunTestHold = {
    reached: false,
    release: () => {
      releaseTests?.()
    },
  }
  const bunTest = process.getBuiltinModule('bun:test')
  const beforeAll: unknown =
    bunTest === undefined ? undefined : Reflect.get(bunTest, 'beforeAll')
  // Node has no `bun:test`, so no test runs there to hold.
  if (typeof beforeAll !== 'function') return
  try {
    Reflect.apply(beforeAll, bunTest, [
      function holdUntilReleased(): Promise<void> {
        hold.reached = true
        return released
      },
    ])
  } catch {
    // Bun outside `bun test` refuses the hook ("Cannot use beforeAll() outside of the test runner.", Bun 1.4.5): no test runs there either, and a throw would end the program before it starts.
    return
  }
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
