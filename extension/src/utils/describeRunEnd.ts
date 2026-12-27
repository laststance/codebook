import type { BashScriptEndEntry } from '../bashScriptHistorySchemas'
import type { NodeScriptEndEntry } from '../nodeScriptHistorySchemas'
import type { PhpTestEndEntry } from '../phpTestHistorySchemas'
import type { RustBinEndEntry } from '../rustBinHistorySchemas'
import type { RustTestEndEntry } from '../rustTestHistorySchemas'
import type { SwiftTestEndEntry } from '../swiftTestHistorySchemas'

import {
  describeBashScriptEndHeadline,
  describeBashScriptEndRegion,
} from './describeBashScriptEnd'
import {
  describeScriptEndHeadline,
  describeScriptEndRegion,
} from './describeNodeScriptEndRegion'
import {
  describePhpTestEndHeadline,
  describePhpTestEndRegion,
} from './describePhpTestEnd'
import {
  describeRustBinEndHeadline,
  describeRustBinEndRegion,
} from './describeRustBinEnd'
import {
  describeRustTestEndHeadline,
  describeRustTestEndRegion,
} from './describeRustTestEnd'
import {
  describeSwiftTestEndHeadline,
  describeSwiftTestEndRegion,
} from './describeSwiftTestEnd'

/** The `end` entry that closes a replay with no request: a script, Rust test, Rust binary, Swift test, Bash script or PHP test run's. */
type RunEndEntry =
  | NodeScriptEndEntry
  | RustTestEndEntry
  | RustBinEndEntry
  | SwiftTestEndEntry
  | BashScriptEndEntry
  | PhpTestEndEntry

/** Profile hint distinguishing stopped/failed `rust-bin`, `swift-test`, `bash-script` and `php-test` ends from `rust-test` ends. */
type RunEndProfile =
  | 'node-server'
  | 'node-script'
  | 'rust-test'
  | 'rust-bin'
  | 'swift-test'
  | 'bash-script'
  | 'php-test'

/** Identifies a `rust-bin` end entry either from its profile hint or its unique `exitCode` + `stopsNotReached` shape. */
function isRustBinEnd(
  end: RunEndEntry,
  profile?: RunEndProfile,
): end is RustBinEndEntry {
  if (profile === 'rust-bin') return 'stopsNotReached' in end
  if (
    profile === 'rust-test' ||
    profile === 'swift-test' ||
    profile === 'bash-script' ||
    profile === 'php-test'
  )
    return false
  return 'stopsNotReached' in end && !('verdict' in end) && 'exitCode' in end
}

/** Identifies a `swift-test` end entry from its profile hint, or from the `result` only such an end carries. */
function isSwiftTestEnd(
  end: RunEndEntry,
  profile?: RunEndProfile,
): end is SwiftTestEndEntry {
  return profile === 'swift-test' ? 'stopsNotReached' in end : 'result' in end
}

/** Identifies a `bash-script` end entry from its profile hint, or from the expected exit code only its `result` carries. */
function isBashScriptEnd(
  end: RunEndEntry,
  profile?: RunEndProfile,
): end is BashScriptEndEntry {
  if (profile !== undefined)
    return profile === 'bash-script' && 'stopsNotReached' in end
  return (
    'result' in end &&
    end.result !== undefined &&
    'expectedExitCode' in end.result
  )
}

/** Identifies a `php-test` end entry, by its profile hint alone: its `result` has the shape of a Bash script's. */
function isPhpTestEnd(
  end: RunEndEntry,
  profile?: RunEndProfile,
): end is PhpTestEndEntry {
  return profile === 'php-test' && 'stopsNotReached' in end
}

/**
 * Words how a recorded run ended in one short line, dispatching to the script, Rust test, Rust binary, Swift test, Bash script or PHP test wording.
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
  if (isPhpTestEnd(end, profile)) return describePhpTestEndHeadline(end)
  if (isBashScriptEnd(end, profile)) return describeBashScriptEndHeadline(end)
  if (isSwiftTestEnd(end, profile)) return describeSwiftTestEndHeadline(end)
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
  if (isPhpTestEnd(end, profile)) return describePhpTestEndRegion(end)
  if (isBashScriptEnd(end, profile)) return describeBashScriptEndRegion(end)
  if (isSwiftTestEnd(end, profile)) return describeSwiftTestEndRegion(end)
  if (isRustBinEnd(end, profile)) return describeRustBinEndRegion(end)
  return 'stopsNotReached' in end
    ? describeRustTestEndRegion(end)
    : describeScriptEndRegion(end)
}
