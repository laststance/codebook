import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

import { libraryBuildPath } from './assertLibraryRouteSupported'
import { findLibraryBuild } from './findLibraryBuild'
import { libraryBuildCommand } from './libraryBuildCommand'
import { readLibraryPackageName } from './readLibraryPackageName'
import { readPackageManifest } from './readPackageManifest'
import { resolveRepositoryPackageManager } from './resolveRepositoryPackageManager'

/** What the dialog and the status line say about a declared library before anything builds. */
type LibraryBuildDescription = {
  /** The library's package name. */
  package: string
  /** The command that builds it and its folder; absent for a library that is packed as it is. */
  buildCommand?: string
}

/**
 * Reads the library's package name and the command that builds it, best effort, for the editor's confirmation and the `Building <name> for the Example…` status line.
 *
 * Why it exists: the learner is told which command builds which package before it builds, but the checks that refuse a bad declaration run only after the confirmation (inside {@link prepareLibraryPackage}); this read decides nothing and refuses nothing.
 * Called by the product dependencies of a `node-script` run before it asks the learner.
 * @param workspace - The opened repository's root.
 * @param declaredPackageRoot - The declared `library.packageRoot`, relative to the repository root.
 * @param nodeExecutable - The external Node whose folder leads the `PATH` the manager is looked up on.
 * @returns The description, or `undefined` when the name or the command cannot be read.
 * @example
 * await describeLibraryBuild('/repo', 'packages/lib', '/node/bin/node') // => { package: '@demo/lib', buildCommand: 'pnpm run build in packages/lib' }
 */
export async function describeLibraryBuild(
  workspace: string,
  declaredPackageRoot: string,
  nodeExecutable: string,
): Promise<LibraryBuildDescription | undefined> {
  const name = await readLibraryPackageName(workspace, declaredPackageRoot)
  if (name === undefined) return undefined
  const repositoryRoot = await realpath(workspace)
  const libraryRoot = await realpath(resolve(workspace, declaredPackageRoot))
  const manager = await resolveRepositoryPackageManager(repositoryRoot, {
    pathText: libraryBuildPath(nodeExecutable, process.env.PATH ?? ''),
  })
  if (!manager.ok) return undefined
  const build = await findLibraryBuild({
    libraryRoot,
    manifest: await readPackageManifest(libraryRoot),
    repositoryRoot,
    packsWithScripts: manager.packsWithScripts,
  })
  if (build === undefined) return undefined
  return {
    package: name,
    buildCommand: libraryBuildCommand(manager.name, build, declaredPackageRoot),
  }
}
