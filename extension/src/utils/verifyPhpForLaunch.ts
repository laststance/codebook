import { isDeepStrictEqual } from 'node:util'

import { type ErrorCode, StudyError } from '../errors'

import type { PhpChecker } from './askPhpCheck'
import {
  type PhpInstallation,
  readPhpInstallation,
} from './readPhpInstallation'

/** The PHP a learner agreed to: one with its Xdebug, or one that runs without a debugger. */
type AgreedPhp = PhpInstallation | { php: string; version: string }

/** Names a PHP as the learner agreed to it, with the program behind `php`. @example described(installation) // => 'PHP 8.5.13 with Xdebug 3.5.3 (/opt/homebrew/Cellar/php/8.5.13/bin/php)' */
const described = (agreed: AgreedPhp): string =>
  'xdebug' in agreed
    ? `PHP ${agreed.version} with Xdebug ${agreed.xdebug.version} (${agreed.binary.path})`
    : `PHP ${agreed.version} (${agreed.php})`

/** Says what `php` is instead. Called by {@link assertAgreedPhp}. */
function whatItIsNow(
  agreed: AgreedPhp,
  current: AgreedPhp | { missing: string },
): string {
  if ('missing' in current) return current.missing
  return described(current) === described(agreed)
    ? 'Its files or its settings changed.'
    : `It is ${described(current)} now.`
}

/**
 * Refuses a start when `php` is no longer what the learner agreed to.
 * Called by {@link verifyPhpForLaunch} and, for the servers of a page, by {@link planLaravelRunAgain}.
 * @param agreed - The PHP of the plan.
 * @param current - What `php` is now, or what is missing of it.
 * @param run - The profile's code, and what was not started.
 * @throws `run.code` (`reason: 'binary-changed'`); nothing of the project ran.
 * @example assertAgreedPhp(plan.php, now, { code: 'LARAVEL_SERVER_FAILED', subject: 'application' })
 */
export function assertAgreedPhp(
  agreed: AgreedPhp,
  current: AgreedPhp | { missing: string },
  run: { code: ErrorCode; subject: string },
): void {
  if (isDeepStrictEqual(current, agreed)) return
  throw new StudyError(
    run.code,
    `The \`php\` on PATH is no longer as it was when you agreed to ${described(agreed)}. ${whatItIsNow(agreed, current)} Codebook did not start the ${run.subject}. Start the run again.`,
    undefined,
    undefined,
    undefined,
    { reason: 'binary-changed', sideEffects: 'none' },
  )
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
  assertAgreedPhp(
    agreed,
    await readPhpInstallation(environment, folder, signal),
    { code: 'PHP_TEST_FAILED', subject: 'test' },
  )
}
