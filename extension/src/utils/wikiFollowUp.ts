import {
  WIKI_EARLIER_ANSWER_LIMIT_CHARS,
  WIKI_EARLIER_TURN_LIMIT,
  WIKI_EARLIER_TURNS_LIMIT_BYTES,
  WIKI_FOLLOW_UP_FILE_LIMIT,
  WIKI_ROUTE_TERM_LIMIT,
  WIKI_ROUTE_TERM_MIN_CHARS,
} from '../constants'

import { codeOnlyLines } from './codeOnlyLines'
import { namesOfLine } from './quotedNamesOf'
import type { WikiCitation, WikiTurn } from './storedWikiConversation'
import { CHECKED_MARK } from './wikiAnswerText'

/** Words of a question that only point back at the answer before, beside the filler of a sentence. */
const POINTING_WORDS: ReadonlySet<string> = new Set(
  'again about but can could detail details did do elaborate else example explain further give go happens he her his if its just me mean means more my no not now ok okay on please really say show so still sure tell than that the their them then there these they thing this those too was way we were will would yes you your'.split(
    ' ',
  ),
)
/** The same in Japanese, which writes no blanks between words: why, the reason, in more detail, go on, for example. */
const POINTING_JAPANESE =
  /^(?:(?:それ|これ|そこ|ここ)(?:は|が|を|で)?|では|じゃあ|で|もっと|もう少し)?、?(?:なぜ|何故|どうして|なんで|理由|詳しく|詳細|続き|続けて|例えば|たとえば|どういう意味|具体的に)(?:は|を|に|も|教えて|説明して|ください|下さい|お願いします|ですか|でしょうか|なの|なんですか|か)*$/

/** An earlier turn whose every file may still be quoted. */
type EarlierTurn = Pick<
  WikiTurn,
  'question' | 'text' | 'citations' | 'readSources'
>

/**
 * Tells whether a question only points back at the answer before (`and why?`), so nothing in it can be looked for.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for a question with a turn before it, whose files it then reads again without asking the model to choose.
 * @param terms - The question's words without filler, in lower case.
 * @returns `true` when no word of its own is left.
 * @example
 * isBareFollowUp([])        // => true, for `and why?`
 * isBareFollowUp(['saved']) // => false, for `and where is it saved?`
 */
export function isBareFollowUp(terms: readonly string[]): boolean {
  return (
    terms.every((term) => POINTING_WORDS.has(term)) ||
    POINTING_JAPANESE.test(terms.join(''))
  )
}

/** A file of the last answer that a follow-up reads again. */
type FollowUpFile = {
  path: string
  /** The zero-based lines the answer cites, when the file is still the one it cited. */
  citedLines: number[]
  /** The names on those lines, in lower case, which mark the lines the follow-up is about. */
  identifiers: string[]
}

/** Lists the lines of one citation. @example citedLinesOf({ path: 'a.ts', line: 2, endLine: 4, sha256 }) // => [1, 2, 3] */
function citedLinesOf({ line, endLine = line }: WikiCitation): number[] {
  return Array.from(
    { length: endLine - line + 1 },
    (_, index) => line - 1 + index,
  )
}

/**
 * Lists the files the last answer cites, at most {@link WIKI_FOLLOW_UP_FILE_LIMIT}, with the lines and names a follow-up question is about.
 * Called by {@link answerDeepWikiQuestionWithPrompt} before the files of a follow-up are chosen; its own sources are read and checked already.
 * @param lastTurn - The newest earlier turn that has an answer.
 * @param sources - The sources that may be quoted for this question, by path; a cited file that is none of them is left out.
 * @returns The files in the order the answer cites them.
 * @example followUpFilesOf(lastTurn, sources) // => [{ path: 'src/rows.ts', citedLines: [20], identifiers: ['visible_rows'] }]
 */
export function followUpFilesOf(
  lastTurn: EarlierTurn,
  sources: ReadonlyMap<string, { lines: readonly string[]; sha256: string }>,
): FollowUpFile[] {
  const citations = Object.values(lastTurn.citations)
  const paths = [...new Set(citations.map(({ path }) => path))].filter((path) =>
    sources.has(path),
  )
  return paths.slice(0, WIKI_FOLLOW_UP_FILE_LIMIT).map((path) => {
    const { lines, sha256 } = sources.get(path)!
    // The lines of a file that changed since the answer are other lines now.
    const citedLines = citations
      .filter(
        (citation) => citation.path === path && citation.sha256 === sha256,
      )
      .flatMap(citedLinesOf)
      .filter((line) => line < lines.length)
    const codeLines = codeOnlyLines(lines, path)
    const names = citedLines.flatMap((line) =>
      namesOfLine(codeLines[line]!).map(({ name }) => name.toLowerCase()),
    )
    return {
      path,
      citedLines,
      identifiers: [...new Set(names)]
        .filter((name) => name.length >= WIKI_ROUTE_TERM_MIN_CHARS)
        .slice(0, WIKI_ROUTE_TERM_LIMIT),
    }
  })
}

/** Puts the file and line in the place of each mark of an earlier answer, whose excerpts have other ids now. Called by {@link earlierTurnsText}. @example withPlacesFor({ text: 'Five [[S1:21]].', citations }) // => 'Five (src/ResultList.tsx:21).' */
function withPlacesFor({ text, citations }: EarlierTurn): string {
  return text.replace(CHECKED_MARK, (whole, mark: string) => {
    const citation = citations[mark]
    if (!citation) return whole
    const { path, line, endLine } = citation
    return `(${path}:${line}${endLine === undefined ? '' : `-${endLine}`})`
  })
}

/** Writes one earlier turn with at most some characters of its answer, and of its question. Called by {@link earlierTurnsText}. @example earlierTurnEntry(turn, 10) // => '{"question":"Where?","answer":"In src/a.t"}' */
function earlierTurnEntry(
  turn: EarlierTurn,
  answerChars: number,
  questionChars = turn.question.length,
): string {
  const answer = withPlacesFor(turn).slice(0, answerChars)
  return JSON.stringify({
    question: turn.question.slice(0, questionChars),
    ...(answer ? { answer } : {}),
  })
}

/** Writes the newest turn within {@link WIKI_EARLIER_TURNS_LIMIT_BYTES}: characters of three bytes and signs JSON escapes take more than they count, so its answer is halved until it fits, then its question. Called by {@link earlierTurnsText}. */
function newestTurnEntry(turn: EarlierTurn): string {
  const limit = WIKI_EARLIER_TURNS_LIMIT_BYTES - 3
  let answerChars = WIKI_EARLIER_ANSWER_LIMIT_CHARS
  let questionChars = turn.question.length
  let entry = earlierTurnEntry(turn, answerChars)
  while (Buffer.byteLength(entry) > limit) {
    if (answerChars > 1) answerChars = Math.floor(answerChars / 2)
    else questionChars = Math.floor(questionChars / 2)
    entry = earlierTurnEntry(turn, answerChars, questionChars)
  }
  return entry
}

/**
 * Writes the earlier turns for the model: the newest {@link WIKI_EARLIER_TURN_LIMIT}, each answer cut to {@link WIKI_EARLIER_ANSWER_LIMIT_CHARS} characters, together at most {@link WIKI_EARLIER_TURNS_LIMIT_BYTES}; the newest is always among them.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for the request of the answer.
 * @param turns - The turns whose every file may still be quoted, oldest first.
 * @returns The turns as JSON, oldest first; an empty text when there is none.
 * @example earlierTurnsText([{ question: 'Where?', text: 'In a.ts.', citations: {}, readSources: [] }]) // => '[{"question":"Where?","answer":"In a.ts."}]'
 */
export function earlierTurnsText(turns: readonly EarlierTurn[]): string {
  const written: string[] = []
  let bytes = 2
  for (const turn of turns.slice(-WIKI_EARLIER_TURN_LIMIT).toReversed()) {
    // The newest turn is what a follow-up points back at, so it is cut and not left out.
    const entry = written.length
      ? earlierTurnEntry(turn, WIKI_EARLIER_ANSWER_LIMIT_CHARS)
      : newestTurnEntry(turn)
    bytes += Buffer.byteLength(entry) + 1
    // The oldest turns are the ones left out.
    if (bytes > WIKI_EARLIER_TURNS_LIMIT_BYTES) break
    written.push(entry)
  }
  return written.length ? `[${written.toReversed().join(',')}]` : ''
}

/** Lists the last questions, for the request that chooses files and for an editor's chat that gets a question handed over. Called by {@link answerDeepWikiQuestionWithPrompt} and by the reader's hand-over. @example earlierQuestionsOf(turns) // => ['Where is it saved?'] */
export function earlierQuestionsOf(
  turns: readonly Pick<WikiTurn, 'question'>[],
): string[] {
  return turns.slice(-WIKI_EARLIER_TURN_LIMIT).map(({ question }) => question)
}
