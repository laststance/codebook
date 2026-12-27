import {
  WIKI_CONTEXT_LINE_MAX_CHARS,
  WIKI_CONTEXT_LINE_MIN_CHARS,
  WIKI_EXCERPTS_LIMIT_BYTES,
} from '../constants'
import type { ZeroBasedLine } from '../domainTypes'

import { excerptLineOf } from './excerptLineOf'

/** One source as a Wiki question's prompt quotes it. */
export type WikiExcerpt = {
  /** `S1` for the first source, by which an answer cites it. */
  id: string
  path: string
  /** How many of the file's lines are quoted, and how many it has. */
  shown: number
  total: number
  /** The quoted lines, each after its number. */
  lines: string
}

/** What an excerpt is written from. */
type ExcerptSource = {
  path: string
  lines: readonly string[]
  selectedLines: readonly number[]
  identifiers?: readonly string[]
  /** Why the source is quoted, which decides what goes first when room is short: the last answer's files and those that only fill up, then files that hold definitions alone, and last what the question asks about. */
  role?: 'asked' | 'definition' | 'context'
}

/** The excerpts that fit, with the sources they were written from. */
type FittingExcerpts<Source> = {
  excerpts: WikiExcerpt[]
  /** The sources in the order of the excerpts, each with the lines that are quoted. */
  quoted: Source[]
  /** Whether what the question asks about and every definition are quoted with all their lines. */
  isWhole: boolean
}

/** Writes the excerpts with lines of at most `maxChars` characters. Called by {@link fittingExcerpts} for each length it tries. @example excerptsWithin([source], [], 1_000)[0].id // => 'S1' */
function excerptsWithin(
  selected: readonly ExcerptSource[],
  terms: readonly string[],
  maxChars: number,
): WikiExcerpt[] {
  return selected.map((source, index) => ({
    id: `S${index + 1}`,
    path: source.path,
    shown: source.selectedLines.length,
    total: source.lines.length,
    lines: source.selectedLines
      .map(
        (lineIndex) =>
          `${lineIndex + 1}: ${excerptLineOf(source.lines[lineIndex]!, terms, source.identifiers, maxChars)}`,
      )
      .join('\n'),
  }))
}

/** Lists the sets of sources to try, each without one more of the least needed: the files around the question, the definitions, then the last ones the question asks about; one always stays. Called by {@link fittingExcerpts}. @example setsToTry([asked, context]).length // => 2 */
function setsToTry<Source extends ExcerptSource>(
  selected: readonly Source[],
): Source[][] {
  const sets = [[...selected]]
  for (const role of ['context', 'definition', 'asked'] as const)
    for (const source of selected.toReversed()) {
      const last = sets.at(-1)!
      if ((source.role ?? 'asked') === role && last.length > 1)
        sets.push(last.filter((other) => other !== source))
    }
  return sets
}

/** Keeps the lines of a source that hold a word of the question or a name the model named, then its first ones, up to a count. Called by {@link fittingExcerpts} for the last source that is left. @example withFewerLines(source, ['rows'], 1).selectedLines // => [20] */
function withFewerLines<Source extends ExcerptSource>(
  source: Source,
  terms: readonly string[],
  count: number,
): Source {
  const words = [...terms, ...(source.identifiers ?? [])]
  const holdsWord = (line: ZeroBasedLine): boolean => {
    const text = source.lines[line]!.toLowerCase()
    return words.some((word) => text.includes(word))
  }
  const matching = source.selectedLines.filter(holdsWord)
  const others = source.selectedLines.filter((line) => !holdsWord(line))
  return {
    ...source,
    selectedLines: [...matching, ...others]
      .slice(0, count)
      .sort((first, second) => first - second),
  }
}

/**
 * Writes the numbered excerpts of a question's sources so that they fit the prompt: with shorter lines when they would not, then without the sources the question needs least, and at last with fewer lines of the one that is left.
 *
 * Why: Cursor's agent takes a prompt of {@link WIKI_CURSOR_PROMPT_LIMIT_BYTES}, a model of VS Code can take far less, and a request over the limit is refused as a whole.
 * Called by {@link answerDeepWikiQuestionWithPrompt}.
 * @param selected - The chosen sources, best first.
 * @param terms - The question's normalized words.
 * @param isFitting - Tells whether the whole request with these excerpts of these sources is short enough; the excerpts alone never take more than {@link WIKI_EXCERPTS_LIMIT_BYTES}.
 * @returns The excerpts; `undefined` when not even one line fits.
 * @example fittingExcerpts([source], ['draft'], () => true)?.excerpts // => [{ id: 'S1', path: 'docs/draft.md', shown: 1, total: 40, lines: '12: …' }]
 */
export function fittingExcerpts<Source extends ExcerptSource>(
  selected: readonly Source[],
  terms: readonly string[],
  isFitting: (
    excerpts: readonly WikiExcerpt[],
    quoted: readonly Source[],
  ) => boolean,
): FittingExcerpts<Source> | undefined {
  const written = (
    quoted: readonly Source[],
    maxChars: number,
  ): WikiExcerpt[] | undefined => {
    const excerpts = excerptsWithin(quoted, terms, maxChars)
    const isShort =
      Buffer.byteLength(JSON.stringify(excerpts)) <= WIKI_EXCERPTS_LIMIT_BYTES
    return isShort && isFitting(excerpts, quoted) ? excerpts : undefined
  }
  const neededCount = (sources: readonly Source[]): number =>
    sources.filter(({ role }) => role !== 'context').length
  const sets = setsToTry(selected)
  for (const quoted of sets)
    for (
      let maxChars = WIKI_CONTEXT_LINE_MAX_CHARS;
      maxChars >= WIKI_CONTEXT_LINE_MIN_CHARS;
      maxChars = Math.floor(maxChars / 2)
    ) {
      const excerpts = written(quoted, maxChars)
      const isWhole = neededCount(quoted) === neededCount(selected)
      if (excerpts) return { excerpts, quoted, isWhole }
    }
  const last = sets.at(-1)![0]!
  for (
    let count = Math.floor(last.selectedLines.length / 2);
    count > 0;
    count = Math.floor(count / 2)
  ) {
    const quoted = [withFewerLines(last, terms, count)]
    const excerpts = written(quoted, WIKI_CONTEXT_LINE_MIN_CHARS)
    if (excerpts) return { excerpts, quoted, isWhole: false }
  }
  return undefined
}
