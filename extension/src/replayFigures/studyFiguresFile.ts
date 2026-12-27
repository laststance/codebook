import { rm } from 'node:fs/promises'

import { z } from 'zod'

import type { StudyId } from '../domainTypes'
import { studyIdSchema } from '../legacyStudySchemas'
import { atomicPrivateWrite } from '../utils/atomicPrivateWrite'
import { maskLearnerSecretData } from '../utils/maskLearnerSecretData'
import { readRegularFileWithinLimit } from '../utils/readRegularFileWithinLimit'
import { systemErrorCode } from '../utils/systemErrorCode'

import {
  EXPLAINER_RECORDS_VERSION,
  REPLAY_FIGURE_LIMITS,
} from './explainerRecords'
import { savedRecordsSchema } from './explainersFile'
import type { SavedExplainers, SavedRecord } from './savedExplainers'

/** The figures of one learning summary, whose explanation has an id of its own. */
const summaryFiguresSchema = z.looseObject({
  explanationId: z.uuid(),
  version: z.number().int().positive(),
  records: savedRecordsSchema,
})
type SummaryFigures = z.infer<typeof summaryFiguresSchema>
/**
 * The file beside a browser study's archive that holds the figures of its learning summary; around a save it also holds those of the summary it replaces ({@link addSummaryFigures}). A newer Codebook's file may have more fields, and its records are kept as they are.
 * An older Codebook knows no such file and shows the replay with its summary alone, which a new format of the archive would not allow.
 */
const studyFiguresFileSchema = z.looseObject({
  studyId: studyIdSchema,
  summaries: z.array(summaryFiguresSchema),
})
/** Bounds the file: the summary the archive holds, the one it gets and the one its recording still has, each with its largest records, what hiding a secret adds, and room for those of a newer Codebook, whose limits this one cannot know. */
const STUDY_FIGURES_FILE_LIMIT_BYTES = 8 * REPLAY_FIGURE_LIMITS.bytes

/**
 * Reads the figures of every summary the file holds. Called by the functions of this file.
 * @returns None when there is no file, and none of a file that names another study.
 * @throws When the file is no bounded regular file or does not parse.
 * @example await readSummaries(path, studyId) // => [{ explanationId: '…', version: 1, records: [{ id: 'retries', … }] }]
 */
async function readSummaries(
  path: string,
  studyId: StudyId,
): Promise<SummaryFigures[]> {
  let bytes: Buffer | undefined
  try {
    bytes = await readRegularFileWithinLimit(
      path,
      STUDY_FIGURES_FILE_LIMIT_BYTES,
    )
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') return []
    throw error
  }
  if (!bytes)
    throw new Error('The saved figures are not a bounded regular file.')
  const file = studyFiguresFileSchema.parse(JSON.parse(bytes.toString('utf8')))
  return file.studyId === studyId ? file.summaries : []
}
/** Writes the file whole. Called by {@link addSummaryFigures} and {@link keepSummaryFigures}. @example await writeSummaries(path, studyId, summaries) */
const writeSummaries = (
  path: string,
  studyId: StudyId,
  summaries: readonly SummaryFigures[],
): Promise<void> =>
  atomicPrivateWrite(
    path,
    { studyId, summaries },
    STUDY_FIGURES_FILE_LIMIT_BYTES,
  )

/**
 * Reads the figures saved with a browser study's learning summary.
 * Called by {@link LearningLibrary.readFigures} for a replay that opens.
 * @param path - The file beside the study's archive.
 * @param studyId - The study.
 * @param explanationId - The explanation its learning summary came with.
 * @returns The records, or undefined when that summary has none.
 * @throws When the file is no bounded regular file, does not parse, or holds more records than its version allows.
 * @example await readStudyFigures(path, studyId, explanationId) // => { version: 1, records: [{ id: 'retries', … }] }
 */
export async function readStudyFigures(
  path: string,
  studyId: StudyId,
  explanationId: string,
): Promise<SavedExplainers | undefined> {
  const found = (await readSummaries(path, studyId)).find(
    (summary) => summary.explanationId === explanationId,
  )
  if (!found) return undefined
  const { version, records } = found
  if (
    version <= EXPLAINER_RECORDS_VERSION &&
    records.length > REPLAY_FIGURE_LIMITS.records
  )
    throw new Error('The saved figures are more than a replay can have.')
  return { version, records }
}

/**
 * Writes the figures of the learning summary a checkpoint is about to save, beside those of the summary the archive still has: wherever the save is interrupted, the archive that stands there afterwards finds its own figures.
 * Called by {@link commitStudyCheckpoint} under the storage lock before the archive changes.
 * @param path - The file beside the study's archive.
 * @param summary - The study, the explanation and the records {@link figuresOfSummary} accepted. The figures of an explanation the archive holds never change, so they stay as they were saved.
 * @param kept - The explanations whose figures a reader may still ask for.
 * @param secrets - What the learner typed in secret during this window's runs, hidden in every word of a record.
 * @throws When the file cannot be written; the checkpoint then saves nothing, so the summary never stands without its figures.
 * @example await addSummaryFigures(path, { studyId, explanationId, records }, [earlierExplanationId], new Set())
 */
export async function addSummaryFigures(
  path: string,
  {
    studyId,
    explanationId,
    records,
  }: {
    studyId: StudyId
    explanationId: string
    records: readonly SavedRecord[]
  },
  kept: readonly string[],
  secrets: ReadonlySet<string>,
): Promise<void> {
  // A file nobody can read holds no figures to keep, and those of a save that was never finished are written anew: a secret typed since then must be hidden in them.
  const saved = (await readSummaries(path, studyId).catch(() => [])).filter(
    (summary) => kept.includes(summary.explanationId),
  )
  if (saved.some((summary) => summary.explanationId === explanationId)) return
  await writeSummaries(path, studyId, [
    ...saved,
    {
      explanationId,
      version: EXPLAINER_RECORDS_VERSION,
      records: maskLearnerSecretData([...records], secrets),
    },
  ])
}
/**
 * Takes the figures of every replaced summary out of the file, and the file away when no figures are left.
 * Called by {@link commitStudyCheckpoint} under the storage lock once the archive is in place. What cannot be taken out belongs to no summary a replay shows, so it stays unread until the next save.
 * @param kept - The explanations whose summaries the archive and the recording hold now.
 * @example await keepSummaryFigures(path, studyId, [explanationId])
 */
export async function keepSummaryFigures(
  path: string,
  studyId: StudyId,
  kept: readonly string[],
): Promise<void> {
  try {
    const saved = await readSummaries(path, studyId)
    const left = saved.filter(({ explanationId }) =>
      kept.includes(explanationId),
    )
    if (left.length === saved.length) return
    if (left.length === 0) await rm(path, { force: true })
    else await writeSummaries(path, studyId, left)
  } catch {
    // The checkpoint is saved; a file that stays as it is changes nothing a replay shows.
  }
}
