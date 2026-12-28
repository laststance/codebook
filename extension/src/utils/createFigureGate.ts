import { REDACTION_MASK } from '../constants'
import type { OneBasedLine } from '../domainTypes'

import { createValueSearch, type FoundValue } from './createValueSearch'
import type { HiddenValue } from './hiddenValuesOf'
import { isInPieces } from './isInPieces'
import {
  languageOf,
  lineStartsOf,
  writtenRegionsOf,
  type TextRange,
} from './maskedSource'
import type { PartOfLine } from './rangesByLine'
import { lineAt } from './sourcePlaces'

/** What a gate reads of a source. */
export type GuardedSource = {
  text: string
  path: string
  /** What the search for secrets hides of it, line by line. */
  hidden: readonly PartOfLine[]
  /** Its lines with that hidden. */
  shown: readonly string[]
  /** The values among what it hides. */
  values: readonly HiddenValue[]
}
/** A hidden value with the source that hides it. */
type OwnedValue = HiddenValue & { source: GuardedSource }

/** What a text repeats: the source that hides it, its line there, and whether the text holds it in pieces (`'low-' + 'entropy'`), so that only what is made of the text shows it whole. */
type RepeatedValue = {
  source: GuardedSource
  line: OneBasedLine
  isInPieces: boolean
}

/** The one place that decides what may leave a page's sources, for its figures and its refusals. */
export type FigureGate = {
  /** The lines of a source as a figure may show them beside all others: a line that repeats a value any of them hides is hidden whole. */
  linesOf: (source: GuardedSource) => readonly string[]
  /** Whether a word that was read out of a source repeats a hidden value: the name of a prop, of a module, a text of a type. */
  hidesWord: (word: string) => boolean
  /** The first hidden value a text repeats, whoever wrote the text. One word of a language is no such value, because it can stand in any sentence, and `isKnown` tells of one that everybody sees anyway, such as the name of a file. */
  repeatIn: (
    text: string,
    isKnown?: (written: string) => boolean,
  ) => RepeatedValue | undefined
}

/** One word of a language. */
const PLAIN_WORD = /^\p{L}+$/u

/** Whether a stretch of a source holds a character that is not hidden there already. Called by {@link linesBesideValues}. */
function isOpen(
  { text, hidden }: GuardedSource,
  { start, end }: TextRange,
): boolean {
  for (let at = start; at < end; at++) {
    const range = hidden.find((one) => at >= one.start && at < one.end)
    if (range) at = range.end - 1
    else if (/\S/.test(text[at]!)) return true
  }
  return false
}

/** Makes the test whether a found word is a name of the code: `sunflower()` is no password. Called by {@link linesBesideValues}. */
function createNameTest({
  text,
  path,
}: GuardedSource): (found: FoundValue<HiddenValue>) => boolean {
  if (languageOf(path, /^.*/.exec(text)![0]) !== 'names') return () => false
  const written = writtenRegionsOf(text, path)
  return ({ value, start }) =>
    PLAIN_WORD.test(value.written) &&
    !written.some((region) => start >= region.start && start < region.end)
}

/** Finds the lines that show a part of a found value. Called by {@link linesBesideValues}. @returns Their places, counted from 0. */
function openLinesOf(
  source: GuardedSource,
  lineStarts: readonly number[],
  { start, end }: TextRange,
): number[] {
  const first = lineAt(lineStarts, start)
  const count = lineAt(lineStarts, end - 1) - first + 1
  return Array.from({ length: count }, (_, index) => first + index).filter(
    (line) =>
      isOpen(source, {
        start: Math.max(start, lineStarts[line]!),
        end: Math.min(end, lineStarts[line + 1] ?? Infinity),
      }),
  )
}

/** Finds the lines of a source that show a hidden value. Called by {@link createFigureGate}. @returns Their places, counted from 0. */
function linesBesideValues(
  source: GuardedSource,
  found: readonly FoundValue<HiddenValue>[],
): Set<number> {
  const lineStarts = lineStartsOf(source.text)
  const isName = createNameTest(source)
  return new Set(
    found
      .filter((place) => !isName(place))
      .flatMap((place) => openLinesOf(source, lineStarts, place)),
  )
}

/**
 * Makes the gate through which everything of a page's sources goes into its figures and its refusals.
 *
 * Why: what is hidden was decided once for each source and compared in a way of its own at each place that shows something, so a value that was hidden at one place stood at another: in a second file, an earlier commit, the name of a prop, a refusal. Here the values of all sources a page reads are listed once ({@link hiddenValuesOf}), each knows where it may not stand, and one search ({@link createValueSearch}) looks for them in every text. What cannot be decided is hidden.
 * Called by {@link readFigureSource}: for a source alone, and for all of a page.
 *
 * @param sources - Every source and earlier version the page reads.
 * @returns The gate.
 * @example
 * const gate = createFigureGate([settings, door]) // settings hides 'winter-lake-77'
 * gate.linesOf(door)[4]                 // => '[masked]' for connect('admin', 'winter-lake-77')
 * gate.repeatIn('It is winter-lake-77') ?.line  // => 3
 */
export function createFigureGate(
  sources: readonly GuardedSource[],
): FigureGate {
  const values: OwnedValue[] = sources.flatMap((source) =>
    source.values
      .filter(({ reach }) => reach !== 'versions')
      .map((value) => ({ ...value, source })),
  )
  const search = createValueSearch(values)
  const searchEverywhere = createValueSearch(
    values.filter(
      ({ reach, written }) =>
        reach === 'everywhere' && !PLAIN_WORD.test(written),
    ),
  )
  return {
    linesOf: (source) => {
      const found = search(source.text)
      if (!found.length) return source.shown
      const lines = linesBesideValues(source, found)
      return source.shown.map((line, index) =>
        lines.has(index) ? REDACTION_MASK : line,
      )
    },
    hidesWord: (word) => search(word).length > 0,
    repeatIn: (text, isKnown = () => false) => {
      const found = searchEverywhere(text).filter(
        ({ value }) => !isKnown(value.written),
      )
      const first = found.find((one) => !isInPieces(text, one)) ?? found[0]
      return (
        first && {
          source: first.value.source,
          line: first.value.line,
          isInPieces: isInPieces(text, first),
        }
      )
    },
  }
}
