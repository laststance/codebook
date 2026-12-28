import { StudyError } from '../errors'

/**
 * Builds a `SWIFT_TEST_SOURCE_REFUSED`: a field of the declaration is wrong, the learner was not asked and nothing ran.
 * Called by {@link planSwiftTestExecution} and {@link planSwiftPackageTest}.
 * @param reason - The field, as the recovery text of the code lists it.
 * @param message - What is wrong and what to declare.
 * @param details - More details beside the reason.
 * @returns The error.
 * @example swiftSourceRefusal('package-root', '"api" holds no Package.swift.', {}).details // => { reason: 'package-root', sideEffects: 'none' }
 */
export function swiftSourceRefusal(
  reason:
    'package-root' | 'command-file' | 'test-file' | 'test-name' | 'stop-file',
  message: string,
  details: Record<string, unknown>,
): StudyError {
  return new StudyError(
    'SWIFT_TEST_SOURCE_REFUSED',
    message,
    undefined,
    undefined,
    undefined,
    { reason, sideEffects: 'none', ...details },
  )
}
