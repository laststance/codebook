import { realpath } from 'node:fs/promises'
import { join } from 'node:path'

import { LARAVEL_STARTABLE_WITH } from '../constants'

import type { createPhpStatusCheck } from './createPhpStatusCheck'
import { isFile } from './isFile'
import { phpNeededByComposer } from './phpNeededByComposer'
import { readLaravelApplication } from './readLaravelApplication'
import type {
  LaravelAdapterReadiness,
  LaravelPackageReadiness,
  RepositoryAdapterReadiness,
  ViteAdapterReadiness,
  VitePackageReadiness,
} from './readRepositoryAdapterReadiness'

/** What the passive check of this machine's PHP found, asked in the repository's root. */
type PhpStatus = Awaited<ReturnType<ReturnType<typeof createPhpStatusCheck>>>

/** What `vite-dev` says of a folder that holds a Laravel application. */
const SERVED_BY_LARAVEL =
  'This folder holds a Laravel application (`artisan`), whose pages PHP serves. Use the adapter laravel-dev.'

/** What the root of a repository whose applications all lie below it reads; {@link readStatusAdapterReadiness} says it too. */
export const LARAVEL_ONLY_BELOW_ROOT =
  'The repository root holds no `artisan`. The Laravel applications below it are listed in packages: declare the packageRoot of the one the question is about. The run asks for PHP in that folder.'

/** Says of an application's folder that another adapter starts it. @example startedByLaravel(vite).ready // => false */
function startedByLaravel<
  Entry extends ViteAdapterReadiness | VitePackageReadiness,
>(entry: Entry): Entry {
  return {
    ...entry,
    ready: false,
    missing: [SERVED_BY_LARAVEL],
    startableWith: LARAVEL_STARTABLE_WITH,
  }
}

/** Splits what the check of PHP found into what no page of the application can do without (no PHP, one that is too old or runs in a container), and what only a stop in PHP needs. Called by {@link readRootApplication}. */
function phpFindingsOf({ missing, laravelPage }: PhpStatus): {
  missing: string[]
  notes: string[]
} {
  // Without an answer for a page, what was found stands as it is: nothing, or that the check still runs.
  if (!laravelPage) return { missing, notes: [] }
  return {
    missing: laravelPage.missing,
    notes: laravelPage.missingForStops.map(
      (sentence) => `Stops in the page work, stops in PHP do not: ${sentence}`,
    ),
  }
}

/** Names the versions that PHP told. Called by {@link readRootApplication}. @example versionsOf({ phpVersion: '8.5.13', missing: [] }) // => { phpVersion: '8.5.13' } */
function versionsOf({
  phpVersion,
  xdebugVersion,
}: PhpStatus): Pick<LaravelAdapterReadiness, 'phpVersion' | 'xdebugVersion'> {
  return {
    ...(phpVersion === undefined ? {} : { phpVersion }),
    ...(xdebugVersion === undefined ? {} : { xdebugVersion }),
  }
}

/**
 * Reads the application at the repository's root: its files, the PHP that was asked there and its Vite.
 * Called by {@link readLaravelReadiness} for a root that holds `artisan`.
 * @example (await readRootApplication('/repo', vite, php)).ready // => true
 */
async function readRootApplication(
  root: string,
  vite: ViteAdapterReadiness,
  php: PhpStatus,
): Promise<Omit<LaravelAdapterReadiness, 'rootIsApp' | 'packages'>> {
  const found = phpFindingsOf(php)
  const needed =
    php.phpVersion && (await phpNeededByComposer(root, php.phpVersion))
  const application = await readLaravelApplication(root, root, vite, [
    ...found.missing,
    ...(needed
      ? [
          `The installed packages of this application need PHP ${needed} or later, and \`php\` in its folder is PHP ${php.phpVersion}: the learner makes a newer PHP the first one on PATH there, or installs the packages for this one.`,
        ]
      : []),
  ])
  const notes = [...found.notes, ...(application.notes ?? [])]
  return {
    ...application,
    ...versionsOf(php),
    ...(notes.length > 0 ? { notes } : {}),
  }
}

/** Gives what refuses every run in the opened folder, as the search before said it of `laravel-dev`: a folder below the Git root. Called by {@link readLaravelReadiness} for a root that is an application. @example refusalOfFolder([LARAVEL_ONLY_BELOW_ROOT]) // => [] */
const refusalOfFolder = (missing: readonly string[] = []): string[] =>
  missing.filter((sentence) => sentence !== LARAVEL_ONLY_BELOW_ROOT)

/**
 * Finds the Laravel applications among the Vite apps below the root. Most were found by their `artisan` already ({@link discoverLaravelApplications}); one whose `artisan` it does not track is added here.
 * Called by {@link readLaravelReadiness}.
 * @returns `applications`, all of them, and `apps`: the whole list of Vite, an application marked as started by the other adapter.
 */
async function divideApps(
  root: string,
  listed: readonly VitePackageReadiness[] = [],
  found: readonly LaravelPackageReadiness[] = [],
): Promise<{
  applications: LaravelPackageReadiness[]
  apps: VitePackageReadiness[]
}> {
  const known = new Set(found.map(({ packageRoot }) => packageRoot))
  const divided = await Promise.all(
    listed.map(async (entry) => {
      const { packageRoot } = entry
      const folder = join(root, packageRoot)
      if (!(await isFile(join(folder, 'artisan')))) return { app: entry }
      const app = startedByLaravel(entry)
      if (known.has(packageRoot)) return { app }
      const application = await readLaravelApplication(root, folder, entry)
      return { app, application: { packageRoot, ...application } }
    }),
  )
  return {
    applications: [
      ...found,
      ...divided.flatMap(({ application }) => application ?? []),
    ],
    apps: divided.map(({ app }) => app),
  }
}

/** Says what `vite-dev` can still start beside the applications: not the root, when that is one, and the apps as {@link divideApps} marked them. Called by {@link readLaravelReadiness}. */
function viteBeside(
  vite: ViteAdapterReadiness,
  rootIsApp: boolean,
  packages: VitePackageReadiness[],
): ViteAdapterReadiness {
  const own = rootIsApp ? { ...startedByLaravel(vite), rootIsApp: false } : vite
  return vite.packages === undefined ? own : { ...own, packages }
}

/**
 * Reads the readiness of the `laravel-dev` adapter beside that of `vite-dev`, and takes the folders of a Laravel application away from the latter.
 *
 * Why it exists: a Laravel application holds a Vite project, so `vite-dev` reads it as an app it could start, and would open the scripts of its pages without the pages. A chat picks its adapter by `ready`, so exactly one of the two may be it.
 * Called for `codebook_status` and for the setup of a saved session. It reads files alone: nothing of the project runs, and PHP was asked before.
 *
 * @param workspace - The opened repository's root.
 * @param adapters - What the other adapters found there; `vite-dev` with the root and, in the status, the apps below it, and there `laravel-dev` with the applications below it, or with what refuses every run in a folder below the Git root.
 * @param php - What the check of PHP found in the root.
 * @returns The adapters with `laravel-dev` among them and each folder of an application marked by `startableWith` in `vite-dev`; the adapters themselves for a repository without one.
 * @example (await readLaravelReadiness('/repo', adapters, php))['laravel-dev'] // => { ready: true, rootIsApp: true, laravelVersion: '13.41.0', phpVersion: '8.5.13', xdebugVersion: '3.5.3', missing: [], packages: [] }
 */
export async function readLaravelReadiness(
  workspace: string,
  adapters: RepositoryAdapterReadiness,
  php: PhpStatus,
): Promise<RepositoryAdapterReadiness> {
  const vite = adapters['vite-dev']
  const root = await realpath(workspace).catch(() => workspace)
  const rootIsApp = await isFile(join(root, 'artisan'))
  const { packages: found, ...listing } = adapters['laravel-dev'] ?? {}
  const { applications, apps } = await divideApps(root, vite.packages, found)
  if (!rootIsApp && applications.length === 0) return adapters
  const refusal = rootIsApp
    ? refusalOfFolder(adapters['laravel-dev']?.missing)
    : [LARAVEL_ONLY_BELOW_ROOT]
  const own =
    refusal.length > 0
      ? { ready: false, missing: refusal }
      : await readRootApplication(root, vite, php)
  return {
    ...adapters,
    'vite-dev': viteBeside(vite, rootIsApp, apps),
    'laravel-dev': {
      ...listing,
      ...own,
      rootIsApp,
      packages: applications,
    },
  }
}
