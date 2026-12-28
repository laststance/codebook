import { StudyError } from '../errors'

/**
 * Builds the refusal of a run for which this machine's PHP is missing something; nothing of the project ran.
 * Called by {@link planPhpTestExecution}, {@link planLaravelRun} and {@link checkPhpStopLines}.
 * @param sentence - What is missing, with what to do.
 * @param cause - What PHP or the system said.
 * @returns `PREREQUISITE_MISSING`, with `sideEffects: 'none'`.
 * @example missingPhpPrerequisite('No `php` was found on PATH.').message // => 'No `php` was found on PATH. Nothing of the project was run.'
 */
export function missingPhpPrerequisite(
  sentence: string,
  cause?: unknown,
): StudyError {
  return new StudyError(
    'PREREQUISITE_MISSING',
    `${sentence} Nothing of the project was run.`,
    undefined,
    undefined,
    cause,
    { sideEffects: 'none' },
  )
}
