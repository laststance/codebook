import { isSameProjectRoot } from './isSameProjectRoot'

/**
 * Says whether a parsed Wiki manifest is one of this schema that names the opened project; called by {@link manifestOfProjectWiki}, so a generated page from another checkout does not pass for this project's Wiki.
 * @param manifest - What the manifest file parsed to.
 * @param projectRoot - Canonical opened project, or the folder the Wiki's publication record names.
 * @param namesProject - How the manifest's root is compared: with the opened project ({@link isSameProjectRoot}) unless named, and with a record's by text ({@link isSameWrittenRoot}).
 * @returns `true` for a JSON object with `schemaVersion` 1 and this `repositoryRoot`; `false` for anything else, a manifest of another checkout among them.
 * @example
 * isWikiManifestOf({ schemaVersion: 1, repositoryRoot: '/repo' }, '/repo')  // => true
 * isWikiManifestOf({ schemaVersion: 1, repositoryRoot: '/other' }, '/repo') // => false
 */
export function isWikiManifestOf(
  manifest: unknown,
  projectRoot: string,
  namesProject: typeof isSameProjectRoot = isSameProjectRoot,
): manifest is { schemaVersion: 1; repositoryRoot: string } {
  return (
    typeof manifest === 'object' &&
    manifest !== null &&
    'schemaVersion' in manifest &&
    manifest.schemaVersion === 1 &&
    'repositoryRoot' in manifest &&
    namesProject(manifest.repositoryRoot, projectRoot)
  )
}
