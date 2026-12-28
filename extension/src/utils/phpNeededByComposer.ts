import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** What Composer writes into its check: the version as one number, 80300 for 8.3.0. */
const NEEDED_VERSION = /PHP_VERSION_ID >= (\d{5,6})\b/

const HUNDRED = 100

/** Writes a PHP version as one number, as PHP_VERSION_ID does. @example versionNumberOf('8.4.7') // => 80407 */
function versionNumberOf(version: string): number {
  const [major = 0, minor = 0, patch = 0] = version
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0)
  return (major * HUNDRED + minor) * HUNDRED + patch
}

/** Writes such a number as a version. @example versionOf(80300) // => '8.3.0' */
function versionOf(versionNumber: number): string {
  const minorAndPatch = versionNumber % (HUNDRED * HUNDRED)
  return [
    Math.floor(versionNumber / (HUNDRED * HUNDRED)),
    Math.floor(minorAndPatch / HUNDRED),
    minorAndPatch % HUNDRED,
  ].join('.')
}

/**
 * Finds a PHP that is too old for the installed packages.
 *
 * Why it exists: Composer's packages check the version at each request and answer with an error page of their own, so a run would fail only after the learner was asked.
 * Called by {@link planLaravelRun} and by {@link readLaravelReadiness}.
 * @param packageRoot - The application's folder.
 * @param version - The version of the PHP that would serve the page.
 * @returns The version that the packages need, when this PHP is older; `undefined` for one that will do, and for packages without such a check.
 * @example await phpNeededByComposer('/repo', '8.2.20') // => '8.3.0' for the packages of Laravel 13
 */
export async function phpNeededByComposer(
  packageRoot: string,
  version: string,
): Promise<string | undefined> {
  const check = await readFile(
    join(packageRoot, 'vendor/composer/platform_check.php'),
    'utf8',
  ).catch(() => '')
  const needed = Number(NEEDED_VERSION.exec(check)?.[1] ?? 0)
  return needed > versionNumberOf(version) ? versionOf(needed) : undefined
}
