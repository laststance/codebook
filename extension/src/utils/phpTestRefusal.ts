import type { PHP_TEST_FAILURE_REASONS } from '../constants'
import type { StudyError } from '../errors'

import { refusalBeforeRun } from './refusalBeforeRun'

/**
 * Builds the refusal of a `php-test` declaration, or of a project it cannot run in; the learner was not asked and nothing of the project ran.
 * Called by {@link planPhpTestExecution} and by what it plans with: {@link findPhpunit}, {@link readPhpunitSettings} and {@link PhpRunSecrets}.
 * @param reason - Why, as the recovery of `PHP_TEST_SOURCE_REFUSED` lists it.
 * @param message - The sentence, with what to do.
 * @param details - The named fields beside it.
 * @returns The refusal.
 * @example phpTestRefusal('test-file', 'Test file "tests/A.php" is no file inside the opened repository.').message
 * // => 'Test file "tests/A.php" is no file inside the opened repository. Nothing of the project was run.'
 */
export function phpTestRefusal(
  reason: (typeof PHP_TEST_FAILURE_REASONS)[number],
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): StudyError {
  return refusalBeforeRun('PHP_TEST_SOURCE_REFUSED', reason, message, details)
}

/**
 * Words why a file whose secrets Codebook would have to hide, and cannot read, refuses a run.
 * Called for a test by {@link unreadablePhpSettings} and for an application by {@link planLaravelRun}.
 * @param file - The file as the sentence names it.
 * @param why - What is the matter with it, as the end of a sentence.
 * @param owner - Whose settings it holds.
 * @returns The sentence, with what to do.
 * @example unreadableSettingsSentence('.env', 'it could not be opened', 'application') // => 'Codebook could not read ".env": it could not be opened. It holds settings of the application, …'
 */
export function unreadableSettingsSentence(
  file: string,
  why: string,
  owner: 'test' | 'application',
): string {
  return `Codebook could not read "${file}": ${why}. It holds settings of the ${owner}, and Codebook hides the secrets in them; without it a secret could be shown. Make the file readable, then start again.`
}

/**
 * Builds the refusal of a test for a file whose secrets Codebook would have to hide and cannot read.
 * Called for the `.env` files and the PHPUnit configurations of a project.
 * @param file - The file as the sentence names it.
 * @param why - What is the matter with it, as the end of a sentence.
 * @returns The refusal, `settings-unreadable`.
 * @example unreadablePhpSettings('.env', 'it could not be opened').message // => 'Codebook could not read ".env": it could not be opened. It holds settings of the test, …'
 */
export function unreadablePhpSettings(file: string, why: string): StudyError {
  return phpTestRefusal(
    'settings-unreadable',
    unreadableSettingsSentence(file, why, 'test'),
    { path: file },
  )
}
