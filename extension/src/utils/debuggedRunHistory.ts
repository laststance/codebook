import { z } from 'zod'

import { DEBUGGED_RUN_END_KINDS, DEBUGGED_RUN_STOPPERS } from '../constants'

import {
  declaredRustStopIndexListSchema,
  hasMatchingRunEnd,
  recordedRunFailureSchema,
} from './rustHistoryShared'

/** The codes a process can end with. */
export const exitCodeSchema = z.number().int().min(0).max(255)

/**
 * Builds the fields every `end` entry of a run under a debugger of Codebook's own has: how it ended, the exit code beside the expected one, who stopped it, the run's own failure, and the stops.
 *
 * Why it exists: a bash-script and a php-test run end in the same ways; only the words of a failure differ.
 * Called by the `end` entries of `bashScriptHistorySchemas` and `phpTestHistorySchemas`; {@link hasMatchingDebuggedRunEnd} refines them.
 *
 * @param codes - The profile's error codes.
 * @param reasons - Every `details.reason` word its runs throw.
 * @returns The fields, to spread into a `z.strictObject(…)`.
 * @example debuggedRunEndFields(BASH_SCRIPT_END_FAILURE_CODES, BASH_SCRIPT_FAILURE_REASONS)
 */
export function debuggedRunEndFields<
  const Codes extends readonly [string, ...string[]],
  const Reasons extends readonly [string, ...string[]],
>(codes: Codes, reasons: Reasons) {
  return {
    kind: z.enum(DEBUGGED_RUN_END_KINDS),
    /** How the program ended by itself, beside the code the article expects. */
    result: z
      .strictObject({
        exitCode: exitCodeSchema,
        expectedExitCode: exitCodeSchema,
      })
      .optional(),
    /** Who stopped the run; present exactly for `stopped`. */
    stoppedBy: z.enum(DEBUGGED_RUN_STOPPERS).optional(),
    failure: recordedRunFailureSchema(codes, reasons).optional(),
    stopsReached: declaredRustStopIndexListSchema,
    stopsNotReached: declaredRustStopIndexListSchema,
  }
}

/**
 * Tells whether an `end` carries a result exactly when the program ended by itself, a failure exactly when the run failed, and who stopped it exactly when it was stopped.
 * Called by the refinements of the bash-script and php-test `end` entries.
 * @param end - The entry's fields.
 * @returns `false` for an `end` that contradicts itself.
 * @example hasMatchingDebuggedRunEnd({ kind: 'stopped', stoppedBy: 'learner' }) // => true
 */
export function hasMatchingDebuggedRunEnd(
  end: Parameters<typeof hasMatchingRunEnd>[0] & { stoppedBy?: unknown },
): boolean {
  return (
    hasMatchingRunEnd(end) &&
    (end.kind === 'stopped') === (end.stoppedBy !== undefined)
  )
}
