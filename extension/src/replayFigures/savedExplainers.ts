import { isDeepStrictEqual } from 'node:util'

import { z } from 'zod'

import { StudyError } from '../errors'

import {
  EXPLAINER_RECORDS_VERSION,
  readExplainerRecord,
  REPLAY_FIGURE_LIMITS,
  wordsOfNewerRecord,
} from './explainerRecords'
import type { RecordedStop } from './recordedStops'
import {
  cellCountOf,
  resolveExplainer,
  type SavedFigure,
} from './resolveExplainer'

/** A record as a file holds it: a newer Codebook's may have any field. */
export const savedRecordSchema = z.record(z.string(), z.unknown())
export type SavedRecord = z.infer<typeof savedRecordSchema>
/** The records of one revision of a replay's explanation, with the version they carry. */
export type SavedExplainers = {
  version: number
  records: readonly SavedRecord[]
}

/**
 * Draws the records of a replay that opens, or of a summary that was just accepted, each from the recording.
 * Called by {@link NodeHistoryStore.readFigures}, {@link LearningLibrary.readFigures} and {@link figuresOfSummary}.
 * @param records - The records in the order the chat wrote them.
 * @param stops - The recording's stops ({@link recordedStopsOf}, {@link recordedStopsOfStudy}).
 * @param version - The version the records carry; a chat's own have this Codebook's.
 * @returns The figures in the same order; a record that cannot be drawn gives a notice in its place.
 * @example figuresOfSavedRecords(records, stops)[0]?.kind // => 'trace-table'
 */
export const figuresOfSavedRecords = (
  records: readonly SavedRecord[],
  stops: readonly RecordedStop[],
  version: number = EXPLAINER_RECORDS_VERSION,
): SavedFigure[] =>
  records.map((record) => figureOfSavedRecord(record, version, stops))

/** How many problems one refusal names; the rest are counted. */
const NAMED_PROBLEMS = 20

/** Names a record in a refusal: by its id, else by its place in the list. @example recordNameOf({ id: 'card' }, 2) // => '“card”' */
const recordNameOf = (record: SavedRecord, index: number): string =>
  typeof record.id === 'string' && /^[\w-]{1,48}$/.test(record.id)
    ? `“${record.id}”`
    : `explainers[${index}]`

/**
 * Reads one record of a save. Called by {@link checkedExplainers}.
 * @param kept - The records the replay has now: one of a newer Codebook that comes back unchanged is kept, though nothing here can check it.
 * @returns The problems, and the number of values Codebook draws for it.
 * @example readForSave({ id: 'a', kind: 'quiz' }, stops, { version: 1, records: [] }).problems.length // => 1
 */
function readForSave(
  record: SavedRecord,
  stops: readonly RecordedStop[],
  kept: SavedExplainers,
): { problems: string[]; cells: number; isNewer?: true } {
  const comesBack = kept.records.some((one) => isDeepStrictEqual(one, record))
  const read = readExplainerRecord(
    record,
    comesBack ? kept.version : EXPLAINER_RECORDS_VERSION,
  )
  if (read.status === 'newer') return { problems: [], cells: 0, isNewer: true }
  if (read.status === 'wrong') return { problems: read.problems, cells: 0 }
  const resolved = resolveExplainer(read.record, stops)
  return 'problems' in resolved
    ? { problems: resolved.problems, cells: 0 }
    : { problems: [], cells: cellCountOf(resolved.figure) }
}
/** Says what the records of a replay hold too much of, or twice. Called by {@link checkedExplainers}. @example problemsOfAll([{ id: 'a' }, { id: 'a' }], 0) // => ['explainers[1].id: “a” is the id of two figures.'] */
function problemsOfAll(
  records: readonly SavedRecord[],
  cells: number,
): string[] {
  const bytes = Buffer.byteLength(JSON.stringify(records), 'utf8')
  return [
    ...records.flatMap(({ id }, index) =>
      typeof id === 'string' &&
      records.findIndex((one) => one.id === id) < index
        ? [`explainers[${index}].id: “${id}” is the id of two figures.`]
        : [],
    ),
    ...(cells > REPLAY_FIGURE_LIMITS.cells
      ? [
          `explainers: the figures draw ${cells} values; at most ${REPLAY_FIGURE_LIMITS.cells} fit a replay.`,
        ]
      : []),
    ...(bytes > REPLAY_FIGURE_LIMITS.bytes
      ? [
          `explainers: the records hold ${bytes} bytes; at most ${REPLAY_FIGURE_LIMITS.bytes} fit a replay.`,
        ]
      : []),
  ]
}
/**
 * Checks the records of a save against the recording and gives them the version they carry; one refusal names every place to correct, so that a chat needs one more try and not one for each mistake.
 * Called by {@link NodeHistoryStore} inside the check of a learning material, before anything is written.
 * @param records - The records as the chat sent them.
 * @param stops - The history's stops ({@link recordedStopsOf}).
 * @param kept - The records the replay has now ({@link SavedExplainers}).
 * @returns The records to write.
 * @throws `INVALID_REFERENCE` with each problem, its record and its place; nothing is written then.
 * @example checkedExplainers([record], stops, { version: 1, records: [] }) // => { version: 1, records: [record] }
 */
export function checkedExplainers(
  records: readonly SavedRecord[],
  stops: readonly RecordedStop[],
  kept: SavedExplainers,
): SavedExplainers {
  const read = records.map((record) => readForSave(record, stops, kept))
  const problems = [
    ...read.flatMap((one, index) =>
      one.problems.map(
        (problem) => `${recordNameOf(records[index] ?? {}, index)} ${problem}`,
      ),
    ),
    ...problemsOfAll(
      records,
      read.reduce((sum, { cells }) => sum + cells, 0),
    ),
  ]
  if (problems.length > 0) throw refusalOf(problems)
  return {
    version: read.some(({ isNewer }) => isNewer)
      ? kept.version
      : EXPLAINER_RECORDS_VERSION,
    records,
  }
}
/** What a refusal says as its cause as long as nothing was written, so that a chat knows that the explanation is not saved either. */
const NOTHING_SAVED = 'Nothing was saved.'
/** What a chat reads of figures that stand beside an explanation and cannot be read: damaged, or without the right to read them. */
const FIGURES_UNREADABLE =
  'The figures saved with this explanation cannot be read.'
/** The two ways on: Codebook takes no figures away that it could not read, unless it is told to. */
const REPLACE_OR_TAKE_AWAY =
  'a list of figures takes their place, and [] takes them away.'
/** What the learning-material resource says in place of such figures ({@link withFigureRecords}). */
export const FIGURES_UNREADABLE_NOTE = `${FIGURES_UNREADABLE} Send explainers with the next save: ${REPLACE_OR_TAKE_AWAY}`
/**
 * Refuses a save that leaves `explainers` out, which promises to keep the figures, when they cannot be read and so not be kept.
 * Called by {@link NodeHistoryStore} inside the check of a learning material, before anything is written.
 * @returns `EVIDENCE_UNAVAILABLE` with the two ways on.
 * @example unreadableFiguresRefusal().describe().cause // => 'Nothing was saved.'
 */
export const unreadableFiguresRefusal = (): StudyError =>
  new StudyError(
    'EVIDENCE_UNAVAILABLE',
    `${FIGURES_UNREADABLE} A save without explainers would lose them.`,
    NOTHING_SAVED,
    `Send the whole save again with explainers: ${REPLACE_OR_TAKE_AWAY} Ask the learner before you take figures away.`,
  )
/**
 * Corrects a refusal of figures that was found after the revision had been written: “Nothing was saved.” is no longer true.
 * Called by {@link NodeHistoryStore} for the check right after the write.
 * @param refusal - What the check threw.
 * @returns The refusal with a cause that says what was saved; any other refusal, which claims nothing of the kind, as it is.
 * @example refusalAfterWrite(unreadableFiguresRefusal()) // => its cause: 'The explanation was saved, and the recording changed during the save. …'
 */
export const refusalAfterWrite = (refusal: unknown): unknown =>
  refusal instanceof StudyError && refusal.causeDetail === NOTHING_SAVED
    ? new StudyError(
        refusal.code,
        refusal.message,
        "The explanation was saved, and the recording changed during the save. Read the history's learning-material resource for the revision it has now.",
        refusal.recoveryOverride,
      )
    : refusal
/** Words the refusal of a save's figures. Called by {@link checkedExplainers}. @example refusalOf(['“card” title: is missing.']).message // => '1 place in the figures (explainers) must be corrected:\n- “card” title: is missing.' */
function refusalOf(problems: readonly string[]): StudyError {
  const count = `${problems.length} ${problems.length === 1 ? 'place' : 'places'}`
  const more = problems.length - NAMED_PROBLEMS
  return new StudyError(
    'INVALID_REFERENCE',
    [
      `${count} in the figures (explainers) must be corrected:`,
      ...problems.slice(0, NAMED_PROBLEMS).map((problem) => `- ${problem}`),
      ...(more > 0 ? [`- and ${more} more`] : []),
    ].join('\n'),
    NOTHING_SAVED,
    'Correct each place, then send the whole save again with every figure. A value that its stop does not hold is a gap: its fact goes into "gaps" of the row, or the step gets "gap": true. The formats stand in references/explainer-recorded.md of Codebook\'s skill folder.',
  )
}

/** What a figure says when its record no longer fits the recording: a stop was withdrawn after the save, or the file was changed by hand. */
const UNFIT_FIGURE =
  'This figure does not fit the recording, so no value of it is shown.'
/**
 * Draws one saved record again from the recording; one that cannot be drawn keeps its place with a notice, so the others and the explanation stay.
 * Called by {@link NodeHistoryStore.readFigures} for each record of a replay that opens.
 * @param record - The record as the file holds it.
 * @param version - The version of the file.
 * @param stops - The history's stops ({@link recordedStopsOf}).
 * @returns The figure with its values, or a notice.
 * @example figureOfSavedRecord({ id: 'x', kind: 'flame-graph' }, 2, stops) // => { kind: 'notice', id: 'x', title: 'Figure', notice: 'Flame Graph: this figure needs a newer Codebook.' }
 */
export function figureOfSavedRecord(
  record: SavedRecord,
  version: number,
  stops: readonly RecordedStop[],
): SavedFigure {
  const read = readExplainerRecord(record, version)
  const words = wordsOfNewerRecord(record)
  if (read.status === 'newer') return { kind: 'notice', ...words }
  const resolved =
    read.status === 'known' ? resolveExplainer(read.record, stops) : undefined
  return resolved && 'figure' in resolved
    ? resolved.figure
    : { kind: 'notice', ...words, notice: UNFIT_FIGURE }
}
