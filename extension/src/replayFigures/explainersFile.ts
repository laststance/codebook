import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { z } from 'zod'

import type { StudyId } from '../domainTypes'
import { studyIdSchema } from '../legacyStudySchemas'
import { repositoryHashSchema } from '../sourceSchemas'
import { atomicPrivateWrite } from '../utils/atomicPrivateWrite'
import { readRegularFileWithinLimit } from '../utils/readRegularFileWithinLimit'
import { systemErrorCode } from '../utils/systemErrorCode'

import {
  EXPLAINER_RECORDS_VERSION,
  REPLAY_FIGURE_LIMITS,
} from './explainerRecords'
import { savedRecordSchema, type SavedExplainers } from './savedExplainers'

/** The revision of a history's explanation that a file of figures belongs to. */
type ExplainedRevision = {
  studyId: StudyId
  revision: number
  /** The SHA-256 of that revision's learning material as its file holds it. */
  materialHash: string
}

/** The records of a file of figures, whichever replay it stands beside. */
export const savedRecordsSchema = z.array(savedRecordSchema)
/**
 * The file beside a history's learning material that holds the figures of one revision of it. A newer Codebook's file may have more fields, and its records are kept as they are.
 * An older Codebook knows no such file and shows the replay with its explanation alone.
 */
const explainersFileSchema = z.looseObject({
  version: z.number().int().positive(),
  studyId: studyIdSchema,
  revision: z.number().int().positive(),
  materialHash: repositoryHashSchema,
  records: savedRecordsSchema,
})
/** Bounds the file: the records and what names their study and revision. */
const EXPLAINERS_FILE_LIMIT_BYTES = REPLAY_FIGURE_LIMITS.bytes + 4_096
/** Bounds the file of a newer Codebook, whose own limits this one cannot know: far more than its own, and still no load for the editor's window. */
const NEWER_FILE_LIMIT_BYTES = 8 * EXPLAINERS_FILE_LIMIT_BYTES
/** Gives the most bytes a figures' file of a version may have. @example fileLimitOf(1) // => 135168 */
const fileLimitOf = (version: number): number =>
  version > EXPLAINER_RECORDS_VERSION
    ? NEWER_FILE_LIMIT_BYTES
    : EXPLAINERS_FILE_LIMIT_BYTES
/** The name of the figures' file of a revision. @example explainersFileName(3) // => 'explainers.r3.json' */
const explainersFileName = (revision: number): string =>
  `explainers.r${revision}.json`
/** Matches the figures' file of every revision, and what an interrupted write of one left; nothing else in a history's folder has such a name. */
const EXPLAINERS_FILE_NAME = /^explainers\.r\d+\.json(?:\.[0-9a-f-]{36}\.tmp)?$/

/**
 * Reads the figures saved with one revision of a history's explanation.
 * Called by {@link NodeHistoryStore} for a replay that opens, for the learning-material resource, and for a save that leaves the figures out.
 * @param directory - The history's folder.
 * @param revision - The revision of the learning material that stands there now.
 * @returns The records, or undefined when that revision has none; a file that names another study, revision or material belongs to another explanation and counts as none.
 * @throws When the file is no bounded regular file, does not parse, or holds more than its version allows; this version's own limits say nothing of a newer one's file.
 * @example await readExplainersFile(directory, { studyId, revision: 3, materialHash }) // => { version: 1, records: [{ id: 'card', … }] }
 */
export async function readExplainersFile(
  directory: string,
  { studyId, revision, materialHash }: ExplainedRevision,
): Promise<SavedExplainers | undefined> {
  const path = join(directory, explainersFileName(revision))
  let bytes: Buffer | undefined
  try {
    bytes = await readRegularFileWithinLimit(path, NEWER_FILE_LIMIT_BYTES)
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') return undefined
    throw error
  }
  if (!bytes)
    throw new Error('The saved figures are not a bounded regular file.')
  const file = explainersFileSchema.parse(JSON.parse(bytes.toString('utf8')))
  const isAboveLimits =
    bytes.length > fileLimitOf(file.version) ||
    (file.version <= EXPLAINER_RECORDS_VERSION &&
      file.records.length > REPLAY_FIGURE_LIMITS.records)
  if (isAboveLimits)
    throw new Error('The saved figures are more than a replay can have.')
  const isOfRevision =
    file.studyId === studyId &&
    file.revision === revision &&
    file.materialHash === materialHash
  return isOfRevision
    ? { version: file.version, records: file.records }
    : undefined
}

/**
 * Writes the figures of the revision that is about to be saved, before its learning material: a stop between the two writes leaves a file that no material names, which is read as none and which the next save removes or replaces.
 * Called by {@link NodeHistoryStore} inside the publication of a learning material, under the storage lock.
 * @throws When the file cannot be written; the material is then not written either.
 * @example await writeExplainersFile(directory, { studyId, revision: 4, materialHash }, { version: 1, records })
 */
export async function writeExplainersFile(
  directory: string,
  { studyId, revision, materialHash }: ExplainedRevision,
  { version, records }: SavedExplainers,
): Promise<void> {
  await atomicPrivateWrite(
    join(directory, explainersFileName(revision)),
    { version, studyId, revision, materialHash, records },
    fileLimitOf(version),
  )
}

/**
 * Removes the figures of every other revision: a history keeps one revision of its explanation, so it keeps the figures of that one.
 * Called by {@link NodeHistoryStore} after a learning material was saved, and for the new revision's file when it was not. A file that cannot be removed names no current material, so it stays unread and the next save tries again.
 * @param directory - The history's folder.
 * @param keptRevision - The revision whose figures stay; undefined when the current explanation has none, so that a file an interrupted save left under its name goes too.
 * @example await removeOtherExplainersFiles(directory, 4) // leaves explainers.r4.json alone
 */
export async function removeOtherExplainersFiles(
  directory: string,
  keptRevision: number | undefined,
): Promise<void> {
  const keptName =
    keptRevision === undefined ? undefined : explainersFileName(keptRevision)
  const names = await readdir(directory).catch(() => [])
  await Promise.all(
    names
      .filter((name) => EXPLAINERS_FILE_NAME.test(name) && name !== keptName)
      .map((name) =>
        rm(join(directory, name), { force: true }).catch(() => undefined),
      ),
  )
}
