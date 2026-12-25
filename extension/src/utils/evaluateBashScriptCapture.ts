import type {
  BashScriptEndEntry,
  BashScriptHistoryEntry,
  BashScriptHistoryHeader,
} from '../bashScriptHistorySchemas'
import { BASH_SCRIPT_HISTORY_REASON_CODES as CODES } from '../constants'
import type { NodeServerSealReason } from '../nodeServerHistorySchemas'

import type { NodeServerCaptureFacts } from './evaluateNodeServerCapture'
import {
  evaluateRustCommonCapture,
  evaluateRustEndGap,
} from './rustHistoryShared'

/**
 * Words an end that leaves the recording incomplete. A script that ended by itself with any code is a whole observation.
 * @param end - The journal's `end` entry.
 * @returns The reason, or `undefined` for a whole recording.
 * @example endReason({ kind: 'stopped', … })?.code // => 'BASH_SCRIPT_HISTORY_RUN_STOPPED'
 */
function endReason({
  kind,
  failure,
}: BashScriptEndEntry): NodeServerSealReason | undefined {
  if (kind === 'exited') return undefined
  if (kind === 'stopped')
    return {
      code: CODES.runStopped,
      params: {},
      text: 'The run was stopped before the script ended on its own.',
    }
  const { code = 'unknown', reason = 'unknown' } = failure ?? {}
  return {
    code: CODES.runFailed,
    params: { code, reason },
    text: `The run failed with ${code} (reason ${reason}) before the script ended on its own.`,
  }
}

/**
 * Lists what a `bash-script` history lacks.
 * Called by {@link BashScriptHistoryWriter} at the seal and by {@link bashScriptStorageDescriptor} for a summary.
 * @param header - The history's header.
 * @param entries - Its entries in order.
 * @param facts - What the writer or the store knows about the closing.
 * @returns Every gap; empty for a complete recording.
 * @example evaluateBashScriptCapture(header, entries) // => []
 */
export function evaluateBashScriptCapture(
  header: Pick<BashScriptHistoryHeader, 'declaredStops'>,
  entries: readonly BashScriptHistoryEntry[],
  facts: NodeServerCaptureFacts = {},
): NodeServerSealReason[] {
  const endGap = evaluateRustEndGap(
    entries,
    facts,
    endReason,
    CODES.endMissing,
    'The recording ended before the script ended.',
  )
  return endGap.concat(
    evaluateRustCommonCapture(
      header,
      entries,
      facts,
      CODES,
      'Which Bash ran the script was not recorded.',
    ),
  )
}
