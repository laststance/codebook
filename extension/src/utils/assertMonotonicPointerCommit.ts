import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { configuredStudyMetadataSchema } from '../configuredStudySchemas'
import {
  MAX_RECORDING_CONTEXT_BYTES,
  MAX_STUDY_ARCHIVE_BYTES,
  READABLE_STUDY_VERSION,
  STUDY_METADATA_LIMIT_BYTES,
  STUDY_STORAGE_FORMATS,
} from '../constants'
import type { StudyId, WorkspaceKey } from '../domainTypes'
import { EvidenceIntegrityError, NewerStudyFormatError } from '../errors'
import {
  retainedRecordingContextSchema,
  type RecordingContext,
} from '../recordingSchemas'
import {
  retainedStudyMetadataSchema,
  type RetainedStudy,
} from '../retainedStudySchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'

import {
  assertContextAdvancesPrior,
  assertPairedFormat28Captures,
} from './assertContextAdvancesPrior'
import { assertReadableStudyFormat } from './assertReadableStudyFormat'
import { assertStudyCheckpoint } from './assertStudyCheckpoint'
import { decodeRetainedStudy } from './decodeRetainedStudy'
import { newerStudyArchive } from './newerStudyArchive'
import { readBoundedFile } from './readBoundedFile'
import { systemErrorCode } from './systemErrorCode'
import { validateRecordingContext } from './validateRecordingContext'

/** Returns the highest canonical `.study.v<n>.json` archive version present in `learningDirectory` for `studyId` (across both readable and newer formats), or `undefined`. */
export async function highestCanonicalArchiveVersion(
  learningDirectory: string,
  studyId: StudyId,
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
  studyId: StudyId,
  workspaceKey: WorkspaceKey,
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
    try {
      const study = decodeRetainedStudy(
        JSON.parse(bytes.toString()),
        workspaceKey,
      )
      return { study, hash: sha256(bytes) }
    } catch (error) {
      if (
        error instanceof NewerStudyFormatError ||
        error instanceof EvidenceIntegrityError
      )
        throw error
      throw new EvidenceIntegrityError(
        `Existing canonical study archive is invalid (${studyId}): ${String(error)}`,
      )
    }
  }
  return undefined
}

/**
 * Verifies that `stagedStudy` monotonically advances any existing canonical archive of `studyId`.
 * Why it exists: shared by {@link assertMonotonicPointerCommit} during recovery and {@link LearningLibrary} pointer-backed reads so a stale or tampered same-format rollback pointer can neither materialize nor be served on read.
 * @param learningDirectory - The workspace learning directory.
 * @param studyId - The study id.
 * @param workspaceKey - Expected workspace key.
 * @param archiveHash - SHA-256 of the staged/pointer archive bytes.
 * @param stagedStudy - Decoded candidate study archive.
 * @throws {@link EvidenceIntegrityError} when an existing canonical archive is invalid or not an ancestor of `stagedStudy`.
 * @example await assertAdvancesExistingCanonicalArchive(dir, study.id, study.workspaceKey, hash, study)
 */
export async function assertAdvancesExistingCanonicalArchive(
  learningDirectory: string,
  studyId: StudyId,
  workspaceKey: WorkspaceKey,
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
 * Verifies that a staged recording context monotonically advances any existing canonical `context.json` on disk, failing closed if the existing canonical context is non-regular, oversized, corrupt, or rolled back.
 * Why it exists: shared by {@link assertMonotonicPointerCommit} during recovery and {@link RecordingStore} pointer-backed reads so a stale or tampered staged context cannot roll back or diverge from canonical `context.json`.
 * @param contextBytes - Raw bytes of the candidate staged context.
 * @param staged - Validated candidate {@link RecordingContext}.
 * @param contextCanonicalPath - Path to canonical `context.json` inside the recording directory.
 * @throws {@link EvidenceIntegrityError} on invalid existing canonical context or monotonicity violation.
 * @example await assertPointerContextAdvancesCanonical(bytes, stagedContext, canonicalPath)
 */
export async function assertPointerContextAdvancesCanonical(
  contextBytes: Buffer,
  staged: RecordingContext,
  contextCanonicalPath: string,
): Promise<void> {
  const existingStat = await lstat(contextCanonicalPath).catch(
    (error: unknown) => {
      if (systemErrorCode(error) === 'ENOENT') return undefined
      throw error
    },
  )
  if (!existingStat) return
  if (!existingStat.isFile() || existingStat.size > MAX_RECORDING_CONTEXT_BYTES)
    throw new EvidenceIntegrityError(
      'Existing canonical recording context is invalid.',
    )
  const existingBytes = await readBoundedFile(
    contextCanonicalPath,
    MAX_RECORDING_CONTEXT_BYTES,
  )
  if (sha256(existingBytes) === sha256(contextBytes)) return
  let existing: RecordingContext
  try {
    const parsedExisting: unknown = JSON.parse(existingBytes.toString())
    if (
      parsedExisting &&
      typeof parsedExisting === 'object' &&
      'study' in parsedExisting
    )
      assertReadableStudyFormat(parsedExisting.study)
    existing = retainedRecordingContextSchema.parse(parsedExisting)
  } catch (error) {
    if (
      error instanceof NewerStudyFormatError ||
      error instanceof EvidenceIntegrityError
    )
      throw error
    throw new EvidenceIntegrityError(
      `Existing canonical recording context is invalid: ${String(error)}`,
    )
  }
  try {
    assertContextAdvancesPrior(existing, staged)
  } catch (error) {
    throw new EvidenceIntegrityError(
      `Committed recording context violates monotonicity: ${String(error)}`,
    )
  }
}

/** Parses and validates a staged recording context against its commit pointer and paired `stagedStudy`, returning the validated context without checking existing canonical `context.json`. */
function decodeAndVerifyPointerContext(
  contextBytes: Buffer,
  expectedStudyHash: string,
  stagedStudy: RetainedStudy,
  studyId: StudyId,
  workspaceKey: WorkspaceKey,
): RecordingContext {
  const staged = validateRecordingContext(
    JSON.parse(contextBytes.toString()),
    workspaceKey,
  )
  const { captures: _captures, ...compact } = stagedStudy
  if (
    staged.studyId !== studyId ||
    staged.workspaceKey !== workspaceKey ||
    staged.studyHash !== expectedStudyHash ||
    !isDeepStrictEqual(staged.study, compact)
  )
    throw new EvidenceIntegrityError(
      'Committed recording context disagrees with its commit pointer.',
    )
  assertPairedFormat28Captures(stagedStudy, staged)
  return staged
}

/**
 * Verifies that staged or pointer-referenced catalog metadata is a valid readable sidecar whose identity, checkpointed fields, and archive seal match `stagedStudy`.
 * Why it exists: shared by {@link assertMonotonicPointerCommit} during recovery and {@link LearningLibrary} pointer-backed reads (`catalogEntryFromPointer`, `checkpointFromPointer`) so forged metadata on a readable-version pointer is rejected consistently with {@link EvidenceIntegrityError} rather than certified as `validated` or misclassified as `newer`.
 * @param options - Metadata bytes, study/workspace identity, archive seal facts, and decoded `stagedStudy`.
 * @returns The validated metadata record.
 * @throws {@link EvidenceIntegrityError} on any parse, version, identity, checkpoint-field, or seal mismatch.
 * @example assertPointerMetadataMatchesArchive({ metadataBytes, studyId, workspaceKey, studyVersion, archiveHash, archiveByteLength, archiveMtimeMs, stagedStudy })
 */
export function assertPointerMetadataMatchesArchive(options: {
  metadataBytes: Buffer
  studyId: StudyId
  workspaceKey: WorkspaceKey
  studyVersion: number
  archiveHash: string
  archiveByteLength: number
  archiveMtimeMs?: number
  stagedStudy: RetainedStudy
}) {
  let parsed: unknown
  try {
    parsed = JSON.parse(options.metadataBytes.toString())
  } catch (error) {
    throw new EvidenceIntegrityError(
      `Committed study metadata failed JSON parsing: ${String(error)}`,
    )
  }
  // Reject any version mismatch directly as integrity corruption before `assertReadableStudyFormat` so a forged `{ version: 99 }` sidecar on a readable-version pointer never masquerades as a newer Codebook study.
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('version' in parsed) ||
    parsed.version !== options.studyVersion
  )
    throw new EvidenceIntegrityError(
      'Committed study metadata version disagrees with its commit pointer.',
    )
  let metadata: ReturnType<typeof retainedStudyMetadataSchema.parse>
  try {
    metadata = retainedStudyMetadataSchema.parse(parsed)
  } catch (error) {
    throw new EvidenceIntegrityError(
      `Committed study metadata failed schema validation: ${String(error)}`,
    )
  }
  const { archive, ...checkpointedFields } = metadata
  const expectedFields = configuredStudyMetadataSchema
    .omit({ archive: true })
    .strip()
    .parse(options.stagedStudy)
  const mtimeMismatch =
    options.archiveMtimeMs !== undefined &&
    archive.modifiedMs !== options.archiveMtimeMs
  if (
    metadata.id !== options.studyId ||
    metadata.workspaceKey !== options.workspaceKey ||
    JSON.stringify(checkpointedFields) !== JSON.stringify(expectedFields) ||
    archive.hash !== options.archiveHash ||
    archive.byteLength !== options.archiveByteLength ||
    mtimeMismatch
  )
    throw new EvidenceIntegrityError(
      'Committed study metadata disagrees with its archive.',
    )
  return metadata
}

/**
 * Decodes pointer-referenced archive bytes and verifies that its identity and format version match the commit pointer, throwing {@link EvidenceIntegrityError} on any parse/schema/version mismatch so forged `{ version: 99 }` bytes on a readable-version pointer never masquerade as a newer Codebook study.
 * Why it exists: shared by {@link assertMonotonicPointerCommit} during recovery and {@link LearningLibrary} pointer-backed reads (`catalogEntryFromPointer`, `readArchiveFromPointer`).
 * @param archiveBytes - Raw archive bytes verified against the pointer's hash.
 * @param studyId - Expected study id.
 * @param workspaceKey - Expected workspace key.
 * @param studyVersion - Expected readable study format version from the pointer.
 * @returns The decoded {@link RetainedStudy}.
 * @throws {@link EvidenceIntegrityError} on decode, identity, or format mismatch.
 * @example decodePointerArchive(bytes, pointer.studyId, workspaceKey, pointer.studyVersion)
 */
export function decodePointerArchive(
  archiveBytes: Buffer,
  studyId: StudyId,
  workspaceKey: WorkspaceKey,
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

/** Wraps metadata/context validation failures into {@link EvidenceIntegrityError}. */
function wrapPointerValidationError(label: string, error: unknown): never {
  if (error instanceof EvidenceIntegrityError) throw error
  throw new EvidenceIntegrityError(
    `Committed ${label} failed validation: ${String(error)}`,
  )
}

/** Refuses to overwrite an existing canonical metadata sidecar that belongs to a newer Codebook format (keeping both pointer and newer sidecar intact). */
async function assertCanonicalMetadataNotNewer(
  metadataCanonicalPath: string | undefined,
): Promise<void> {
  if (!metadataCanonicalPath) return
  const stat = await lstat(metadataCanonicalPath).catch((error: unknown) => {
    if (systemErrorCode(error) === 'ENOENT') return undefined
    throw error
  })
  if (!stat?.isFile()) return
  let bytes: Buffer
  try {
    bytes = await readBoundedFile(
      metadataCanonicalPath,
      STUDY_METADATA_LIMIT_BYTES,
    )
  } catch (error) {
    // Only a concurrent unlink between lstat and read means absent; an oversized or unreadable regular sidecar refuses promotion so a newer-format sidecar is never overwritten.
    const vanished = await lstat(metadataCanonicalPath).then(
      () => false,
      (statError) => systemErrorCode(statError) === 'ENOENT',
    )
    if (vanished) return
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    return
  }
  assertReadableStudyFormat(parsed)
}

/**
 * Verifies that materializing a readable commit pointer never downgrades an existing archive format, overwrites canonical metadata with unvalidated bytes, or rolls back an existing canonical archive or recording context.
 * Why it exists: a stale or tampered `<studyId>.commit.json` whose staged hashes are internally self-consistent must never overwrite a newer canonical archive, metadata sidecar, or context during roll-forward recovery. Called by {@link materializeCommitPointerUnderLock}.
 * @param options - Directory, pointer identity, and resolved member bytes/paths.
 * @throws {@link EvidenceIntegrityError} on any version downgrade, metadata mismatch, decode failure, or checkpoint rollback.
 */
export async function assertMonotonicPointerCommit(options: {
  learningDirectory: string
  studyId: StudyId
  workspaceKey: WorkspaceKey
  studyVersion: number
  archiveHash: string
  archiveByteLength?: number
  archiveMtimeMs?: number
  archiveBytes: Buffer
  metadataBytes?: Buffer
  metadataCanonicalPath?: string
  contextBytes?: Buffer
  contextCanonicalPath?: string
}): Promise<void> {
  if (options.studyVersion > READABLE_STUDY_VERSION) return
  if (
    options.archiveByteLength !== undefined &&
    options.archiveBytes.length !== options.archiveByteLength
  )
    throw new EvidenceIntegrityError(
      'Committed study archive byte length disagrees with its commit pointer.',
    )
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
  if (options.metadataBytes) {
    await assertCanonicalMetadataNotNewer(options.metadataCanonicalPath)
    try {
      assertPointerMetadataMatchesArchive({
        metadataBytes: options.metadataBytes,
        studyId: options.studyId,
        workspaceKey: options.workspaceKey,
        studyVersion: options.studyVersion,
        archiveHash: options.archiveHash,
        archiveByteLength: options.archiveBytes.length,
        archiveMtimeMs: options.archiveMtimeMs,
        stagedStudy,
      })
    } catch (error) {
      wrapPointerValidationError('study metadata', error)
    }
  }
  if (!options.contextBytes || !options.contextCanonicalPath) return
  let stagedContext: RecordingContext
  try {
    stagedContext = decodeAndVerifyPointerContext(
      options.contextBytes,
      options.archiveHash,
      stagedStudy,
      options.studyId,
      options.workspaceKey,
    )
  } catch (error) {
    wrapPointerValidationError('recording context', error)
  }
  await assertPointerContextAdvancesCanonical(
    options.contextBytes,
    stagedContext,
    options.contextCanonicalPath,
  )
}
