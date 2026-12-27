import type { OneBasedLine } from '../domainTypes'

import { lineStartsOf, type TextRange } from './maskedSource'
import { lineAt } from './sourcePlaces'

/**
 * A part of one line of a source: its first character and the one after its last, as places in the whole text, and its line.
 * Made by {@link rangesByLine}.
 * @example { start: 8, end: 14, line: 2 }
 */
export type PartOfLine = TextRange & {
  /** The line's number, counted from 1. */
  line: OneBasedLine
}

/**
 * Cuts parts of a source at the ends of its lines, so a figure of the Wiki can mark each hidden line and name the one a hidden value stands on.
 * Called by {@link readFigureSource} for what is hidden of a source, and by {@link createHiddenTextCheck} for its keys of a known shape.
 * @param text - The source's lines joined by line feeds.
 * @param ranges - The parts, which can run over several lines.
 * @returns One range for each line on which a part holds more than blanks, without the blanks before it.
 * @example rangesByLine("a = {\n  b: 'c'\n}", [{ start: 4, end: 16 }]) // => [{ start: 4, end: 5, line: 1 }, { start: 8, end: 14, line: 2 }, { start: 15, end: 16, line: 3 }]
 */
export function rangesByLine(
  text: string,
  ranges: readonly TextRange[],
): PartOfLine[] {
  const lineStarts = lineStartsOf(text)
  return ranges.flatMap((range) =>
    Array.from(
      text.slice(range.start, range.end).matchAll(/\S[^\n]*/g),
      (found) => {
        const start = range.start + found.index
        return {
          start,
          end: start + found[0].length,
          line: lineAt(lineStarts, start) + 1,
        }
      },
    ),
  )
}
