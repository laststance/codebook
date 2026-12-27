import { isDeepStrictEqual } from 'node:util'

import { StudyError } from '../errors'

import type { PhpChecker } from './askPhpCheck'
import {
  type PhpInstallation,
  readPhpInstallation,
} from './readPhpInstallation'

/** Names a PHP as the learner agreed to it, with the program behind `php`. @example described(installation) // => 'PHP 8.5.13 with Xdebug 3.5.3 (/opt/homebrew/Cellar/php/8.5.13/bin/php)' */
const described = ({ version, xdebug, binary }: PhpInstallation): string =>
  `PHP ${version} with Xdebug ${xdebug.version} (${binary.path})`

/** Says what `php` is instead. Called by {@link verifyPhpForLaunch}. */
function whatItIsNow(
  agreed: PhpInstallation,
  current: Awaited<ReturnType<typeof readPhpInstallation>>,
): string {
  if ('missing' in current) return current.missing
  return described(current) === described(agreed)
    ? 'Its files or its settings changed.'
    : `It is ${described(current)} now.`
}

/**
 * Asks once more which PHP and which Xdebug `php` is, and refuses the start when anything of it differs from what the run was planned with.
 *
 * Why it exists: the dialog names a PHP and an Xdebug, and can stand open for minutes. Meanwhile a version manager, an update or a turned link can lead the same path to another PHP, for which neither the stops were checked nor the learner asked.
 * Called by {@link OwnedPhpTestRun} after the learner agreed, before anything else asks PHP.
 *
 * @param agreed - The PHP of the plan.
 * @param checker - Where and how PHP is asked, as for the plan.
 * @throws `PHP_TEST_FAILED` (`reason: 'binary-changed'`); nothing of the project ran.
 * @example await verifyPhpForLaunch(plan.installation, checker)
 */
export async function verifyPhpForLaunch(
  agreed: PhpInstallation,
  { environment, folder, signal }: PhpChecker,
): Promise<void> {
  const current = await readPhpInstallation(environment, folder, signal)
  if (isDeepStrictEqual(current, agreed)) return
  throw new StudyError(
    'PHP_TEST_FAILED',
    `The \`php\` on PATH is no longer as it was when you agreed to ${described(agreed)}. ${whatItIsNow(agreed, current)} Codebook did not start the test. Start the run again.`,
    undefined,
    undefined,
    undefined,
    { reason: 'binary-changed', sideEffects: 'none' },
  )
}
