import { RUST_TEST_HISTORY_REASON_CODES as CODES } from '../constants'
import type { NodeServerSealReason } from '../nodeServerHistorySchemas'
import type {
  RustTestEndEntry,
  RustTestHistoryEntry,
  RustTestHistoryHeader,
} from '../rustTestHistorySchemas'

import {
  capturedStopReasons,
  closingReasons,
  unreachedStopReasons,
  type NodeServerCaptureFacts,
} from './evaluateNodeServerCapture'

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

/**
 * The reason the journal's end gives, when it is a gap: the run's own end (see {@link endReason}), or no end at all in an interrupted history (no seal, no writer) without a failed append, whose own reason says why instead.
 * @param entries - The journal's entries.
 * @param facts - What the writer or the store knows.
 * @returns The one reason, or none.
 * @example endGapReasons([], { interrupted: true })[0]?.code // => 'RUST_TEST_HISTORY_END_MISSING'
 */
function endGapReasons(
  entries: readonly RustTestHistoryEntry[],
  facts: NodeServerCaptureFacts,
): NodeServerSealReason[] {
  const end = entries.find((entry) => entry.type === 'end')
  if (end) {
    const reason = endReason(end)
    return reason ? [reason] : []
  }
  if (facts.interrupted !== true || facts.appendFailure) return []
  return [
    {
      code: CODES.endMissing,
      params: {},
      text: 'The recording ended before the test ended.',
    },
  ]
}

/**
 * The reason of a journal whose test ran (a stop, or its own exit) without the `target` entry of the Cargo target it ran in; a run that failed or was stopped before the plan resolved one needs none.
 * @param entries - The journal's entries.
 * @returns The one reason, or none.
 * @example targetMissingReasons([stopEntry])[0]?.code // => 'RUST_TEST_HISTORY_TARGET_MISSING'
 */
function targetMissingReasons(
  entries: readonly RustTestHistoryEntry[],
): NodeServerSealReason[] {
  const testRan = entries.some(
    (entry) =>
      entry.type === 'stop' ||
      (entry.type === 'end' && entry.kind === 'exited'),
  )
  if (!testRan || entries.some((entry) => entry.type === 'target')) return []
  return [
    {
      code: CODES.targetMissing,
      params: {},
      text: "Cargo's resolved package and target were not recorded.",
    },
  ]
}

/**
 * Decides what a rust-test history lacks, as structured reasons: the end that was a gap, a launched run without its `target`, declared stops with nothing recorded, unpresentable snapshots, unstored sources, unreadable values and the writer's bounds; the one evaluator behind the seal, the library, Save and the resources.
 * Completeness is read from structure only: a stop whose snapshot lists no Locals, or that has no snapshot, is not presentable; no limitation text decides anything. A failing test with a confirmed exit is a complete capture; an ignored test is partial through the stops it never reached.
 * @param header - The history's header (the declared stops).
 * @param entries - The journal's entries as written.
 * @param facts - What only the writer knows when it seals, or that the store reads the journal as interrupted.
 * @returns Every reason that holds, empty for a complete capture.
 * @example evaluateRustTestCapture(header, entries, {}) // => []
 */
export function evaluateRustTestCapture(
  header: Pick<RustTestHistoryHeader, 'declaredStops'>,
  entries: readonly RustTestHistoryEntry[],
  facts: NodeServerCaptureFacts = {},
): NodeServerSealReason[] {
  const stops = entries.filter((entry) => entry.type === 'stop')
  return [
    ...endGapReasons(entries, facts),
    ...targetMissingReasons(entries),
    ...unreachedStopReasons(header, stops, (index) => ({
      code: CODES.stopNotReached,
      params: { stop: index + 1 },
      text: `Nothing was recorded at declared stop ${index + 1}.`,
    })),
    ...capturedStopReasons(
      stops,
      entries.filter((entry) => entry.type === 'source'),
      CODES,
    ),
    ...closingReasons(
      facts,
      entries.some((entry) => entry.type === 'output-truncated'),
      CODES,
    ),
  ]
}
