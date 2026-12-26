import type { WikiIncludedSource } from './answerDeepWikiQuestion'
import { indexedWikiSourceKindOf } from './indexedWikiSourceKindOf'
import { wikiSourceAt } from './wikiSourceAt'
import { withoutExcludedSources } from './withoutExcludedSources'

/**
 * Tells which files the Wiki may quote now: those its present manifest includes and does not exclude, by their own path and by the place a link leads to, and that are no secret or generated file there.
 *
 * Why one rule: an answer stays on the page, in the history of the conversation and in what the model is told of it, and a file the Wiki leaves out must leave all three.
 * Called by the Wiki reader for the files its turns name, and by {@link answerDeepWikiQuestionWithPrompt} for those of the earlier turns.
 *
 * @param projectRoot - Canonical opened repository.
 * @param paths - The files to judge.
 * @param manifest - The present manifest's sources and exclusions.
 * @returns The allowed ones. A file that was deleted since stays allowed as long as the manifest includes it.
 * @example await allowedWikiPaths('/repo', ['src/a.ts', '.env'], { sources, excludedPaths: [] }) // => Set { 'src/a.ts' }
 */
export async function allowedWikiPaths(
  projectRoot: string,
  paths: Iterable<string>,
  {
    sources,
    excludedPaths,
  }: {
    sources: readonly WikiIncludedSource[]
    excludedPaths: readonly string[]
  },
): Promise<Set<string>> {
  const included = new Set(sources.map(({ path }) => path))
  const named = [...new Set(paths)]
    .filter(
      (path) =>
        included.has(path) && indexedWikiSourceKindOf(path) !== 'excluded',
    )
    .map((path) => ({ path }))
  const allowed = new Set<string>()
  for (const { path } of await withoutExcludedSources(
    projectRoot,
    named,
    excludedPaths,
  )) {
    // A path that does not resolve is a deleted file, which leads nowhere else.
    const place = await wikiSourceAt(
      projectRoot,
      path,
      indexedWikiSourceKindOf,
    ).catch(() => 'deleted')
    const isAllowed =
      place === 'deleted' ||
      (typeof place === 'object' && place.kind !== 'excluded')
    if (isAllowed) allowed.add(path)
  }
  return allowed
}
