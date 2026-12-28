import { delimiter, dirname } from 'node:path'

import type { LibraryPackageManagerName } from '../constants'

import {
  boundedPackageManagerText,
  resolveRepositoryPackageManager,
} from './resolveRepositoryPackageManager'

/** What `codebook_status` says about the repository's package manager under the `node-script` prerequisites. */
export type RepositoryPackageManagerStatus =
  | {
      name: LibraryPackageManagerName
      found: true
      /** The version the root `packageManager` field declares; `null` without the field. */
      version: string | null
    }
  | {
      found: false
      /** `missing`: the manager is not on `PATH`; `unsupported`: the field is malformed or names a manager Codebook does not know; `unknown`: no field, and the files of two managers. */
      reason: 'missing' | 'unsupported' | 'unknown'
      /** The manager name that was not found, the declared `packageManager` text, or the lockfile names found. */
      packageManager: string
    }

/**
 * Reports which package manager the library route would build the repository with and whether it is installed, so an agent knows before a start that `library` cannot work here.
 * It never refuses a start: only a run that declares `library` needs the manager.
 * Called by the environment when it reports the `node-script` profile's prerequisites.
 * @param workspace - The opened repository's root.
 * @param nodeExecutable - The external Node whose folder leads the `PATH` the manager is looked up on, or `undefined` when none resolves.
 * @returns The status: name, found and version, or the reason the manager cannot be used.
 * @example
 * await describeRepositoryPackageManager('/repo', '/node/bin/node') // => { name: 'pnpm', found: true, version: '11.23.0' }
 */
export async function describeRepositoryPackageManager(
  workspace: string,
  nodeExecutable: string | undefined,
): Promise<RepositoryPackageManagerStatus> {
  const hostPath = process.env.PATH ?? ''
  const pathText =
    nodeExecutable === undefined
      ? hostPath
      : `${dirname(nodeExecutable)}${delimiter}${hostPath}`
  const result = await resolveRepositoryPackageManager(workspace, { pathText })
  if (result.ok)
    return { name: result.name, found: true, version: result.version }
  const reason =
    result.reason === 'package-manager-missing'
      ? 'missing'
      : result.reason === 'package-manager-unsupported'
        ? 'unsupported'
        : 'unknown'
  return {
    found: false,
    reason,
    packageManager: boundedPackageManagerText(result.packageManager),
  }
}
