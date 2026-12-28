import { PHP_TEST_HISTORY_REASON_CODES as CODES } from '../constants'
import type { NodeServerSealReason } from '../nodeServerHistorySchemas'
import type {
  PhpTestEndEntry,
  PhpTestHistoryEntry,
  PhpTestHistoryHeader,
} from '../phpTestHistorySchemas'

import type { NodeServerCaptureFacts } from './evaluateNodeServerCapture'
import {
  evaluateRustCommonCapture,
  evaluateRustEndGap,
} from './rustHistoryShared'

/**
 * Words an end that leaves the recording incomplete. PHPUnit that ended by itself with any code is a whole observation.
 * @param end - The journal's `end` entry.
 * @returns The reason, or `undefined` for a whole recording.
 * @example endReason({ kind: 'stopped', … })?.code // => 'PHP_TEST_HISTORY_RUN_STOPPED'
 */
function endReason({
  kind,
  failure,
}: PhpTestEndEntry): NodeServerSealReason | undefined {
  if (kind === 'exited') return undefined
  if (kind === 'stopped')
    return {
      code: CODES.runStopped,
      params: {},
      text: 'The run was stopped before the test ended on its own.',
    }
  const { code = 'unknown', reason = 'unknown' } = failure ?? {}
  return {
    code: CODES.runFailed,
    params: { code, reason },
    text: `The run failed with ${code} (reason ${reason}) before the test ended on its own.`,
  }
}

/**
 * Lists what a `php-test` history lacks.
 * Called by {@link PhpTestHistoryWriter} at the seal and by {@link phpTestStorageDescriptor} for a summary.
 * @param header - The history's header.
 * @param entries - Its entries in order.
 * @param facts - What the writer or the store knows about the closing.
 * @returns Every gap; empty for a complete recording.
 * @example evaluatePhpTestCapture(header, entries) // => []
 */
export function evaluatePhpTestCapture(
  header: Pick<PhpTestHistoryHeader, 'declaredStops'>,
  entries: readonly PhpTestHistoryEntry[],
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
      'Which PHP ran the test was not recorded.',
    ),
  ]
}
