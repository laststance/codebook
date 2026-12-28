import { realpath } from 'node:fs/promises'

import { LARAVEL_ADAPTER, REPOSITORY_BROWSER_PROFILE } from '../constants'
import type { RunPrerequisites } from '../runtime'

import { assertDevelopmentWorkspace } from './assertDevelopmentWorkspace'
import { declaresDevServer } from './declaresDevServer'
import { describeReadFailure } from './discoverNextPackages'
import { managedRunStateOf } from './managedRunStateMessages'
import { readStaticPageReadiness } from './readStaticPageReadiness'
import { resolveExpoWebPackage } from './resolveExpoWebPackage'
import { resolveNextPackage } from './resolveNextPackage'
import { resolveReactScriptsPackage } from './resolveReactScriptsPackage'
import { resolveStaticPagePackage } from './resolveStaticPagePackage'
import { resolveVitePackage } from './resolveVitePackage'
import {
  suggestNextPackageRoots,
  suggestVitePackageRoots,
} from './scanNextPackages'

/** The sentence of a vite-dev start whose window reported no Vite readiness. */
const VITE_READINESS_UNAVAILABLE =
  "Codebook could not read the Vite adapter's readiness for this window. Call codebook_status again, or reload the window, and retry."

/** The sentence of a react-scripts-dev start whose window reported no react-scripts readiness. */
const REACT_SCRIPTS_READINESS_UNAVAILABLE =
  "Codebook could not read the react-scripts adapter's readiness for this window. Call codebook_status again, or reload the window, and retry."

/** The sentence of an expo-web-dev start whose window reported no Expo readiness. */
const EXPO_WEB_READINESS_UNAVAILABLE =
  "Codebook could not read the Expo adapter's readiness for this window. Call codebook_status again, or reload the window, and retry."

/** The sentence of a static-page start whose window reported no static-page readiness. */
const STATIC_PAGE_READINESS_UNAVAILABLE =
  "Codebook could not read the static-page adapter's readiness for this window. Call codebook_status again, or reload the window, and retry."

/**
 * Picks the prerequisites a repository-browser start waits on from its configured adapter, so a Vite app without Next is not refused by Next's workspace checks.
 *
 * The repository-browser profile's own `ready`/`missing` describe the Next adapter (its dependencies and `.next/dev` lock); a `vite-dev` start waits on the `vite-dev` entry of {@link StudyEnvironment.prerequisites}' `adapters` instead, which already holds the shared prerequisites, Vite's gates and any managed run that blocks a start. Called by {@link StudyService} when a configured run begins.
 *
 * @param prerequisites - What the environment reported for this window.
 * @param profile - The profile of the run that is starting.
 * @param configuration - The run's configuration; only its `adapter` is read.
 * @returns
 * - The `vite-dev` readiness when a repository-browser run declares `adapter: "vite-dev"` and the environment reports adapters
 * - A not-ready result with one `missing` sentence when the run declares `adapter: "vite-dev"` and the environment reported the repository-browser profile's readiness without an entry for the adapter (a `react-scripts-dev` run gets a sentence about the react-scripts adapter), so the Next readiness never judges a Vite or react-scripts app
 * - For `adapter: "laravel-dev"` what blocks every start alone ({@link sharedStartPrerequisites})
 * - `undefined` for any other profile or adapter, or when the environment reported no profile readiness at all, so the caller keeps the profile's own or the window's overall prerequisites
 * @example
 * repositoryBrowserStartPrerequisites(prerequisites, 'repository-browser', { adapter: 'vite-dev' })
 * // => { ready: true, missing: [], installed: true, version: '8.3.5', … }
 */
export function repositoryBrowserStartPrerequisites(
  prerequisites: RunPrerequisites,
  profile: string,
  configuration: unknown,
): { ready: boolean; missing: string[] } | undefined {
  // Only a repository-browser run declares an adapter; other profiles keep their own prerequisites.
  if (profile !== REPOSITORY_BROWSER_PROFILE) return undefined
  const adapter =
    typeof configuration === 'object' &&
    configuration !== null &&
    'adapter' in configuration
      ? configuration.adapter
      : undefined
  // A Laravel application is judged by its run, with its declaration and before anything of it starts (its folder, its PHP, its Vite): the status asks for PHP in the root only.
  if (adapter === LARAVEL_ADAPTER)
    return sharedStartPrerequisites(prerequisites)
  // The Next adapter is what the profile's own readiness already describes.
  if (
    adapter !== 'vite-dev' &&
    adapter !== 'react-scripts-dev' &&
    adapter !== 'expo-web-dev' &&
    adapter !== 'static-page'
  )
    return undefined
  const profileReadiness = prerequisites.profiles?.[REPOSITORY_BROWSER_PROFILE]
  // Without any profile readiness the caller keeps the window's overall prerequisites, which judge no adapter.
  if (!profileReadiness) return undefined
  // A profile readiness without the adapter's entry describes Next only, so it never judges a Vite or react-scripts app.
  return (
    profileReadiness.adapters?.[adapter] ?? {
      ready: false,
      missing: [
        {
          'vite-dev': VITE_READINESS_UNAVAILABLE,
          'react-scripts-dev': REACT_SCRIPTS_READINESS_UNAVAILABLE,
          'expo-web-dev': EXPO_WEB_READINESS_UNAVAILABLE,
          'static-page': STATIC_PAGE_READINESS_UNAVAILABLE,
        }[adapter],
      ],
    }
  )
}

/**
 * Judges a `next-dev-webpack` start whose configuration declares a `packageRoot` below the repository root, by the selected package and not by the root's readiness.
 *
 * The shared prerequisites (Node, Chrome) stay the window's own; the package is judged by {@link resolveNextPackage} (real path, then Next installation) and by its own `.next/dev` checks, so a root without Next, or an unrelated root `.next/dev/lock`, never blocks a nested start. Called by {@link StudyService} before it falls back to {@link repositoryBrowserStartPrerequisites}.
 *
 * @param prerequisites - What the environment reported; only its shared `ready`/`missing` (Node, Chrome) are read.
 * @param profile - The profile of the run that is starting.
 * @param configuration - The run's configuration; `adapter` and `packageRoot` are read.
 * @param workspace - The opened repository's root.
 * @param signal - Ends the check when the run is cancelled.
 * @returns
 * - `undefined` for any other profile or adapter, or a root app (absent `packageRoot`), so the caller keeps today's readiness
 * - The shared prerequisites joined with the selected package's own gaps
 * @throws `INVALID_CONFIGURATION` for an unusable `packageRoot` and `PREREQUISITE_MISSING` for a missing Next, before the shared gaps are judged (refusal order: real path, Next installation).
 * @example
 * await selectedNextPackageStartPrerequisites(prerequisites, 'repository-browser', { adapter: 'next-dev-webpack', packageRoot: 'examples/widgets-next' }, '/repo', signal)
 * // => { ready: true, missing: [] }
 */
export async function selectedNextPackageStartPrerequisites(
  prerequisites: RunPrerequisites,
  profile: string,
  configuration: unknown,
  workspace: string,
  signal: AbortSignal,
): Promise<{ ready: boolean; missing: string[] } | undefined> {
  if (
    profile !== REPOSITORY_BROWSER_PROFILE ||
    typeof configuration !== 'object' ||
    configuration === null ||
    !('adapter' in configuration) ||
    configuration.adapter !== 'next-dev-webpack' ||
    !('packageRoot' in configuration) ||
    typeof configuration.packageRoot !== 'string' ||
    configuration.packageRoot === '.'
  )
    return undefined
  const nextPackage = await resolveNextPackage(
    workspace,
    configuration.packageRoot,
    // A refusal names up to five discovered apps (DX-5).
    { suggest: () => suggestNextPackageRoots(workspace) },
  )
  const packageGaps = await assertDevelopmentWorkspace(
    nextPackage.packageRoot,
    signal,
    undefined,
    nextPackage.nextFolder,
  ).then(
    () => [],
    // Errno only, never the absolute path an unreadable `.next` carries.
    (error: unknown) => [describeReadFailure(error)],
  )
  const missing = [...prerequisites.missing, ...packageGaps]
  return { ready: missing.length === 0, missing }
}

/**
 * Judges a `vite-dev` start whose configuration declares a `packageRoot` below the repository root, by the selected app and not by the root's readiness.
 *
 * The shared prerequisites (Node, Chrome, a managed run) stay the window's own; the app is judged by {@link resolveVitePackage} (real path, then the Vite app rule), so a root without Vite never blocks a nested start. Vite's own installation, version, `engines.node` and `dev` script are judged by the run's workspace check before any process starts (decision D7). Called by {@link StudyService} before it falls back to {@link repositoryBrowserStartPrerequisites}.
 *
 * @param prerequisites - What the environment reported; only its shared `ready`/`missing` are read.
 * @param profile - The profile of the run that is starting.
 * @param configuration - The run's configuration; `adapter` and `packageRoot` are read.
 * @param workspace - The opened repository's root.
 * @returns
 * - `undefined` for any other profile or adapter, or a root app (absent `packageRoot`), so the caller keeps today's readiness
 * - The shared prerequisites and any managed-run state when the folder is a Vite app
 * @throws `INVALID_CONFIGURATION` for an unusable `packageRoot`, before the shared gaps are judged.
 * @example
 * await selectedVitePackageStartPrerequisites(prerequisites, 'repository-browser', { adapter: 'vite-dev', packageRoot: 'examples/widgets-vite' }, '/repo')
 * // => { ready: true, missing: [] }
 */
export async function selectedVitePackageStartPrerequisites(
  prerequisites: RunPrerequisites,
  profile: string,
  configuration: unknown,
  workspace: string,
): Promise<{ ready: boolean; missing: string[] } | undefined> {
  if (
    profile !== REPOSITORY_BROWSER_PROFILE ||
    typeof configuration !== 'object' ||
    configuration === null ||
    !('adapter' in configuration) ||
    (configuration.adapter !== 'vite-dev' &&
      configuration.adapter !== 'react-scripts-dev' &&
      configuration.adapter !== 'expo-web-dev' &&
      configuration.adapter !== 'static-page') ||
    !('packageRoot' in configuration) ||
    typeof configuration.packageRoot !== 'string' ||
    configuration.packageRoot === '.'
  )
    return undefined
  // A react-scripts or Expo app is judged by the same app rule the run applies; a Vite app by Vite's.
  if (configuration.adapter === 'react-scripts-dev')
    await resolveReactScriptsPackage(workspace, configuration.packageRoot)
  else if (configuration.adapter === 'expo-web-dev')
    await resolveExpoWebPackage(workspace, configuration.packageRoot)
  else if (configuration.adapter === 'static-page')
    await resolveStaticPagePackage(workspace, configuration.packageRoot)
  else
    await resolveVitePackage(workspace, configuration.packageRoot, {
      // A refusal names up to five discovered apps.
      suggest: () => suggestVitePackageRoots(workspace),
    })
  return sharedStartPrerequisites(prerequisites)
}

/**
 * Keeps of the window's readiness what blocks every repository-browser start: the shared prerequisites (Node, Chrome) and a managed run that is preparing or releasing.
 * Called for a start that its own run judges with its declaration, so the root's adapter readiness must not decide it.
 * @param prerequisites - What the environment reported.
 * @returns The shared gaps; ready without any.
 * @example sharedStartPrerequisites({ ready: false, missing: ['Chrome is missing.'] }) // => { ready: false, missing: ['Chrome is missing.'] }
 */
function sharedStartPrerequisites(prerequisites: RunPrerequisites): {
  ready: boolean
  missing: string[]
} {
  const missing = [
    ...prerequisites.missing,
    ...managedRunStateOf(
      prerequisites.profiles?.[REPOSITORY_BROWSER_PROFILE]?.missing ?? [],
    ),
  ]
  return { ready: missing.length === 0, missing }
}

/**
 * Judges a start at the repository root that declares `devServer` by the shared prerequisites only.
 *
 * The root's readiness is read without the declaration, so an app whose `dev` or `start` script wraps the server would be refused although `devServer.command` names its start. The run's workspace check judges the app with the declaration, before any process starts, as it does for an app below the root ({@link selectedVitePackageStartPrerequisites}). Called by {@link StudyService} before {@link repositoryBrowserStartPrerequisites}.
 *
 * @param prerequisites - What the environment reported.
 * @param profile - The profile of the run that is starting.
 * @param configuration - The run's configuration; only whether it declares `devServer` is read, which its schema accepts for `vite-dev` and `react-scripts-dev` alone.
 * @returns The shared prerequisites, or `undefined` for a run without the declaration, so the caller keeps today's readiness.
 * @example
 * declaredDevServerStartPrerequisites(prerequisites, 'repository-browser', { adapter: 'vite-dev', devServer: { command: 'vite' } })
 * // => { ready: true, missing: [] }
 */
export function declaredDevServerStartPrerequisites(
  prerequisites: RunPrerequisites,
  profile: string,
  configuration: unknown,
): { ready: boolean; missing: string[] } | undefined {
  return profile === REPOSITORY_BROWSER_PROFILE &&
    typeof configuration === 'object' &&
    configuration !== null &&
    declaresDevServer(configuration)
    ? sharedStartPrerequisites(prerequisites)
    : undefined
}

/**
 * Judges a root `static-page` start that declares an `entryPath` other than `/` by that entry page, not by the root's precomputed `index.html` readiness.
 *
 * The root readiness always judges `/` (`index.html`), so a root with only `demo.html` would be refused `no-entry-page` before the adapter judged the declared page. The shared prerequisites (Node, Chrome, a managed run) stay the window's own. Called by {@link StudyService} before {@link repositoryBrowserStartPrerequisites}.
 *
 * @param prerequisites - What the environment reported; its shared `missing` and the profile's managed-run sentences are read.
 * @param profile - The profile of the run that is starting.
 * @param configuration - The run's configuration; `adapter`, `packageRoot` and `entryPath` are read.
 * @param workspace - The opened repository's root, which is the page folder.
 * @returns
 * - `undefined` for any other profile or adapter, a nested `packageRoot`, or an absent or `/` entry, so the caller keeps the root readiness
 * - The shared prerequisites joined with the declared entry's own gap (`no-entry-page`, `needs-bundler: …`, `entry-unreadable`)
 * @example
 * await rootStaticPageEntryStartPrerequisites(prerequisites, 'repository-browser', { adapter: 'static-page', entryPath: '/demo.html' }, '/repo')
 * // => { ready: true, missing: [] }
 */
export async function rootStaticPageEntryStartPrerequisites(
  prerequisites: RunPrerequisites,
  profile: string,
  configuration: unknown,
  workspace: string,
): Promise<{ ready: boolean; missing: string[] } | undefined> {
  if (
    profile !== REPOSITORY_BROWSER_PROFILE ||
    typeof configuration !== 'object' ||
    configuration === null ||
    !('adapter' in configuration) ||
    configuration.adapter !== 'static-page' ||
    !('entryPath' in configuration) ||
    typeof configuration.entryPath !== 'string' ||
    configuration.entryPath === '/' ||
    // A nested page is judged by its own folder.
    ('packageRoot' in configuration &&
      typeof configuration.packageRoot === 'string' &&
      configuration.packageRoot !== '.')
  )
    return undefined
  const entryReadiness = await readStaticPageReadiness(
    await realpath(workspace).catch(() => workspace),
    configuration.entryPath,
  )
  const missing = [
    ...sharedStartPrerequisites(prerequisites).missing,
    ...entryReadiness.missing,
  ]
  return { ready: missing.length === 0, missing }
}

/**
 * Says whether a start is a `next-dev-webpack` run of the repository root (no `packageRoot`, or `"."`).
 *
 * Called by {@link StudyService} to decide whether a refused root start may point to the Next apps below the root (DX-19).
 *
 * @param profile - The profile of the run that is starting.
 * @param configuration - The run's configuration.
 * @returns `true` for a repository-browser run of the `next-dev-webpack` adapter without a non-root `packageRoot`.
 * @example isRootNextStart('repository-browser', { adapter: 'next-dev-webpack' }) // => true
 */
export function isRootNextStart(
  profile: string,
  configuration: unknown,
): boolean {
  if (
    profile !== REPOSITORY_BROWSER_PROFILE ||
    typeof configuration !== 'object' ||
    configuration === null ||
    !('adapter' in configuration) ||
    configuration.adapter !== 'next-dev-webpack'
  )
    return false
  return (
    !('packageRoot' in configuration) ||
    configuration.packageRoot === undefined ||
    configuration.packageRoot === '.'
  )
}
