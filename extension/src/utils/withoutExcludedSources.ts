import { createLoopPause } from './createLoopPause'
import { indexedWikiSourceKindOf } from './indexedWikiSourceKindOf'
import { matchesWikiExclusion } from './matchesWikiExclusion'
import { wikiSourceAt } from './wikiSourceAt'

/**
 * Leaves out the indexed sources that the Wiki's manifest also excludes, by their own path or by the place a link leads to.
 * Why: the manifest is written by an agent and may list a path in both places; what the owner excluded must reach no prompt.
 * Called by the Wiki reader for every question, before a source is read.
 * @param projectRoot - Canonical opened folder.
 * @param sources - The manifest's `includedSources`.
 * @param excludedPaths - The manifest's `excludedPaths`.
 * @returns The other sources, in order; the same list when nothing is excluded. A path that does not resolve stays, so the question can tell it as changed.
 * @example
 * await withoutExcludedSources('/repo', [{ path: 'internal/a.ts', sha256 }], ['internal/']) // => []
 */
export async function withoutExcludedSources<Source extends { path: string }>(
  projectRoot: string,
  sources: Source[],
  excludedPaths: readonly string[],
): Promise<Source[]> {
  if (!excludedPaths.length) return sources
  const isExcluded = (path: string): boolean =>
    excludedPaths.some((exclusion) => matchesWikiExclusion(path, exclusion))
  const kept: Source[] = []
  const letOthersRun = createLoopPause()
  for (const source of sources) {
    await letOthersRun()
    if (isExcluded(source.path)) continue
    const place = await wikiSourceAt(
      projectRoot,
      source.path,
      indexedWikiSourceKindOf,
    ).catch(() => undefined)
    // Only a link leads to another place than its own path.
    if (place && place.realPath !== source.path && isExcluded(place.realPath))
      continue
    kept.push(source)
  }
  return kept
}
