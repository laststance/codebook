import { askGitAboutPaths } from './askGitAboutPaths'

/**
 * Tells whether one of some changed files can count as added to the project: Git ignores what the project's tools write all day (build output, caches).
 * Called by the Wiki reader for changed files that the Wiki does not index, before it asks for a freshness check, which hashes every indexed source.
 * @param projectRoot - Canonical opened folder.
 * @param paths - The files, relative to it.
 * @returns `false` when Git ignores all of them, and for a folder in no repository, where nobody looks for added files; `true` also when Git could not answer.
 * @example await isAnyWeighedByGit('/repo', ['dist/main.js']) // => false while .gitignore names dist
 */
export async function isAnyWeighedByGit(
  projectRoot: string,
  paths: readonly string[],
): Promise<boolean> {
  try {
    const ignored = await askGitAboutPaths(
      projectRoot,
      ['check-ignore', '-z', '--stdin'],
      paths,
    )
    return ignored.length < paths.length
  } catch (error) {
    // Git ends with 1 when it ignores none of them.
    return !(
      typeof error === 'object' &&
      error !== null &&
      'stderr' in error &&
      /not a git repository/i.test(String(error.stderr))
    )
  }
}
