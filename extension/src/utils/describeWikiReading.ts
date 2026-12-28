import { posix } from 'node:path'

import {
  WIKI_READING_NOTE_NAME_LIMIT,
  WIKI_SOURCE_LIMIT_BYTES,
} from '../constants'

/** One file an answer was written from: how many of its lines the model saw. */
export type WikiReadSource = {
  path: string
  sha256: string
  shown: number
  total: number
}

/** What an answer was written without: names whose definition was not read, constants named for a secret, indexed files that changed since the Wiki was made or are too large, and how many of its citations named lines the model was not sent. */
export type WikiNotSeen = {
  names: string[]
  withheldNames: string[]
  /** The first of the files that changed; `changedCount` says how many there are when these are not all. */
  changedPaths: string[]
  changedCount?: number
  /** The first of the files above {@link WIKI_SOURCE_LIMIT_BYTES}, and how many there are; not set when there is none, and in turns stored before it was told. */
  tooLarge?: { paths: string[]; count: number }
  droppedMarks: number
}

/** Joins the first names of a list and counts the rest. Called by {@link describeWikiReading}. @example listOf(['a', 'b'], 3) // => 'a, b and 1 more' */
function listOf(names: readonly string[], count = names.length): string {
  const shown = names.slice(0, WIKI_READING_NOTE_NAME_LIMIT)
  const more = count - shown.length
  return shown.join(', ') + (more > 0 ? ` and ${more} more` : '')
}

/**
 * Says that an answer was written without files that are newer than the Wiki, and what to do about it.
 * Why apart from {@link describeWikiReading}: this one can make the answer wrong, so it stands under the answer without a press.
 * Called by {@link wikiTurnViewOf} for each answer.
 * @param notSeen - What the answer was written without.
 * @returns One sentence, or none when every file is as the Wiki indexed it.
 * @example describeChangedSources({ names: [], withheldNames: [], changedPaths: ['src/a.ts'], droppedMarks: 0 }) // => ['Not read, because it changed after this Wiki was made: src/a.ts. Update LLM Wiki before you rely on this answer.']
 */
export function describeChangedSources({
  changedPaths,
  changedCount,
}: WikiNotSeen): string[] {
  return changedPaths.length
    ? [
        `Not read, because it changed after this Wiki was made: ${listOf(changedPaths, changedCount)}. Update LLM Wiki before you rely on this answer.`,
      ]
    : []
}

/** Names the indexed files that are too large for a question. Called by {@link describeWikiReading} and, when nothing else could be read, by {@link answerDeepWikiQuestionWithPrompt}. @example describeTooLargeSources({ paths: ['db/seed.sql'], count: 1 }) // => 'Not read, because a question reads files of up to 1 MiB: db/seed.sql.' */
export function describeTooLargeSources({
  paths,
  count,
}: NonNullable<WikiNotSeen['tooLarge']>): string {
  return `Not read, because a question reads files of up to ${WIKI_SOURCE_LIMIT_BYTES / 1024 / 1024} MiB: ${listOf(paths, count)}.`
}

/**
 * Says what an answer was written without: the lines of its files the model was not sent, the files that are too large, the names it did not see defined, the values that are withheld and the citations that were taken out.
 *
 * Why: the model sees a part of a long file, and a learner can judge an answer only when they can find out which part.
 * Called by {@link wikiTurnViewOf} for each answer; the page shows these sentences on demand.
 *
 * @param readSources - The files the answer was written from.
 * @param notSeen - What it was written without.
 * @returns One sentence per thing; an empty list for an answer from whole files.
 * @example
 * describeWikiReading([{ path: 'src/ResultList.tsx', sha256, shown: 82, total: 131 }], { names: ['LIMIT'], withheldNames: [], changedPaths: [], droppedMarks: 0 })
 * // => ['Read in part: ResultList.tsx, 82 of 131 lines.', 'No definition read for: LIMIT.']
 */
export function describeWikiReading(
  readSources: readonly WikiReadSource[],
  notSeen: WikiNotSeen,
): string[] {
  const nameOf = (path: string): string => {
    const name = posix.basename(path)
    const isAmbiguous =
      readSources.filter((source) => posix.basename(source.path) === name)
        .length > 1
    return isAmbiguous ? path : name
  }
  const partly = readSources
    .filter((source) => source.shown < source.total)
    .map(
      (source) =>
        `${nameOf(source.path)}, ${source.shown} of ${source.total} lines`,
    )
  const { names, withheldNames, tooLarge, droppedMarks } = notSeen
  return [
    ...(partly.length ? [`Read in part: ${partly.join('; ')}.`] : []),
    ...(tooLarge ? [describeTooLargeSources(tooLarge)] : []),
    ...(names.length ? [`No definition read for: ${listOf(names)}.`] : []),
    ...(withheldNames.length
      ? [
          `Not sent, because it can be a secret: the value of ${listOf(withheldNames)}. A secret whose name does not say so can still be sent.`,
        ]
      : []),
    ...(droppedMarks > 0
      ? [
          `Left out: ${droppedMarks} ${droppedMarks === 1 ? 'citation' : 'citations'} of lines the model did not see.`,
        ]
      : []),
  ]
}
