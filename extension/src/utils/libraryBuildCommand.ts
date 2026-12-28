import type { LibraryBuild } from './findLibraryBuild'

/**
 * Words the command that builds a library, with the folder it runs in.
 *
 * Why it exists: the learner is asked about the very command that runs, and a failure names it again. Called by the questions before a library run and by the library build.
 * @param packageManager - The package manager's name.
 * @param build - What {@link findLibraryBuild} found.
 * @param libraryFolder - The library's folder, relative to the repository root.
 * @returns The command and its folder; `undefined` for a library that is packed as it is.
 * @example
 * libraryBuildCommand('yarn', { script: 'compile', owner: 'library' }, 'packages/lib') // => 'yarn run compile in packages/lib'
 * libraryBuildCommand('pnpm', { script: 'build', owner: 'repository' }, 'packages/lib') // => 'pnpm run build in the repository root'
 */
export function libraryBuildCommand(
  packageManager: string,
  build: LibraryBuild,
  libraryFolder: string,
): string | undefined {
  if (build.script === undefined)
    return build.isBuiltByPack
      ? `${packageManager} pack in ${libraryFolder}`
      : undefined
  const folder =
    build.owner === 'repository' ? 'the repository root' : libraryFolder
  return `${packageManager} run ${build.script} in ${folder}`
}
