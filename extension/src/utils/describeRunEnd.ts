import type { NodeScriptEndEntry } from '../nodeScriptHistorySchemas'
import type { RustBinEndEntry } from '../rustBinHistorySchemas'
import type { RustTestEndEntry } from '../rustTestHistorySchemas'

import {
  describeScriptEndHeadline,
  describeScriptEndRegion,
} from './describeNodeScriptEndRegion'
import {
  describeRustBinEndHeadline,
  describeRustBinEndRegion,
} from './describeRustBinEnd'
import {
  describeRustTestEndHeadline,
  describeRustTestEndRegion,
} from './describeRustTestEnd'

/** The `end` entry that closes a replay with no request: a script, Rust test, or Rust binary run's. */
type RunEndEntry = NodeScriptEndEntry | RustTestEndEntry | RustBinEndEntry

/** Profile hint distinguishing stopped/failed `rust-bin` ends from `rust-test` ends. */
type RunEndProfile = 'node-server' | 'node-script' | 'rust-test' | 'rust-bin'

/** Identifies a `rust-bin` end entry either from its profile hint or its unique `exitCode` + `stopsNotReached` shape. */
function isRustBinEnd(
  end: RunEndEntry,
  profile?: RunEndProfile,
): end is RustBinEndEntry {
  if (profile === 'rust-bin') return 'stopsNotReached' in end
  if (profile === 'rust-test') return false
  return 'stopsNotReached' in end && !('verdict' in end) && 'exitCode' in end
}

/**
 * Words how a recorded run ended in one short line, dispatching to the script, Rust test, or Rust binary wording.
 * Called by the server-shaped replay words ({@link describeServerPosition}, {@link describeServerAnswer}, {@link describeServerEventRow}).
 *
 * @param end - The run's `end` entry.
 * @param profile - Optional replay header profile so stopped/failed Rust binary ends use binary wording.
 * @returns The headline in the run's own words.
 * @example describeRunEndHeadline(rustBinEnd, 'rust-bin') // => 'Exited with code 0'
 */
export function describeRunEndHeadline(
  end: RunEndEntry,
  profile?: RunEndProfile,
): string {
  if (isRustBinEnd(end, profile)) return describeRustBinEndHeadline(end)
  return 'stopsNotReached' in end
    ? describeRustTestEndHeadline(end)
    : describeScriptEndHeadline(end)
}

/**
 * Words the Application pane's end region (and an end row's body) once a replay reaches the run's end, in the run's own words.
 * Called by {@link describeServerEventRow} and {@link projectServerApplication}.
 *
 * @param end - The run's `end` entry.
 * @param profile - Optional replay header profile so stopped/failed Rust binary ends use binary wording.
 * @returns The state line and the note under it, absent when the end has nothing to add.
 * @example describeRunEndRegion(rustBinEnd, 'rust-bin') // => { state: 'Exited with code 0' }
 */
export function describeRunEndRegion(
  end: RunEndEntry,
  profile?: RunEndProfile,
): {
  state: string
  note?: string
} {
  if (isRustBinEnd(end, profile)) return describeRustBinEndRegion(end)
  return 'stopsNotReached' in end
    ? describeRustTestEndRegion(end)
    : describeScriptEndRegion(end)
}
