import { WIKI_EXCLUSION_LIMIT_CHARS } from '../constants'

import { isCoveredByWikiGlob } from './wikiGlob'

/** Whether a glob is compared without case: the file systems of these two ignore it, and Node's own globs do so there. */
const IS_CASE_IGNORED =
  process.platform === 'darwin' || process.platform === 'win32'

/**
 * Decides whether a repository path falls under one Wiki manifest exclusion, read either as a glob or as a directory.
 * Agents naturally record a directory such as `examples`, `examples/` or `**\/fixtures`, which a glob alone never matches for the files inside it.
 * An entry may begin with `./` or `/`, have spaces around it or backslashes in it, or write an accented letter in the other Unicode form: what the owner excluded must reach no prompt for a matter of spelling.
 * A literal prefix check still covers directory names that contain glob characters, such as Next.js `[id]` routes.
 * Called by {@link isWikiSourceCandidate} for the freshness check and the reader's file watch, and by {@link withoutExcludedSources} for a question; the bundled renderer has the same rules (`isExcludedEntry`), which a test compares.
 * @param repositoryPath - Repository-relative path reported by Git.
 * @param exclusion - One `excludedPaths` entry from the Wiki manifest.
 * @returns Whether the path is excluded from the Wiki's source set; an entry that cannot be read ({@link areWikiExclusionsReadable}) excludes only the path it spells.
 * @example
 * matchesWikiExclusion('examples/basic/demo.ts', 'examples') // true
 * matchesWikiExclusion('examples-extra/other.ts', 'examples/') // false
 * matchesWikiExclusion('src/a.test.ts', '**\/*.test.ts') // true
 * matchesWikiExclusion('packages/web/dist/bundle.js', 'packages/*\/dist') // true
 */
export function matchesWikiExclusion(
  repositoryPath: string,
  exclusion: string,
): boolean {
  // No path is this long, and the time of a look must not grow with what a cloned repository writes.
  if (exclusion.length > WIKI_EXCLUSION_LIMIT_CHARS) return false
  const path = repositoryPath.normalize('NFC')
  const written = exclusion.normalize('NFC')
  // A folder's own name may begin with a space, so the entry counts as written too.
  return (
    matchesEntry(path, written) ||
    matchesEntry(
      path,
      written
        .trim()
        .replaceAll('\\', '/')
        .replace(/^(?:\.?\/)+/, ''),
    )
  )
}

/** Compares a path with one spelling of an exclusion, as the path itself, as a folder above it and as a glob. Called by {@link matchesWikiExclusion}. @example matchesEntry('examples/a.ts', 'examples/') // => true */
function matchesEntry(path: string, entry: string): boolean {
  const directory = entry.replace(/\/+$/, '')
  // An empty entry would otherwise exclude every path.
  if (directory.length === 0) return false
  return (
    path === directory ||
    path.startsWith(`${directory}/`) ||
    (IS_CASE_IGNORED
      ? isCoveredByWikiGlob(path.toLowerCase(), directory.toLowerCase())
      : isCoveredByWikiGlob(path, directory))
  )
}
