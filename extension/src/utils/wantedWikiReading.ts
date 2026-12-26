import {
  WIKI_WANTED_PLACE_LINE_LIMIT,
  WIKI_WANTED_READING_LIMIT,
  WIKI_WANTED_WORD_FILE_LIMIT,
} from '../constants'

import { declarationViewOf } from './declarationView'
import { declaresPriorityTerm } from './declaresPriorityTerm'
import { isProsePath } from './rareWordFilesOf'
import { selectWikiSourceLines } from './selectWikiSourceLines'

/** What begins a reply that asks to read more instead of answering. */
export const WANTED_READING_MARK = 'READ:'
/** A reply that asks to read more; a model may write it as code. */
const WANTED_READING = /^[\s`*]*READ:[ \t`*]*([^\n]+)/
/** A path with the lines asked for: `src/a.ts:120-200`. */
const PLACE = /^(.+?)(?::(\d+)(?:[-–](\d+))?)?$/

/** A source as the wanted reading looks for it. */
type ReadableSource = {
  path: string
  lines: string[]
  selectedLines: number[]
  identifiers?: readonly string[]
  role?: 'asked' | 'definition' | 'context'
}

/** Takes the marks off that a model writes around an item. Called by {@link wantedReadingOf} and {@link wantedSourcesOf}. @example bareItemOf(' `src/a.ts`.') // => 'src/a.ts' */
const bareItemOf = (item: string): string =>
  item.trim().replace(/^[`'"[(]+|[`'")\].]+$/g, '')

/**
 * Reads what a reply asks to read before it answers.
 * Called by {@link answerDeepWikiQuestionWithPrompt} once a reply is complete.
 * @param reply - The model's text.
 * @returns At most {@link WIKI_WANTED_READING_LIMIT} paths, places and names, as the commas part them, for a path can hold a space; `undefined` for a reply that is an answer.
 * @example
 * wantedReadingOf('READ: src/a.ts:120-200, `saveRow`') // => ['src/a.ts:120-200', 'saveRow']
 * wantedReadingOf('It saves the row [[S1:4]].')        // => undefined
 */
export function wantedReadingOf(reply: string): string[] | undefined {
  const wanted = WANTED_READING.exec(reply)?.[1]
  return wanted
    ?.split(/[,;]/)
    .map(bareItemOf)
    .filter(Boolean)
    .slice(0, WIKI_WANTED_READING_LIMIT)
}

/**
 * Tells whether a reply that is still being written begins as one that asks to read more, so the page does not show it as an answer.
 * Called by {@link answerDeepWikiQuestionWithPrompt} each time more of a reply came.
 * @param written - The text so far.
 * @returns `true` while the text may be, or is, such a reply.
 * @example
 * mayWantReading('RE')         // => true
 * mayWantReading('React keeps') // => false
 */
export function mayWantReading(written: string): boolean {
  const start = written
    .replace(/^[\s`*]+/, '')
    .slice(0, WANTED_READING_MARK.length)
  return WANTED_READING_MARK.startsWith(start)
}

/** Gives the lines `first` to `last` of a source, counted from one, at most {@link WIKI_WANTED_PLACE_LINE_LIMIT}. Called by {@link wantedByPath}. @example rangeOf(200, 120, 140).length // => 21 */
function rangeOf(total: number, first: number, last: number): number[] {
  const from = Math.max(1, Math.min(first, last))
  const to = Math.min(total, Math.max(first, last))
  return Array.from(
    {
      length: Math.max(
        0,
        Math.min(to - from + 1, WIKI_WANTED_PLACE_LINE_LIMIT),
      ),
    },
    (_, index) => from - 1 + index,
  )
}

/** Finds the source an item names by its path, or by the end of it when one source alone ends so. Called by {@link wantedSourcesOf}. @returns The source with the lines asked for among its own. */
function wantedByPath<Source extends ReadableSource>(
  item: string,
  candidates: readonly Source[],
): Source | undefined {
  const [, path = item, first, last = first] = PLACE.exec(item) ?? []
  const named = candidates.filter(
    (source) => source.path === path || source.path.endsWith(`/${path}`),
  )
  const source =
    named.find((candidate) => candidate.path === path) ??
    (named.length === 1 ? named[0] : undefined)
  if (!source || first === undefined) return source
  const range = rangeOf(source.lines.length, Number(first), Number(last))
  return range.length ? { ...source, selectedLines: range } : source
}

/** Finds the sources for an item that is no path: the first one that declares the name, else the first that hold the word, code before prose. Called by {@link wantedSourcesOf}. */
function wantedByName<Source extends ReadableSource>(
  name: string,
  candidates: readonly Source[],
  terms: readonly string[],
): Source[] {
  const lowerName = name.toLowerCase()
  const holding = candidates.filter(({ lines }) =>
    lines.some((line) => line.toLowerCase().includes(lowerName)),
  )
  const declaring = holding.find(({ path, lines }) =>
    declarationViewOf(lines, path).some((line) =>
      declaresPriorityTerm(line, [lowerName]),
    ),
  )
  const inCode = holding.filter(({ path }) => !isProsePath(path))
  const found = declaring
    ? [declaring]
    : [...inCode, ...holding.filter((source) => !inCode.includes(source))]
  return found.slice(0, WIKI_WANTED_WORD_FILE_LIMIT).map((source) => ({
    ...source,
    identifiers: [lowerName],
    selectedLines: selectWikiSourceLines(
      source.lines,
      [...terms],
      [lowerName],
      source.path,
    ),
  }))
}

/**
 * Finds the sources a reply asks to read, so the answer is written from them and not guessed.
 *
 * Why: the files are chosen before anyone has read them, and an answer said that the source does not settle what a file one import further settles.
 * Called by {@link answerDeepWikiQuestionWithPrompt} when the first reply asks for more; it opens no file and asks no model.
 *
 * @param wanted - The items of the reply ({@link wantedReadingOf}).
 * @param candidates - Every source that may be quoted, best match first.
 * @param terms - The question's words.
 * @returns The sources with the lines asked for, each once, in the order of the reply; an item that names nothing is left out.
 * @example wantedSourcesOf(['src/rows.ts:20-24'], candidates, [])[0]?.selectedLines // => [19, 20, 21, 22, 23]
 */
export function wantedSourcesOf<Source extends ReadableSource>(
  wanted: readonly string[],
  candidates: readonly Source[],
  terms: readonly string[],
): Source[] {
  const found = new Map<string, Source>()
  const sources = wanted
    // What is no path as a whole may be several, written without commas.
    .flatMap((item) =>
      wantedByPath(item, candidates)
        ? [item]
        : item.split(/\s+/).map(bareItemOf).filter(Boolean),
    )
    .slice(0, WIKI_WANTED_READING_LIMIT)
    .flatMap(
      (item) =>
        wantedByPath(item, candidates) ?? wantedByName(item, candidates, terms),
    )
  for (const source of sources) {
    const known = found.get(source.path)
    found.set(source.path, {
      ...source,
      role: 'asked',
      selectedLines: [
        ...new Set([...(known?.selectedLines ?? []), ...source.selectedLines]),
      ].sort((first, second) => first - second),
    })
  }
  return [...found.values()]
}
