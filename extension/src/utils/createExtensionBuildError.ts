import { StudyError } from '../errors'

/**
 * Makes the typed refusal of a run that builds its extension: the code, one sentence and `details.reason` an agent decides its recovery by.
 * Called with `EXTENSION_BUILD_UNSUPPORTED` by the checks before the build ({@link assertWxtBuildSupported}, {@link buildProjectExtension}; nothing started) and with `EXTENSION_BUILD_FAILED` once the build started ({@link runExtensionBuild}, {@link buildWxtExtension}, {@link buildProjectExtension}).
 * @param code - `EXTENSION_BUILD_UNSUPPORTED` or `EXTENSION_BUILD_FAILED`.
 * @param reason - The reason name, such as `script-missing` or `timeout`.
 * @param sentence - The refusal's message.
 * @param details - Structured fields beside the reason (version, path, exit code).
 * @returns The error to throw.
 * @example
 * throw createExtensionBuildError('EXTENSION_BUILD_FAILED', 'timeout', 'The build timed out.')
 */
export function createExtensionBuildError(
  code: 'EXTENSION_BUILD_UNSUPPORTED' | 'EXTENSION_BUILD_FAILED',
  reason: string,
  sentence: string,
  details: Readonly<Record<string, unknown>> = {},
): StudyError {
  return new StudyError(code, sentence, sentence, undefined, undefined, {
    reason,
    ...details,
  })
}
