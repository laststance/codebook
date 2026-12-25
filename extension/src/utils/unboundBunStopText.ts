import type { NodeServerStopTarget } from '../nodeServerDebugger'

/** Why a stop armed late on Bun can stay unverified, the part of the sentence every kind of run shares: it ends where a run names the code that is not loaded yet. */
const MODULE_ENTRY_CAUSE =
  "On Bun the first line a module can pause at (in a module that only declares functions, the first statement of its first function) holds the debugger's own module-entry breakpoint, and code that is not loaded yet"

/** The cause and the lines that work, for a test run's stop: the part of its sentence that is the same for every stop. */
const TEST_UNBOUND_CAUSE = `${MODULE_ENTRY_CAUSE} (a module the test loads later) cannot be armed. Declare the stop on another line of the same function, or in code the test file loads`

/** The kinds of Bun run whose stops are armed late: a server run, a test run, or a script run. */
type LateArmedRun = 'server' | 'test' | 'script'

/**
 * Words the moment a Bun run armed a declared stop, with what it held back and the recovery, for {@link unboundBunStopText}.
 * A server run arms every stop once the server listened. A test run arms its first stop once the test file had loaded (the test bootstrap's hold) and is not run on without it; it arms each later stop while the test is paused at an earlier one, and goes on without that stop. A script run arms every stop once its gated file loaded.
 * @param stop - The declared stop that did not bind.
 * @param run - The kind of run.
 * @returns The sentence's part from the moment on.
 * @example
 * unboundMomentOf({ declaredStopIndex: 1 }, 'test')
 * // => 'while the test was paused at an earlier declared stop. …'
 */
function unboundMomentOf(
  stop: Pick<NodeServerStopTarget, 'declaredStopIndex'>,
  run: LateArmedRun,
): string {
  if (run === 'server')
    return `once the server listened, so the request was not sent. ${MODULE_ENTRY_CAUSE} cannot be armed. Declare the stop on another line of the same function, then start a new run.`
  if (run === 'script')
    return `once the gated file loaded, so the script was not continued past the gate. ${MODULE_ENTRY_CAUSE} (a module loaded later, such as a dynamic import or require) cannot be armed. If the stop's file loads later, declare the stop in statically imported source; another line of the same function stays in that file and is refused again. Otherwise, declare the stop on another line of the same function. Then start a new run.`
  // Which earlier stop holds the test is not said: the one right before may itself be a stop the debugger could not place.
  return stop.declaredStopIndex === 0
    ? `once the test file had loaded, so the test was not run on. ${TEST_UNBOUND_CAUSE}, then start the test again with a new key.`
    : `while the test was paused at an earlier declared stop. ${TEST_UNBOUND_CAUSE}.`
}

/**
 * Words the failure of a Bun run whose declared stop the debugger left unverified after the late arming, so the chat can declare another line before anything runs on.
 *
 * Why it exists: a Bun run arms its stops late — a server run once the server listens, a script run once its gated file loads, and a test run once the test file has loaded (the test bootstrap's hold) or, for a later stop, during an earlier stop's pause — when the modules the request, script or test runs are loaded, so a stop still unverified then never binds. js-debug keeps its own module-entry breakpoint on the first line Bun can pause at in each module that holds a stop (in a module whose top level only declares functions, the first statement of its first function), and a second breakpoint on that exact place is never verified (Cycle 0152 Task 6 in Cursor: a stop on `const greeting = …`, the first statement of `greet`).
 * Called by `NodeProcessRun.armDeferredStops` when an armed stop of a server run has no bound line, by `NodeProcessRun.armStopsAtBunScriptGate` / `prepareBunScript` when a Bun script stop has no bound line, and by `OwnedNodeTestRun` when a stop of an `adapter: "bun-test"` run does not verify, or no longer does before the test is resumed to it.
 *
 * @param stop - The declared stop that did not bind.
 * @param run - The kind of run: `server` (the request was not sent), `script` (the script was not continued past the gate), or `test` (the test was not run on without its first stop); a server run unless named.
 * @returns The sentence that names the stop (one-based, as the run's other sentences count stops), the moment it was armed, the cause and the recovery.
 * @example
 * unboundBunStopText({ declaredStopIndex: 1, path: 'src/greeting.ts', line: 2 })
 * // => 'Declared stop 2 at src/greeting.ts:2 did not bind on Bun: the debugger verified no breakpoint on that line once the server listened, …'
 * unboundBunStopText({ declaredStopIndex: 0, path: 'src/slug.ts', line: 3 }, 'test')
 * // => 'Declared stop 1 at src/slug.ts:3 did not bind on Bun: the debugger verified no breakpoint on that line once the test file had loaded, so the test was not run on. …'
 * unboundBunStopText({ declaredStopIndex: 1, path: 'src/slug.ts', line: 4 }, 'test')
 * // => 'Declared stop 2 at src/slug.ts:4 did not bind on Bun: the debugger verified no breakpoint on that line while the test was paused at an earlier declared stop. …'
 */
export function unboundBunStopText(
  stop: Pick<NodeServerStopTarget, 'declaredStopIndex' | 'path' | 'line'>,
  run: LateArmedRun = 'server',
): string {
  return `Declared stop ${stop.declaredStopIndex + 1} at ${stop.path}:${stop.line} did not bind on Bun: the debugger verified no breakpoint on that line ${unboundMomentOf(stop, run)}`
}
