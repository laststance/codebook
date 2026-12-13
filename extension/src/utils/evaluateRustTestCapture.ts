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
  if (end.kind === 'failed') {
    const code = end.failure?.code ?? 'unknown'
    const reason = end.failure?.reason ?? 'unknown'
    return {
      code: CODES.runFailed,
      params: { code, reason },
      text: `The run failed with ${code} (reason ${reason}) before the test ended on its own.`,
    }
  }
  if (end.verdict?.outcome !== 'unverified') return undefined
  const reason = end.verdict.reason ?? 'libtest gave no reason'
  return {
    code: CODES.verdictUnverified,
    params: { reason },
    text: `The test's result could not be verified: ${reason}`,
  }
}

/**
 * The reason of a journal whose story is missing its end: only an interrupted history (no seal, no writer) without a failed append, whose own reason says why instead.
 * @param facts - What the writer or the store knows.
 * @returns The `endMissing` reason, or `undefined`.
 * @example missingEndReason({ interrupted: true })?.code // => 'RUST_TEST_HISTORY_END_MISSING'
 */
function missingEndReason(
  facts: NodeServerCaptureFacts,
): NodeServerSealReason | undefined {
  if (facts.interrupted !== true || facts.appendFailure) return undefined
  return {
    code: CODES.endMissing,
    params: {},
    text: 'The recording ended before the test ended.',
  }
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
  const end = entries.find((entry) => entry.type === 'end')
  const stops = entries.filter((entry) => entry.type === 'stop')
  const endGap = end ? endReason(end) : missingEndReason(facts)
  // A test that ran (a stop, or its own exit) ran in a target Cargo resolved; a run failed or stopped before the plan needs none.
  const targetMissing =
    !entries.some((entry) => entry.type === 'target') &&
    (stops.length > 0 || end?.kind === 'exited')
  return [
    ...(endGap ? [endGap] : []),
    ...(targetMissing
      ? [
          {
            code: CODES.targetMissing,
            params: {},
            text: "Cargo's resolved package and target were not recorded.",
          },
        ]
      : []),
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
