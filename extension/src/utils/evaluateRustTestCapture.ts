import { RUST_TEST_HISTORY_REASON_CODES as CODES } from '../constants'
import type { NodeServerSealReason } from '../nodeServerHistorySchemas'
import type {
  RustTestEndEntry,
  RustTestHistoryEntry,
  RustTestHistoryHeader,
} from '../rustTestHistorySchemas'

import type { NodeServerCaptureFacts } from './evaluateNodeServerCapture'
import {
  evaluateRustCommonCapture,
  evaluateRustEndGap,
} from './rustHistoryShared'

/**
 * Words how a Rust test run ended when its end is a gap in the capture: stopped before the test exited, failed with the run's own error, or exited with a verdict libtest's output could not confirm.
 * @param end - The journal's `end` entry.
 * @returns The reason, or `undefined` when the test exited with a confirmed verdict (a failing test is an observed result, never a gap).
 * @example endReason({ kind: 'stopped', … })?.code // => 'RUST_TEST_HISTORY_RUN_STOPPED'
 */
function endReason(end: RustTestEndEntry): NodeServerSealReason | undefined {
  if (end.kind === 'stopped')
    return {
      code: CODES.runStopped,
      params: {},
      text: 'The run was stopped before the test ended on its own.',
    }
  if (end.kind === 'failed') return runFailedReason(end.failure ?? {})
  return end.verdict?.outcome === 'unverified'
    ? verdictUnverifiedReason(end.verdict.reason)
    : undefined
}

/**
 * The reason of a run that failed on its own error, naming its code and reason word, or `unknown` for a word the history left out.
 * @param failure - The `end` entry's failure.
 * @returns The `runFailed` reason.
 * @example runFailedReason({ code: 'RUST_TEST_FAILED' }).params // => { code: 'RUST_TEST_FAILED', reason: 'unknown' }
 */
function runFailedReason(
  failure: NonNullable<RustTestEndEntry['failure']>,
): NodeServerSealReason {
  const code = failure.code ?? 'unknown'
  const reason = failure.reason ?? 'unknown'
  return {
    code: CODES.runFailed,
    params: { code, reason },
    text: `The run failed with ${code} (reason ${reason}) before the test ended on its own.`,
  }
}

/**
 * The reason of a verdict libtest's output could not confirm, its text the verdict's own reason.
 * @param verdictReason - The verdict's reason sentence, absent when libtest gave none.
 * @returns The `verdictUnverified` reason.
 * @example verdictUnverifiedReason(undefined).params // => { reason: 'libtest gave no reason' }
 */
function verdictUnverifiedReason(
  verdictReason: string | undefined,
): NodeServerSealReason {
  const reason = verdictReason ?? 'libtest gave no reason'
  return {
    code: CODES.verdictUnverified,
    params: { reason },
    text: `The test's result could not be verified: ${reason}`,
  }
}

export function evaluateRustTestCapture(
  header: Pick<RustTestHistoryHeader, 'declaredStops'>,
  entries: readonly RustTestHistoryEntry[],
  facts: NodeServerCaptureFacts = {},
): NodeServerSealReason[] {
  return [
    ...evaluateRustEndGap(
      entries,
      facts,
      endReason,
      CODES.endMissing,
      'The recording ended before the test ended.',
    ),
    ...evaluateRustCommonCapture(
      header,
      entries,
      facts,
      CODES,
      "Cargo's resolved package and target were not recorded.",
    ),
  ]
}
