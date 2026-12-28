import { type ErrorCode, StudyError } from '../errors'

/** What stands at the end of a shared check's sentence, in the words of a run that builds first. */
const SHARED_CLOSING = /\s*Nothing was [\w ]*run\.$/

/**
 * Builds the refusal of a declaration, or of a project it cannot run in, for a run that builds nothing: the learner was not asked, or their answer started nothing.
 *
 * Why it exists: the checks of a stop's file are shared with languages that compile first and end with their words, so each refusal gets the one closing sentence that is true here.
 * Called by {@link phpTestRefusal} and {@link laravelRefusal}.
 * @param code - The profile's code.
 * @param reason - Why, as the code's recovery lists it.
 * @param message - The sentence, with what to do.
 * @param details - The named fields beside it.
 * @returns The refusal, with `sideEffects: 'none'`.
 * @example refusalBeforeRun('LARAVEL_REFUSED', 'not-laravel', '"." has no `artisan` file. Nothing was built or run.').message
 * // => '"." has no `artisan` file. Nothing of the project was run.'
 */
export function refusalBeforeRun(
  code: ErrorCode,
  reason: string,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): StudyError {
  return new StudyError(
    code,
    `${message.replace(SHARED_CLOSING, '')} Nothing of the project was run.`,
    undefined,
    undefined,
    undefined,
    { reason, sideEffects: 'none', ...details },
  )
}
