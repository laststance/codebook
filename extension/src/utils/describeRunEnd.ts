import type { NodeScriptEndEntry } from '../nodeScriptHistorySchemas'
import type { RustTestEndEntry } from '../rustTestHistorySchemas'

import {
  describeScriptEndHeadline,
  describeScriptEndRegion,
} from './describeNodeScriptEndRegion'
import {
  describeRustTestEndHeadline,
  describeRustTestEndRegion,
} from './describeRustTestEnd'

/** The `end` entry that closes a replay with no request: a script run's or a Rust test run's. */
type RunEndEntry = NodeScriptEndEntry | RustTestEndEntry

/**
 * Words how a recorded run ended in one short line, with the script's words for a script end and the Rust test's for a Rust end; a Rust end is the one that lists `stopsNotReached`.
 * Called by the server-shaped replay words ({@link describeServerPosition}, {@link describeServerAnswer}, {@link describeServerEventRow}).
 * @param end - The run's `end` entry.
 * @returns The headline in the run's own words.
 * @example
 * describeRunEndHeadline(scriptEnd) // => 'Exited with code 0'
 * describeRunEndHeadline(rustEnd) // => 'Test passed · exit code 0'
 */
export function describeRunEndHeadline(end: RunEndEntry): string {
  return 'stopsNotReached' in end
    ? describeRustTestEndHeadline(end)
    : describeScriptEndHeadline(end)
}

/**
 * Words the Application pane's end region (and an end row's body) once a replay reaches the run's end, in the run's own words.
 * Called by {@link describeServerEventRow} and {@link projectServerApplication}.
 * @param end - The run's `end` entry.
 * @returns The state line and the note under it, absent when the end has nothing to add.
 * @example describeRunEndRegion(rustEnd) // => { state: 'Test failed · exit code 101', note: 'libtest counted 0 passed, 1 failed, 0 ignored.' }
 */
export function describeRunEndRegion(end: RunEndEntry): {
  state: string
  note?: string
} {
  return 'stopsNotReached' in end
    ? describeRustTestEndRegion(end)
    : describeScriptEndRegion(end)
}
