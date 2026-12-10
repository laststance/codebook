import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

import {
  MAX_RECORDING_CONTEXT_BYTES,
  MAX_STUDY_ARCHIVE_BYTES,
  READABLE_STUDY_VERSION,
  STUDY_STORAGE_FORMATS,
} from '../constants'
import { EvidenceIntegrityError } from '../errors'
import { retainedRecordingContextSchema } from '../recordingSchemas'
import type { RetainedStudy } from '../retainedStudySchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { assertStudyCheckpoint } from './assertStudyCheckpoint'
import { decodeRetainedStudy } from './decodeRetainedStudy'
import { newerStudyArchive } from './newerStudyArchive'
import { readBoundedFile } from './readBoundedFile'
import { systemErrorCode } from './systemErrorCode'

/** Returns the highest canonical `.study.v<n>.json` archive version present in `learningDirectory` for `studyId` (across both readable and newer formats), or `undefined`. */
export async function highestCanonicalArchiveVersion(
  learningDirectory: string,
  studyId: string,
): Promise<number | undefined> {
  const names = await readdir(learningDirectory).catch((error: unknown) => {
    if (systemErrorCode(error) === 'ENOENT') return []
    throw error
  })
  let highest: number | undefined
  for (const name of names) {
    const newer = newerStudyArchive(name)
    if (newer?.id === studyId) {
      highest =
        highest === undefined ? newer.version : Math.max(highest, newer.version)
      continue
    }
    for (const storage of STUDY_STORAGE_FORMATS) {
      if (name === `${studyId}${storage.archiveSuffix}`) {
        highest =
          highest === undefined
            ? storage.version
            : Math.max(highest, storage.version)
      }
    }
  }
  return highest
}

/** Reads and decodes the highest existing readable canonical archive for `studyId`, if present. */
async function readExistingCanonicalArchive(
  learningDirectory: string,
  studyId: string,
  workspaceKey: string,
): Promise<{ study: RetainedStudy; hash: string } | undefined> {
  for (const storage of STUDY_STORAGE_FORMATS) {
    const path = join(learningDirectory, `${studyId}${storage.archiveSuffix}`)
    const stat = await lstat(path).catch((error: unknown) => {
      if (systemErrorCode(error) === 'ENOENT') return undefined
      throw error
    })
    if (!stat) continue
    if (!stat.isFile() || stat.size > MAX_STUDY_ARCHIVE_BYTES)
      throw new EvidenceIntegrityError(
        `Existing canonical study archive is invalid (${studyId}).`,
      )
    const bytes = await readBoundedFile(path, MAX_STUDY_ARCHIVE_BYTES)
    const study = decodeRetainedStudy(
      JSON.parse(bytes.toString()),
      workspaceKey,
    )
    return { study, hash: sha256(bytes) }
  }
  return undefined
}

/** Verifies staged recording context validity, `studyHash` binding, and monotonic `historyRevision` against any existing canonical `context.json`. */
async function assertMonotonicPointerContext(
  contextBytes: Buffer,
  contextCanonicalPath: string,
  expectedStudyHash: string,
  studyId: string,
  workspaceKey: string,
): Promise<void> {
  const staged = retainedRecordingContextSchema.parse(
    JSON.parse(contextBytes.toString()),
  )
  if (
    staged.studyId !== studyId ||
    staged.workspaceKey !== workspaceKey ||
    staged.studyHash !== expectedStudyHash
  )
    throw new EvidenceIntegrityError(
      'Committed recording context disagrees with its commit pointer.',
    )
  const existingStat = await lstat(contextCanonicalPath).catch(
    (error: unknown) => {
      if (systemErrorCode(error) === 'ENOENT') return undefined
      throw error
    },
  )
  if (
    !existingStat?.isFile() ||
    existingStat.size > MAX_RECORDING_CONTEXT_BYTES
  )
    return
  const existingBytes = await readBoundedFile(
    contextCanonicalPath,
    MAX_RECORDING_CONTEXT_BYTES,
  )
  if (sha256(existingBytes) === sha256(contextBytes)) return
  const existing = retainedRecordingContextSchema.parse(
    JSON.parse(existingBytes.toString()),
  )
  if (staged.historyRevision < existing.historyRevision)
    throw new EvidenceIntegrityError(
      'Committed recording context rolls back an existing history revision.',
    )
}

/** Decodes staged archive bytes and verifies that its identity and format version match the commit pointer. */
function decodePointerArchive(
  archiveBytes: Buffer,
  studyId: string,
  workspaceKey: string,
  studyVersion: number,
): RetainedStudy {
  let stagedStudy: RetainedStudy
  try {
    stagedStudy = decodeRetainedStudy(
      JSON.parse(archiveBytes.toString()),
      workspaceKey,
    )
  } catch (error) {
    throw new EvidenceIntegrityError(
      `Committed study archive failed validation: ${String(error)}`,
    )
  }
  if (stagedStudy.id !== studyId || stagedStudy.version !== studyVersion)
    throw new EvidenceIntegrityError(
      'Committed study archive identity or version disagrees with its commit pointer.',
    )
  return stagedStudy
}

/** Verifies that `stagedStudy` monotonically advances any existing canonical archive of `studyId`. */
async function assertAdvancesExistingCanonicalArchive(
  learningDirectory: string,
  studyId: string,
  workspaceKey: string,
  archiveHash: string,
  stagedStudy: RetainedStudy,
): Promise<void> {
  const existing = await readExistingCanonicalArchive(
    learningDirectory,
    studyId,
    workspaceKey,
  )
  if (!existing || existing.hash === archiveHash) return
  try {
    assertStudyCheckpoint(existing.study, stagedStudy)
  } catch (error) {
    throw new EvidenceIntegrityError(
      `Commit pointer violates checkpoint monotonicity: ${String(error)}`,
    )
  }
}

/**
 * Verifies that materializing a readable commit pointer never downgrades an existing archive format or rolls back an existing canonical archive or recording context.
 * Why it exists: a stale or tampered `<studyId>.commit.json` whose staged hashes are internally self-consistent must never overwrite a newer canonical archive or context during roll-forward recovery. Called by {@link materializeCommitPointerUnderLock}.
 * @param options - Directory, pointer identity, and resolved member bytes/paths.
 * @throws {@link EvidenceIntegrityError} on any version downgrade, decode failure, or checkpoint rollback.
 */
export async function assertMonotonicPointerCommit(options: {
  learningDirectory: string
  studyId: string
  workspaceKey: string
  studyVersion: number
  archiveHash: string
  archiveBytes: Buffer
  contextBytes?: Buffer
  contextCanonicalPath?: string
}): Promise<void> {
  if (options.studyVersion > READABLE_STUDY_VERSION) return
  const highestExisting = await highestCanonicalArchiveVersion(
    options.learningDirectory,
    options.studyId,
  )
  if (highestExisting !== undefined && highestExisting > options.studyVersion)
    throw new EvidenceIntegrityError(
      `Commit pointer version ${options.studyVersion} downgrades existing archive format ${highestExisting}.`,
    )
  const stagedStudy = decodePointerArchive(
    options.archiveBytes,
    options.studyId,
    options.workspaceKey,
    options.studyVersion,
  )
  await assertAdvancesExistingCanonicalArchive(
    options.learningDirectory,
    options.studyId,
    options.workspaceKey,
    options.archiveHash,
    stagedStudy,
  )
  if (!options.contextBytes || !options.contextCanonicalPath) return
  try {
    await assertMonotonicPointerContext(
      options.contextBytes,
      options.contextCanonicalPath,
      options.archiveHash,
      options.studyId,
      options.workspaceKey,
    )
  } catch (error) {
    if (error instanceof EvidenceIntegrityError) throw error
    throw new EvidenceIntegrityError(
      `Committed recording context failed validation: ${String(error)}`,
    )
  }
}
