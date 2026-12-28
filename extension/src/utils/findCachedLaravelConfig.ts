import { resolve } from 'node:path'

import {
  LARAVEL_CACHED_CONFIG,
  LARAVEL_CACHED_CONFIG_SETTING,
  LARAVEL_HIDDEN_CACHED_CONFIG,
} from '../constants'

import { isFile } from './isFile'
import type { NamedValue } from './readPhpEnvFileValues'
import { withoutQuotes } from './withoutQuotes'

/**
 * Finds a cached configuration of a Laravel application.
 *
 * Why it exists: with one, the application reads none of its settings files, so Codebook would know neither its database nor the passwords to hide. Laravel looks at the place that {@link LARAVEL_CACHED_CONFIG_SETTING} names and else at its usual one, below `.laravel` in a project with such a folder; which of the project's files sets it for this run is decided by names that the program can set anywhere, so a cache at any of these places counts.
 * Called by {@link planPhpTestExecution} and {@link planLaravelRun}, each time right after the project's settings were read, and by {@link readLaravelApplication} for the status.
 * @param folder - The application's real folder, below which Laravel takes a path without a slash before it.
 * @param settings - What the project's settings files and the declaration set.
 * @returns
 * - `{ path }` for {@link LARAVEL_CACHED_CONFIG} and {@link LARAVEL_HIDDEN_CACHED_CONFIG}
 * - `{ setting }`, the name of the setting that leads to another file
 * - `undefined` for an application that reads its settings files
 * @example await findCachedLaravelConfig('/repo', [{ name: 'APP_CONFIG_CACHE', value: 'storage/config.php' }]) // => { setting: 'APP_CONFIG_CACHE' } while that file is there
 */
export async function findCachedLaravelConfig(
  folder: string,
  settings: readonly NamedValue[],
): Promise<{ path: string } | { setting: string } | undefined> {
  for (const path of [LARAVEL_CACHED_CONFIG, LARAVEL_HIDDEN_CACHED_CONFIG])
    if (await isFile(resolve(folder, path))) return { path }
  for (const { name, value } of settings)
    if (
      name === LARAVEL_CACHED_CONFIG_SETTING &&
      (await isFile(resolve(folder, withoutQuotes(value))))
    )
      return { setting: name }
  return undefined
}
