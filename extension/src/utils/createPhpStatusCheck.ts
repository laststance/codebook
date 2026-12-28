import { access } from 'node:fs/promises'
import { join } from 'node:path'

import { buildPhpEnvironment } from './buildPhpEnvironment'
import { createToolchainStatusCheck } from './createToolchainStatusCheck'
import { isFile } from './isFile'
import {
  LARAVEL_PAGE_PURPOSE,
  LARAVEL_STOP_PURPOSE,
  type PhpPlaces,
  readPhpInstallation,
  readPlainPhp,
} from './readPhpInstallation'

/** What the passive check of this machine's PHP found: versions and sentences, never a private path. */
type PhpStatus = {
  ready: boolean
  missing: string[]
  phpVersion?: string
  xdebugVersion?: string
  /** What the same PHP lacks for a page that Laravel serves; told only when it lacks something and the folder holds `artisan`. */
  laravelPage?: LaravelPagePhp
}

/** What PHP lacks for the pages of an application (`missing`: no run starts), and what it lacks for a stop in PHP alone (`missingForStops`). */
type LaravelPagePhp = { missing: string[]; missingForStops: string[] }

/** What is said beside a gap: the root's PHP is not always the one of the package a test lies in. */
const ASKED_IN_ROOT =
  "Codebook asked in the repository's root; a php-test start asks in its packageRoot, where a version manager can name another PHP."

/**
 * Asks a PHP that cannot run a PHPUnit test what a page run says of it: a page needs the plain PHP, and only a stop in PHP needs Xdebug and OPcache.
 * Called by {@link probePhp} beside an `artisan`, with the two questions a start asks ({@link planLaravelRun}), so the status and the refusal of a start say the same.
 * @example await probePhpOfPage(environment, '/repo', hidePaths, {}) // => { missing: [], missingForStops: ['PHP 8.5.13 (<php>) has no Xdebug: …'] }
 */
async function probePhpOfPage(
  environment: Readonly<Record<string, string>>,
  folder: string,
  hidePaths: (text: string) => string,
  places: PhpPlaces,
): Promise<LaravelPagePhp> {
  const { signal } = new AbortController()
  const page = await readPlainPhp(environment, folder, signal, {
    ...places,
    purpose: LARAVEL_PAGE_PURPOSE,
  })
  if ('missing' in page)
    return { missing: [hidePaths(page.missing)], missingForStops: [] }
  const stops = await readPhpInstallation(environment, folder, signal, {
    ...places,
    purpose: LARAVEL_STOP_PURPOSE,
  })
  return {
    missing: [],
    missingForStops: 'missing' in stops ? [hidePaths(stops.missing)] : [],
  }
}

/** Asks the PHP of the opened folder about itself. */
async function probePhp(
  workspace: string,
  hidePaths: (text: string) => string,
  environment: NodeJS.ProcessEnv,
  places: PhpPlaces,
): Promise<PhpStatus> {
  const phpEnvironment = buildPhpEnvironment(environment)
  const found = await readPhpInstallation(
    phpEnvironment,
    workspace,
    new AbortController().signal,
    places,
  )
  if ('missing' in found)
    return {
      ready: false,
      missing: [`${hidePaths(found.missing)} ${ASKED_IN_ROOT}`],
      ...(found.version === undefined ? {} : { phpVersion: found.version }),
      ...((await isFile(join(workspace, 'artisan'))) && {
        laravelPage: await probePhpOfPage(
          phpEnvironment,
          workspace,
          hidePaths,
          places,
        ),
      }),
    }
  return {
    ready: true,
    missing: [],
    phpVersion: found.version,
    xdebugVersion: found.xdebug.version,
  }
}

/**
 * Makes the passive check of PHP, Xdebug and OPcache behind the `php-test` readiness of `codebook_status` ({@link createToolchainStatusCheck}). It runs PHP's own answers about itself and nothing of the project.
 *
 * Why it exists: a repository without PHP should not cost a process at each status, so the status looks for PHP only beside a `composer.json`. A start does not ask here: its package can lie deeper, with a PHP of its own, and its plan asks that one.
 * Called by `createEnvironment` once per editor window.
 *
 * @param input - The opened folder, the hider of private folders, and what a test replaces.
 * @returns The check: it answers within the wait it is given, and says whether the root has a `composer.json`.
 * @example await createPhpStatusCheck({ workspace: '/repo', hidePaths })(2_000) // => { ready: true, missing: [], phpVersion: '8.5.13', xdebugVersion: '3.5.3', hasComposerFile: true }
 */
export function createPhpStatusCheck(input: {
  workspace: string
  hidePaths: (text: string) => string
  environment?: NodeJS.ProcessEnv
  places?: PhpPlaces
}): (waitMs: number) => Promise<PhpStatus & { hasComposerFile: boolean }> {
  const { workspace, hidePaths, environment, places } = input
  const check = createToolchainStatusCheck<PhpStatus>({
    probe: () =>
      probePhp(workspace, hidePaths, environment ?? process.env, places ?? {}),
    words: {
      toolchain: 'PHP installation',
      tools: '`php`, Xdebug, OPcache',
    },
    notReady: (missing) => ({ ready: false, missing: [missing] }),
  })
  return async (waitMs) => {
    const hasComposerFile = await access(join(workspace, 'composer.json')).then(
      () => true,
      () => false,
    )
    if (hasComposerFile)
      return { ...(await check({ waitMs })), hasComposerFile }
    return {
      ready: false,
      missing: [
        "The repository's root has no composer.json, so Codebook did not look for PHP. A php-test start whose packageRoot is another folder looks for it.",
      ],
      hasComposerFile,
    }
  }
}
