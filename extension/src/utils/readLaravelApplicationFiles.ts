import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { NEXT_PACKAGE_DISCOVERY_MANIFEST_BYTES } from '../constants'

import { isFile } from './isFile'
import { readRepositoryBuildText } from './readRepositoryBuildText'

/** Where the framework lies below the application's folder. */
const FRAMEWORK = 'vendor/laravel/framework/src/Illuminate/Foundation'
/** How `Application.php` says the version of the framework. */
const VERSION_CONSTANT = /const VERSION = '([\w.+-]{1,64})'/
/** The files that every application has, in the order in which a learner sets them up. */
const NEEDED_FILES = [
  ['artisan', 'artisan'],
  ['packages', 'vendor/autoload.php'],
  ['web-root', 'public/index.php'],
  ['settings', '.env'],
] as const
/** Where the script behind PHP's web server can lie, as `artisan serve` chooses it: the project's own, else the framework's. */
const SERVER_SCRIPTS = ['server.php', `${FRAMEWORK}/resources/server.php`]

/**
 * What an application lacks for a page run.
 * - `artisan`: it is no Laravel application
 * - `packages`: `composer install` never ran
 * - `web-root`: it has no `public/index.php`
 * - `settings`: it has no `.env` file
 * - `framework`: the installed packages hold no Laravel that names its version
 * - `server-script`: neither it nor its framework has the script behind PHP's web server
 */
export type LaravelApplicationGap =
  (typeof NEEDED_FILES)[number][0] | 'framework' | 'server-script'

/** What {@link readLaravelApplicationFiles} found. */
type LaravelApplicationFiles = {
  /** What is missing, in the order in which a learner sets it up; empty for an application that can start. */
  gaps: readonly LaravelApplicationGap[]
  /** The framework's version; absent for one that is not installed. */
  laravelVersion?: string
  /** The script PHP's web server is started with; absent for an application without one. */
  serverScript?: string
}

/** Reads the version of the installed framework, also behind a linked package. */
async function readVersion(folder: string): Promise<string | undefined> {
  const text = await realpath(join(folder, FRAMEWORK, 'Application.php'))
    .then((file) =>
      readRepositoryBuildText(
        dirname(file),
        basename(file),
        NEXT_PACKAGE_DISCOVERY_MANIFEST_BYTES,
      ),
    )
    .catch(() => '')
  return VERSION_CONSTANT.exec(text)?.[1]
}

/** Finds the script behind PHP's web server; nothing when there is none. */
async function findServerScript(folder: string): Promise<string | undefined> {
  for (const script of SERVER_SCRIPTS)
    if (await isFile(join(folder, script))) return join(folder, script)
  return undefined
}

/**
 * Reads whether a folder holds a Laravel application that a page run can start: its files, its framework and the script behind PHP's web server.
 *
 * Why it exists: `codebook_status` says beforehand what a start would refuse. With a list of its own it called an application ready whose framework was not there.
 * Called by {@link readLaravelApplication} for the status and by {@link planLaravelRun} for the start; each words a gap for its own reader.
 * @param folder - The application's real folder.
 * @returns What it has and what it lacks. Without packages the framework is not looked for: the same `composer install` brings both.
 * @example await readLaravelApplicationFiles('/repo') // => { gaps: [], laravelVersion: '13.41.0', serverScript: '/repo/vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php' }
 */
export async function readLaravelApplicationFiles(
  folder: string,
): Promise<LaravelApplicationFiles> {
  const gaps: LaravelApplicationGap[] = []
  for (const [gap, path] of NEEDED_FILES)
    if (!(await isFile(join(folder, path)))) gaps.push(gap)
  if (gaps.includes('packages')) return { gaps }
  const laravelVersion = await readVersion(folder)
  if (laravelVersion === undefined) return { gaps: [...gaps, 'framework'] }
  const serverScript = await findServerScript(folder)
  return serverScript === undefined
    ? { gaps: [...gaps, 'server-script'], laravelVersion }
    : { gaps, laravelVersion, serverScript }
}
