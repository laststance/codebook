import {
  RUST_BIN_END_FAILURE_CODES,
  RUST_BIN_FAILURE_REASONS,
} from '../constants'
import type { RustBinEndEntry } from '../rustBinHistorySchemas'
import type { RustBinFailureReport } from '../rustBinRuntimeTypes'

import { recordKnownRustFailure } from './rustHistoryShared'

/**
 * Reduces a `rust-bin` run failure to allowlisted error code and reason words only so no free text or private path reaches `events.jsonl`.
 * Called by `RustBinHistorySinkImpl.end` and `RustBinHistoryWriter.seal`.
 *
 * @param failure - Raw failure code and optional reason word from a `StudyError`.
 * @returns Reduced failure object containing only allowlisted tokens.
 * @example recordRustBinFailure({ code: 'RUST_BIN_FAILED', reason: 'run-deadline' }) // => { code: 'RUST_BIN_FAILED', reason: 'run-deadline' }
 */
export function recordRustBinFailure(
  failure: RustBinFailureReport,
): NonNullable<RustBinEndEntry['failure']> {
  return recordKnownRustFailure(
    failure,
    RUST_BIN_END_FAILURE_CODES,
    RUST_BIN_FAILURE_REASONS,
  )
}
