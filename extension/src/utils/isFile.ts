import { stat } from 'node:fs/promises'

/**
 * Tells whether a path leads to a file, following links as a program that opens it does.
 *
 * Why it exists: a folder of that name, and a path that cannot be looked at, are no program and no settings that a tool could load.
 * Called by {@link readPhpInstallation} for the program PHP names, by {@link planPhpTestExecution} for Laravel's cached configuration, and by {@link isAddedWikiSource} for the `composer.json` beside a `vendor` folder.
 *
 * @param path - The path.
 * @returns `false` also for a path that does not exist or cannot be read.
 * @example await isFile('/repo/bootstrap/cache/config.php') // => true while the configuration is cached
 */
export function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (entry) => entry.isFile(),
    () => false,
  )
}
