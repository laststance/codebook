import { StudyError } from '../errors'

/** Why Codebook could not build the test; the words of `SWIFT_TEST_BUILD_FAILED`'s recovery text. */
export type SwiftBuildFailureReason =
  | 'recorder-failed'
  | 'swiftc-not-called'
  | 'unsupported-tool'
  | 'several-compiles'
  | 'unsupported-argument'
  | 'optimized'
  | 'input-outside-repository'
  | 'source-not-compiled'
  | 'output-in-repository'
  | 'output-exists'
  | 'output-folder'
  | 'program-not-started'
  | 'build-error'
  | 'xcode-needed'
  | 'platform-unsupported'
  | 'test-not-found'
  | 'bundle-missing'
  | 'debug-info-missing'
  | 'source-changed'
  | 'timeout'
  | 'cancelled'
  | 'cleanup-unconfirmed'

/**
 * Builds a `SWIFT_TEST_BUILD_FAILED` with its reason; the project's command has run up to its compile, or SwiftPM its manifest and plugins, by then, so its side effects read `partial` unless the caller says otherwise.
 * Called by {@link readSwiftcArguments}, {@link recordSwiftCommand}, {@link buildSwiftTestProgram} and {@link buildSwiftPackageTest}.
 * @param reason - The reason word.
 * @param message - What happened, in one or two sentences.
 * @param details - More details beside the reason.
 * @returns The error.
 * @example swiftBuildError('optimized', 'The command compiles with -O.').details // => { reason: 'optimized', sideEffects: 'partial' }
 */
export function swiftBuildError(
  reason: SwiftBuildFailureReason,
  message: string,
  details: Record<string, unknown> = {},
): StudyError {
  return new StudyError(
    'SWIFT_TEST_BUILD_FAILED',
    message,
    undefined,
    undefined,
    undefined,
    { reason, sideEffects: 'partial', ...details },
  )
}
