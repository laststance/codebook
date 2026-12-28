import { realpath } from 'node:fs/promises'
import { join } from 'node:path'

import {
  NEXT_PACKAGE_DISCOVERY_MANIFEST_BYTES,
  REPOSITORY_GIT_TOPLEVEL_BYTES,
  REPOSITORY_GIT_TIMEOUT_MS,
} from '../constants'

import {
  describeNestedWorkspace,
  describeNestedWorkspaceRecovery,
} from './describeNestedWorkspace'
import { describePackagesTruncation } from './describePackagesTruncation'
import { discoverLaravelApplications } from './discoverLaravelApplications'
import {
  discoverPackages,
  type DiscoverPackagesOptions,
} from './discoverNextPackages'
import { discoverStaticPages } from './discoverStaticPages'
import { isFile } from './isFile'
import { manifestDeclaresExpo } from './manifestDeclaresPackage'
import { manifestNamesNext } from './nextManifest'
import { manifestDeclaresReactScripts } from './reactScriptsManifest'
import { LARAVEL_ONLY_BELOW_ROOT } from './readLaravelReadiness'
import { readNextRouterKind } from './readNextRouterKind'
import {
  readRepositoryAdapterReadiness,
  type ExpoWebAdapterReadiness,
  type NextAdapterReadiness,
  type ReactScriptsAdapterReadiness,
  type RepositoryAdapterReadiness,
  type StaticPageAdapterReadiness,
  type ViteAdapterReadiness,
} from './readRepositoryAdapterReadiness'
import { readRepositoryBuildText } from './readRepositoryBuildText'
import { readGitTopLevel } from './runOpenedFolderGit'
import type { NextPackageTruncationReason } from './scanNextPackages'
import { isViteAppManifest } from './viteAppManifest'

/**
 * Says whether the opened root is itself the Next app: its `package.json` names `next` and it has a route folder (E3).
 *
 * A hoisted root `node_modules/next` alone never makes the root the choice. Called by {@link readStatusAdapterReadiness} and by {@link pointRootStartToPackages}.
 *
 * @param workspace - The opened repository's root.
 * @returns `true` for a root app; `false` for an unreadable manifest, no `next` dependency or no route folder.
 * @example await readRootIsApp('/repo') // => false for a monorepo root that only hoists Next
 */
export async function readRootIsApp(workspace: string): Promise<boolean> {
  const text = await readRepositoryBuildText(
    workspace,
    'package.json',
    NEXT_PACKAGE_DISCOVERY_MANIFEST_BYTES,
  ).catch(() => undefined)
  if (text === undefined) return false
  let namesNext: boolean
  try {
    namesNext = manifestNamesNext(JSON.parse(text))
  } catch {
    return false
  }
  return namesNext && (await readNextRouterKind(workspace)) !== 'none'
}

/**
 * Says whether the opened root is itself the Vite app by decision D5 (widened for Vite+ in API 1.58): its `package.json` declares `vite` with `index.html` or an accepted `dev` script, or declares `vite-plus` with both `index.html` and a Vite/`vp` dev script.
 *
 * A hoisted root `node_modules/vite` or `node_modules/vite-plus` alone never makes the root the choice. Called by {@link readStatusAdapterReadiness}.
 *
 * @param workspace - The opened repository's root.
 * @returns `true` for a root Vite app; `false` for an unreadable manifest, no `vite`/`vite-plus` app declaration, or a Vitest-/tooling-only root.
 * @example await readRootIsViteApp('/repo') // => false for a monorepo root that only hoists Vite
 */
async function readRootIsViteApp(workspace: string): Promise<boolean> {
  const text = await readRepositoryBuildText(
    workspace,
    'package.json',
    NEXT_PACKAGE_DISCOVERY_MANIFEST_BYTES,
  ).catch(() => undefined)
  if (text === undefined) return false
  try {
    return await isViteAppManifest(JSON.parse(text), workspace)
  } catch {
    return false
  }
}

/**
 * Says whether the opened root is itself the react-scripts app: its `package.json` declares `react-scripts`.
 *
 * A hoisted root `node_modules/react-scripts` alone never makes the root the choice. Called by {@link readStatusAdapterReadiness}.
 *
 * @param workspace - The opened repository's root.
 * @returns `true` for a root react-scripts app; `false` for an unreadable manifest or no `react-scripts` declaration.
 * @example await readRootIsReactScriptsApp('/repo') // => false for a monorepo root that only hoists react-scripts
 */
async function readRootIsReactScriptsApp(workspace: string): Promise<boolean> {
  const text = await readRepositoryBuildText(
    workspace,
    'package.json',
    NEXT_PACKAGE_DISCOVERY_MANIFEST_BYTES,
  ).catch(() => undefined)
  if (text === undefined) return false
  try {
    return manifestDeclaresReactScripts(JSON.parse(text))
  } catch {
    return false
  }
}

/**
 * Says whether the opened root is itself the Expo app: its `package.json` declares `expo`.
 *
 * A hoisted root `node_modules/expo` alone never makes the root the choice. Called by {@link readStatusAdapterReadiness}.
 *
 * @param workspace - The opened repository's root.
 * @returns `true` for a root Expo app; `false` for an unreadable manifest or no `expo` declaration.
 * @example await readRootIsExpoWebApp('/repo') // => false for a monorepo root that only hoists expo
 */
async function readRootIsExpoWebApp(workspace: string): Promise<boolean> {
  const text = await readRepositoryBuildText(
    workspace,
    'package.json',
    NEXT_PACKAGE_DISCOVERY_MANIFEST_BYTES,
  ).catch(() => undefined)
  if (text === undefined) return false
  try {
    return manifestDeclaresExpo(JSON.parse(text))
  } catch {
    return false
  }
}

/**
 * Says for each adapter whether the opened root is itself its app.
 * Called by {@link readStatusAdapterReadiness}; the root manifest is read whatever Git answers.
 * @param workspace - The opened repository's root.
 * @returns One flag per adapter.
 * @example await readRootApps('/repo') // => { next: false, vite: false, reactScripts: false, expoWeb: true }
 */
async function readRootApps(workspace: string): Promise<{
  next: boolean
  vite: boolean
  reactScripts: boolean
  expoWeb: boolean
}> {
  const [next, vite, reactScripts, expoWeb] = await Promise.all([
    readRootIsApp(workspace),
    readRootIsViteApp(workspace),
    readRootIsReactScriptsApp(workspace),
    readRootIsExpoWebApp(workspace),
  ])
  return { next, vite, reactScripts, expoWeb }
}

/** Tells the Git root above an opened folder within `timeoutMs`; `undefined` when the folder is that root itself, or when Git names none. */
async function readGitRootAbove(
  workspace: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ gitRoot: string; workspace: string } | undefined> {
  try {
    const [top, real] = await Promise.all([
      readGitTopLevel(workspace, {
        timeoutMs: Math.max(1, timeoutMs),
        maxBuffer: REPOSITORY_GIT_TOPLEVEL_BYTES,
        signal,
      }).then((path) => realpath(path)),
      realpath(workspace),
    ])
    return top === real ? undefined : { gitRoot: top, workspace: real }
  } catch {
    return undefined
  }
}

/** The options of {@link readStatusAdapterReadiness}; the discovery's clock, deadline and entry reader are injectable. */
type StatusReadinessOptions = {
  /** The discovery's clock, deadline, limits, owned lock and entry reader; `now` and `timeoutMs` also bound the placement read, which shares the discovery's one deadline. */
  discovery?: DiscoverPackagesOptions
}

/**
 * Reads the repository-browser readiness `codebook_status` reports: {@link readRepositoryAdapterReadiness} plus `rootIsApp` and the apps and plain pages below the root (one pass for the apps, {@link discoverPackages}; one for the pages, {@link discoverStaticPages}).
 *
 * Why it exists: the chat chooses the app from `packages` (each entry's `ready` and `missing` are what a start with that `packageRoot` checks), a list that was cut says so in `notes` with the way to name a missing app, and a workspace opened below the Git root reports every adapter not ready with the adapter-aware recovery, because source authoring refuses every run there. The searches start beside the other adapters' reads and share one deadline with the placement read (5 s). Called by the environment's `prerequisites` for `codebook_status`.
 *
 * @param workspace - The opened folder.
 * @param node - The configured Node executable, when one resolved.
 * @param signal - Ends the Node version read and the Git calls.
 * @param options - Injectable discovery options for tests.
 * @returns
 * - Opened at the repository root, or in no Git repository: the base report with `rootIsApp`, `packages`, `packagesTruncated` (and, for a cut list, `packagesTruncatedReason` and a sentence in `notes`); a root without Next points to `packages` and `packageRoot` in its `missing`
 * - Opened below the Git root: every adapter `ready: false` with the nested-folder recovery in `missing`, `packages` empty
 * @example
 * await readStatusAdapterReadiness('/repo', '/usr/bin/node', signal) // => { 'next-dev-webpack': { ready: false, rootIsApp: false, packages: [{ packageRoot: 'apps/shop', … }], packagesTruncated: false, … }, 'vite-dev': … }
 */
export async function readStatusAdapterReadiness(
  workspace: string,
  node: string | undefined,
  signal: AbortSignal,
  options: StatusReadinessOptions = {},
): Promise<RepositoryAdapterReadiness> {
  // One deadline covers the placement read and the searches, so a slow Git costs a search its share instead of doubling the wait.
  const now = options.discovery?.now ?? Date.now
  const deadlineAt =
    now() + (options.discovery?.timeoutMs ?? REPOSITORY_GIT_TIMEOUT_MS)
  const nested = await readGitRootAbove(workspace, signal, deadlineAt - now())
  if (nested)
    return nestedReadinessOf(
      await readRepositoryAdapterReadiness(workspace, node, signal),
      describeNestedWorkspaceRecovery(
        describeNestedWorkspace(nested.gitRoot, nested.workspace),
      ),
      await isFile(join(workspace, 'artisan')),
    )
  const [base, rootApps, discovery, pages, laravel] = await Promise.all([
    readRepositoryAdapterReadiness(workspace, node, signal),
    readRootApps(workspace),
    discoverPackages(workspace, {
      node,
      ...options.discovery,
      timeoutMs: Math.max(0, deadlineAt - now()),
      signal,
    }),
    staticPageListing(workspace, {
      now,
      timeoutMs: Math.max(0, deadlineAt - now()),
      signal,
    }),
    discoverLaravelApplications(workspace, {
      node,
      timeoutMs: Math.max(0, deadlineAt - now()),
      signal,
    }),
  ])
  const next: NextAdapterReadiness = {
    ...base['next-dev-webpack'],
    rootIsApp: rootApps.next,
    ...discovery.next,
  }
  const vite: ViteAdapterReadiness = {
    ...base['vite-dev'],
    rootIsApp: rootApps.vite,
    ...discovery.vite,
  }
  const reactScripts: ReactScriptsAdapterReadiness = {
    ...base['react-scripts-dev'],
    rootIsApp: rootApps.reactScripts,
    ...discovery.reactScripts,
  }
  const expoWeb: ExpoWebAdapterReadiness = {
    ...base['expo-web-dev'],
    rootIsApp: rootApps.expoWeb,
    ...discovery.expoWeb,
  }
  const staticPage: StaticPageAdapterReadiness = {
    ...base['static-page'],
    ...pages,
  }
  return {
    'next-dev-webpack': withTruncationNote(
      { ...next, missing: rootMissing(next) },
      'Next apps',
    ),
    'vite-dev': withTruncationNote(vite, 'Vite apps'),
    'react-scripts-dev': withTruncationNote(reactScripts, 'react-scripts apps'),
    'expo-web-dev': withTruncationNote(expoWeb, 'Expo apps'),
    'static-page': withTruncationNote(staticPage, 'plain pages', '.html'),
    ...laravelBelowRoot(laravel),
  }
}

/**
 * Reports `laravel-dev` for a repository with applications below its root; {@link readLaravelReadiness} adds the root's own and PHP.
 * Called by {@link readStatusAdapterReadiness}.
 * @param discovery - What the search for `artisan` found.
 * @returns The one member `laravel-dev`, or none for a repository without such an application.
 * @example laravelBelowRoot({ packages: [], packagesTruncated: false }) // => {}
 */
function laravelBelowRoot(
  discovery: Awaited<ReturnType<typeof discoverLaravelApplications>>,
): Pick<RepositoryAdapterReadiness, 'laravel-dev'> {
  if (discovery.packages.length === 0) return {}
  return {
    'laravel-dev': withTruncationNote(
      {
        ready: false,
        rootIsApp: false,
        missing: [LARAVEL_ONLY_BELOW_ROOT],
        ...discovery,
      },
      'Laravel applications',
      'artisan',
    ),
  }
}

/**
 * Reports every adapter not ready in a workspace opened below the Git root, with the one recovery.
 * Called by {@link readStatusAdapterReadiness}.
 * @param base - Each adapter's facts of the opened folder.
 * @param recovery - The sentence that names the folder to open and the `packageRoot` to declare.
 * @param isLaravel - Whether the opened folder holds a Laravel application; {@link readLaravelReadiness} keeps what is said of it here.
 * @returns The report without any listed app.
 * @example nestedReadinessOf(base, 'This folder lies inside …', false)['vite-dev'].ready // => false
 */
function nestedReadinessOf(
  base: RepositoryAdapterReadiness,
  recovery: string,
  isLaravel: boolean,
): RepositoryAdapterReadiness {
  const refused = {
    ready: false,
    missing: [recovery],
    rootIsApp: false,
    packages: [],
    packagesTruncated: false,
  }
  return {
    'next-dev-webpack': { ...base['next-dev-webpack'], ...refused },
    'vite-dev': { ...base['vite-dev'], ...refused },
    'react-scripts-dev': { ...base['react-scripts-dev'], ...refused },
    'expo-web-dev': { ...base['expo-web-dev'], ...refused },
    'static-page': { ...base['static-page'], ...refused },
    ...(isLaravel ? { 'laravel-dev': refused } : {}),
  }
}

/**
 * Adds to an adapter's `notes` why its list of apps is incomplete and how the chat names a missing one.
 * Called by {@link readStatusAdapterReadiness} for each adapter; a complete list gets no note.
 * @param readiness - The adapter's report with its list.
 * @param apps - What the list holds: `Vite apps`.
 * @param file - The name or ending of the files the apps are found by.
 * @returns The report, with the sentence behind the notes it had.
 * @example withTruncationNote({ packagesTruncatedReason: 'deadline' }, 'Vite apps').notes?.length // => 1
 */
function withTruncationNote<
  Readiness extends {
    notes?: string[]
    packagesTruncatedReason?: NextPackageTruncationReason
  },
>(readiness: Readiness, apps: string, file = 'package.json'): Readiness {
  if (!readiness.packagesTruncatedReason) return readiness
  const sentence = describePackagesTruncation(
    { apps, file, declaredAs: 'packageRoot' },
    readiness.packagesTruncatedReason,
  )
  return { ...readiness, notes: [...(readiness.notes ?? []), sentence] }
}

/**
 * Lists the plain pages of the repository for the `static-page` status report; a search that fails lists none and says so.
 * Called by {@link readStatusAdapterReadiness}.
 * @param workspace - The opened folder.
 * @param options - The clock, the time and the cancellation.
 * @returns What {@link discoverStaticPages} found.
 * @example await staticPageListing('/repo', options) // => { rootIsApp: false, packages: [{ packageRoot: 'docs', … }], packagesTruncated: false }
 */
async function staticPageListing(
  workspace: string,
  options: Parameters<typeof discoverStaticPages>[1],
): Promise<Awaited<ReturnType<typeof discoverStaticPages>>> {
  try {
    return await discoverStaticPages(workspace, options)
  } catch {
    return {
      rootIsApp: false,
      packages: [],
      packagesTruncated: true,
      packagesTruncatedReason: 'git-failed',
    }
  }
}

/**
 * Rewrites the root's `missing` when Next is not installed at the root and apps were found below it.
 *
 * Called by {@link readStatusAdapterReadiness}. An installed root keeps its `missing`, and so does a root that is itself the app: its only gap is the install.
 *
 * @param next - The root's Next readiness with the discovery fields.
 * @returns The pointer to `packages` and `packageRoot`, or the unchanged `missing`.
 * @example rootMissing({ ready: false, missing: ['Install …'], packages: [], packagesTruncated: false }) // => ['Install …']
 */
function rootMissing(next: NextAdapterReadiness): string[] {
  // The router kind is read only where Next is installed.
  if (next.routerKind !== undefined || next.rootIsApp) return next.missing
  if (!next.packages || next.packages.length === 0) return next.missing
  return [
    "Next is not installed at the repository root, so the root is not the app. Next apps below the root are listed in packages: start the one the question is about by declaring its packageRoot (the entry's packageRoot value), and only when that entry's ready is true.",
  ]
}
