import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  opendir,
  readdir,
  rm,
  unlink,
} from 'node:fs/promises'
import { hostname } from 'node:os'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import type { CROSS_RUNTIME_RECORDING_VERSION } from './constants'
import {
  CAPACITY_REACHED_TEXT,
  CONFIGURED_RECORDING_VERSION,
  IMAGE_LIMIT_BYTES,
  MAX_SAVED_STUDIES,
  DEFAULT_SAVED_STUDY_LIMIT,
  MAX_RECORDING_CONTEXT_BYTES,
  MAX_RECORDING_FRAMES,
  MAX_RECORDING_HEADER_BYTES,
  MAX_RECORDING_INVENTORY_RESCANS,
  MAX_RECORDING_JOURNAL_BYTES,
  MAX_RECORDING_METADATA_FILES,
  MAX_RECORDING_PENDING_BYTES,
  MAX_RECORDING_PNG_BYTES,
  MAX_RECORDING_TOTAL_BYTES,
  MAX_STUDY_ARCHIVE_BYTES,
  MAX_UI_TEXT_CHARS,
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  RECORDING_CONTEXT_FILE,
  CONFIGURED_RECORDING_DIRECTORY,
  RECORDING_HEADER_FILE,
  RECORDING_JOURNAL_FILE,
  RECORDING_OWNERS_DIRECTORY,
  RECORDING_REASON_LIMIT_CHARS,
  RECORDING_SAMPLE_INTERVAL_MS,
  RECORDING_SEAL_FILE,
  RECORDING_STORAGE_FORMATS,
  RECORDING_TERMINAL_RESERVE_BYTES,
  PLAYBACK_PLACE_SUFFIX,
  PLAYBACK_PREFERENCE_FILE,
  PLAYBACK_PREFERENCE_LIMIT_BYTES,
  READABLE_STUDY_VERSION,
  STUDY_STORAGE_FORMATS,
} from './constants'
import type { StudyId, WorkspaceKey } from './domainTypes'
import {
  CorruptRecordingContextError,
  EvidenceIntegrityError,
  NewerStudyFormatError,
  RecordingContextWithheldBySecretError,
} from './errors'
import { LearningLibrary } from './learningLibrary'
import { studyIdSchema } from './legacyStudySchemas'
import {
  playbackPreferenceSchema,
  type PlaybackPreference,
} from './playbackSchemas'
import {
  retainedRecordingBindingSchema,
  recordingEntrySchema,
  recordingFrameSchema,
  recordingHashSchema,
  retainedRecordingHeaderSchema,
  retainedRecordingSealSchema,
  type RecordingBinding,
  type RecordingCatalogEntry,
  type RecordingContext,
  type RecordingEntry,
  type RecordingFrame,
  type RecordingHeader,
  type RecordingIndex,
  type RecordingSeal,
} from './recordingSchemas'
import type { RetainedStudy } from './retainedStudySchemas'
import { sha256 } from './runtimeSupport/utils/sha256'
import {
  assertContextAdvancesPrior,
  assertPairedFormat28Captures,
  findMatchingPriorPhase,
} from './utils/assertContextAdvancesPrior'
import { assertPointerContextAdvancesCanonical } from './utils/assertMonotonicPointerCommit'
import { assertStudyCheckpoint } from './utils/assertStudyCheckpoint'
import { atomicPrivateWrite } from './utils/atomicPrivateWrite'
import { currentStorageOwner } from './utils/currentStorageOwner'
import { decodeRetainedStudy } from './utils/decodeRetainedStudy'
import { describeNoStorageFolder } from './utils/describeNoStorageFolder'
import { ensureDurableStorageFolder } from './utils/ensureDurableDirectory'
import {
  fullLibraryMessage,
  type StudyRemovalAvailability,
} from './utils/fullLibraryMessage'
import {
  findFirstWriteStudySecretLeak,
  hasNewlyKnownSecretInFreeTextReason,
  hasNewlyKnownSecretInStudyReason,
  hasUnmaskedLearnerSecret,
} from './utils/hasNewlyKnownSecretInObservation'
import { hasOwnWriterRecordFolder } from './utils/hasOwnWriterRecordFolder'
import {
  isRecordingWriterLive,
  type ProcessStartsOfList,
} from './utils/isRecordingWriterLive'
import { maskSavedContext } from './utils/maskSavedContext'
import { rememberOwnRecordingSession } from './utils/ownRecordingSessions'
import { readBoundedFile } from './utils/readBoundedFile'
import { readPngDimensions } from './utils/readPngDimensions'
import { recordingOfDirectory } from './utils/readRecordingWriterRecord'
import { recordingOwnerRecordPath } from './utils/recordingOwnerRecordPath'
import { recordingPhases } from './utils/recordingPhases'
import { savedStudyLimit } from './utils/savedStudyLimit'
import {
  assertRealRecordingDirectory,
  drainSerializedAndLockHeldWrites,
  readWithCommitConsistency,
  RECORDING_VERIFIED_ARCHIVE_FILE,
  recoverCommittedPointersUnderLock,
  resolveCommitMember,
  STAGED_CONTEXT_FILE_PATTERN,
  sweepAbandonedStagedContextsUnderLock,
  trackLockHeldPromise,
  type StudyCommitPointer,
} from './utils/studyCommitPointer'
import { syncDirectory } from './utils/syncDirectory'
import { systemErrorCode } from './utils/systemErrorCode'
import { validateRecordingContext } from './utils/validateRecordingContext'
import { withSavedImageReasons } from './utils/withSavedImageReasons'
import { withStorageLock } from './utils/withStorageLock'

/** The name of a temporary file an atomic write of a recording's header, context, staged context, verified archive, or seal makes beside its file before it renames it into place ({@link atomicPrivateWrite}): the file's name, a lowercase `randomUUID()` (version 4 with the RFC variant: its third group starts with `4`, its fourth with `8`, `9`, `a` or `b`), and `.tmp`. */
const ATOMIC_TEMPORARY_NAME_PATTERN =
  /^(?:header|context|sealed|verified-archive|context\.staged\.(?:0|[1-9]\d*))\.json\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/

const defaultLimits = {
  slots: MAX_SAVED_STUDIES,
  frames: MAX_RECORDING_FRAMES,
  pngBytes: MAX_RECORDING_PNG_BYTES,
  pendingBytes: MAX_RECORDING_PENDING_BYTES,
  journalBytes: MAX_RECORDING_JOURNAL_BYTES,
}
export type RecordingLimits = typeof defaultLimits
export interface RecordingIo {
  json: typeof atomicPrivateWrite
  binary(path: string, bytes: Buffer): Promise<void>
  append(path: string, line: string): Promise<void>
}
export const recordingDiskIo: RecordingIo = {
  json: atomicPrivateWrite,
  async binary(path, bytes) {
    const handle = await open(path, 'wx', PRIVATE_FILE_MODE)
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
  },
  async append(path, line) {
    const handle = await open(path, 'a', PRIVATE_FILE_MODE)
    try {
      await handle.writeFile(line)
      await handle.sync()
    } finally {
      await handle.close()
    }
  },
}
export type RecordingInput = Pick<
  RecordingFrame,
  'elapsedMs' | 'kind' | 'phase' | 'browserTimestamp'
> & { bytes: Buffer }

/** What a recording's journal states about one frame image and {@link RecordingStore.read} compares with its bytes. */
interface RecordedFrameFacts {
  byteLength: number
  width: number
  height: number
}

/**
 * What {@link RecordingStore.read} knows of a recording's frame files while it checks one journal: each frame is measured once, also when the journal names it again.
 * Why: the writer of this session already hashed and measured every frame it put on disk; reading those files again made a reload of a long in-progress recording grow by about 0.6 ms a frame.
 * @example new FrameMeasurements(disk.frameBytes, undefined, readFrame).known(hash) // => undefined until measure(hash) read it
 */
class FrameMeasurements {
  private readonly measured = new Map<string, RecordedFrameFacts>()

  constructor(
    private readonly bytesOnDisk: ReadonlyMap<string, number>,
    private readonly writer: Pick<RecordingWriter, 'writtenFrame'> | undefined,
    private readonly readFrame: (hash: string) => Promise<Buffer>,
  ) {}

  /**
   * Gives what is known of a frame without reading its file.
   * @param hash - The frame's content hash.
   * @returns What an earlier line measured, else what this session's writer measured while the folder still holds the file at that size: a frame deleted or cut short since is read, and so ends the verified prefix.
   * @example frames.known(entry.hash) ?? (await frames.measure(entry.hash))
   */
  known(hash: string): RecordedFrameFacts | undefined {
    const written = this.writer?.writtenFrame(hash)
    return (
      this.measured.get(hash) ??
      (written && this.bytesOnDisk.get(hash) === written.byteLength
        ? written
        : undefined)
    )
  }

  /** Reads a frame's file and keeps its measures for the next line that names it. @example await frames.measure(entry.hash) // => { byteLength: 35812, width: 1280, height: 800 } */
  async measure(hash: string): Promise<RecordedFrameFacts> {
    const png = await this.readFrame(hash)
    const facts = { byteLength: png.byteLength, ...readPngDimensions(png) }
    this.measured.set(hash, facts)
    return facts
  }
}

/** Refuses a journal whose bytes are not the ones its seal names; called by {@link RecordingStore.read} and {@link RecordingStore.readResourceIndex}. @example assertSealedJournal(seal, Buffer.alloc(0)) // throws 'Sealed recording journal is corrupt.' */
function assertSealedJournal(seal: RecordingSeal, journal: Buffer): void {
  if (
    seal.journalHash !== sha256(journal) ||
    seal.journalBytes !== journal.byteLength
  )
    throw new Error('Sealed recording journal is corrupt.')
}

/**
 * Refuses a journal entry that cannot follow the ones before it; called by {@link RecordingStore.read} for each line.
 * @param entries - The entries verified so far.
 * @param entry - The next entry.
 * @param header - The recording's header, whose profile decides the image phases.
 * @throws When its number or time is out of order, it stands after the end, or its image phase is none of the profile's.
 * @example assertNextEntry([], { ...entry, sequence: 2 }, header) // throws 'Recording order or receipt time changed.'
 */
function assertNextEntry(
  entries: readonly RecordingEntry[],
  entry: RecordingEntry,
  header: RecordingHeader,
): void {
  const previous = entries.at(-1)
  if (
    entry.sequence !== entries.length + 1 ||
    entry.elapsedMs < (previous?.elapsedMs ?? header.startedMs) ||
    previous?.type === 'end'
  )
    throw new Error('Recording order or receipt time changed.')
  if (
    entry.type === 'frame' &&
    entry.phase &&
    !recordingPhases(header.profile, header.version).some(
      (phase) => phase === entry.phase,
    )
  )
    throw new Error('Recording contains a foreign image phase.')
}

/** Refuses a frame entry whose size is not that of its file; called by {@link RecordingStore.read}. @example assertFrameOfEntry(entry, { ...facts, width: 1 }) // throws 'Recording frame metadata differs from its bytes.' */
function assertFrameOfEntry(
  entry: RecordingFrame,
  facts: RecordedFrameFacts,
): void {
  if (
    facts.byteLength !== entry.byteLength ||
    facts.width !== entry.width ||
    facts.height !== entry.height
  )
    throw new Error('Recording frame metadata differs from its bytes.')
}

/**
 * Refuses a sealed recording whose verified entries or frame files are not the ones its seal counted; called by {@link RecordingStore.read} once every line was verified.
 * @param seal - The recording's seal.
 * @param entries - Every verified entry.
 * @param pngBytes - The bytes of all frame files in the folder.
 * @param incomplete - What follows the journal's last line break.
 * @throws When a line is unfinished, the end differs from the seal, or a count does, or a recording sealed as complete holds a gap.
 * @example assertSealedEntries(seal, [], 0, '') // throws 'Recording final checkpoint differs from its journal or stored blobs.'
 */
function assertSealedEntries(
  seal: RecordingSeal,
  entries: readonly RecordingEntry[],
  pngBytes: number,
  incomplete: string | undefined,
): void {
  const end = entries.at(-1)
  const frameCount = entries.filter(({ type }) => type === 'frame').length
  const hasGap = entries.some(({ type }) => type === 'gap')
  if (
    incomplete ||
    end?.type !== 'end' ||
    end.elapsedMs !== seal.endMs ||
    end.status !== seal.status ||
    end.reason !== seal.reason ||
    frameCount !== seal.frameCount ||
    pngBytes !== seal.pngBytes ||
    (hasGap && seal.status === 'complete')
  )
    throw new Error(
      'Recording final checkpoint differs from its journal or stored blobs.',
    )
}

/** Words the state of a sealed recording for a list and a reader: `finalized` for a complete one, else `partial`. @example sealedStatusOf({ ...seal, status: 'partial' }) // => 'partial' */
function sealedStatusOf(seal: RecordingSeal): 'finalized' | 'partial' {
  return seal.status === 'complete' ? 'finalized' : 'partial'
}

/** Says that nothing vouches for the end of a recording without a seal. */
const NO_FINAL_CHECKPOINT_REASON =
  'Capture has no verified final checkpoint; end time is unknown.'

/**
 * Says what a recording whose every whole line was verified tells about its end; called by {@link RecordingStore.read}.
 * @param seal - The recording's seal, if any.
 * @param incomplete - What follows the journal's last line break.
 * @returns The seal's own reason; without a seal, why the end is unknown.
 * @example endReasonOf(undefined, '{"type":"fr') // => 'Interrupted journal tail; end time unknown.'
 */
function endReasonOf(
  seal: RecordingSeal | undefined,
  incomplete: string | undefined,
): string | undefined {
  if (seal) return seal.reason
  return incomplete
    ? 'Interrupted journal tail; end time unknown.'
    : NO_FINAL_CHECKPOINT_REASON
}

/** Internal options for lock-held staged context writes routed through {@link RecordingStore.saveContext} so existing test mocks intercept them without deadlocking. */
export interface SaveContextOptions {
  /** Caller already holds `withStorageLock(this.learningDirectory)`; bypass `this.writes` and nested lock acquisition. */
  underLock?: true
  /** Staged filename inside the recording folder (e.g. `context.staged.3.json`) written before `<studyId>.commit.json`. */
  stageFile?: string
  /** In-memory archive being committed atomically alongside this context. */
  expectedArchive?: RetainedStudy
  /** Authoritative prior context already loaded from disk under the lock. */
  priorContext?: RecordingContext
  /** Active learner secrets snapshot checked by first-write privacy guards. */
  secrets?: ReadonlySet<string>
}

/** Verifies that one newly entering recording phase hash or free-text reason does not collide with `secrets`. */
function assertOneFirstWritePhasePrivacy(
  phase: RecordingContext['phases'][number],
  priorPhase: RecordingContext['phases'][number] | undefined,
  secrets: ReadonlySet<string>,
): void {
  if (
    phase.hash !== undefined &&
    phase.hash !== priorPhase?.hash &&
    hasUnmaskedLearnerSecret(phase.hash, secrets)
  )
    throw new RecordingContextWithheldBySecretError(
      'Newly entering recording phase hash holds an active learner secret.',
    )
  if (
    phase.reason !== undefined &&
    phase.reason !== priorPhase?.reason &&
    hasNewlyKnownSecretInFreeTextReason(phase.reason, secrets)
  )
    throw new RecordingContextWithheldBySecretError(
      'Newly entering recording phase reason holds an active learner secret.',
    )
}

/** Verifies that no newly entering recording phase hash or free-text phase reason collides with an active learner secret. */
function assertFirstWritePhasePrivacy(
  phases: RecordingContext['phases'],
  previousPhases: RecordingContext['phases'] | undefined,
  secrets: ReadonlySet<string>,
): void {
  const seenPhases = new Set<RecordingContext['phases'][number]['phase']>()
  for (const phase of phases) {
    const allowUndefinedFallback = !seenPhases.has(phase.phase)
    seenPhases.add(phase.phase)
    assertOneFirstWritePhasePrivacy(
      phase,
      findMatchingPriorPhase(
        previousPhases,
        phase.phase,
        phase.snapshotId,
        allowUndefinedFallback,
      ),
      secrets,
    )
  }
}

/** Checks that newly entering observations, explanations, learning summary, study reason, phase hashes, and phase reasons carry no unmasked active learner secret on first write. */
function assertFirstWriteContextPrivacy(
  context: RecordingContext,
  previous: RecordingContext | undefined,
  secrets: ReadonlySet<string> | undefined,
): void {
  if (!secrets || secrets.size === 0) return
  const studyLeak = findFirstWriteStudySecretLeak(
    context.study.observations,
    previous?.study.observations ?? [],
    context.study.learningSummary,
    previous?.study.learningSummary,
    secrets,
  )
  if (studyLeak) throw new RecordingContextWithheldBySecretError(studyLeak)
  if (
    hasNewlyKnownSecretInStudyReason(
      context.study.reason,
      previous?.study.reason,
      secrets,
    )
  )
    throw new RecordingContextWithheldBySecretError(
      'Newly entering study reason holds an active learner secret.',
    )
  assertFirstWritePhasePrivacy(context.phases, previous?.phases, secrets)
}

/** Owns bounded local filmstrips for {@link StudyWorkspace}; reads never restore runtime authority. @example const store = new RecordingStore(learningDirectory, workspaceKey) */
export class RecordingStore {
  readonly directory: string
  readonly limits: RecordingLimits
  private readonly active = new Map<StudyId, RecordingWriter>()
  private readonly sessionId = randomUUID()
  private writes: Promise<unknown> = Promise.resolve()
  /** Active lock-held context writes that bypass `this.writes` to prevent deadlock with concurrent `start()`; awaited only by {@link flush}. */
  private readonly lockHeldWrites = new Set<Promise<unknown>>()
  private resourceVerification?: {
    key: string
    pending: Promise<RecordingIndex>
  }

  /**
   * @param learningDirectory - The learning directory this store shares with the study library.
   * @param workspaceKey - The hash of the workspace the recordings belong to.
   * @param limits - Bounds a test lowers; the slot count is the default of `capacity`.
   * @param io - The disk operations, replaced by a test that injects a fault.
   * @param capacity - Reads the Saved Study Limit setting at each admission.
   * @param removalAvailability - Reads at each refused reservation whether this window can remove a saved study, so the refusal names a removal only while one can work here.
   * @param savedHistoryCount - Counts the node histories that take places of the same limit, up to the given number; the default counts none.
   * @example new RecordingStore(learningDirectory, workspaceKey, {}, undefined, () => 64, () => service.studyRemovalAvailability)
   */
  constructor(
    readonly learningDirectory: string,
    readonly workspaceKey: WorkspaceKey,
    limits: Partial<RecordingLimits> = {},
    private readonly io: RecordingIo = recordingDiskIo,
    private readonly capacity: () => unknown = () =>
      limits.slots ?? DEFAULT_SAVED_STUDY_LIMIT,
    private readonly removalAvailability: () => StudyRemovalAvailability = () =>
      'available',
    /** Counts the histories (test and server) that share the saved-study limit, up to the given number; the default counts none. */
    private readonly savedHistoryCount: (
      places: number,
    ) => Promise<number> = async () => 0,
  ) {
    recordingHashSchema.parse(workspaceKey)
    this.directory = join(learningDirectory, CONFIGURED_RECORDING_DIRECTORY)
    this.limits = { ...defaultLimits, ...limits }
    // Slot admission is configurable; frame/byte budgets and the catalog ceiling remain fixed.
    for (const key of Object.keys(defaultLimits)) {
      const limit = Reflect.get(this.limits, key),
        maximum = Reflect.get(defaultLimits, key)
      if (!Number.isInteger(limit) || limit < 1 || limit > maximum)
        throw new Error(`Invalid recording limit: ${key}`)
    }
    if (this.limits.journalBytes <= RECORDING_TERMINAL_RESERVE_BYTES)
      throw new Error('Recording journal must reserve terminal metadata.')
    // Every header this store writes names its session: this process tells its own recordings by it.
    rememberOwnRecordingSession(this.sessionId)
  }

  /** Reports the current admission setting without blocking history discovery on bad configuration; called by {@link StudyService.status} and by the service's admission of a run, which refuses an invalid setting before it asks the library. @example store.capacityStatus().limit // 64 */
  capacityStatus(): {
    setting: string
    maximum: number
    limit?: number
    error?: string
  } {
    const setting = 'codebook.savedStudyLimit',
      maximum = MAX_SAVED_STUDIES
    try {
      return { setting, maximum, limit: savedStudyLimit(this.capacity()) }
    } catch (error) {
      return { setting, maximum, error: String(error) }
    }
  }

  /**
   * Tells whether the study library that shares this store's directory can keep a study with this id; called by {@link StudyService} before a run acquires its runtime, so a run whose explanation could not be saved sends no input.
   * It takes no storage lock: the library applies the same rule again under the lock when the study is saved.
   * @param studyId - The id the run's study will be saved under.
   * @returns `true` when the library already holds that study or has room for one more.
   * @throws When the limit setting is invalid or the library directory cannot be read.
   * @example
   * await store.admitsStudy(`${instanceId}_${runId}`) // => false on a full study library
   */
  admitsStudy(studyId: StudyId): Promise<boolean> {
    return new LearningLibrary(
      this.learningDirectory,
      this.workspaceKey,
      this.capacity,
      this.removalAvailability,
      this.savedHistoryCount,
    ).admitsStudy(studyId)
  }

  /**
   * Counts the studies saved in the library that shares this store's directory, for {@link StudyService.status}.
   * @returns The number of saved studies the Saved Study Limit is compared with.
   * @throws When the library directory cannot be read.
   * @example
   * await store.savedStudyCount() // => 1
   */
  savedStudyCount(): Promise<number> {
    return new LearningLibrary(
      this.learningDirectory,
      this.workspaceKey,
      this.capacity,
    ).savedStudyCount()
  }

  /**
   * Reserves a private discoverable slot before input; an interrupted reservation is retained, never evicted, and a start that fails after making its folder removes it again ({@link createRecordingFolder}).
   * A start whose write under the storage lock succeeded stands also when the release of the lock fails at each of its attempts: {@link withStorageLock} never throws a failed release, it returns the write's result, so the recording, its writer record and this store's writer, made under the lock, are the start's answer (Cycle 0047 row 240, Cycle 0048 tasks 21 and 97). The lock left is this process's: its timer takes it back some seconds later (Cycle 0048 task 22) and so does its next hold of the storage (Cycle 0047 row 199); until then other windows are refused by it.
   * @example await store.start(binding, runtime.evidence.elapsedMs())
   */
  start(
    input: RecordingBinding,
    startedMs: number,
    version:
      | typeof CONFIGURED_RECORDING_VERSION
      | typeof CROSS_RUNTIME_RECORDING_VERSION = CONFIGURED_RECORDING_VERSION,
  ): Promise<RecordingWriter> {
    const binding = retainedRecordingBindingSchema.parse(input)
    if (binding.workspaceKey !== this.workspaceKey)
      return Promise.reject(
        new Error('Recording belongs to another workspace.'),
      )
    const pending = this.writes.then(() =>
      withStorageLock(this.learningDirectory, async () => {
        await this.initialize(version)
        const identities = await this.identities()
        await this.dropOwnerRecordsWithoutRecording(identities)
        const limit = savedStudyLimit(this.capacity())
        const freePlaces = limit - identities.length
        // The histories of every kind share the limit: a place is free only while saved studies and histories leave one.
        if (
          freePlaces <= 0 ||
          (await this.savedHistoryCount(freePlaces)) >= freePlaces
        )
          throw new Error(
            fullLibraryMessage('recording', limit, this.removalAvailability()),
          )
        if (identities.includes(binding.studyId))
          throw new Error('Recording already exists for this study.')
        const directory = this.path(binding.studyId, version)
        // The header is made before the folder, so a header the schema refuses leaves nothing behind.
        const header = retainedRecordingHeaderSchema.parse({
          ...binding,
          version,
          createdAt: new Date().toISOString(),
          startedMs,
          clock: 'runtime-receipt-ms',
          owner: {
            pid: process.pid,
            hostname: hostname(),
            sessionId: this.sessionId,
          },
          sampleIntervalMs: RECORDING_SAMPLE_INTERVAL_MS,
        })
        await this.createRecordingFolder(directory, header)
        await this.recordWriterIdentity(directory, header)
        const writer: RecordingWriter = new RecordingWriter(
          directory,
          header,
          this.limits,
          this.io,
          // A sealed recording is read from its final checkpoint; its writer, journal and frame hashes are not kept for the rest of the session.
          () => this.release(header.studyId, writer),
        )
        this.active.set(header.studyId, writer)
        return writer
      }),
    )
    this.writes = pending.catch(() => undefined)
    return pending
  }

  /**
   * Makes the folder of a new recording with its first two files, the header and the empty journal, or leaves no folder: one whose files could not be written is removed again; called by {@link start} under the storage lock, once the recording is admitted.
   * Why: a folder left by a failed start would take a place of the saved study limit until the editor ends, and no list would show it, nor any removal delete it: with this window's header it is the reservation of a live run of this machine ({@link recordingWriterOf}). A folder that an editor's crash leaves between these steps is an interrupted reservation: it is listed and counts, as before.
   * @param directory - The recording's folder; it must not exist yet.
   * @param header - The recording's validated header.
   * @throws What making the folder throws, which leaves a folder that exists as it is; and what writing its files throws (a full disk, a header above its limit), after the folder was removed again.
   * @example
   * await this.createRecordingFolder('/…/recordings.v2/<study id>', header)
   */
  private async createRecordingFolder(
    directory: string,
    header: RecordingHeader,
  ): Promise<void> {
    await mkdir(directory, { mode: PRIVATE_DIRECTORY_MODE })
    try {
      await this.io.json(
        join(directory, RECORDING_HEADER_FILE),
        header,
        MAX_RECORDING_HEADER_BYTES,
      )
      await this.io.binary(
        join(directory, RECORDING_JOURNAL_FILE),
        Buffer.alloc(0),
      )
      await syncDirectory(directory)
      await syncDirectory(join(directory, '..'))
    } catch (error) {
      // The removal is tried once; its own failure does not replace the error of the start.
      await rm(directory, { recursive: true, force: true }).catch(
        () => undefined,
      )
      throw error
    }
  }

  /**
   * Keeps the full identity of this editor process (the storage lock's record: machine, boot and process start) for a recording it starts, outside the recording ({@link recordingOwnerRecordPath}), so that the judgement of a recording's writer ({@link isRecordingWriterLive} and {@link recordingWriterState}, and through them the library's list and removal ({@link recordingWriterOf}) and this store's {@link ownerState}) tells this machine after its host name changed, another machine, and a process id that went to another process; called by {@link start} under the storage lock, after the header.
   * The record lies where 0.2.29.0 never looks: that version refuses a header or a recording folder that holds anything it does not know. It is a help, not a part of the recording: a record that cannot be written (a link or a file at the folder's path, a full disk) leaves the recording to be judged by its header, as one of 0.2.29.0 is.
   * The record names the recording it is written for, its format's folder and its creation time ({@link recordingOfDirectory}): it is kept by the study id, and is used only for that recording ({@link readRecordingWriterRecord}).
   * @param directory - The recording's directory.
   * @param header - The recording's header, which gives its study id and its creation time.
   * @example await this.recordWriterIdentity(directory, header)
   */
  private async recordWriterIdentity(
    directory: string,
    header: RecordingHeader,
  ): Promise<void> {
    const folder = join(this.learningDirectory, RECORDING_OWNERS_DIRECTORY)
    try {
      await mkdir(folder, { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
      // Only a real folder of the storage takes the record; nothing is written through a link or a junction that stands there at this look (one put there after it can only be this user's own: hasOwnWriterRecordFolder).
      if (!(await hasOwnWriterRecordFolder(this.learningDirectory))) return
      await atomicPrivateWrite(
        recordingOwnerRecordPath(this.learningDirectory, header.studyId),
        {
          pid: process.pid,
          ...(await currentStorageOwner()),
          recording: recordingOfDirectory(directory, header.createdAt),
        },
        MAX_RECORDING_HEADER_BYTES,
      )
    } catch {
      // Without the record the recording is judged by its header alone.
    }
  }

  /**
   * Removes the records of writers ({@link recordWriterIdentity}) whose recording is gone: one a removal by hand, a crash between a recording's removal and its record's, or a removal by 0.2.29.0 left behind; called by {@link start} under the storage lock, with the recordings it just listed.
   * @param identities - The study ids of every recording of every format.
   * @example await this.dropOwnerRecordsWithoutRecording(['<study id>'])
   */
  private async dropOwnerRecordsWithoutRecording(
    identities: string[],
  ): Promise<void> {
    const folder = join(this.learningDirectory, RECORDING_OWNERS_DIRECTORY)
    // A link, a junction or a file at the folder's path is no folder of records and is not listed.
    if (!(await hasOwnWriterRecordFolder(this.learningDirectory))) return
    for (const name of await readdir(folder).catch(() => [])) {
      // A record is `<study id>.json`; its temporary file adds `.<uuid>.tmp`.
      const studyId = name.slice(0, name.indexOf('.json'))
      if (name.includes('.json') && identities.includes(studyId)) continue
      await unlink(join(folder, name)).catch(() => undefined)
    }
  }

  /**
   * Drops the writer this window keeps for a study's recording, so record-and-delete cycles do not accumulate journals and frame hashes; called when the writer has sealed its recording and by {@link StudyWorkspace} once the study was moved to the Trash.
   * @param studyId - The study whose recording is no longer written.
   * @param writer - When given, only this writer is dropped, so a newer recording under the same id keeps its own.
   * @example store.release(studyId)
   */
  release(studyId: StudyId, writer?: RecordingWriter): void {
    if (writer && this.active.get(studyId) !== writer) return
    this.active.delete(studyId)
  }

  /** Discovers incomplete headers independently of study archives, with per-entry failure instead of unrelated data substitution. The recordings are looked at together, in the order of the listing, and their writers' process starts are read once for the whole list ({@link ProcessStartsOfList}). @example await store.list() */
  async list(): Promise<RecordingCatalogEntry[]> {
    await this.initialize()
    const starts: ProcessStartsOfList = new Map()
    return Promise.all(
      (await this.identities()).map((studyId) =>
        this.catalogEntryOf(studyId, starts),
      ),
    )
  }

  /**
   * Names the studies that have a recording, in any state, without reading one; the Learning Library asks it at every listing from disk ({@link SavedReplays}), so a study without one is not offered as a replay.
   * @returns Their ids.
   * @throws When a recording root cannot be read.
   * @example (await store.recordedStudyIds()).has(studyId) // => false for a run whose recording could not start
   */
  async recordedStudyIds(): Promise<ReadonlySet<string>> {
    await this.initialize()
    return new Set(await this.identities())
  }

  /**
   * Gives the catalog entry of one recording, or the entry of its failure; called by {@link list} for every recording, all of them at once.
   * @param studyId - The recording's study id.
   * @param starts - The process starts of the list, shared by the judgements of its writers ({@link ownerState}).
   * @returns The entry with the recording's status, its end and its reason; for a recording that cannot be read, a `partial` entry whose reason is the failure.
   * @example await this.catalogEntryOf(studyId, new Map()) // => { studyId, status: 'unfinalized', … }
   */
  private async catalogEntryOf(
    studyId: StudyId,
    starts: ProcessStartsOfList,
  ): Promise<RecordingCatalogEntry> {
    try {
      const header = await this.header(studyId),
        seal = await this.seal(studyId, header.version)
      const writer = this.active.get(studyId)
      return {
        studyId,
        profile: header.profile,
        createdAt: header.createdAt,
        status: seal
          ? sealedStatusOf(seal)
          : await this.ownerState(header, writer, starts),
        endMs: seal?.endMs,
        lastVerifiedMs: writer?.state().lastWrittenMs ?? header.startedMs,
        reason:
          writer?.state().reason ??
          seal?.reason ??
          (seal ? undefined : NO_FINAL_CHECKPOINT_REASON),
      }
    } catch (error) {
      return {
        studyId,
        status: 'partial',
        lastVerifiedMs: 0,
        reason: String(error).slice(0, MAX_UI_TEXT_CHARS),
      }
    }
  }

  /** Verifies journal order, sealed bytes and every referenced PNG once when opening playback. @example const index = await store.read(studyId) */
  async read(studyId: StudyId): Promise<RecordingIndex> {
    const header = await this.header(studyId),
      disk = await this.inventory(studyId, header.version),
      seal = await this.seal(studyId, header.version)
    const bytes = await this.file(
      studyId,
      RECORDING_JOURNAL_FILE,
      MAX_RECORDING_JOURNAL_BYTES,
      header.version,
    )
    if (seal) assertSealedJournal(seal, bytes)
    const lines = bytes.toString('utf8').split('\n'),
      incomplete = lines.pop()
    const entries: RecordingEntry[] = []
    const frames = new FrameMeasurements(
      disk.frameBytes,
      seal ? undefined : this.ownWriter(studyId, header),
      (hash) => this.readFrame(studyId, hash, header.version),
    )
    let interruption: string | undefined
    for (const line of lines) {
      try {
        const entry = recordingEntrySchema.parse(JSON.parse(line))
        assertNextEntry(entries, entry, header)
        if (entry.type === 'frame')
          assertFrameOfEntry(
            entry,
            frames.known(entry.hash) ?? (await frames.measure(entry.hash)),
          )
        entries.push(entry)
      } catch (error) {
        // Unsealed recovery exposes only its verified prefix; a sealed mismatch must never certify success.
        if (seal) throw error
        interruption = `Interrupted recording after verified prefix: ${String(error)}`
        break
      }
    }
    if (seal) assertSealedEntries(seal, entries, disk.pngBytes, incomplete)
    return {
      header,
      entries,
      seal,
      status: seal
        ? sealedStatusOf(seal)
        : await this.ownerState(header, this.active.get(studyId)),
      endMs: seal?.endMs,
      lastVerifiedMs: entries.at(-1)?.elapsedMs ?? header.startedMs,
      reason: interruption ?? endReasonOf(seal, incomplete),
    }
  }

  /** Pins one sealed index for resource paging after current header/seal/journal validation; returned PNGs still require {@link readFrame}, and playback uses fresh {@link read}. @example await store.readResourceIndex(studyId) */
  async readResourceIndex(studyId: StudyId): Promise<RecordingIndex> {
    const header = await this.header(studyId),
      seal = await this.seal(studyId, header.version)
    // Growing/interrupted prefixes cannot borrow a previously sealed verification.
    if (!seal) return this.read(studyId)
    const journal = await this.file(
      studyId,
      RECORDING_JOURNAL_FILE,
      MAX_RECORDING_JOURNAL_BYTES,
      header.version,
    )
    assertSealedJournal(seal, journal)
    const key = sha256(JSON.stringify([header, seal]))
    if (this.resourceVerification?.key === key)
      return this.resourceVerification.pending
    const pending = this.read(studyId).then((index) => {
      if (
        !isDeepStrictEqual(index.header, header) ||
        !isDeepStrictEqual(index.seal, seal)
      )
        throw new Error(
          'Recording changed during verification; rediscover its resources.',
        )
      return index
    })
    const reservation = { key, pending }
    this.resourceVerification = reservation
    try {
      return await pending
    } catch (error) {
      if (this.resourceVerification === reservation)
        this.resourceVerification = undefined
      throw error
    }
  }

  /** Reads one canonical hash-named PNG with independent content validation; no arbitrary path reaches disk. @example await store.readFrame(studyId, hash) */
  async readFrame(
    studyId: StudyId,
    hash: string,
    expectedVersion?: RecordingHeader['version'],
  ): Promise<Buffer> {
    recordingHashSchema.parse(hash)
    const bytes = await this.file(
      studyId,
      `${hash}.png`,
      IMAGE_LIMIT_BYTES,
      expectedVersion,
    )
    if (sha256(bytes) !== hash) throw new Error('Recorded frame hash mismatch.')
    readPngDimensions(bytes)
    return bytes
  }

  /**
   * Reads `context.json` directly under a caller-held storage lock without reading `LearningLibrary` or acquiring locks.
   * Returns `undefined` when no context file exists yet.
   * @param studyId - Validated study id.
   */
  async readContextFileUnderLock(
    studyId: StudyId,
  ): Promise<{ hash: string; context: RecordingContext } | undefined> {
    const header = await this.header(studyId).catch((error) => {
      if (
        systemErrorCode(error) === 'ENOENT' ||
        (error instanceof Error &&
          error.message.startsWith('No saved recording is available'))
      )
        return undefined
      throw error
    })
    if (!header) return undefined
    const contextPath = join(
      this.path(studyId, header.version),
      RECORDING_CONTEXT_FILE,
    )
    const exists = await lstat(contextPath).catch((error) => {
      if (systemErrorCode(error) === 'ENOENT') return undefined
      throw error
    })
    if (!exists) return undefined
    const bytes = await this.file(
      studyId,
      RECORDING_CONTEXT_FILE,
      MAX_RECORDING_CONTEXT_BYTES,
      header.version,
    )
    try {
      return this.parseContextBytesForHeader(bytes, studyId, header)
    } catch (error) {
      // Tag only context byte decode/validation corruption; header errors and file I/O errors above stay untagged and fatal.
      throw new CorruptRecordingContextError(error)
    }
  }

  /** Commits exact saved-study context after archive persistence (or stages under caller-held lock); append-only later annotations cannot alter the sealed film. @example await store.saveContext(context) */
  saveContext(
    input: RecordingContext,
    options?: SaveContextOptions,
  ): Promise<{ hash: string; context: RecordingContext }> {
    if (
      options?.stageFile !== undefined &&
      !STAGED_CONTEXT_FILE_PATTERN.test(options.stageFile)
    )
      return Promise.reject(
        new Error('Invalid staged recording context filename.'),
      )
    const serialized = JSON.stringify(input)
    if (Buffer.byteLength(serialized) > MAX_RECORDING_CONTEXT_BYTES)
      return Promise.reject(
        new Error(
          'Recording context exceeds its reserved replacement capacity.',
        ),
      )
    // Compare the persisted JSON shape: optional undefined fields do not survive an archive round trip.
    const context = validateRecordingContext(
      JSON.parse(serialized),
      this.workspaceKey,
    )
    if (options?.underLock)
      return trackLockHeldPromise(this.lockHeldWrites, () =>
        this.saveContextUnderLock(context, options),
      )
    const pending = this.writes.then(() =>
      withStorageLock(this.learningDirectory, async () => {
        await recoverCommittedPointersUnderLock(
          this.learningDirectory,
          this.workspaceKey,
          { targetStudyId: context.studyId },
        )
        return this.saveContextUnderLock(context, options)
      }),
    )
    this.writes = pending.catch(() => undefined)
    return pending
  }

  /** Verifies that `context` matches the archive on disk (or `options.expectedArchive`) and its paired Format 28 captures. */
  private async verifyContextArchiveMatch(
    context: RecordingContext,
    expectedArchive: RetainedStudy | undefined,
  ): Promise<void> {
    const archive = expectedArchive
      ? decodeRetainedStudy(
          JSON.parse(JSON.stringify(expectedArchive)),
          this.workspaceKey,
        )
      : await this.readSavedArchiveForContext(context.studyId)
    const { captures: _captures, ...compact } = archive
    if (
      context.studyHash !== sha256(JSON.stringify(archive)) ||
      !isDeepStrictEqual(context.study, compact)
    )
      throw new Error(
        'Recording context differs from the saved study checkpoint.',
      )
    assertPairedFormat28Captures(archive, context)
  }

  /** Resolves the prior persisted context when callers did not explicitly pass `options.priorContext`. */
  private async resolvePriorContextUnderLock(
    studyId: StudyId,
    recordingDir: string,
    options?: SaveContextOptions,
  ): Promise<RecordingContext | undefined> {
    if (options !== undefined && 'priorContext' in options)
      return options.priorContext
    const existing = await lstat(
      join(recordingDir, RECORDING_CONTEXT_FILE),
    ).catch((error) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    return existing ? (await this.readContextFile(studyId)).context : undefined
  }

  /** Verifies that `context` fits inside both the per-context and total recording capacity limits. */
  private async assertContextFitsCapacity(
    context: RecordingContext,
    headerVersion: RecordingHeader['version'],
  ): Promise<void> {
    const bytes = Buffer.byteLength(JSON.stringify(context))
    const disk = await this.inventory(context.studyId, headerVersion)
    if (
      bytes > MAX_RECORDING_CONTEXT_BYTES ||
      disk.totalBytes + bytes > MAX_RECORDING_TOTAL_BYTES
    )
      throw new Error(
        'Recording context exceeds its reserved replacement capacity.',
      )
  }

  /** Runs context validation, immutability, first-write privacy guards, budget checks, and JSON write under an already-held storage lock. */
  private async saveContextUnderLock(
    context: RecordingContext,
    options?: SaveContextOptions,
  ): Promise<{ hash: string; context: RecordingContext }> {
    const header = await this.header(context.studyId)
    if (
      header.version !== context.version ||
      header.profile !== context.study.profile
    )
      throw new Error('Recording context changed profile or version.')
    await this.verifyContextArchiveMatch(context, options?.expectedArchive)
    const recordingDir = this.path(context.studyId, header.version)
    const previous = await this.resolvePriorContextUnderLock(
      context.studyId,
      recordingDir,
      options,
    )
    if (previous) assertContextAdvancesPrior(previous, context)
    assertFirstWriteContextPrivacy(context, previous, options?.secrets)
    // Sweep abandoned staged contexts under the lock before measuring capacity.
    await sweepAbandonedStagedContextsUnderLock(
      this.learningDirectory,
      recordingDir,
      context.studyId,
    )
    await this.assertContextFitsCapacity(context, header.version)
    const targetName = options?.stageFile ?? RECORDING_CONTEXT_FILE
    await this.io.json(
      join(recordingDir, targetName),
      context,
      MAX_RECORDING_CONTEXT_BYTES,
    )
    return { hash: sha256(JSON.stringify(context)), context }
  }

  /** Reads the saved study archive for standalone `saveContext` callers that did not pass `expectedArchive`. */
  private async readSavedArchiveForContext(
    studyId: StudyId,
  ): Promise<RetainedStudy> {
    const checkpoint = await new LearningLibrary(
      this.learningDirectory,
      this.workspaceKey,
    ).readCheckpoint(studyId)
    if (checkpoint.status !== 'saved')
      throw new Error(
        'Recording context differs from the saved study checkpoint.',
      )
    return checkpoint.study
  }

  /**
   * Reads the latest context for whoever shows or serves it: the playback with the native debugger, and the chat's resources. What each observation holds is masked ({@link maskSavedContext}), its inspected values by their places too, so no surface has to remember it; the files stay as they were recorded.
   * @param studyId - The recorded study.
   * @param expectedHash - The content hash an address pins; another one fails.
   * @returns The masked context with the hash of the recorded one, which its addresses name.
   * @throws What {@link readContextAsRecorded} throws.
   * @example await store.readContext(studyId, expectedHash)
   */
  async readContext(
    studyId: StudyId,
    expectedHash?: string,
  ): Promise<{ hash: string; context: RecordingContext }> {
    const { hash, context } = await this.readContextAsRecorded(
      studyId,
      expectedHash,
    )
    return { hash, context: maskSavedContext(context) }
  }

  /**
   * Pins the latest context by content hash; an old URI fails explicitly instead of returning new bytes under it.
   * Resolves active `<studyId>.commit.json` pointers consistently and searches canonical archive, `verified-archive.json`, and retained older-format archives to match `saved.context.studyHash`.
   * Called by {@link readContext}, and by whoever compares an observation with the hash an article pinned it by ({@link bookObservationHash}): nothing of what it returns may be shown or served.
   * @example await store.readContextAsRecorded(studyId, expectedHash)
   */
  async readContextAsRecorded(
    studyId: StudyId,
    expectedHash?: string,
  ): Promise<{ hash: string; context: RecordingContext }> {
    return readWithCommitConsistency({
      learningDirectory: this.learningDirectory,
      studyId,
      workspaceKey: this.workspaceKey,
      resolvePaths: () => this.resolveContextAndArchivePaths(studyId),
      readFromPointer: (pointer) =>
        this.readContextFromPointer(studyId, pointer, expectedHash),
      readCanonical: () => this.readContextCanonical(studyId, expectedHash),
    })
  }

  /** Resolves the highest existing study archive and recording context paths for drift detection. */
  private async resolveContextAndArchivePaths(
    studyId: StudyId,
  ): Promise<{ archivePath?: string; auxPath?: string }> {
    let archivePath: string | undefined
    for (const storage of STUDY_STORAGE_FORMATS) {
      const candidate = join(
        this.learningDirectory,
        `${studyId}${storage.archiveSuffix}`,
      )
      const exists = await lstat(candidate).catch(() => undefined)
      if (exists) {
        archivePath = candidate
        break
      }
    }
    const loc = await this.location(studyId).catch(() => undefined)
    return {
      archivePath,
      auxPath: loc ? join(loc.directory, RECORDING_CONTEXT_FILE) : undefined,
    }
  }

  /** Verifies that a pointer-committed recording context matches the pointer's own archive hash, compact study, and Format 28 capture pairing directly (without falling back to older verified/retained archives). */
  private assertPointerContextMatchesArchive(
    study: RetainedStudy,
    context: RecordingContext,
    archiveHash: string,
  ): void {
    const { captures: _captures, ...compact } = study
    if (
      context.studyHash !== archiveHash ||
      !isDeepStrictEqual(context.study, compact)
    )
      throw new EvidenceIntegrityError(
        'Committed recording context disagrees with its commit pointer.',
      )
    assertPairedFormat28Captures(study, context)
  }

  /** Reads and validates context + matching verified archive directly from an active `<studyId>.commit.json` pointer. */
  private async readContextFromPointer(
    studyId: StudyId,
    pointer: StudyCommitPointer,
    expectedHash?: string,
  ): Promise<{ hash: string; context: RecordingContext }> {
    if (pointer.studyVersion > READABLE_STUDY_VERSION)
      throw new NewerStudyFormatError(pointer.studyVersion)
    if (expectedHash) recordingHashSchema.parse(expectedHash)
    const header = await this.header(studyId)
    const hasPointerContext = Boolean(
      pointer.recordingDirectory &&
      pointer.contextFile &&
      pointer.stagedContextFile &&
      pointer.contextHash,
    )
    const saved = hasPointerContext
      ? await this.readContextFromPointerMember(
          studyId,
          header,
          pointer,
          expectedHash,
        )
      : await this.readContextFile(studyId, expectedHash)
    const checkpoint = await new LearningLibrary(
      this.learningDirectory,
      this.workspaceKey,
    ).readCheckpointForPointer(studyId, pointer)
    if (checkpoint.status !== 'saved')
      throw new Error(
        'Recording context differs from the saved study checkpoint. Reload after its matching context is saved.',
      )
    if (hasPointerContext) {
      this.assertPointerContextMatchesArchive(
        checkpoint.study,
        saved.context,
        pointer.archiveHash,
      )
      return {
        hash: saved.hash,
        context: withSavedImageReasons(
          saved.context,
          checkpoint.study.captures,
        ),
      }
    }
    const matched = await this.matchArchiveForContext(
      studyId,
      header.version,
      saved.context,
      checkpoint.study,
      pointer.verifiedArchiveHash,
    )
    return {
      hash: saved.hash,
      context: withSavedImageReasons(saved.context, matched.captures),
    }
  }

  /** Validates raw context bytes against expected hash and recording header identity. */
  private parseContextBytesForHeader(
    bytes: Buffer,
    studyId: StudyId,
    header: RecordingHeader,
    expectedHash?: string,
  ): { hash: string; context: RecordingContext } {
    const hash = sha256(bytes)
    if (expectedHash && expectedHash !== hash)
      throw new Error(
        'Recording context is stale; rediscover the current context resource.',
      )
    const context = validateRecordingContext(
      JSON.parse(bytes.toString()),
      this.workspaceKey,
    )
    if (
      context.version !== header.version ||
      context.studyId !== studyId ||
      context.study.profile !== header.profile
    )
      throw new Error('Recording context belongs to another study or version.')
    return { hash, context }
  }

  /** Resolves context bytes from the pointer's context member after verifying real directory identity and header format alignment. */
  private async readContextFromPointerMember(
    studyId: StudyId,
    header: RecordingHeader,
    pointer: StudyCommitPointer,
    expectedHash?: string,
  ): Promise<{ hash: string; context: RecordingContext }> {
    const storage = RECORDING_STORAGE_FORMATS.find(
      (format) => format.version === header.version,
    )
    if (
      !storage ||
      pointer.recordingDirectory !== `${storage.directory}/${studyId}`
    )
      throw new Error(
        'Recording commit pointer disagrees with recording format.',
      )
    const recordingDir = await assertRealRecordingDirectory(
      this.learningDirectory,
      pointer.recordingDirectory,
    )
    const member = await resolveCommitMember(
      join(recordingDir, pointer.contextFile!),
      join(recordingDir, pointer.stagedContextFile!),
      pointer.contextHash!,
      MAX_RECORDING_CONTEXT_BYTES,
    )
    const parsed = this.parseContextBytesForHeader(
      member.bytes,
      studyId,
      header,
      expectedHash,
    )
    // Enforce context monotonicity on staged pointer reads so a stale rollback pointer rejected by recovery is never served.
    if (member.source === 'staged') {
      await assertPointerContextAdvancesCanonical(
        member.bytes,
        parsed.context,
        join(recordingDir, pointer.contextFile!),
      )
    }
    return parsed
  }

  /** Canonical read path when no `<studyId>.commit.json` pointer exists; enforces sidecar validation and never swallows `NewerStudyFormatError` or integrity errors. */
  private async readContextCanonical(
    studyId: StudyId,
    expectedHash?: string,
  ): Promise<{ hash: string; context: RecordingContext }> {
    const saved = await this.readContextFile(studyId, expectedHash)
    const header = await this.header(studyId)
    const checkpoint = await new LearningLibrary(
      this.learningDirectory,
      this.workspaceKey,
    ).readCheckpoint(studyId)
    if (checkpoint.status !== 'saved')
      throw new Error(
        'Recording context differs from the saved study checkpoint. Reload after its matching context is saved.',
      )
    const matched = await this.matchArchiveForContext(
      studyId,
      header.version,
      saved.context,
      checkpoint.study,
    )
    return {
      hash: saved.hash,
      context: withSavedImageReasons(saved.context, matched.captures),
    }
  }

  /** Checks whether `candidate` matches `context.study` and `context.studyHash` for `studyId`. */
  private archiveMatchesContext(
    studyId: StudyId,
    context: RecordingContext,
    candidate: RetainedStudy,
  ): boolean {
    const { captures: _captures, ...compact } = candidate
    return (
      candidate.id === studyId &&
      context.studyHash === sha256(JSON.stringify(candidate)) &&
      isDeepStrictEqual(context.study, compact)
    )
  }

  /** Checks whether an optional candidate archive matches `context` and forms a valid monotonic checkpoint ancestor of `primary`. */
  private isVerifiedAncestorForContext(
    studyId: StudyId,
    context: RecordingContext,
    primary: RetainedStudy,
    candidate: RetainedStudy | undefined,
  ): candidate is RetainedStudy {
    if (!candidate || !this.archiveMatchesContext(studyId, context, candidate))
      return false
    try {
      assertStudyCheckpoint(candidate, primary)
      return true
    } catch {
      return false
    }
  }

  /** Matches `context.studyHash` against the verified primary archive, or a verified monotonic checkpoint ancestor (`verified-archive.json` or a retained strictly-older-format archive of `studyId`). */
  private async matchArchiveForContext(
    studyId: StudyId,
    recordingVersion: RecordingHeader['version'],
    context: RecordingContext,
    primary: RetainedStudy,
    expectedVerifiedHash?: string,
  ): Promise<RetainedStudy> {
    if (this.archiveMatchesContext(studyId, context, primary)) {
      assertPairedFormat28Captures(primary, context)
      return primary
    }
    // Check retained verified-archive.json (written on defensive secret context withholding), verifying checkpoint lineage against `primary`.
    const verified = await this.readVerifiedArchiveCandidate(
      studyId,
      recordingVersion,
      expectedVerifiedHash,
    )
    if (
      this.isVerifiedAncestorForContext(studyId, context, primary, verified)
    ) {
      assertPairedFormat28Captures(verified, context)
      return verified
    }
    // Check retained strictly-older-format archives of this study in the learning directory, verifying checkpoint lineage against `primary`.
    for (const storage of STUDY_STORAGE_FORMATS) {
      if (storage.version >= primary.version) continue
      const path = join(
        this.learningDirectory,
        `${studyId}${storage.archiveSuffix}`,
      )
      const candidate = await this.readArchiveCandidateFile(
        path,
        studyId,
        storage.version,
      )
      if (
        this.isVerifiedAncestorForContext(studyId, context, primary, candidate)
      ) {
        assertPairedFormat28Captures(candidate, context)
        return candidate
      }
    }
    throw new Error(
      'Recording context differs from the saved study checkpoint. Reload after its matching context is saved.',
    )
  }

  /** Reads `verified-archive.json` from the recording directory if present and valid. */
  private async readVerifiedArchiveCandidate(
    studyId: StudyId,
    recordingVersion: RecordingHeader['version'],
    expectedHash?: string,
  ): Promise<RetainedStudy | undefined> {
    const bytes = await this.file(
      studyId,
      RECORDING_VERIFIED_ARCHIVE_FILE,
      MAX_STUDY_ARCHIVE_BYTES,
      recordingVersion,
    ).catch((error) => {
      if (systemErrorCode(error) === 'ENOENT') return undefined
      throw error
    })
    if (!bytes) return undefined
    if (expectedHash && sha256(bytes) !== expectedHash)
      throw new Error('Retained verified-archive.json digest mismatch.')
    return decodeRetainedStudy(JSON.parse(bytes.toString()), this.workspaceKey)
  }

  /** Attempts to read and decode one retained older-format archive file candidate, returning `undefined` on ENOENT, identity/version mismatch, or decode error. */
  private async readArchiveCandidateFile(
    path: string,
    expectedStudyId: StudyId,
    expectedVersion: number,
  ): Promise<RetainedStudy | undefined> {
    const stat = await lstat(path).catch(() => undefined)
    if (!stat || !stat.isFile() || stat.size > MAX_STUDY_ARCHIVE_BYTES)
      return undefined
    try {
      const bytes = await readBoundedFile(path, MAX_STUDY_ARCHIVE_BYTES)
      const decoded = decodeRetainedStudy(
        JSON.parse(bytes.toString()),
        this.workspaceKey,
      )
      return decoded.id === expectedStudyId &&
        decoded.version === expectedVersion
        ? decoded
        : undefined
    } catch {
      return undefined
    }
  }

  /** Reads context structure for public verification or append-only upgrades after the archive advances; callers qualify checkpoint equality separately. @example await this.readContextFile(studyId) */
  private async readContextFile(
    studyId: StudyId,
    expectedHash?: string,
  ): Promise<{ hash: string; context: RecordingContext }> {
    if (expectedHash) recordingHashSchema.parse(expectedHash)
    const header = await this.header(studyId)
    const bytes = await this.file(
      studyId,
      RECORDING_CONTEXT_FILE,
      MAX_RECORDING_CONTEXT_BYTES,
      header.version,
    )
    return this.parseContextBytesForHeader(bytes, studyId, header, expectedHash)
  }

  /** Tracks an external lock-held atomic checkpoint commit (Barriers 1–4) so {@link flush} drains it completely before workspace retirement. */
  trackExternalWrite<Value>(work: () => Promise<Value>): Promise<Value> {
    return trackLockHeldPromise(this.lockHeldWrites, work)
  }

  /** Drains metadata writes (including active lock-held and external atomic checkpoint writes) during workspace retirement; individual failed receipts remain failed. @example await store.flush() */
  flush(): Promise<void> {
    return drainSerializedAndLockHeldWrites(
      () => this.writes,
      this.lockHeldWrites,
    )
  }

  /** Reads only replay navigation, of the recording watched last; a damaged preference never migrates or resets learner decisions. @example await store.readPreference() */
  readPreference(): Promise<PlaybackPreference | undefined> {
    return this.readPreferenceFile(PLAYBACK_PREFERENCE_FILE)
  }

  /**
   * Reads where the learner left one recording, whichever was watched last; called by {@link ReplayOpening.openingOfLoad}.
   * @returns `undefined` for a recording the learner has not moved since Codebook keeps their place for each one.
   * @throws When the file is damaged or belongs to another recording.
   * @example (await store.readPlaceOfLearner(studyId))?.positionMs // => 5_000
   */
  async readPlaceOfLearner(
    studyId: StudyId,
  ): Promise<PlaybackPreference | undefined> {
    const place = await this.readPreferenceFile(
      `${studyIdSchema.parse(studyId)}${PLAYBACK_PLACE_SUFFIX}`,
    )
    if (place && place.studyId !== studyId)
      throw new Error('The saved place belongs to another recording.')
    return place
  }

  /** Reads one file of replay navigation. Called by {@link readPreference} and {@link readPlaceOfLearner}. @example await this.readPreferenceFile('playback.v1.json') */
  private async readPreferenceFile(
    name: string,
  ): Promise<PlaybackPreference | undefined> {
    const path = join(this.learningDirectory, name)
    const stat = await lstat(path).catch((error) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (!stat) return undefined
    if (!stat.isFile())
      throw new Error('Playback preference is not a regular file.')
    const preference = playbackPreferenceSchema.parse(
      JSON.parse(
        (
          await readBoundedFile(path, PLAYBACK_PREFERENCE_LIMIT_BYTES)
        ).toString(),
      ),
    )
    if (preference.workspaceKey !== this.workspaceKey)
      throw new Error('Playback preference belongs to another workspace.')
    return preference
  }

  /**
   * Saves explicit confirmed navigation in separate bounded files, never in the learning decision log.
   * @param input - The recording watched last with its moment.
   * @param isPlaceOfLearner - Whether the learner went to that moment; it is then kept beside its study too, so that another recording watched later does not take its place ({@link readPlaceOfLearner}).
   * @example await store.savePreference(preference, true)
   */
  savePreference(
    input: PlaybackPreference,
    isPlaceOfLearner = false,
  ): Promise<void> {
    const preference = playbackPreferenceSchema.parse(input)
    if (preference.workspaceKey !== this.workspaceKey)
      return Promise.reject(
        new Error('Playback preference belongs to another workspace.'),
      )
    const pending = this.writes.then(() =>
      withStorageLock(this.learningDirectory, async () => {
        const names = [
          PLAYBACK_PREFERENCE_FILE,
          ...(isPlaceOfLearner
            ? [`${preference.studyId}${PLAYBACK_PLACE_SUFFIX}`]
            : []),
        ]
        // The file every version reads comes first: a stop between the two still leaves the newest place there.
        for (const name of names)
          await this.io.json(
            join(this.learningDirectory, name),
            preference,
            PLAYBACK_PREFERENCE_LIMIT_BYTES,
          )
      }),
    )
    this.writes = pending.catch(() => undefined)
    return pending
  }

  /** Reads bounded regular recording files for metadata/resources after canonical directory validation. @example await store.file(studyId, RECORDING_CONTEXT_FILE, limit) */
  async file(
    studyId: StudyId,
    name: string,
    limit: number,
    expectedVersion?: RecordingHeader['version'],
  ): Promise<Buffer> {
    if (
      ![
        RECORDING_HEADER_FILE,
        RECORDING_JOURNAL_FILE,
        RECORDING_SEAL_FILE,
        RECORDING_CONTEXT_FILE,
        RECORDING_VERIFIED_ARCHIVE_FILE,
      ].includes(name) &&
      !/^[a-f0-9]{64}\.png$/.test(name)
    )
      throw new Error('Invalid recording filename.')
    const { directory } = await this.location(studyId, expectedVersion)
    const path = join(directory, name)
    if (!(await lstat(path)).isFile())
      throw new Error('Recording is not a regular file.')
    return readBoundedFile(path, limit)
  }

  /**
   * Counts blobs, orphan files and atomic temporaries before validating the full recording budget; called by {@link read} and before a context is saved.
   * {@link saveContext} replaces a context also while the run's stop reads its sealed recording back (Cycle 0165: that read-back answered `HISTORY_SEAL_FAILED` with ENOENT on `context.json.<uuid>.tmp`), so one of this store's temporary files can vanish during a scan of the folder: at the inventory's look at a listed entry, or at the listing's own look on a filesystem whose listing reports no entry type (Node's directory iterator then looks at each entry before it yields it). Such a scan may have missed the file the temporary became, so it never answers: the inventory lists the folder again ({@link scanFolder}), at most {@link MAX_RECORDING_INVENTORY_RESCANS} times, and then fails with the last scan's ENOENT as it came. An answer thus comes from a scan during which no temporary file was seen to vanish (a listing that a rename overtakes can still miss a file without any error). A failure needs a different temporary file to vanish in each of four scans in a row; the read-back then fails as an unreadable recording rather than answer a count it cannot trust.
   * Before each rescan the folder is validated again as before the first scan ({@link location}) and must still be the same folder, by its device and inode. A volume that gives the folder no identity (inode `0`, as some network shares and FAT volumes give every folder) cannot tell a replaced folder from it, so there the inventory does not list again and fails with the first scan's ENOENT as it came. Within one scan the folder is still checked and then opened by its pathname, as before Cycle 0165, since Node gives no listing relative to an open folder.
   * @param studyId - The recording to inspect.
   * @param expectedVersion - The recording format its header named.
   * @returns The bytes of all frame files, the bytes of all files, and the size of each frame file by its hash, so {@link read} can tell that a frame its writer measured is still on disk.
   * @throws When the directory holds a non-regular or unknown file, too many files, or more bytes than a recording may use; when any entry but a temporary file of this folder is gone between the listing and the look at it; when the folder is no longer the one the first scan read (`Recording location changed during reading.`, or a failure of {@link location}); and with the last scan's ENOENT when a temporary file vanished during every scan, or during the first on a folder without an inode.
   * @example await store.inventory(studyId) // => { pngBytes: 35812, totalBytes: 36400, frameBytes: Map { '<hash>' => 35812 } }
   */
  async inventory(
    studyId: StudyId,
    expectedVersion?: RecordingHeader['version'],
  ): Promise<{
    pngBytes: number
    totalBytes: number
    frameBytes: ReadonlyMap<string, number>
  }> {
    const first = await this.location(studyId, expectedVersion)
    for (let rescanCount = 0; ; rescanCount++) {
      const scan = await this.scanFolder(first.directory).catch(
        (error: unknown) => {
          // The listing itself failed on a temporary file of this folder that vanished: no entry names it, so the failure's path tells.
          if (this.isVanishedTemporaryOf(first.directory, error))
            return { vanished: error }
          throw error
        },
      )
      if (!('vanished' in scan)) return scan
      // A temporary file vanished during every scan the bound allows, or the folder has no inode to tell a replaced folder by: the last scan's ENOENT is the inventory's failure.
      if (
        rescanCount >= MAX_RECORDING_INVENTORY_RESCANS ||
        first.identity.ino === 0n
      )
        throw scan.vanished
      // A rescan reads only the folder the first scan was allowed to read: validated again, and still the same device and inode.
      const current = await this.location(studyId, first.version)
      if (
        current.identity.dev !== first.identity.dev ||
        current.identity.ino !== first.identity.ino
      )
        throw new Error('Recording location changed during reading.')
    }
  }

  /**
   * Counts one listing of a recording's folder for {@link inventory}. A listed temporary file of this store that is gone at the look at it, told by the entry's own name, ends the scan: its write renamed it into place or removed it, so the scan may have missed the file it became, and {@link inventory} lists the folder again.
   * @param directory - The recording's folder, as {@link location} validated it.
   * @returns
   * - What {@link inventory} answers, when no listed temporary file was gone at its look
   * - `{ vanished }` with that look's ENOENT, when one was
   * @throws As {@link inventory}, and every failure of the listing itself, which {@link inventory} reads with {@link isVanishedTemporaryOf}.
   * @example await this.scanFolder(directory) // => { pngBytes: 35812, totalBytes: 36400, frameBytes: Map { '<hash>' => 35812 } }
   */
  /** Says whether `name` is an atomic temporary or staged context file owned by this store. */
  private isTemporaryRecordingFile(name: string): boolean {
    return (
      ATOMIC_TEMPORARY_NAME_PATTERN.test(name) ||
      STAGED_CONTEXT_FILE_PATTERN.test(name)
    )
  }

  /** Says whether a non-PNG entry name is an allowed metadata, transaction, or temporary file inside a recording folder. */
  private isAllowedRecordingEntry(name: string): boolean {
    return (
      [
        RECORDING_HEADER_FILE,
        RECORDING_JOURNAL_FILE,
        RECORDING_SEAL_FILE,
        RECORDING_CONTEXT_FILE,
        RECORDING_VERIFIED_ARCHIVE_FILE,
      ].includes(name) || this.isTemporaryRecordingFile(name)
    )
  }

  private async scanFolder(
    directory: string,
  ): Promise<
    Awaited<ReturnType<RecordingStore['inventory']>> | { vanished: unknown }
  > {
    const frameBytes = new Map<string, number>()
    let fileCount = 0,
      pngBytes = 0,
      totalBytes = 0
    for await (const entry of await opendir(directory)) {
      if (++fileCount > MAX_RECORDING_FRAMES + MAX_RECORDING_METADATA_FILES)
        throw new Error('Recording directory has excess files.')
      const stat = await lstat(join(directory, entry.name)).catch(
        (error: unknown) => {
          // Only this store's own temporary file may leave the folder between the listing and this look: its write renamed it into place (a context saved while the run's stop reads its sealed recording back) or removed it. The entry's own name tells; any other missing entry is a lost file of the recording.
          if (
            systemErrorCode(error) === 'ENOENT' &&
            (this.isTemporaryRecordingFile(entry.name) ||
              entry.name === RECORDING_VERIFIED_ARCHIVE_FILE)
          )
            return { vanished: error }
          throw error
        },
      )
      // The scan may have missed the file the vanished temporary file became, so it ends for a fresh listing.
      if ('vanished' in stat) return stat
      if (!stat.isFile())
        throw new Error('Recording contains a non-regular file.')
      totalBytes += stat.size
      if (/^[a-f0-9]{64}\.png$/.test(entry.name)) {
        pngBytes += stat.size
        frameBytes.set(entry.name.slice(0, -'.png'.length), stat.size)
      } else if (!this.isAllowedRecordingEntry(entry.name))
        throw new Error('Recording contains unknown files.')
      if (
        pngBytes > MAX_RECORDING_PNG_BYTES ||
        totalBytes > MAX_RECORDING_TOTAL_BYTES
      )
        throw new Error(
          'Recording storage exceeds its bound, including orphan files.',
        )
    }
    return { pngBytes, totalBytes, frameBytes }
  }

  /**
   * Tells whether the listing of a recording's folder itself ({@link scanFolder}'s directory iterator) failed because one of this store's temporary files of that folder vanished during it, so that {@link inventory} lists the folder again.
   * Only for a failure of the listing, where no entry names the file: on a filesystem whose listing reports no entry type, the listing's own look fails with an ENOENT that names it by its `path` alone, which must be a temporary file's name ({@link ATOMIC_TEMPORARY_NAME_PATTERN}) directly inside the folder. An ENOENT of any other name, or of a path in another folder, is a lost file of the recording. The scan's own look at a listed entry is told by the entry's name instead ({@link scanFolder}).
   * @param directory - The recording's folder the scan listed.
   * @param error - What the scan threw.
   * @returns `true` for an ENOENT of a temporary file of this folder; `false` for every other failure.
   * @example
   * this.isVanishedTemporaryOf(directory, enoent(join(directory, 'context.json.<uuid>.tmp'))) // => true
   * this.isVanishedTemporaryOf(directory, enoent(join(directory, '<hash>.png')))            // => false
   */
  private isVanishedTemporaryOf(directory: string, error: unknown): boolean {
    // Only a missing entry that names its path can be a temporary file its write renamed or removed.
    if (
      systemErrorCode(error) !== 'ENOENT' ||
      !(error instanceof Error) ||
      !('path' in error) ||
      typeof error.path !== 'string'
    )
      return false
    const name = basename(error.path)
    return (
      join(directory, name) === error.path &&
      (ATOMIC_TEMPORARY_NAME_PATTERN.test(name) ||
        STAGED_CONTEXT_FILE_PATTERN.test(name) ||
        name === RECORDING_VERIFIED_ARCHIVE_FILE)
    )
  }

  /** Gives writers an explicit format destination; readers use {@link location} to honor newer-file presence. @example store.path(studyId, 2) */
  path(
    studyId: StudyId,
    version: RecordingHeader['version'] = CONFIGURED_RECORDING_VERSION,
  ): string {
    const storage = RECORDING_STORAGE_FORMATS.find(
      (format) => format.version === version,
    )!
    return join(
      this.learningDirectory,
      storage.directory,
      studyIdSchema.parse(studyId),
    )
  }

  /** Validates immutable recording provenance on discovery and replay. @example await store.header(studyId) */
  async header(studyId: StudyId): Promise<RecordingHeader> {
    const location = await this.location(studyId)
    const header = retainedRecordingHeaderSchema.parse(
      JSON.parse(
        (
          await this.file(
            studyId,
            RECORDING_HEADER_FILE,
            MAX_RECORDING_HEADER_BYTES,
            location.version,
          )
        ).toString(),
      ),
    )
    if (
      header.version !== location.version ||
      header.workspaceKey !== this.workspaceKey ||
      header.studyId !== studyId
    )
      throw new Error(
        'Recording belongs to another workspace, study or format.',
      )
    return header
  }

  /** Treats only absent seals as unfinished; unreadable/corrupt finalization cannot fall back silently. @example await this.seal(studyId) */
  private async seal(
    studyId: StudyId,
    version: RecordingHeader['version'],
  ): Promise<RecordingSeal | undefined> {
    const { directory } = await this.location(studyId, version)
    const stat = await lstat(join(directory, RECORDING_SEAL_FILE)).catch(
      (error) => {
        if (error.code === 'ENOENT') return undefined
        throw error
      },
    )
    if (!stat) return undefined
    const seal = retainedRecordingSealSchema.parse(
      JSON.parse(
        (
          await this.file(
            studyId,
            RECORDING_SEAL_FILE,
            MAX_RECORDING_HEADER_BYTES,
            version,
          )
        ).toString(),
      ),
    )
    if (
      seal.version !== version ||
      seal.studyId !== studyId ||
      seal.workspaceKey !== this.workspaceKey
    )
      throw new Error('Recording seal belongs to another study or version.')
    return seal
  }

  /**
   * Finds the writer that is recording this study in this session, for {@link read}: its frames are known without reading them back.
   * A recording another process or an earlier session wrote has no such writer, so every one of its frames is read and hashed.
   * @param studyId - The recording being read.
   * @param header - Its header on disk, which names the session that owns it.
   * @returns The active writer of this store's session, or `undefined`.
   * @example const writer = seal ? undefined : this.ownWriter(studyId, header)
   */
  private ownWriter(
    studyId: StudyId,
    header: RecordingHeader,
  ): RecordingWriter | undefined {
    return header.owner.sessionId === this.sessionId
      ? this.active.get(studyId)
      : undefined
  }

  /**
   * Gives the status of an unsealed recording for {@link list} and {@link read}: this session's own writer says it; any other recording is `unfinalized` while its writer may still run and `interrupted` once it is gone, by the one rule of {@link isRecordingWriterLive} (the record of the writer's full identity, or for a recording of 0.2.29.0 its header's host name and process id). A writer this computer cannot confirm (`unconfirmed-here`: a process id that a later process or one of another user has) reads `interrupted` here as well, and so does a writer record that stands and cannot be read (`unreadable`, {@link isRecordingWriterLive}); only the removal's dialog treats them apart. The learner's view maps `interrupted` and `unfinalized` to `partial`.
   * @param header - The recording's header.
   * @param writer - This session's writer of the recording, if any.
   * @param starts - The process starts of the caller's list ({@link list}); one for this recording alone when left out ({@link read}).
   * @returns `recording` or `partial` from this session's writer; otherwise `unfinalized` or `interrupted`.
   * @example await this.ownerState(header) // => 'interrupted' for a crashed editor whose process id another process has now
   */
  private async ownerState(
    header: RecordingHeader,
    writer?: RecordingWriter,
    starts?: ProcessStartsOfList,
  ): Promise<RecordingIndex['status']> {
    if (writer && header.owner.sessionId === this.sessionId)
      return writer.state().status === 'recording' ? 'recording' : 'partial'
    // A writer that may still run (of another machine, or a live process that began before the recording) leaves the end unknown; one that is gone interrupted the recording.
    return (await isRecordingWriterLive(
      this.path(header.studyId, header.version),
      header,
      'counts',
      starts,
    ))
      ? 'unfinalized'
      : 'interrupted'
  }

  /** Selects the highest existing recording directory and pins multi-file reads to that format; its device and inode, read exactly from the same look, let {@link inventory} tell that a rescan reads the same folder. @example await this.location(studyId, 2) */
  private async location(
    studyId: StudyId,
    expectedVersion?: RecordingHeader['version'],
  ) {
    studyIdSchema.parse(studyId)
    for (const storage of RECORDING_STORAGE_FORMATS) {
      const root = join(this.learningDirectory, storage.directory),
        rootStat = await lstat(root).catch((error) => {
          if (error.code === 'ENOENT') return undefined
          throw error
        })
      if (!rootStat) continue
      if (!rootStat.isDirectory())
        throw new Error(
          describeNoStorageFolder('Recording root', root, rootStat),
        )
      const directory = this.path(studyId, storage.version),
        stat = await lstat(directory, { bigint: true }).catch((error) => {
          if (error.code === 'ENOENT') return undefined
          throw error
        })
      if (!stat) continue
      if (!stat.isDirectory())
        throw new Error('Recording location is not a regular directory.')
      if (expectedVersion !== undefined && storage.version !== expectedVersion)
        throw new Error('Recording format changed during reading.')
      return {
        directory,
        version: storage.version,
        identity: { dev: stat.dev, ino: stat.ino },
      }
    }
    throw new Error(
      'No saved recording is available for this study. Open its available study history or select another recording.',
    )
  }

  /** Coalesces bounded version directories so interrupted reservations share one total capacity; an entry that is no folder and a folder whose name is no study id are not counted. @example await this.identities() */
  private async identities(): Promise<string[]> {
    const identities = new Set<string>()
    for (const storage of RECORDING_STORAGE_FORMATS) {
      const directory = join(this.learningDirectory, storage.directory),
        stat = await lstat(directory).catch((error) => {
          if (error.code === 'ENOENT') return undefined
          throw error
        })
      if (!stat) continue
      if (!stat.isDirectory())
        throw new Error(
          describeNoStorageFolder('Recording root', directory, stat),
        )
      // More recordings than the maximum (one restored from the Trash into a full library) stay listed, so their studies can be deleted.
      for await (const entry of await opendir(directory))
        this.addIdentityOf(entry, identities)
    }
    return [...identities]
  }

  /**
   * Counts one entry of a recording root as its study's recording; called by {@link identities} for every entry of every root.
   * Only a folder named like a study id is a recording. Any other entry is nobody's recording: it is skipped, never followed, and stays where it is, so that it breaks neither the start of a recording nor the list.
   * @param entry - An entry of a recording root.
   * @param identities - The study ids found so far, which gain this entry's.
   * @example
   * this.addIdentityOf(entry, identities) // identities gains '<study id>' for a folder of that name, and nothing for a `.DS_Store`
   */
  private addIdentityOf(entry: Dirent, identities: Set<string>): void {
    // An entry that is no folder (the `.DS_Store` Finder writes when the learner opens the root, a link) is skipped like a name that is no study id.
    if (!entry.isDirectory()) return
    const parsedId = studyIdSchema.safeParse(entry.name)
    // A folder whose name is no study id (a stray `x`) is nobody's recording and is skipped.
    if (parsedId.success) identities.add(parsedId.data)
  }

  /** Creates private storage with durable ancestor directory fsync without following a symlink in the recording root. @example await this.initialize() */
  private async initialize(
    version: RecordingHeader['version'] = CONFIGURED_RECORDING_VERSION,
  ): Promise<void> {
    const storage = RECORDING_STORAGE_FORMATS.find(
        (format) => format.version === version,
      )!,
      directory = join(this.learningDirectory, storage.directory)
    await ensureDurableStorageFolder(
      'Recording root',
      directory,
      this.learningDirectory,
    )
  }
}

/** Admits frames synchronously, then serializes blob→journal→seal; recording failure never owns debugger control. @example writer.frame({ bytes, elapsedMs: 250, kind: 'stream' }) */
export class RecordingWriter {
  private pending: Promise<void> = Promise.resolve()
  private finishing?: Promise<RecordingSeal>
  private finalized = false
  private accepting = true
  private failure?: string
  /** The first reason a non-terminal gap withheld an interval; seals the recording `partial` without ending frame admission. */
  private withheld?: string
  private ioFailure?: string
  private sequence = 0
  private frameCount = 0
  private pngBytes = 0
  private pendingBytes = 0
  private pendingHighWater = 0
  private journalBytes = 0
  private journal = ''
  private lastAdmittedMs: number
  private lastWrittenMs: number
  private lastStreamMs = -Infinity
  private readonly hashes = new Set<string>()
  /** The frames whose bytes this writer put on disk, by hash, with what it measured before writing them. */
  private readonly writtenFrames = new Map<string, RecordedFrameFacts>()

  constructor(
    readonly directory: string,
    readonly header: RecordingHeader,
    private readonly limits: RecordingLimits,
    private readonly io: RecordingIo,
    /** Called once the final checkpoint is on disk, so the owning store stops keeping this writer. */
    private readonly sealed: () => void = () => {},
  ) {
    this.lastAdmittedMs = header.startedMs
    this.lastWrittenMs = header.startedMs
  }

  /** Reserves all byte/count costs before I/O; sampling skips are declared policy, rejected frames create a missing tail. @example writer.frame(frame) // true */
  frame(input: RecordingInput): boolean {
    if (!this.accepting) return false
    try {
      if (
        !Number.isFinite(input.elapsedMs) ||
        input.elapsedMs < this.lastAdmittedMs
      )
        throw new Error('Recording receipt clock moved backwards.')
      if (
        input.kind === 'stream' &&
        input.elapsedMs - this.lastStreamMs < RECORDING_SAMPLE_INTERVAL_MS
      )
        return false
      const dimensions = readPngDimensions(input.bytes),
        hash = sha256(input.bytes),
        isNew = !this.hashes.has(hash)
      const entry = recordingFrameSchema.parse({
        type: 'frame',
        sequence: this.sequence + 1,
        elapsedMs: input.elapsedMs,
        hash,
        byteLength: input.bytes.byteLength,
        ...dimensions,
        kind: input.kind,
        phase: input.phase,
        browserTimestamp: input.browserTimestamp,
      })
      if (
        entry.phase &&
        !recordingPhases(this.header.profile, this.header.version).some(
          (phase) => phase === entry.phase,
        )
      )
        throw new Error('Recording contains a foreign image phase.')
      const line = JSON.stringify(entry) + '\n',
        lineBytes = Buffer.byteLength(line),
        binaryBytes = isNew ? input.bytes.byteLength : 0
      if (
        this.frameCount >= this.limits.frames ||
        this.pngBytes + binaryBytes > this.limits.pngBytes ||
        this.pendingBytes + binaryBytes + lineBytes >
          this.limits.pendingBytes ||
        this.journalBytes + lineBytes >
          this.limits.journalBytes - RECORDING_TERMINAL_RESERVE_BYTES
      )
        throw new Error(CAPACITY_REACHED_TEXT)
      this.sequence++
      this.frameCount++
      this.pngBytes += binaryBytes
      this.journalBytes += lineBytes
      this.hashes.add(hash)
      this.lastAdmittedMs = input.elapsedMs
      if (input.kind === 'stream') this.lastStreamMs = input.elapsedMs
      const bytes = isNew ? Buffer.from(input.bytes) : undefined
      this.pendingBytes += binaryBytes + lineBytes
      this.pendingHighWater = Math.max(this.pendingHighWater, this.pendingBytes)
      this.queueWrite(async () => {
        if (bytes) {
          await this.io.binary(join(this.directory, `${hash}.png`), bytes)
          this.writtenFrames.set(hash, {
            byteLength: bytes.byteLength,
            ...dimensions,
          })
        }
        await this.io.append(join(this.directory, RECORDING_JOURNAL_FILE), line)
        this.journal += line
        this.lastWrittenMs = entry.elapsedMs
      }, binaryBytes + lineBytes)
      return true
    } catch (error) {
      this.stopFrames(input.elapsedMs, String(error))
      return false
    }
  }

  /**
   * Declares a withheld interval and keeps admitting frames: a gap entry in sequence through the reserved append path, after which later frames are stored again.
   * Called by the recording observer when the secret frame gate drops frames that may carry a secret (for example the old document of a sign-in redirect); a terminal loss uses {@link stopFrames}.
   * The recording seals `partial` with the first such reason, because it has a declared missing interval.
   * @param elapsedMs - Receipt time of the withheld interval's start; clamped to the last admitted time.
   * @param reason - Why the interval is missing; shown in the replay for that interval.
   * @example writer.gap(400, 'A frame that may show a secret value was withheld.')
   */
  gap(elapsedMs: number, reason: string): void {
    if (!this.accepting) return
    const text = reason.slice(0, RECORDING_REASON_LIMIT_CHARS)
    const entry: RecordingEntry = {
      type: 'gap',
      sequence: this.sequence + 1,
      elapsedMs: Math.max(
        Number.isFinite(elapsedMs) ? elapsedMs : this.lastAdmittedMs,
        this.lastAdmittedMs,
      ),
      reason: text,
    }
    const line = JSON.stringify(entry) + '\n',
      lineBytes = Buffer.byteLength(line)
    // A gap that does not fit the journal or pending budget is a terminal loss, as a rejected frame is.
    if (
      this.pendingBytes + lineBytes > this.limits.pendingBytes ||
      this.journalBytes + lineBytes >
        this.limits.journalBytes - RECORDING_TERMINAL_RESERVE_BYTES
    ) {
      // Its own reason would read as pictures left out on purpose, in a recording that is whole.
      this.stopFrames(elapsedMs, CAPACITY_REACHED_TEXT)
      return
    }
    this.sequence++
    this.journalBytes += lineBytes
    this.pendingBytes += lineBytes
    this.pendingHighWater = Math.max(this.pendingHighWater, this.pendingBytes)
    this.lastAdmittedMs = entry.elapsedMs
    this.withheld ??= text
    this.queueWrite(async () => {
      await this.io.append(join(this.directory, RECORDING_JOURNAL_FILE), line)
      this.journal += line
      this.lastWrittenMs = entry.elapsedMs
    }, lineBytes)
  }

  /** Marks a known loss without blocking runtime teardown; terminal metadata retains its reserved capacity. @example writer.stopFrames(400, 'stream disconnected') */
  stopFrames(elapsedMs: number, reason: string): void {
    if (!this.accepting) return
    this.accepting = false
    this.failure = reason.slice(0, RECORDING_REASON_LIMIT_CHARS)
    const entry: RecordingEntry = {
      type: 'gap',
      sequence: ++this.sequence,
      elapsedMs: Math.max(
        Number.isFinite(elapsedMs) ? elapsedMs : this.lastAdmittedMs,
        this.lastAdmittedMs,
      ),
      reason: this.failure,
    }
    this.lastAdmittedMs = entry.elapsedMs
    this.pending = this.pending
      .then(() => this.appendTerminal(entry))
      .catch((error) => {
        this.ioFailure = String(error)
      })
  }

  /** Seals only after every accepted write; failed terminal I/O leaves an unknown end and no success receipt. The record of the writer stays at the seal, also when a checkpoint saved the study while the run went on: the save of a checkpoint its run took once its stop had ended after the seal, whether that stop stopped the run or failed after the seal, removes it ({@link LearningLibrary.saveStudy}). @example await writer.finish(runtime.evidence.elapsedMs()) */
  finish(endMs: number): Promise<RecordingSeal> {
    if (this.finishing) return this.finishing
    if (!this.frameCount)
      this.stopFrames(endMs, 'No application frame was recorded.')
    this.accepting = false
    this.finishing = this.pending
      .then(async () => {
        if (this.ioFailure)
          throw new Error(
            `Recording interrupted; end time unknown. ${this.ioFailure}`,
          )
        if (!Number.isFinite(endMs) || endMs < this.lastAdmittedMs)
          throw new Error('Recording end precedes a received frame.')
        const end: RecordingEntry = {
          type: 'end',
          sequence: ++this.sequence,
          elapsedMs: endMs,
          status: this.failure || this.withheld ? 'partial' : 'complete',
          reason: this.failure ?? this.withheld,
        }
        await this.appendTerminal(end)
        const seal = retainedRecordingSealSchema.parse({
          version: this.header.version,
          studyId: this.header.studyId,
          workspaceKey: this.header.workspaceKey,
          finalizedAt: new Date().toISOString(),
          endMs,
          status: end.status,
          reason: end.reason,
          frameCount: this.frameCount,
          pngBytes: this.pngBytes,
          journalBytes: Buffer.byteLength(this.journal),
          journalHash: sha256(this.journal),
        })
        await this.io.json(
          join(this.directory, RECORDING_SEAL_FILE),
          seal,
          MAX_RECORDING_HEADER_BYTES,
        )
        // A sealed recording keeps the record of its writer until its run saves a checkpoint of the study taken once its stop had ended, after the seal (also a stop that failed after it): until then the run holds it, and another window neither lists it as what is left of a removed study nor removes the study, also one that a checkpoint taken before the seal saved, whose final state is not saved yet (recordingWriterOf). That save removes the record (removeWriterRecordsOfSealedRecordings).
        this.finalized = true
        this.sealed()
        return seal
      })
      .catch((error) => {
        this.ioFailure = String(error)
        this.failure ??= String(error)
        throw error
      })
    return this.finishing
  }

  /**
   * Says whether this writer has sealed its recording: the seal is on disk, and the recording takes no further frame or entry ({@link finish}); asked by {@link StudyService.hasStopEndedAfterSeal} once a checkpoint of the run is taken (Cycle 0047 row 140).
   * @returns `true` once {@link finish} has written the seal, also when a later step of the run's stop failed; `false` before, and for a seal that could not be written.
   * @example writer.isSealed // => true after await writer.finish(1_000)
   */
  get isSealed(): boolean {
    return this.finalized
  }

  /**
   * Tells {@link RecordingStore.read} what this writer measured for a frame it wrote, so an in-progress recording opens without reading its own frames back.
   * A frame is known only once its bytes reached the disk; its journal line is appended after that, so every frame the journal lists is known here.
   * @param hash - The frame's content hash, as the journal names it.
   * @returns The byte length and pixel size the writer measured, or `undefined` for a frame this writer did not write.
   * @example writer.writtenFrame(entry.hash) // => { byteLength: 35812, width: 1280, height: 800 }
   */
  writtenFrame(hash: string): RecordedFrameFacts | undefined {
    return this.writtenFrames.get(hash)
  }

  /** Exposes bounded capture telemetry without parsing blobs on every workspace refresh. @example writer.state().pendingBytes // 0 */
  state() {
    return {
      status: this.accepting
        ? ('recording' as const)
        : this.failure || this.withheld
          ? ('partial' as const)
          : this.finalized
            ? ('finalized' as const)
            : ('finalizing' as const),
      reason: this.failure ?? this.withheld,
      frameCount: this.frameCount,
      pngBytes: this.pngBytes,
      pendingBytes: this.pendingBytes,
      pendingHighWaterBytes: this.pendingHighWater,
      lastWrittenMs: this.lastWrittenMs,
    }
  }

  /** Flushes accepted writes for tests/checkpoints while each finalization still owns its own result. @example await writer.flush() */
  async flush(): Promise<void> {
    await this.pending
    if (this.ioFailure) throw new Error(this.ioFailure)
  }

  /**
   * Chains one reserved write behind the accepted ones, and releases its pending-byte reservation when it settles; a storage failure closes frame admission and is kept for {@link finish}.
   * @param write - The blob/journal writes of one entry; skipped once an earlier write failed.
   * @param reservedBytes - The pending bytes {@link frame} or {@link gap} reserved for this write.
   * @example this.queueWrite(async () => { await this.io.append(path, line) }, lineBytes)
   */
  private queueWrite(write: () => Promise<void>, reservedBytes: number): void {
    this.pending = this.pending
      .then(async () => {
        if (this.ioFailure) return
        await write()
      })
      .catch((error) => {
        this.ioFailure = String(error)
        this.accepting = false
        this.failure ??= `Recording storage failed: ${String(error)}`
      })
      .finally(() => {
        this.pendingBytes -= reservedBytes
      })
  }

  /** Appends only reserved gap/end records after frame admission closes; it never repairs a torn failed write. @example await this.appendTerminal(end) */
  private async appendTerminal(entry: RecordingEntry): Promise<void> {
    if (this.ioFailure) throw new Error(this.ioFailure)
    const line = JSON.stringify(recordingEntrySchema.parse(entry)) + '\n'
    if (
      Buffer.byteLength(this.journal) + Buffer.byteLength(line) >
      this.limits.journalBytes
    )
      throw new Error('Recording terminal reserve exceeded.')
    await this.io.append(join(this.directory, RECORDING_JOURNAL_FILE), line)
    this.journal += line
    this.lastWrittenMs = entry.elapsedMs
  }
}
