import {
  WIKI_EXPLAINED_IN_LIMIT,
  WIKI_EXPLAINED_IN_NEAR_LINES,
} from '../constants'

import type { WikiCitation } from './storedWikiConversation'
import type { WikiSection } from './wikiSectionsOf'

/** Tells whether a cited line, or one of the lines a figure shows, stands within {@link WIKI_EXPLAINED_IN_NEAR_LINES} lines of a citation, in the same version of the same file: a line number of another version means another place. Called by {@link sectionsNearCitations}. */
function isNear(
  cited: WikiSection['cited'][number],
  { path, sha256, line, endLine = line }: WikiCitation,
): boolean {
  return (
    cited.path === path &&
    cited.sha256 === sha256 &&
    (cited.endLine ?? cited.line) >= line - WIKI_EXPLAINED_IN_NEAR_LINES &&
    cited.line <= endLine + WIKI_EXPLAINED_IN_NEAR_LINES
  )
}

/**
 * Finds the sections of the Wiki that explain the code an answer rests on: those that cite a line near one of its citations, the one with most such lines first, and in reading order where two have as many.
 *
 * Called by {@link wikiTurnViewOf} for a finished answer.
 *
 * @param citations - The lines the answer cites.
 * @param sections - The sections of the present Wiki ({@link wikiSectionsOf}).
 * @returns At most one more than the page names ({@link WIKI_EXPLAINED_IN_LIMIT}), because the page leaves out the one the reader has open; none when no section cites a line near.
 * @example sectionsNearCitations([{ path: 'src/queue.ts', line: 30, sha256 }], [retrySection]) // => [retrySection], which cites src/queue.ts:40
 */
export function sectionsNearCitations(
  citations: readonly WikiCitation[],
  sections: readonly WikiSection[],
): WikiSection[] {
  return sections
    .map((section) => ({
      section,
      nearLineCount: section.cited.filter((cited) =>
        citations.some((citation) => isNear(cited, citation)),
      ).length,
    }))
    .filter(({ nearLineCount }) => nearLineCount > 0)
    .sort((first, second) => second.nearLineCount - first.nearLineCount)
    .slice(0, WIKI_EXPLAINED_IN_LIMIT + 1)
    .map(({ section }) => section)
}
