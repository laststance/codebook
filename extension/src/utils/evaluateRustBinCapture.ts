import { RUST_BIN_HISTORY_REASON_CODES as CODES } from '../constants'
import type { NodeServerSealReason } from '../nodeServerHistorySchemas'
import type {
  RustBinEndEntry,
  RustBinHistoryEntry,
  RustBinHistoryHeader,
} from '../rustBinHistorySchemas'

import type { NodeServerCaptureFacts } from './evaluateNodeServerCapture'
import {
  evaluateRustCommonCapture,
  evaluateRustEndGap,
} from './rustHistoryShared'

/** Formats the capture gap reason for a `rust-bin` `end` entry when the binary did not exit naturally. */
function endReason(end: RustBinEndEntry): NodeServerSealReason | undefined {
  if (end.kind === 'stopped')
    return {
      code: CODES.runStopped,
      params: {},
      text: 'The run was stopped before the binary exited on its own.',
    }
  if (end.kind === 'failed') {
    const code = end.failure?.code ?? 'unknown'
    const reason = end.failure?.reason ?? 'unknown'
    return {
      code: CODES.runFailed,
      params: { code, reason },
      text: `The run failed with ${code} (reason ${reason}) before the binary exited on its own.`,
    }
  }
  // Both zero and non-zero natural exits from DAP `exited` are complete observed results.
  return undefined
}

/**
 * Evaluates all capture gaps of a `rust-bin` history as structured reasons.
 * Both exit `0` and non-zero natural exits (`kind: 'exited'`) count as complete observed endings; stops, run failures, unreached declared stops, unpresentable snapshots, unavailable sources/values, and writer/output bounds produce structured partial reasons.
 * Called by `RustBinHistoryWriter` when sealing and `rustBinStorageDescriptor` when summarizing.
 *
 * @param header - History header containing `declaredStops`.
 * @param entries - Journal entries in sequence order.
 * @param facts - Closing facts from the writer or store.
 * @returns Every capture gap reason (empty when capture is complete).
 * @example evaluateRustBinCapture(header, entries, {}) // => []
 */
export function evaluateRustBinCapture(
  header: Pick<RustBinHistoryHeader, 'declaredStops'>,
  entries: readonly RustBinHistoryEntry[],
  facts: NodeServerCaptureFacts = {},
): NodeServerSealReason[] {
  return [
    ...evaluateRustEndGap(
      entries,
      facts,
      endReason,
      CODES.endMissing,
      'The recording ended before the binary exited.',
    ),
    ...evaluateRustCommonCapture(
      header,
      entries,
      facts,
      CODES,
      "Cargo's resolved package and binary were not recorded.",
    ),
  ]
}
