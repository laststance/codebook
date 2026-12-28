import { sourceExclusion } from './sourceExclusion'
import type { WikiSourceKind } from './wikiSourceKindOf'

/**
 * Tells what a path is to a question about the Wiki, once the Wiki's manifest lists it: every text file is source, a workflow, a schema and a licence among them.
 *
 * Why its own rule: whoever wrote the Wiki chose the file on purpose, and what is tested, built and published stands in such files. The freshness check asks {@link wikiSourceKindOf} about files the manifest does not list.
 * Called by {@link answerDeepWikiQuestionWithPrompt} and {@link readWikiQuestionSource} before a source is read, and by {@link allowedWikiPaths} for the files an answer names.
 *
 * @param path - Project-relative path with `/` separators.
 * @returns `excluded` for a file {@link sourceExclusion} closes, `source` for every other one.
 * @example
 * indexedWikiSourceKindOf('.github/workflows/test.yml') // => 'source'
 * indexedWikiSourceKindOf('db/schema.sql')              // => 'source'
 * indexedWikiSourceKindOf('.env')                       // => 'excluded'
 */
export function indexedWikiSourceKindOf(
  path: string,
): Exclude<WikiSourceKind, 'needs-first-line'> {
  return sourceExclusion(path) === undefined ? 'source' : 'excluded'
}
