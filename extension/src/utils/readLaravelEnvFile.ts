import { join } from 'node:path'

import { isFile } from './isFile'
import { loadExpoEnvFiles } from './loadExpoEnvFiles'
import { unreadableLaravelSettings } from './unreadableLaravelSettings'

/** The name of an environment as Laravel puts it behind `.env.`; a path in it would lead elsewhere. */
const ENVIRONMENT_NAME = /^[\w.-]+$/

/**
 * Reads what the one `.env` file sets that a Laravel application loads, with its references to other values resolved.
 *
 * Why it exists: the run moves the settings that name the application's address, and has to know what they hold. The mask reads every `.env` file of the project in every form it can be read in ({@link PhpRunSecrets}); here only the file in force counts.
 * Called by {@link createLaravelServer}.
 * @param packageRoot - The application's real folder.
 * @param environmentName - `APP_ENV` as the declaration sets it for PHP: Laravel then loads `.env.<name>` when that file is there.
 * @returns The settings by their names; empty without a file.
 * @throws `LARAVEL_REFUSED` (`settings-unreadable`) for a file that is there and cannot be read.
 * @example (await readLaravelEnvFile('/repo')).get('APP_URL') // => 'http://localhost:8000'
 */
export async function readLaravelEnvFile(
  packageRoot: string,
  environmentName = '',
): Promise<ReadonlyMap<string, string>> {
  const ownFile = `.env.${environmentName}`
  const hasOwnFile =
    ENVIRONMENT_NAME.test(environmentName) &&
    (await isFile(join(packageRoot, ownFile)))
  const settings = new Map<string, string>()
  await loadExpoEnvFiles(
    packageRoot,
    settings,
    { refuseUnreadable: true, refusal: unreadableLaravelSettings },
    [hasOwnFile ? ownFile : '.env'],
  )
  return settings
}
