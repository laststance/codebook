import { posix } from 'node:path'

import {
  NEXT_PACKAGE_DISCOVERY_APP_LIMIT,
  NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
} from '../constants'

import { describeReadFailure, readViteEntry } from './discoverNextPackages'
import { listRepositoryFiles } from './listRepositoryFiles'
import { readLaravelApplication } from './readLaravelApplication'
import { readNodeVersion } from './readNodeVersion'
import type {
  LaravelAdapterReadiness,
  LaravelPackageReadiness,
} from './readRepositoryAdapterReadiness'
import { resolveLaravelPackage } from './resolveLaravelPackage'
import type { NextPackageTruncationReason } from './scanNextPackages'
import { sleepUntilAborted } from './sleepUntilAborted'
import { waitWithin } from './waitWithin'

/** The applications below the root, and whether the list is complete. */
type LaravelDiscovery = Pick<
  LaravelAdapterReadiness,
  'packages' | 'packagesTruncated' | 'packagesTruncatedReason'
>

/** A folder of installed packages: a package can bring an `artisan` of its own, which is no application of the learner's. */
const INSTALLED_PACKAGES = /(?:^|\/)(?:vendor|node_modules)(?:\/|$)/

/** Gives what was found, and why some may be missing when some may. @example discoveryOf([], 'deadline') // => { packages: [], packagesTruncated: true, packagesTruncatedReason: 'deadline' } */
const discoveryOf = (
  packages: LaravelPackageReadiness[],
  cut?: NextPackageTruncationReason,
): LaravelDiscovery => ({
  packages,
  packagesTruncated: cut !== undefined,
  ...(cut ? { packagesTruncatedReason: cut } : {}),
})

/**
 * Reads one application as a start with its `packageRoot` would; a folder that a start refuses is listed with that sentence.
 * Called by {@link discoverLaravelApplications}.
 */
async function readApplicationBelowRoot(
  repositoryRoot: string,
  packageRoot: string,
  readNode: () => Promise<string | undefined>,
): Promise<LaravelPackageReadiness> {
  try {
    const resolved = await resolveLaravelPackage(repositoryRoot, packageRoot)
    const vite = await readViteEntry(resolved, packageRoot, readNode)
    return {
      packageRoot,
      ...(await readLaravelApplication(
        repositoryRoot,
        resolved.packageRoot,
        vite,
      )),
    }
  } catch (error) {
    return { packageRoot, ready: false, missing: [describeReadFailure(error)] }
  }
}

/**
 * Finds the Laravel applications below the repository root by their `artisan` files, at any depth, for `codebook_status`.
 *
 * Why it does not ask the list of Vite apps: an application whose `dev` script only wraps Vite (`concurrently "php artisan serve" "vite"`) and which holds no `index.html` is no Vite app by the rule of {@link isViteAppManifest}, so it stood in no list.
 * Called by {@link readStatusAdapterReadiness} beside its other searches.
 *
 * @param repositoryRoot - The opened repository's root.
 * @param options - The configured Node, which Vite's `engines.node` is judged against, the time for the whole search, and the signal that ends it.
 * @returns The applications, those nearest to the root first, each with what a start would say; `packagesTruncated` with its reason when Git failed, the time was up, a folder has a name that no configuration can hold, or there are more than the list holds.
 * @example (await discoverLaravelApplications('/repo', { node, timeoutMs: 5_000, signal })).packages // => [{ packageRoot: 'apps/shop', ready: true, laravelVersion: '13.41.0', missing: [] }]
 */
export async function discoverLaravelApplications(
  repositoryRoot: string,
  {
    node,
    timeoutMs,
    signal,
  }: { node: string | undefined; timeoutMs: number; signal: AbortSignal },
): Promise<LaravelDiscovery> {
  const deadlineAt = Date.now() + timeoutMs
  let nodeVersion: Promise<string | undefined> | undefined
  const readNode = (): Promise<string | undefined> =>
    (nodeVersion ??= node
      ? readNodeVersion(node, signal)
      : Promise.resolve(undefined))
  const search = async (): Promise<LaravelDiscovery> => {
    const { paths, cut } = await listRepositoryFiles(
      repositoryRoot,
      ['artisan'],
      {
        timeoutMs,
        maxBuffer: NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
        signal,
        isPastDeadline: () => Date.now() >= deadlineAt,
      },
    )
    const folders = paths
      .map((path) => posix.dirname(path))
      // The root has its own readiness and its own `packageRoot: "."`.
      .filter((folder) => folder !== '.' && !INSTALLED_PACKAGES.test(folder))
    const packages = await Promise.all(
      folders
        .slice(0, NEXT_PACKAGE_DISCOVERY_APP_LIMIT)
        .map((folder) =>
          readApplicationBelowRoot(repositoryRoot, folder, readNode),
        ),
    )
    return discoveryOf(
      packages,
      folders.length > packages.length ? 'limit' : cut,
    )
  }
  const found = await waitWithin(search(), {
    timeoutMs,
    signal,
    sleep: sleepUntilAborted,
  })
  return found ?? discoveryOf([], 'deadline')
}
