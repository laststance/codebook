import { type ErrorCode, StudyError } from '../errors'

/**
 * Hides a run's secrets in an error; the sentences and lines of PHP are quoted in some.
 * Called for everything that ends a run of PHP: by {@link OwnedPhpTestRun} and by {@link DebuggedLaravelServer}.
 * @param error - What failed.
 * @param hide - The run's mask.
 * @param code - The profile's code for an error that has none; its reason is then `launch-failed`.
 * @returns The error as it may be told.
 * @example hiddenRunError(new Error('spawn php ENOENT'), hide, 'PHP_TEST_FAILED').details // => { reason: 'launch-failed' }
 */
export function hiddenRunError(
  error: unknown,
  hide: (text: string) => string,
  code: ErrorCode,
): StudyError {
  if (!(error instanceof StudyError))
    return new StudyError(
      code,
      hide(error instanceof Error ? error.message : String(error)),
      undefined,
      undefined,
      undefined,
      { reason: 'launch-failed' },
    )
  return new StudyError(
    error.code,
    hide(error.message),
    hide(error.causeDetail),
    error.recoveryOverride,
    undefined,
    error.details,
  )
}
