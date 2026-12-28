import { join, posix } from 'node:path'

import {
  NEXT_PACKAGE_DISCOVERY_APP_LIMIT,
  NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
  REPOSITORY_GIT_TIMEOUT_MS,
  WXT_CONFIG_FILE_NAMES,
} from '../constants'

import { listRepositoryFiles } from './listRepositoryFiles'
import { readInstalledWxtVersion } from './readInstalledWxtVersion'
import type { NextPackageTruncationReason } from './scanNextPackages'

/** One WXT project `codebook_status` lists: its folder (repository-relative, `.` for the root) and the WXT version resolved from it, or `missing` when the project's dependencies are not installed. */
export interface WxtProjectReport {
  folder: string
  wxtVersion: string
}

/** The WXT projects of a repository, and why some may be missing when some may. */
type WxtProjectDiscovery = {
  projects: WxtProjectReport[]
  cut?: NextPackageTruncationReason
}

/**
 * Lists the WXT projects of a repository for `codebook_status`: every folder that holds a WXT config, at any depth, nearest to the root first. No config is executed.
 * Called by {@link readWxtProjectStatus} when the environment reports the `chrome-extension` profile's prerequisites.
 * @param root - The absolute repository root.
 * @returns Each project's folder and installed WXT version (or `missing`); at most {@link NEXT_PACKAGE_DISCOVERY_APP_LIMIT}, with the reason of a cut list.
 * @example await discoverWxtProjects('/repo') // => { projects: [{ folder: 'apps/clipper', wxtVersion: '0.21.4' }] }
 */
export async function discoverWxtProjects(
  root: string,
): Promise<WxtProjectDiscovery> {
  const deadlineAt = Date.now() + REPOSITORY_GIT_TIMEOUT_MS
  const { paths, cut } = await listRepositoryFiles(
    root,
    WXT_CONFIG_FILE_NAMES,
    {
      timeoutMs: REPOSITORY_GIT_TIMEOUT_MS,
      maxBuffer: NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
      isPastDeadline: () => Date.now() >= deadlineAt,
    },
  )
  // A folder with two config files is one project.
  const folders = [...new Set(paths.map((path) => posix.dirname(path)))]
  const projects = await Promise.all(
    folders.slice(0, NEXT_PACKAGE_DISCOVERY_APP_LIMIT).map(async (folder) => {
      // The same lookup the build uses, so status and start agree.
      const wxtVersion =
        (await readInstalledWxtVersion(join(root, folder))) ?? 'missing'
      return {
        folder,
        wxtVersion,
      }
    }),
  )
  if (folders.length > projects.length) return { projects, cut: 'limit' }
  return { projects, ...(cut ? { cut } : {}) }
}
