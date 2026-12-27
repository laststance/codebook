import type { ObservedExitCode } from '../lldbRunTypes'

/**
 * Words the exit code a program ended with beside the one its declaration expects, and gives no verdict.
 *
 * Why it exists: a Bash script and PHPUnit both answer with their exit code, and every place that shows one has to name the expected code the same way.
 * Called by the end headlines, the status items and the Saved studies rows of `bash-script` and `php-test`.
 * @param result - Both codes.
 * @returns The code, and the expected one when it differs.
 * @example describeObservedExitCode({ exitCode: 2, expectedExitCode: 0 }) // => 'exit code 2 (0 expected)'
 */
export function describeObservedExitCode({
  exitCode,
  expectedExitCode,
}: ObservedExitCode): string {
  return exitCode === expectedExitCode
    ? `exit code ${exitCode}`
    : `exit code ${exitCode} (${expectedExitCode} expected)`
}
