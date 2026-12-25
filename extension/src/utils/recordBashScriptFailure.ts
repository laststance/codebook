import type { BashScriptEndEntry } from '../bashScriptHistorySchemas'
import {
  BASH_SCRIPT_END_FAILURE_CODES,
  BASH_SCRIPT_FAILURE_REASONS,
} from '../constants'

import { recordKnownRustFailure } from './rustHistoryShared'

/**
 * Keeps of a `bash-script` run's failure only the words the history knows.
 * Called by {@link BashScriptHistorySinkImpl} and {@link BashScriptHistoryWriter}.
 * @param failure - The error's code and reason word.
 * @returns The known words.
 * @example recordBashScriptFailure({ code: 'BASH_SCRIPT_FAILED', reason: 'run-deadline' }) // => { code: 'BASH_SCRIPT_FAILED', reason: 'run-deadline' }
 */
export function recordBashScriptFailure(failure: {
  code: string
  reason?: string
}): NonNullable<BashScriptEndEntry['failure']> {
  return recordKnownRustFailure(
    failure,
    BASH_SCRIPT_END_FAILURE_CODES,
    BASH_SCRIPT_FAILURE_REASONS,
  )
}
