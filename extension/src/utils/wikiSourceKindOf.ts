import { extname } from 'node:path'

import { sourceExclusion } from './sourceExclusion'

/** What a path alone tells about a file as source of the Wiki: read it, never read it, or let its first line decide ({@link isScriptFirstLine}). */
export type WikiSourceKind = 'source' | 'excluded' | 'needs-first-line'

/**
 * Tells what a file that the Wiki's manifest does not list would be to the Wiki: source when it is of a kind the Wiki indexes, or known to be code ({@link wikiSourceExtensionsOf}).
 *
 * Why: such a file, once added, makes the Wiki outdated. A hidden file and a file of another kind do not, although the manifest may list a hidden one ({@link indexedWikiSourceKindOf}): most Wikis index none, and each would stay outdated for a new workflow.
 * Called by the freshness check and by the reader's file watch ({@link isWikiSourceCandidate}, {@link isAddedWikiSource}).
 *
 * @param path - Project-relative path with `/` separators.
 * @param sourceExtensions - The extensions of this Wiki's source ({@link wikiSourceExtensionsOf}).
 * @returns
 * - `source` for a file with one of these extensions, whatever its folder
 * - `needs-first-line` for a file without an extension, which is code only as a script
 * - `excluded` for hidden files, all other kinds and what {@link sourceExclusion} closes
 * @example
 * ```ts
 * const extensions = wikiSourceExtensionsOf(['lib/door.ex'])
 * wikiSourceKindOf('lib/window.ex', extensions) // => 'source'
 * wikiSourceKindOf('scripts/check', extensions) // => 'needs-first-line'
 * wikiSourceKindOf('README.md', extensions)     // => 'excluded'
 * ```
 */
export function wikiSourceKindOf(
  path: string,
  sourceExtensions: ReadonlySet<string>,
): WikiSourceKind {
  const isHidden = path.split('/').some((part) => part.startsWith('.'))
  if (isHidden || sourceExclusion(path) !== undefined) return 'excluded'
  const extension = extname(path).toLowerCase()
  if (extension === '') return 'needs-first-line'
  return sourceExtensions.has(extension) ? 'source' : 'excluded'
}
