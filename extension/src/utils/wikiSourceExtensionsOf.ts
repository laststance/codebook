import { extname } from 'node:path'

import { WIKI_CODE_EXTENSIONS } from '../constants'

/**
 * Lists the extensions a new file has to have to be source of a Wiki: those of the files it indexes, and those of code that is known without it.
 *
 * Why the indexed files: whoever wrote the Wiki read them as its source, in whatever language, so another file of their kind is source too, and nobody has to know that language here. A kind the Wiki does not index, such as a first README, does not make it outdated.
 * Called by {@link inspectDeepWikiFreshness} and by the reader's file watch for {@link wikiSourceKindOf}. The bundled publisher has the same rule for the files it names as left out (`sourceExtensionsOf` in `render-wiki.mjs`), which a test compares.
 *
 * @param indexedPaths - The paths of the manifest's `includedSources`.
 * @returns The extensions in lower case, each with its dot.
 * @example wikiSourceExtensionsOf(['lib/door.ex']).has('.ex') // => true
 */
export function wikiSourceExtensionsOf(
  indexedPaths: Iterable<string>,
): ReadonlySet<string> {
  return new Set([
    ...WIKI_CODE_EXTENSIONS,
    ...Array.from(indexedPaths, (path) => extname(path).toLowerCase()),
  ])
}
