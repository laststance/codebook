import { lstat, unlink } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import {
  MAX_RECORDING_TOTAL_BYTES,
  MAX_SECRET_EPOCH_RETRIES,
  MAX_STUDY_ARCHIVE_BYTES,
  MAX_UI_TEXT_CHARS,
  RECORDING_CONTEXT_FILE,
  REDACTION_MASK,
  REPLAY_DEBUG_TRUNCATION_MARKER,
} from '../constants'
import { RecordingContextWithheldBySecretError } from '../errors'
import {
  runAtomicSaveStudy,
  type LearningLibrary,
  type StagedStudyCommit,
} from '../learningLibrary'
import type { RecordingContext } from '../recordingSchemas'
import type { RecordingStore } from '../recordingStore'
import type { RetainedStudy } from '../retainedStudySchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { StudyRecord, StudyService } from '../service'

import { atomicPrivateBytes } from './atomicPrivateBytes'
import { buildRecordingContext } from './buildRecordingContext'
import { projectCapturedStudy, type CapturedStudyRaw } from './captureStudy'
import { formatMaskedBoundedText } from './formatMaskedBoundedText'
import {
  findFirstWriteStudySecretLeak,
  hasNewlyKnownSecretInCapture,
  hasNewlyKnownSecretInStudyReason,
} from './hasNewlyKnownSecretInObservation'
import { removeWriterRecordsOfSealedRecordings } from './removeWriterRecordsOfSealedRecordings'
import { StaleSecretSnapshotError } from './secretWriteGate'
import {
  assertRealRecordingDirectory,
  materializeCommitPointerUnderLock,
  RECORDING_VERIFIED_ARCHIVE_FILE,
  recoverCommittedPointersUnderLock,
  type StudyCommitPointer,
  writeCommitPointer,
} from './studyCommitPointer'
import { syncDirectory } from './syncDirectory'
import { systemErrorCode } from './systemErrorCode'
import { withStorageLock } from './withStorageLock'

/** Error thrown when a matched `(archive_k, meta_k, context_k)` pair must stay untouched after a transient/I/O/mocked context error. */
export class PreservedCheckpointPairError extends Error {
  constructor(readonly contextError: unknown) {
    super(
      contextError instanceof Error
        ? contextError.message
        : String(contextError),
      { cause: contextError },
    )
  }
}

/** Result returned by {@link commitStudyCheckpoint} after atomic commit succeeds. */
interface CommittedStudyCheckpoint {
  archive: RetainedStudy
  savedContext?: { hash: string; context: RecordingContext }
  contextFailure?: unknown
}

/** Says whether a captured image's hash was already persisted on disk in `priorContextPhases` (allowing `snapshotId === undefined` fallback only for the first capture of each phase, matching {@link buildRecordingContext}). */
function isCaptureHashAlreadyPersistedInContext(
  capture: RetainedStudy['captures'][number],
  priorContextPhases: readonly RecordingContext['phases'][number][] | undefined,
  allowUndefinedSnapshotFallback: boolean,
): boolean {
  if (capture.status !== 'captured' || !priorContextPhases) return false
  return priorContextPhases.some(
    (entry) =>
      entry.phase === capture.phase &&
      entry.hash === capture.hash &&
      (entry.snapshotId === capture.snapshotId ||
        (allowUndefinedSnapshotFallback && entry.snapshotId === undefined)),
  )
}

/** Checks that newly entering archive captures contain no unmasked active learner secret unless the exact hash was already persisted in `priorContextPhases`. */
function assertFirstWriteCapturesPrivacy(
  captures: RetainedStudy['captures'],
  priorCaptures: RetainedStudy['captures'] | undefined,
  priorContextPhases: readonly RecordingContext['phases'][number][] | undefined,
  secrets: ReadonlySet<string>,
): void {
  const seenPhases = new Set<RetainedStudy['captures'][number]['phase']>()
  for (const capture of captures) {
    const allowUndefinedFallback = !seenPhases.has(capture.phase)
    seenPhases.add(capture.phase)
    const priorCapture = priorCaptures?.find(
      (c) => c.phase === capture.phase && c.snapshotId === capture.snapshotId,
    )
    if (
      JSON.stringify(priorCapture) !== JSON.stringify(capture) &&
      !isCaptureHashAlreadyPersistedInContext(
        capture,
        priorContextPhases,
        allowUndefinedFallback,
      ) &&
      hasNewlyKnownSecretInCapture(capture, secrets)
    )
      throw new Error(
        'Newly entering study capture holds an active learner secret.',
      )
  }
}

/** Checks that newly entering archive entries (unpersisted observations, explanations, summary, study reason, captures) contain no unmasked active learner secret. */
function assertFirstWriteArchivePrivacy(
  archive: RetainedStudy,
  priorArchive: RetainedStudy | undefined,
  priorContextPhases: readonly RecordingContext['phases'][number][] | undefined,
  secrets: ReadonlySet<string>,
): void {
  if (secrets.size === 0) return
  const studyLeak = findFirstWriteStudySecretLeak(
    archive.observations,
    priorArchive?.observations ?? [],
    archive.learningSummary,
    priorArchive?.learningSummary,
    secrets,
  )
  if (studyLeak) throw new Error(studyLeak)
  if (
    hasNewlyKnownSecretInStudyReason(
      archive.reason,
      priorArchive?.reason,
      secrets,
    )
  )
    throw new Error(
      'Newly entering study reason holds an active learner secret.',
    )
  assertFirstWriteCapturesPrivacy(
    archive.captures,
    priorArchive?.captures,
    priorContextPhases,
    secrets,
  )
}

/** Best-effort removal of staged study files when a matched pair aborts before writing `<studyId>.commit.json`. */
async function cleanupStagedStudyFiles(
  learningDirectory: string,
  staged: StagedStudyCommit,
): Promise<void> {
  await unlink(join(learningDirectory, staged.stagedArchiveFile)).catch(
    () => undefined,
  )
  await unlink(join(learningDirectory, staged.stagedMetadataFile)).catch(
    () => undefined,
  )
}

/** Writes `priorArchive` to `verified-archive.json` inside `recordingDirectory` when defensively withholding a context while advancing the archive. */
async function retainVerifiedPriorArchive(
  recordings: RecordingStore,
  studyId: string,
  recordingDirectory: string,
  priorArchive: RetainedStudy,
): Promise<string> {
  const bytes = JSON.stringify(priorArchive)
  const byteLength = Buffer.byteLength(bytes)
  const header = await recordings.header(studyId)
  const disk = await recordings.inventory(studyId, header.version)
  const existingPath = join(recordingDirectory, RECORDING_VERIFIED_ARCHIVE_FILE)
  const existingStat = await lstat(existingPath).catch((error) => {
    if (systemErrorCode(error) === 'ENOENT') return undefined
    throw error
  })
  const existingBytes = existingStat?.isFile() ? existingStat.size : 0
  if (
    byteLength > MAX_STUDY_ARCHIVE_BYTES ||
    disk.totalBytes - existingBytes + byteLength > MAX_RECORDING_TOTAL_BYTES
  )
    throw new Error(
      'Recording storage exceeds its bound when retaining verified prior archive.',
    )
  await atomicPrivateBytes(existingPath, bytes)
  return sha256(bytes)
}

/** Converts an absolute recording directory into its validated relative `<recordings.vN>/<studyId>` form for `<studyId>.commit.json`. */
function relativeRecordingSubdir(
  learningDirectory: string,
  recordingDirectory: string,
): string {
  return relative(learningDirectory, recordingDirectory).replaceAll('\\', '/')
}

/** Classifies a context-staging error into verified-archive retention, archive-only fallback, or preserved-pair refusal. */
async function classifyContextStagingError(options: {
  contextError: unknown
  library: LearningLibrary
  recordings: RecordingStore
  recordingDirectory: string
  archiveId: string
  priorArchive: RetainedStudy | undefined
  previousContext: { hash: string; context: RecordingContext } | undefined
  hasMatchedPriorContext: boolean
  stagedStudy: StagedStudyCommit
}): Promise<{
  verifiedArchiveHash?: string
  contextFailure: unknown
}> {
  const { contextError, hasMatchedPriorContext, priorArchive } = options
  const isSecretWithheld =
    contextError instanceof RecordingContextWithheldBySecretError
  if (hasMatchedPriorContext && isSecretWithheld && priorArchive) {
    const verifiedArchiveHash = await retainVerifiedPriorArchive(
      options.recordings,
      options.archiveId,
      options.recordingDirectory,
      priorArchive,
    )
    return { verifiedArchiveHash, contextFailure: contextError }
  }
  if (options.previousContext === undefined || isSecretWithheld)
    return { contextFailure: contextError }
  // Preserve the matched (or existing non-withheld) pair untouched on transient/I/O/capacity/mocked context error.
  await cleanupStagedStudyFiles(options.library.directory, options.stagedStudy)
  throw new PreservedCheckpointPairError(contextError)
}

/** Stages the optional recording context beside `stagedStudy` and classifies context errors per Cycle 0172 failure semantics. */
async function stageOptionalContext(options: {
  library: LearningLibrary
  recordings: RecordingStore | undefined
  record: StudyRecord
  archive: RetainedStudy
  priorArchive: RetainedStudy | undefined
  previousContext: { hash: string; context: RecordingContext } | undefined
  hasMatchedPriorContext: boolean
  stagedStudy: StagedStudyCommit
  eventsSnapshot: CapturedStudyRaw['eventsSnapshot']
  checkpointRevision: number
  secrets: ReadonlySet<string>
}): Promise<{
  savedContext?: { hash: string; context: RecordingContext }
  stagedContextFile?: string
  verifiedArchiveHash?: string
  contextFailure?: unknown
}> {
  const { recordings, record, archive, previousContext } = options
  if (!recordings || !record.recording) return {}
  const stagedContextFile = `context.staged.${options.checkpointRevision}.json`
  try {
    const context = buildRecordingContext(
      archive,
      options.eventsSnapshot,
      options.checkpointRevision,
      options.secrets,
      previousContext?.context,
    )
    const savedContext = await recordings.saveContext(context, {
      underLock: true,
      stageFile: stagedContextFile,
      expectedArchive: archive,
      priorContext: previousContext?.context,
      secrets: options.secrets,
    })
    return { savedContext, stagedContextFile }
  } catch (contextError) {
    return classifyContextStagingError({
      contextError,
      library: options.library,
      recordings,
      recordingDirectory: record.recording.directory,
      archiveId: archive.id,
      priorArchive: options.priorArchive,
      previousContext,
      hasMatchedPriorContext: options.hasMatchedPriorContext,
      stagedStudy: options.stagedStudy,
    })
  }
}

/** Builds the durable commit pointer object linking staged and canonical archive, metadata, and optional context files. */
function buildCommitPointer(options: {
  learningDirectory: string
  workspaceKey: string
  archive: RetainedStudy
  checkpointRevision: number
  stagedStudy: StagedStudyCommit
  recordingDir: string | undefined
  contextOutcome: {
    savedContext?: { hash: string; context: RecordingContext }
    stagedContextFile?: string
    verifiedArchiveHash?: string
  }
}): StudyCommitPointer {
  const {
    learningDirectory,
    workspaceKey,
    archive,
    checkpointRevision,
    stagedStudy,
    recordingDir,
    contextOutcome,
  } = options
  const touchesRecording = Boolean(
    recordingDir &&
    (contextOutcome.savedContext || contextOutcome.verifiedArchiveHash),
  )
  return {
    version: 1,
    studyId: archive.id,
    workspaceKey,
    revision: checkpointRevision,
    studyVersion: archive.version,
    archiveFile: stagedStudy.archiveFile,
    stagedArchiveFile: stagedStudy.stagedArchiveFile,
    archiveHash: stagedStudy.archiveHash,
    archiveByteLength: stagedStudy.archiveByteLength,
    metadataFile: stagedStudy.metadataFile,
    stagedMetadataFile: stagedStudy.stagedMetadataFile,
    metadataHash: stagedStudy.metadataHash,
    ...(touchesRecording && recordingDir
      ? {
          recordingDirectory: relativeRecordingSubdir(
            learningDirectory,
            recordingDir,
          ),
        }
      : {}),
    ...(contextOutcome.savedContext && contextOutcome.stagedContextFile
      ? {
          contextFile: RECORDING_CONTEXT_FILE,
          stagedContextFile: contextOutcome.stagedContextFile,
          contextHash: contextOutcome.savedContext.hash,
        }
      : {}),
    ...(contextOutcome.verifiedArchiveHash
      ? {
          verifiedArchiveFile: RECORDING_VERIFIED_ARCHIVE_FILE,
          verifiedArchiveHash: contextOutcome.verifiedArchiveHash,
        }
      : {}),
  }
}

/**
 * Executes one atomic disk-backed checkpoint commit under `withStorageLock(library.directory)` and {@link StudyService.withSecretWritePermit}, retrying up to {@link MAX_SECRET_EPOCH_RETRIES} times on {@link StaleSecretSnapshotError}.
 * Called by {@link StudyWorkspace.persistArchive} for both recorded and unrecorded runs.
 * @param options - Stores, service, record, captured raw checkpoint, revision, and seal state.
 * @returns The committed archive plus optional saved context or archive-only context failure.
 */
export async function commitStudyCheckpoint(options: {
  library: LearningLibrary
  recordings: RecordingStore | undefined
  service: StudyService
  record: StudyRecord
  previewArchive: RetainedStudy
  raw: CapturedStudyRaw
  checkpointRevision: number
  isTakenAfterSealedStop: boolean
}): Promise<CommittedStudyCheckpoint> {
  const {
    library,
    recordings,
    service,
    record,
    previewArchive,
    raw,
    checkpointRevision,
  } = options
  let committed: CommittedStudyCheckpoint | undefined
  const runCommit = async (): Promise<void> => {
    committed = await executeAtomicCheckpointCommit({
      library,
      recordings,
      service,
      record,
      raw,
      checkpointRevision,
      isTakenAfterSealedStop: options.isTakenAfterSealedStop,
    })
  }
  await runAtomicSaveStudy(
    library,
    previewArchive,
    {
      isTakenAfterSealedStop: options.isTakenAfterSealedStop,
      recordingDirectory: record.recording?.directory,
    },
    () => (recordings ? recordings.trackExternalWrite(runCommit) : runCommit()),
  )
  return committed ?? { archive: previewArchive }
}

/** Strips a trailing truncation marker (`… [truncated]` or `…`) when `text` ended at a truncation boundary. */
function stripTruncationSuffix(text: string): {
  body: string
  truncated: boolean
} {
  if (text.endsWith(REPLAY_DEBUG_TRUNCATION_MARKER))
    return {
      body: text.slice(0, -REPLAY_DEBUG_TRUNCATION_MARKER.length),
      truncated: true,
    }
  if (text.endsWith('…')) return { body: text.slice(0, -1), truncated: true }
  return { body: text, truncated: false }
}

/** Matches literal segments between `[masked]` tokens sequentially against `rawReason`, anchored at start and (when untruncated) at end. */
function literalSegmentsMatchInOrder(
  segments: readonly string[],
  rawReason: string,
  truncated: boolean,
): boolean {
  let cursor = 0
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!
    if (segment === '') continue
    const found =
      index === 0
        ? rawReason.startsWith(segment)
          ? 0
          : -1
        : rawReason.indexOf(segment, cursor)
    if (found < 0) return false
    cursor = found + segment.length
  }
  const trailing = segments.at(-1)!
  return truncated || trailing === '' || rawReason.endsWith(trailing)
}

/** Says whether `priorReason` is a mask-and-truncation projection of `rawReason` (even when an earlier secret overlapped a later secret). */
function isMaskProjectionOfRaw(
  priorReason: string,
  rawReason: string,
): boolean {
  const { body, truncated } = stripTruncationSuffix(priorReason)
  const segments = body.split(REDACTION_MASK)
  if (segments.every((segment) => segment === '')) return false
  if (segments.length === 1)
    return truncated ? rawReason.startsWith(body) : rawReason === body
  return literalSegmentsMatchInOrder(segments, rawReason, truncated)
}

/** Says whether a non-terminal archive's `reason` differs from `priorArchive.reason` solely because a later secret re-masked the same `rawReason` (including when overlapping secrets or truncation boundaries shifted). */
function isRemaskedNonTerminalReason(
  archive: RetainedStudy,
  priorArchive: RetainedStudy,
  rawReason: string | undefined,
  secrets: ReadonlySet<string>,
): boolean {
  if (
    priorArchive.terminal ||
    priorArchive.reason === undefined ||
    archive.reason === undefined ||
    archive.reason === priorArchive.reason
  )
    return false
  if (
    formatMaskedBoundedText(priorArchive.reason, secrets, MAX_UI_TEXT_CHARS) ===
    archive.reason
  )
    return true
  return (
    rawReason !== undefined &&
    isMaskProjectionOfRaw(priorArchive.reason, rawReason) &&
    formatMaskedBoundedText(rawReason, secrets, MAX_UI_TEXT_CHARS) ===
      archive.reason
  )
}

/** Says whether a retry's projected archive and `checkpointRevision` match an already-committed `(priorArchive, previousContext)` pair on disk, including when a later secret re-masked an already-committed non-terminal reason. */
function isAlreadyCommittedRevision(
  archive: RetainedStudy,
  priorArchive: RetainedStudy | undefined,
  previousContext: { hash: string; context: RecordingContext } | undefined,
  hasMatchedPriorContext: boolean,
  checkpointRevision: number,
  rawReason: string | undefined,
  secrets: ReadonlySet<string>,
): boolean {
  if (
    priorArchive === undefined ||
    previousContext === undefined ||
    !hasMatchedPriorContext ||
    previousContext.context.historyRevision !== checkpointRevision
  )
    return false
  const reasonMatchesRemaskedPrior = isRemaskedNonTerminalReason(
    archive,
    priorArchive,
    rawReason,
    secrets,
  )
  // Normalize via JSON round-trip (matching `prepareStudyUnderLock`'s disk serialization) so explicit `undefined` optional properties do not defeat equality.
  const normalizedArchive: unknown = JSON.parse(
    JSON.stringify({
      ...archive,
      savedAt: priorArchive.savedAt,
      ...(reasonMatchesRemaskedPrior ? { reason: priorArchive.reason } : {}),
    }),
  )
  return isDeepStrictEqual(normalizedArchive, priorArchive)
}

/** Runs the lock-held retry loop for {@link commitStudyCheckpoint} inside real `LearningLibrary.prototype.saveStudy`. */
async function executeAtomicCheckpointCommit(options: {
  library: LearningLibrary
  recordings: RecordingStore | undefined
  service: StudyService
  record: StudyRecord
  raw: CapturedStudyRaw
  checkpointRevision: number
  isTakenAfterSealedStop: boolean
}): Promise<CommittedStudyCheckpoint> {
  const { library, recordings, service, record, raw, checkpointRevision } =
    options
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await withStorageLock(library.directory, async () => {
        await recoverCommittedPointersUnderLock(
          library.directory,
          library.workspaceKey,
          { targetStudyId: raw.id },
        )
        const secretSnapshot = service.snapshotLearnerSecrets()
        const priorArchive = await library.readPriorArchiveUnderLock(
          raw.id,
          record.recording?.directory,
        )
        const previousContext =
          recordings && record.recording
            ? await recordings.readContextFileUnderLock(raw.id)
            : undefined
        const hasMatchedPriorContext =
          previousContext !== undefined &&
          priorArchive !== undefined &&
          previousContext.context.studyHash ===
            sha256(JSON.stringify(priorArchive))
        const archive = projectCapturedStudy(raw, library.workspaceKey, {
          priorArchive,
          priorContextPhases: previousContext?.context.phases,
          secrets: secretSnapshot.secrets,
        })
        // If a previous attempt already published this exact `(checkpointRevision, archive)` pair (e.g., Barrier 3/4 failed after pointer write and recovery finished it), complete Barrier 4 durability + sealed writer cleanup and treat the retry as idempotent.
        if (
          isAlreadyCommittedRevision(
            archive,
            priorArchive,
            previousContext,
            hasMatchedPriorContext,
            checkpointRevision,
            raw.rawReason,
            secretSnapshot.secrets,
          )
        ) {
          await syncDirectory(library.directory)
          await removeWriterRecordsOfSealedRecordings(
            library.directory,
            priorArchive!,
            options.isTakenAfterSealedStop,
          ).catch(() => undefined)
          return { archive: priorArchive!, savedContext: previousContext }
        }
        assertFirstWriteArchivePrivacy(
          archive,
          priorArchive,
          previousContext?.context.phases,
          secretSnapshot.secrets,
        )
        return service.withSecretWritePermit(secretSnapshot, async () => {
          const stagedStudy = await library.prepareStudyUnderLock(archive, {
            revision: checkpointRevision,
            recordingDirectory: record.recording?.directory,
          })
          const committedArchive = stagedStudy.study
          const contextOutcome = await stageOptionalContext({
            library,
            recordings,
            record,
            archive: committedArchive,
            priorArchive,
            previousContext,
            hasMatchedPriorContext,
            stagedStudy,
            eventsSnapshot: raw.eventsSnapshot,
            checkpointRevision,
            secrets: secretSnapshot.secrets,
          })
          const recordingDir = record.recording?.directory
          // Barrier 1: flush staged files in learningDirectory (and real recording directory when touched).
          await syncDirectory(library.directory)
          if (
            recordingDir &&
            (contextOutcome.savedContext || contextOutcome.verifiedArchiveHash)
          ) {
            const realRecordingDir = await assertRealRecordingDirectory(
              library.directory,
              relativeRecordingSubdir(library.directory, recordingDir),
            )
            await syncDirectory(realRecordingDir)
          }
          const pointer = buildCommitPointer({
            learningDirectory: library.directory,
            workspaceKey: library.workspaceKey,
            archive,
            checkpointRevision,
            stagedStudy,
            recordingDir,
            contextOutcome,
          })
          // Barrier 2: atomically publish `<studyId>.commit.json` and sync learningDirectory.
          await writeCommitPointer(library.directory, pointer)
          // Barriers 3 & 4: materialize canonical renames, sync, unlink pointer, sync.
          await materializeCommitPointerUnderLock(library.directory, pointer)
          await removeWriterRecordsOfSealedRecordings(
            library.directory,
            committedArchive,
            options.isTakenAfterSealedStop,
          ).catch(() => undefined)
          return {
            archive: committedArchive,
            savedContext: contextOutcome.savedContext,
            contextFailure: contextOutcome.contextFailure,
          }
        })
      })
    } catch (error) {
      if (
        error instanceof StaleSecretSnapshotError &&
        attempt + 1 < MAX_SECRET_EPOCH_RETRIES
      )
        continue
      throw error
    }
  }
}
