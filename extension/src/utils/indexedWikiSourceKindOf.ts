import { isWikiSettingsPath } from './isWikiSettingsPath'
import { wikiSourceKindOf, type WikiSourceKind } from './wikiSourceKindOf'

/**
 * Tells what a path is to a question about the Wiki, once the Wiki's manifest lists it: every kind of source {@link wikiSourceKindOf} knows, and the workflows, settings and build files of {@link isWikiSettingsPath}.
 *
 * Why its own rule: the freshness check asks {@link wikiSourceKindOf} about files the manifest does not list, and a settings file nobody indexed must not make a Wiki outdated.
 * Called by {@link answerDeepWikiQuestionWithPrompt} and {@link readWikiQuestionSource} before a source is read, and by {@link allowedWikiPaths} for the files an answer names.
 *
 * @param path - Project-relative path with `/` separators.
 * @returns `source`, `excluded` or `needs-first-line`, as {@link wikiSourceKindOf} answers them.
 * @example
 * indexedWikiSourceKindOf('.github/workflows/test.yml') // => 'source'
 * indexedWikiSourceKindOf('Dockerfile')                 // => 'source'
 * indexedWikiSourceKindOf('.env')                       // => 'excluded'
 */
export function indexedWikiSourceKindOf(path: string): WikiSourceKind {
  const kind = wikiSourceKindOf(path)
  return kind !== 'source' && isWikiSettingsPath(path) ? 'source' : kind
}
