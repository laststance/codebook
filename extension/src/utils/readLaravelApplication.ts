import { realpath } from 'node:fs/promises'
import { join } from 'node:path'

import { LARAVEL_HOT_FILE } from '../constants'

import { describeReadFailure } from './discoverNextPackages'
import { findCachedLaravelConfig } from './findCachedLaravelConfig'
import { hasLaravelBuild } from './hasLaravelBuild'
import { isFile } from './isFile'
import { laravelKeyNotes } from './laravelKeyNotes'
import {
  type LaravelApplicationGap,
  readLaravelApplicationFiles,
} from './readLaravelApplicationFiles'
import { readPhpSettingsFiles } from './readPhpSettingsFiles'
import type {
  LaravelPackageReadiness,
  VitePackageReadiness,
} from './readRepositoryAdapterReadiness'
import { unreadableLaravelSettings } from './unreadableLaravelSettings'
import { usesLaravelVite } from './usesLaravelVite'

/** What the reading of the application's Vite found. */
type ViteFindings = Pick<VitePackageReadiness, 'missing' | 'startableWith'>

/** What the learner hears when a dev server left its address, or still runs. */
const HOT_FILE_NOTE =
  '`public/hot` is there, so a Vite dev server may be running for this application: the learner stops it before a run starts.'

/** What a learner does about each gap of an application. */
const GAP_SENTENCES: Record<LaravelApplicationGap, string> = {
  artisan:
    'The folder has no `artisan` file, so it is no Laravel application: packageRoot names the folder that holds it.',
  packages:
    'The PHP packages are not installed (`vendor/autoload.php` is missing): the learner runs `composer install` in the folder of the application.',
  'web-root':
    "`public/index.php` is missing. This version serves Laravel's own web root only.",
  settings:
    'The application has no `.env` file: the learner sets it up as its README says.',
  framework:
    'The Laravel framework is not installed below `vendor/`: the learner runs `composer install` in the folder of the application.',
  'server-script':
    "The application has no `server.php` for PHP's web server, neither of its own nor in the framework: the learner runs `composer install` in its folder.",
}

/** Words a cached configuration for the learner. Called by {@link settingsGapsOf}. */
const cachedConfigSentence = (
  cached: { path: string } | { setting: string },
): string =>
  'path' in cached
    ? `Laravel's configuration is cached (\`${cached.path}\`), so the application does not read its .env file: the learner runs \`php artisan config:clear\`.`
    : `Laravel's configuration is cached in the file that \`${cached.setting}\` names in an .env file, so the application takes its settings from there: the learner deletes that file.`

/**
 * Says what a start refuses in the settings of an application: a file that cannot be read, or a cached configuration, also at the place that one of these files names. It reads them as {@link planLaravelRun} does.
 * Called by {@link readLaravelApplication}.
 * @example await settingsGapsOf('/repo', '/repo/apps/shop') // => []
 */
async function settingsGapsOf(
  repositoryRoot: string,
  folder: string,
): Promise<string[]> {
  try {
    const root = await realpath(repositoryRoot)
    const packageRoot = await realpath(folder)
    const settings = await readPhpSettingsFiles({
      root,
      packageRoot,
      refuseUnreadable: unreadableLaravelSettings,
    })
    const cached = await findCachedLaravelConfig(packageRoot, settings)
    return cached ? [cachedConfigSentence(cached)] : []
  } catch (error) {
    return [describeReadFailure(error)]
  }
}

/** Says that the application has no key; nothing for one without an `.env` file, which reads so already, or with one that cannot be read, which {@link settingsGapsOf} names. Called by {@link readLaravelApplication}. @example await keyNotesOf('/repo') // => [] */
async function keyNotesOf(folder: string): Promise<string[]> {
  return (await isFile(join(folder, '.env')))
    ? laravelKeyNotes(folder, {}).catch(() => [])
    : []
}

/** Says what stands in for a Vite that Codebook cannot start. Called by {@link viteNotesOf}. */
function noteOfViteGap(
  { missing, startableWith }: ViteFindings,
  hasBuild: boolean,
): string {
  const instead = hasBuild
    ? 'its pages run with the assets that were built last'
    : 'a page that uses `@vite` fails until the learner has built the assets (`npm install`, `npm run build`)'
  const gap =
    startableWith === undefined
      ? `Codebook cannot start the Vite dev server of this application, so ${instead}.`
      : `The Vite dev server of this application starts only with \`devServer.command\` declared; without it, ${instead}.`
  return `${gap} In detail: ${missing.join(' ')}`
}

/** Lists what the learner hears of the Vite behind the pages, which never keeps a run from starting. Called by {@link readLaravelApplication} for an application whose pages use one. */
async function viteNotesOf(
  folder: string,
  vite: ViteFindings,
): Promise<string[]> {
  return [
    ...(vite.missing.length > 0
      ? [noteOfViteGap(vite, await hasLaravelBuild(folder))]
      : []),
    ...((await isFile(join(folder, LARAVEL_HOT_FILE))) ? [HOT_FILE_NOTE] : []),
  ]
}

/**
 * Reads what a `laravel-dev` start would say of one application: its files, its settings, its PHP as far as it was asked, and its Vite where its pages use one.
 *
 * Why it exists: the application at the repository's root and one below it are judged by the same rule. A Vite that cannot be started is no gap, because the pages run without it; a `dev` script that only wraps Vite keeps its way out, `devServer.command`.
 * Called by {@link readLaravelReadiness} for the root and by {@link discoverLaravelApplications} for each one below it.
 * @param repositoryRoot - The opened repository's root; the settings files of the folders between it and the application count too.
 * @param folder - The application's real folder.
 * @param vite - What the reading of its Vite found.
 * @param phpGaps - What PHP lacks for a page; none where PHP was not asked.
 * @returns Its readiness; `startableWith` only when the `dev` script is all that keeps Vite from starting, and nothing of a Vite for an application whose pages use none.
 * @example await readLaravelApplication('/repo', '/repo', { missing: ['…dev script…'], startableWith: 'devServer.command' }) // => { ready: true, laravelVersion: '13.41.0', missing: [], notes: ['The Vite dev server of this application starts only with …'], startableWith: 'devServer.command' }
 */
export async function readLaravelApplication(
  repositoryRoot: string,
  folder: string,
  vite: ViteFindings,
  phpGaps: readonly string[] = [],
): Promise<Omit<LaravelPackageReadiness, 'packageRoot'>> {
  const [{ gaps, laravelVersion }, settingsGaps, keyNotes, usesVite] =
    await Promise.all([
      readLaravelApplicationFiles(folder),
      settingsGapsOf(repositoryRoot, folder),
      keyNotesOf(folder),
      usesLaravelVite(folder),
    ])
  const missing = [
    ...gaps.map((gap) => GAP_SENTENCES[gap]),
    ...settingsGaps,
    ...phpGaps,
  ]
  const notes = [
    ...keyNotes,
    ...(usesVite ? await viteNotesOf(folder, vite) : []),
  ]
  const startableWith =
    usesVite && missing.length === 0 ? vite.startableWith : undefined
  return {
    ready: missing.length === 0,
    ...(laravelVersion === undefined ? {} : { laravelVersion }),
    missing,
    ...(notes.length > 0 ? { notes } : {}),
    ...(startableWith === undefined ? {} : { startableWith }),
  }
}
