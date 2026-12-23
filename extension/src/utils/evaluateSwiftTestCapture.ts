import { SWIFT_TEST_HISTORY_REASON_CODES as CODES } from '../constants'
import type { NodeServerSealReason } from '../nodeServerHistorySchemas'
import type {
  SwiftTestEndEntry,
  SwiftTestHistoryEntry,
  SwiftTestHistoryHeader,
} from '../swiftTestHistorySchemas'

import type { NodeServerCaptureFacts } from './evaluateNodeServerCapture'
import {
  evaluateRustCommonCapture,
  evaluateRustEndGap,
} from './rustHistoryShared'

/**
 * Words an end that leaves the recording incomplete. A program that exited with any code after the test was reached is a whole observation.
 * @param end - The journal's `end` entry.
 * @returns The reason, or `undefined` for a whole recording.
 * @example endReason({ kind: 'stopped', … })?.code // => 'SWIFT_TEST_HISTORY_RUN_STOPPED'
 */
function endReason({
  kind,
  failure,
  result,
}: SwiftTestEndEntry): NodeServerSealReason | undefined {
  if (kind === 'stopped')
    return {
      code: CODES.runStopped,
      params: {},
      text: 'The run was stopped before the test program ended on its own.',
    }
  if (kind === 'failed') {
    const { code = 'unknown', reason = 'unknown' } = failure ?? {}
    return {
      code: CODES.runFailed,
      params: { code, reason },
      text: `The run failed with ${code} (reason ${reason}) before the test program ended on its own.`,
    }
  }
  return result?.testReached
    ? undefined
    : {
        code: CODES.testNotReached,
        params: {},
        text: 'The test program ended without reaching the declared test.',
      }
}

/**
 * Lists what a `swift-test` history lacks.
 * Called by {@link SwiftTestHistoryWriter} at the seal and by {@link swiftTestStorageDescriptor} for a summary.
 * @param header - The history's header.
 * @param entries - Its entries in order.
 * @param facts - What the writer or the store knows about the closing.
 * @returns Every gap; empty for a complete recording.
 * @example evaluateSwiftTestCapture(header, entries) // => []
 */
export function evaluateSwiftTestCapture(
  header: Pick<SwiftTestHistoryHeader, 'declaredStops'>,
  entries: readonly SwiftTestHistoryEntry[],
  facts: NodeServerCaptureFacts = {},
): NodeServerSealReason[] {
  const endGap = evaluateRustEndGap(
    entries,
    facts,
    endReason,
    CODES.endMissing,
    'The recording ended before the test program ended.',
  )
  return endGap.concat(
    evaluateRustCommonCapture(
      header,
      entries,
      facts,
      CODES,
      'What the test program was built with was not recorded.',
    ),
  )
}
