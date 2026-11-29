import type { NodeServerStopTarget } from '../nodeServerDebugger'

/** Why a stop armed late on Bun can stay unverified, the part of the sentence every kind of run shares: it ends where a run names the code that is not loaded yet. */
const MODULE_ENTRY_CAUSE =
  "On Bun the first line a module can pause at (in a module that only declares functions, the first statement of its first function) holds the debugger's own module-entry breakpoint, and code that is not loaded yet"

/** What a Bun run waited for before it armed its stops, what it held back when a stop did not bind, and the recovery, per kind of run. */
const UNBOUND_MOMENT_OF = {
  server: `once the server listened, so the request was not sent. ${MODULE_ENTRY_CAUSE} cannot be armed. Declare the stop on another line of the same function, then start a new run.`,
  test: `once the test file had loaded, so the test was not run on. ${MODULE_ENTRY_CAUSE} (a module the test loads later) cannot be armed. Declare the stop on another line of the same function, or in code the test file loads, then start the test again with a new key.`,
} as const

/**
 * Words the failure of a Bun run whose declared stop the debugger left unverified after the late arming, so the chat can declare another line before anything runs on.
 *
 * Why it exists: a Bun run arms its stops late, a server run once the server listens and a test run once the test file has loaded (the test bootstrap's hold), when the modules the request or the test runs are loaded, so a stop still unverified then never binds. js-debug keeps its own module-entry breakpoint on the first line Bun can pause at in each module that holds a stop (in a module whose top level only declares functions, the first statement of its first function), and a second breakpoint on that exact place is never verified (Cycle 0152 Task 6 in Cursor: a stop on `const greeting = …`, the first statement of `greet`).
 * Called by `NodeProcessRun.armDeferredStops` when an armed stop of a server run has no bound line, and by `OwnedNodeTestRun` when a stop of an `adapter: "bun-test"` run does not verify.
 *
 * @param stop - The declared stop that did not bind.
 * @param run - The kind of run: `server` (the request was not sent) or `test` (the test was not run on); a server run unless named.
 * @returns The sentence that names the stop (one-based, as the run's other sentences count stops), the cause and the recovery.
 * @example
 * unboundBunStopText({ declaredStopIndex: 1, path: 'src/greeting.ts', line: 2 })
 * // => 'Declared stop 2 at src/greeting.ts:2 did not bind on Bun: the debugger verified no breakpoint on that line once the server listened, …'
 * unboundBunStopText({ declaredStopIndex: 0, path: 'src/slug.ts', line: 3 }, 'test')
 * // => 'Declared stop 1 at src/slug.ts:3 did not bind on Bun: the debugger verified no breakpoint on that line once the test file had loaded, so the test was not run on. …'
 */
export function unboundBunStopText(
  stop: Pick<NodeServerStopTarget, 'declaredStopIndex' | 'path' | 'line'>,
  run: keyof typeof UNBOUND_MOMENT_OF = 'server',
): string {
  return `Declared stop ${stop.declaredStopIndex + 1} at ${stop.path}:${stop.line} did not bind on Bun: the debugger verified no breakpoint on that line ${UNBOUND_MOMENT_OF[run]}`
}
