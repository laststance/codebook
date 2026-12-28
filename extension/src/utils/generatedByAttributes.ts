import { askGitAboutPaths } from './askGitAboutPaths'

/**
 * Finds the files that the project's own Git attributes call generated (`linguist-generated`), tracked or new.
 * Called by {@link inspectDeepWikiFreshness} for the files added since a Wiki was made: the Wiki lacks none of them.
 * @param projectRoot - Canonical opened folder.
 * @param paths - The files, relative to it.
 * @returns Those that are generated.
 * @throws When Git does not answer.
 * @example await generatedByAttributes('/repo', ['src/api.gen.ts', 'src/a.ts']) // => Set { 'src/api.gen.ts' }
 */
export async function generatedByAttributes(
  projectRoot: string,
  paths: readonly string[],
): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const answer = await askGitAboutPaths(
    projectRoot,
    ['check-attr', '-z', '--stdin', 'linguist-generated'],
    paths,
  )
  // Git answers three items for each path, in order: the path, the attribute and its value.
  return new Set(
    paths.filter((_path, index) =>
      ['set', 'true'].includes(answer[index * 3 + 2] ?? ''),
    ),
  )
}
