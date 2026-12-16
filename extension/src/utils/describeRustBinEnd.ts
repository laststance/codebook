import type { RustBinEndEntry } from '../rustBinHistorySchemas'

import {
  describeRustEndFailureHeadline,
  rustStopsNotReachedNote,
} from './rustHistoryShared'

/** Fields of a `rust-bin` `end` entry needed to word its headline and region. */
type RustBinEndWords = Pick<
  RustBinEndEntry,
  'kind' | 'exitCode' | 'failure' | 'stopsNotReached'
>

/**
 * Formats a concise single-line headline for how a recorded `rust-bin` run ended.
 * Called through {@link describeRunEndHeadline} and {@link describeRustBinEndRegion}.
 *
 * @param end - Recorded `rust-bin` `end` entry.
 * @returns Short outcome headline (`Exited with code 0`, `Stopped by Codebook before the binary exited`, or `Run failed: …`).
 * @example describeRustBinEndHeadline({ kind: 'exited', exitCode: 2 }) // => 'Exited with code 2'
 */
export function describeRustBinEndHeadline(
  end: Pick<RustBinEndWords, 'kind' | 'exitCode' | 'failure'>,
): string {
  if (end.kind === 'failed') return describeRustEndFailureHeadline(end.failure)
  if (end.kind === 'stopped')
    return 'Stopped by Codebook before the binary exited'
  return end.exitCode === null || end.exitCode === undefined
    ? 'Exited without an exit code'
    : `Exited with code ${end.exitCode}`
}

/**
 * Formats the Application pane's end region for a recorded `rust-bin` replay once the playhead reaches `end`.
 * Called through {@link describeRunEndRegion}.
 *
 * @param end - Recorded `rust-bin` `end` entry.
 * @returns State headline and optional stops-not-reached note.
 * @example describeRustBinEndRegion({ kind: 'exited', exitCode: 0, stopsNotReached: [1] }) // => { state: 'Exited with code 0', note: 'Stops not reached: 2.' }
 */
export function describeRustBinEndRegion(end: RustBinEndWords): {
  state: string
  note?: string
} {
  const note = rustStopsNotReachedNote(end.stopsNotReached)
  return {
    state: describeRustBinEndHeadline(end),
    ...(note ? { note } : {}),
  }
}
