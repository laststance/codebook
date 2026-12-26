import { WIKI_CITATION_LIMIT } from '../constants'

import { objectEndAt } from './parseStructuredModelObject'
import type { WikiCitation } from './storedWikiConversation'

/** The citations of an answer by the mark that stands for each in its text: `S1:21`, `S1:20-24`. */
type CitationsByMark = Record<string, WikiCitation>

/** An answer as the page and the conversation read it. */
export type WikiAnswerText = {
  /** The model's Markdown; every mark left in it has its citation. */
  text: string
  citations: CitationsByMark
  /** Marks that named no line the model was sent, and were taken out. */
  droppedMarks: number
}

/** A source as the model was sent it. */
type QuotedLines = {
  path: string
  sha256: string
  selectedLines: readonly number[]
}

/** The lines a mark names: one, or a range, of one excerpt; more after commas, also when a model keeps the brackets of each (`[[S1:21],[S1:30]]`, `[[S1:21][S1:30]]`) or closes the mark with one bracket. Anything else in double brackets (`[[ -n "$x" ]]`) is text of the answer. */
const MARK_LINES = 'S\\d+:\\d+(?:[-–]\\d+)?'
const MARK_SEPARATOR =
  '(?:(?:[ \\t]*\\])?[ \\t]*[,;][ \\t]*(?:\\[[ \\t]*)?|\\][ \\t]*\\[[ \\t]*)'
/** What parts the places inside a mark, as {@link MARK_SEPARATOR} lets them stand there. */
const PLACE_BREAK = /[,;]|\][ \t]*\[/
const MARKS = new RegExp(
  `[ \\t]?\\[\\[[ \\t]*(${MARK_LINES}(?:${MARK_SEPARATOR}(?:S\\d+:)?\\d+(?:[-–]\\d+)?)*)[ \\t]*\\]{1,2}`,
  'g',
)
/** The start of a mark at the end of a text that is still being written. */
const HALF_MARK =
  /[ \t]?\[(?:\[[ \t]*(?:S(?:\d+(?::[\d \t,;:S–[\]-]*)?)?)?\]?)?$/
/** A checked mark in an answer, as {@link readWikiAnswer} leaves it. */
export const CHECKED_MARK = /\[\[(S\d+:\d+(?:-\d+)?)\]\]/g
/** The start of a reply in the JSON form of earlier builds, alone or in a fence. */
const JSON_REPLY = /^\s*(?:```(?:json)?\s*)?(?=\{\s*"(?:answer|citations)"\s*:)/
/** The same while it is still being written: whatever may yet become it. */
const HALF_JSON_REPLY =
  /^\s*(?:```(?:j(?:s(?:on?)?)?)?\s*)?(?:\{\s*(?:"[a-z]*"?\s*:?)?)?$/

/** Finds the lines one part of a mark names among those that were sent. Called by {@link readWikiAnswer} for each mark. @returns The canonical mark and its citation; `undefined` when the model was not sent them. @example checkedLines('S1:20-24', quoted) // => { mark: 'S1:20-24', citation: { path: 'src/a.ts', line: 20, endLine: 24, sha256 } } */
function checkedLines(
  id: number,
  first: number,
  last: number,
  quoted: readonly QuotedLines[],
): { mark: string; citation: WikiCitation } | undefined {
  const source = quoted[id - 1]
  // Every line counts: between two that were sent can lie some the model never saw.
  const cited = source?.selectedLines.filter(
    (line) => line >= first - 1 && line <= last - 1,
  )
  const isWhole =
    Number.isSafeInteger(first) &&
    Number.isSafeInteger(last) &&
    last >= first &&
    cited?.length === last - first + 1
  if (!source || !isWhole) return undefined
  const isRange = last > first
  return {
    mark: `S${id}:${first}${isRange ? `-${last}` : ''}`,
    citation: {
      path: source.path,
      line: first,
      ...(isRange ? { endLine: last } : {}),
      sha256: source.sha256,
    },
  }
}

/** Reads the lines of a mark that names several: `S1:21, S2:3` and `S1:21, 30`. Called by {@link readWikiAnswer}. @example linesOfMark('S1:21, 30') // => [{ id: 1, first: 21, last: 21 }, { id: 1, first: 30, last: 30 }] */
function linesOfMark(
  mark: string,
): { id: number; first: number; last: number }[] {
  let id = 0
  return mark.split(PLACE_BREAK).map((part) => {
    const [, source, first, last] =
      /(?:S(\d+):)?(\d+)(?:[-–](\d+))?/.exec(part) ?? []
    // A part without an excerpt goes on with the one before.
    if (source !== undefined) id = Number(source)
    return { id, first: Number(first), last: Number(last ?? first) }
  })
}

/**
 * Finds the object of a reply in the JSON form of earlier builds, which is the whole reply. An object with prose around it is an example the answer shows.
 * Called by {@link answerInJson} for a complete reply and by {@link readWikiAnswer} for one that is still being written.
 * @param reply - The model's text.
 * @returns The object's text; `open` while it has not closed; `undefined` for a reply that is text.
 * @example jsonObjectOf('It returns {"answer":"yes"}.') // => undefined
 */
function jsonObjectOf(reply: string): string | undefined {
  const start = JSON_REPLY.exec(reply)?.[0].length
  if (start === undefined) return undefined
  const end = objectEndAt(reply, start)
  if (end === undefined) return 'open'
  return /^\s*(?:```)?\s*$/.test(reply.slice(end))
    ? reply.slice(start, end)
    : undefined
}

/** Reads a reply in the JSON form of earlier builds, which some models still write. Called by {@link readWikiAnswer} once the reply is complete. @returns `undefined` when the reply is text, an object of another form included. @throws When it begins as that form and is no complete object. @example answerInJson('{"answer":"Yes.","citations":[]}', quoted) // => { text: 'Yes.', citations: {}, droppedMarks: 0 } */
function answerInJson(
  reply: string,
  quoted: readonly QuotedLines[],
): WikiAnswerText | undefined {
  const object = jsonObjectOf(reply)
  if (object === undefined) return undefined
  let result: unknown
  try {
    result = JSON.parse(object)
  } catch {
    throw new Error(
      'The editor model did not return a complete Wiki answer. Ask again or choose another model.',
    )
  }
  const { answer, citations } = Object(result)
  if (typeof answer !== 'string' || !Array.isArray(citations)) return undefined
  const cited = citations.slice(0, WIKI_CITATION_LIMIT)
  const checked = cited.map((citation: unknown) => {
    const { id, line } = Object(citation)
    // A line written as text would be kept as text, and the stored turn could not be read again.
    return typeof line === 'number'
      ? checkedLines(Number(/^S(\d+)$/.exec(id)?.[1]), line, line, quoted)
      : undefined
  })
  const kept = checked.filter((lines) => lines !== undefined)
  return {
    text: answer.trim(),
    citations: Object.fromEntries(
      kept.map(({ mark, citation }) => [mark, citation]),
    ),
    droppedMarks: checked.length - kept.length,
  }
}

/**
 * Reads what the model wrote so far, or its whole reply: checks each mark against the lines that were sent, takes out the wrong ones, and names a file where the model's prose names an excerpt (`S1`).
 *
 * Why a wrong mark costs only itself: one wrong citation used to refuse an answer the learner could have read.
 * Called by {@link answerDeepWikiQuestionWithPrompt} each time more of the answer came, and once more when it is complete.
 *
 * @param reply - The model's text.
 * @param quoted - The sources as they were sent, in the order of their ids.
 * @param nameFiles - Puts the file's path in the place of an excerpt's id in prose ({@link createExcerptIdReplacer}).
 * @param isComplete - Whether the model is done; until then a mark that is still being written, and a reply in JSON, are held back.
 * @returns The text with its checked marks.
 * @throws When a complete reply begins as JSON and is none.
 * @example
 * readWikiAnswer('Five rows [[S1:21]].', quoted, nameFiles, true)
 * // => { text: 'Five rows [[S1:21]].', citations: { 'S1:21': { path: 'src/BashResult.tsx', line: 21, sha256 } }, droppedMarks: 0 }
 */
export function readWikiAnswer(
  reply: string,
  quoted: readonly QuotedLines[],
  nameFiles: (prose: string) => string,
  isComplete: boolean,
): WikiAnswerText {
  if (isComplete) {
    const inJson = answerInJson(reply, quoted)
    if (inJson) return { ...inJson, text: nameFiles(inJson.text) }
  }
  const isHeldBack =
    !isComplete &&
    (HALF_JSON_REPLY.test(reply) || jsonObjectOf(reply) !== undefined)
  if (isHeldBack) return { text: '', citations: {}, droppedMarks: 0 }
  const written = isComplete
    ? reply
    : // A mark that has both its closing brackets is whole.
      reply.replace(HALF_MARK, (half) => (half.endsWith(']]') ? half : ''))
  const citations: CitationsByMark = {}
  let droppedMarks = 0
  const pieces: string[] = []
  let readUpTo = 0
  for (const match of written.matchAll(MARKS)) {
    pieces.push(nameFiles(written.slice(readUpTo, match.index)))
    readUpTo = match.index + match[0].length
    for (const { id, first, last } of linesOfMark(match[1]!)) {
      const checked = checkedLines(id, first, last, quoted)
      if (!checked) {
        droppedMarks += 1
        continue
      }
      citations[checked.mark] = checked.citation
      pieces.push(` [[${checked.mark}]]`)
    }
  }
  pieces.push(nameFiles(written.slice(readUpTo)))
  return { text: pieces.join('').trim(), citations, droppedMarks }
}
