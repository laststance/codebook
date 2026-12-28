import type { ZeroBasedLine } from '../domainTypes'

import { declarationOnLine } from './declarationOnLine'
import { matchesRouteIdentifier } from './matchesRouteIdentifier'
import { routeTermLeafName } from './routeIdentifierMember'

/** The lines of a source that match a question, the best match first in both lists. */
type MatchingLines = {
  /** Lines that declare a name the model or the question named, in the order of the names. */
  declaring: ZeroBasedLine[]
  /** The other lines: those that hold most of the names, then those that hold most words of the question. */
  holding: ZeroBasedLine[]
}

/**
 * Finds the lines of a source that a question asks for, by the names chosen for it and by its words.
 *
 * Called by {@link withLinesInRoom} for a source that is too long to be sent whole.
 *
 * @param source - The source, with the names chosen for the question in lower case.
 * @param terms - The question's words, in lower case; they also count inside longer words, a name only as a whole one ({@link matchesRouteIdentifier}).
 * @returns The zero-based lines; none when nothing matches.
 * @example
 * matchingLinesOf({ path: 'a.py', lines: ['load(1)', 'def load(id):'], identifiers: ['load'] }, []) // => { declaring: [1], holding: [0] }
 */
export function matchingLinesOf(
  source: {
    path: string
    lines: readonly string[]
    identifiers?: readonly string[]
  },
  terms: readonly string[],
): MatchingLines {
  const { path, lines, identifiers = [] } = source
  const leafNames = identifiers.map(routeTermLeafName)
  const matches = lines
    .flatMap((line, index) => {
      const lowerLine = line.toLowerCase()
      const names = identifiers.filter((name) =>
        matchesRouteIdentifier(lowerLine, name),
      ).length
      const words = terms.filter((term) => lowerLine.includes(term)).length
      if (!names && !words) return []
      const declared = names
        ? declarationOnLine(line, path, lines[index + 1])?.name.toLowerCase()
        : undefined
      const place = declared === undefined ? -1 : leafNames.indexOf(declared)
      return [{ index, names, words, place }]
    })
    .sort(
      (first, second) =>
        first.place - second.place ||
        second.names - first.names ||
        second.words - first.words ||
        first.index - second.index,
    )
  return {
    declaring: matches
      .filter(({ place }) => place >= 0)
      .map(({ index }) => index),
    holding: matches.filter(({ place }) => place < 0).map(({ index }) => index),
  }
}
