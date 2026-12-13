import {
  RUST_TEST_END_FAILURE_CODES,
  RUST_TEST_FAILURE_REASONS,
} from '../constants'
import type {
  RustTestEndEntry,
  RustTestFailureReport,
} from '../rustTestHistorySchemas'

/** One of the error codes a rust-test `end` may name. */
type RecordedFailureCode = (typeof RUST_TEST_END_FAILURE_CODES)[number]
/** One of the reason words a rust-test `end` may name. */
type RecordedFailureReason = (typeof RUST_TEST_FAILURE_REASONS)[number]

/** Tells whether a code is one a rust-test `end` may name. */
function isRecordedFailureCode(code: string): code is RecordedFailureCode {
  return RUST_TEST_END_FAILURE_CODES.some((known) => known === code)
}

/** Tells whether a reason is one a rust-test `end` may name. */
function isRecordedFailureReason(
  reason: string,
): reason is RecordedFailureReason {
  return RUST_TEST_FAILURE_REASONS.some((known) => known === reason)
}

/**
 * Reduces a rust-test run's failure to what its history may keep: the error code when it is one of {@link RUST_TEST_END_FAILURE_CODES}, the reason when it is one of {@link RUST_TEST_FAILURE_REASONS}; anything else is left out, so no free text (a message, a path) reaches the `end` entry.
 * Called by {@link RustTestHistorySinkImpl.end} for the run's own `failed` end and by {@link RustTestHistoryWriter.seal} for the `failed` end it derives from the service's cause.
 * @param failure - The failure as the run's error carries it.
 * @returns The failure the `end` entry keeps; `{}` when neither word is known.
 * @example
 * recordRustTestFailure({ code: 'RUST_TEST_FAILED', reason: 'run-deadline' }) // => { code: 'RUST_TEST_FAILED', reason: 'run-deadline' }
 * recordRustTestFailure({ code: 'RUNTIME_FAILED', reason: '/Users/ada/x' }) // => {}
 */
export function recordRustTestFailure(
  failure: RustTestFailureReport,
): NonNullable<RustTestEndEntry['failure']> {
  const { code, reason } = failure
  return {
    ...(isRecordedFailureCode(code) ? { code } : {}),
    ...(reason !== undefined && isRecordedFailureReason(reason)
      ? { reason }
      : {}),
  }
}
