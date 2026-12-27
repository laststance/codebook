import { chmod, lstat, readdir, rmdir, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { configuredStudyMetadataSchema } from './configuredStudySchemas'
import {
  LEARNING_SCHEMA_VERSION_V2,
  LEARNING_SCHEMA_VERSION_V3,
  LEARNING_SCHEMA_VERSION_V4,
  MAX_LEARNER_DECISIONS,
  MAX_STUDY_ARCHIVE_BYTES,
  CONFIGURED_STUDY_VERSION,
  PLAYBACK_PLACE_SUFFIX,
  PLAYBACK_PREFERENCE_FILE,
  PLAYBACK_PREFERENCE_LIMIT_BYTES,
  PRIVATE_DIRECTORY_MODE,
  PROGRESS_LIMIT_BYTES,
  PROGRESS_V2_FILE,
  PROGRESS_V3_FILE,
  PROGRESS_V4_FILE,
  PROGRESS_REPOSITORY_FILE,
  READABLE_STUDY_VERSION,
  RECORDING_STORAGE_FORMATS,
  REDACTED_CITATION_STUDY_VERSION,
  STEP_UNDERSTANDING_LIMIT_BYTES,
  STEP_UNDERSTANDING_STUDY_SUFFIX,
  STUDY_FIGURES_SUFFIX,
  STUDY_STORAGE_FORMATS,
  STUDY_METADATA_LIMIT_BYTES,
  STUDY_ARCHIVE_UNAVAILABLE_MESSAGE,
} from './constants'
import type { StudyId, WorkspaceKey } from './domainTypes'
import {
  EvidenceIntegrityError,
  NewerStudyFormatError,
  StudyArchiveUnavailableError,
  StudyRemovedWithItsRecordingError,
} from './errors'
import {
  learnerIntentSchema,
  repositorySelectionSchema,
  repositoryReturnSchema,
  type LearnerDecision,
  type LearnerProgress,
  type RepositorySelection,
} from './learnerSchemas'
import { studyIdSchema } from './legacyStudySchemas'
import { recordedStopsOfStudy } from './replayFigures/recordedStopsOfStudy'
import type { SavedFigure } from './replayFigures/resolveExplainer'
import { figuresOfSavedRecords } from './replayFigures/savedExplainers'
import { readStudyFigures } from './replayFigures/studyFiguresFile'
import {
  retainedStudyMetadataSchema,
  retainedStudySelectionSchema,
  type RetainedStudy,
  type RetainedStudySelection,
} from './retainedStudySchemas'
import { sha256 } from './runtimeSupport/utils/sha256'
import type {
  StepUnderstandingDecision,
  StepUnderstandingFile,
} from './stepUnderstandingSchemas'
import { type StudyCatalogEntry } from './studySchemas'
import {
  assertAdvancesExistingCanonicalArchive,
  assertPointerMetadataMatchesArchive,
  decodePointerArchive,
  highestCanonicalArchiveVersion,
} from './utils/assertMonotonicPointerCommit'
import { assertReadableStudyFormat } from './utils/assertReadableStudyFormat'
import { assertStudyCheckpoint } from './utils/assertStudyCheckpoint'
import { atomicPrivateBytes } from './utils/atomicPrivateBytes'
import { atomicPrivateWrite } from './utils/atomicPrivateWrite'
import { decodeLearnerProgress } from './utils/decodeLearnerProgress'
import { decodeRetainedStudy } from './utils/decodeRetainedStudy'
import { ensureDurableDirectory } from './utils/ensureDurableDirectory'
import { entryAfterRejectedMove } from './utils/entryAfterRejectedMove'
import {
  fullLibraryMessage,
  type StudyRemovalAvailability,
} from './utils/fullLibraryMessage'
import type { ProcessStartsOfList } from './utils/isRecordingWriterLive'
import { isSealedRecordingReleased } from './utils/isSealedRecordingReleased'
import { lookAtRecording, type RecordingLook } from './utils/lookAtRecording'
import { newerStudyArchive } from './utils/newerStudyArchive'
import { newerStudyFormatMessage } from './utils/newerStudyFormatMessage'
import { playbackPreferenceNamesStudy } from './utils/playbackPreferenceNamesStudy'
import { projectHistoricalProgress } from './utils/projectHistoricalProgress'
import { readBoundedFile } from './utils/readBoundedFile'
import {
  recordingWriterOf,
  type RecordingWriterOfDirectory,
} from './utils/recordingWriterOf'
import { removalAfterLockFailure } from './utils/removalAfterLockFailure'
import { removeWriterRecord } from './utils/removeWriterRecord'
import { removeWriterRecordsOfSealedRecordings } from './utils/removeWriterRecordsOfSealedRecordings'
import { savedStudyLimit } from './utils/savedStudyLimit'
import type { CurrentStepHash } from './utils/stepUnderstanding'
import {
  readStepUnderstandingFile,
  updateStepUnderstandingFile,
} from './utils/stepUnderstandingFile'
import {
  commitPointerPath,
  commitPointerStudyIdOf,
  drainSerializedAndLockHeldWrites,
  newerCommitPointerVersionOf,
  readCommitPointerIfPresent,
  readWithCommitConsistency,
  recoverCommittedPointersUnderLock,
  resolveCommitMember,
  STAGED_STUDY_FILE_PATTERN,
  trackLockHeldPromise,
  type StudyCommitPointer,
} from './utils/studyCommitPointer'
import { systemErrorCode } from './utils/systemErrorCode'
import { thrownMessage } from './utils/thrownMessage'
import { unconfirmedWriterSentences } from './utils/unconfirmedWriterSentences'
import { unconfirmedWritersInLocalTime } from './utils/unconfirmedWritersInLocalTime'
import { withoutStudyReferences } from './utils/withoutStudyReferences'
import { withStorageLock } from './utils/withStorageLock'

/** Internal marker error thrown when a commit pointer disappears or advances while metadata is resolved, signaling {@link readWithCommitConsistency} to retry instead of classifying the checkpoint as failed. */
class CommitPointerDriftError extends Error {
  constructor(cause: unknown) {
    super(`Commit pointer changed while loading metadata: ${String(cause)}`)
  }
}

/** Says whether two commit-pointer reads still identify the same committed `(revision, archiveHash)` pair. */
function isSameCommitPointer(
  latest: StudyCommitPointer | undefined,
  expected: StudyCommitPointer,
): boolean {
  return (
    latest !== undefined &&
    latest.revision === expected.revision &&
    latest.archiveHash === expected.archiveHash
  )
}

/**
 * A saved study with the state of its catalog file: `saved` when that file describes exactly this archive, `failed` with the reason when it does not and Retry storage has to write it again.
 * Made by {@link LearningLibrary.readCheckpoint}.
 * @example { study, status: 'failed', reason: 'History checkpoint incomplete; retry storage. …' }
 */
export type SavedCheckpoint = Awaited<
  ReturnType<LearningLibrary['readCheckpoint']>
>

/** Moves one file or directory of a saved study to the system Trash; injected into {@link LearningLibrary.removeStudy} so the library stays free of the editor API. @example const moveToTrash: StudyMover = (path) => workspace.fs.delete(Uri.file(path), { recursive: true, useTrash: true }) */
export type StudyMover = (path: string) => Promise<void>

/**
 * Why {@link LearningLibrary.removeStudy} moved nothing of a study whose recording a run of another editor window may still write, or whose finished recording that run still holds because it has not saved the study yet ({@link recordingWriterOf}, {@link isSealedRecordingReleased}): moving it would make that window's next append fail, and would delete a study whose final state that run has not saved yet; its next save then finds the study gone and writes nothing ({@link StudyRemovedWithItsRecordingError}). The removal's outcome line puts it after "Nothing was deleted."
 * One sentence holds for both, also for a run that seals its recording between the removal's judgement and its lock: Save learning replay in that window ends the run if it still records, and saves its study in both cases.
 */
const STUDY_RECORDED_BY_ANOTHER_WINDOW_MESSAGE =
  'Another editor window has not finished recording and saving this study. Save its learning replay in that window, then delete the study again.'

/**
 * Why {@link LearningLibrary.removeStudy} moved nothing of a study when a read of a recording's header or writer record failed at the look before the lock and not at the look under it, and the looks agree in all else (a scanner on Windows held a file for a moment): no other window's run is known to write it, so the sentence names the read and not a window (Cycle 0048 task 20). The removal's outcome line puts it after "Nothing was deleted."
 */
const STUDY_RECORDING_READ_CHANGED_MESSAGE =
  'Codebook could not read a recording of this study just now. Delete the study again.'

/**
 * What a removal changed on disk.
 * - `moved`: every file of the study is in the system Trash; `unreleasedLock` names the failure when the storage lock could not be released afterwards.
 * - `nothing-moved`: the removal failed and no path went to the Trash; a ledger it had rewritten is back to its bytes, or the cause says that it could not be written back. With `unconfirmedWriter` (and `otherUnconfirmedWriters`) when recordings of the study have writers this computer cannot confirm, each named by its host, its start and its place ({@link UnconfirmedWriter}).
 * - `partly-moved`: a step failed after at least one path went to the Trash; the study is still listed and a second removal finishes it. With `moveUnknown` when a path whose move the mover rejected could not be looked at afterwards: whether it went to the Trash is unknown.
 * Either failure carries `trashRefused` when the Trash itself refused a move, so the caller tells that from a refusal before any move.
 */
export type StudyRemoval =
  | { outcome: 'moved'; unreleasedLock?: string }
  | {
      outcome: 'nothing-moved' | 'partly-moved'
      cause: string
      /** Only for `nothing-moved` refused because recordings' writers may still run and this computer cannot confirm them ({@link UnconfirmedWriter}): one on another computer, or a live process of this computer that it cannot confirm as the writer: a process of another user whose start it cannot read, one that began, by the clock, after the recording, or, for a recording without its writer's record or with a record without the writer's start, a process of another user (its header's rule); or a recording whose header or writer record it could not read now (`unreadable`). The first of them, one on another computer before one of this computer; the caller asks the learner whether to move the study anyway, naming every one. */
      unconfirmedWriter?: UnconfirmedWriter
      /** With `unconfirmedWriter`, the writers of the study's other recordings that this computer cannot confirm, when there are more than one; the dialog names each of them too. `unconfirmedWriter` leads: one on another computer before one of this computer. */
      otherUnconfirmedWriters?: UnconfirmedWriter[]
      /** `true` when the Trash itself refused a move: the mover threw for a path, and the same entry (its device and inode from the look right before the move) is still at that path. Absent for every refusal before a move (another window's recording, a study of which nothing is left, a held storage lock), and for a path made again after its move. */
      trashRefused?: true
      /** Only for `partly-moved`: the mover threw for a path, and the look at it afterwards failed, so whether that path went to the Trash is unknown ({@link entryAfterRejectedMove}). The study counts as partly moved: the caller says that the state is unknown, and a second removal finishes what is left. */
      moveUnknown?: true
    }

/** Says whether a run of this machine may still write one recording directory, or holds it sealed until it has saved its study from a checkpoint taken after the seal, which makes it that run's reservation and no rest of a removed study ({@link recordingWriterOf}: `may-run`), as the caller's list or removal judges it. A recording sealed and released by its run ({@link isSealedRecordingReleased}) is no reservation. A recording whose writer this machine cannot confirm (one on another computer, or a live process of this computer that it cannot confirm as the writer: a process of another user whose start it cannot read, one that began, by the clock, after the recording, or, for a recording without its writer's record or with a record without the writer's start, a process of another user (its header's rule)) is no such reservation, nor is one whose header or writer record it could not read now (`unreadable`): the learner decides about it when they delete the study. */
type RecordingJudge = (recording: string) => Promise<boolean>

/**
 * Judges whether a run of this machine, this window's own included, may still write one recording directory or holds it sealed ({@link RecordingJudge}: {@link recordingWriterOf} with `counts` answers `may-run`); the predicate of the list ({@link LearningLibrary.entryWithoutArchive}); the removal derives the same answer from its one judgement ({@link LearningLibrary.writerVerdictsOf}).
 * @param recording - The recording directory.
 * @param starts - The process starts of the caller's list or removal ({@link ProcessStartsOfList}).
 * @returns `true` while such a run may still write it, and for a sealed recording that a run of another window of this machine holds until it has saved its study from a checkpoint taken after the seal; `false` for a recording sealed and released by its run ({@link isSealedRecordingReleased}: this window's own sealed recording is so at once), a writer that is gone (also a sealed recording's), one this computer cannot confirm, and one it could not read now (`unreadable`).
 * @example
 * await isReservedByRunHere('/…/recordings.v2/<id>', new Map()) // => true while another window of this machine records that run
 * await isReservedByRunHere('/…/recordings.v2/<id>', new Map()) // => true while that window holds the sealed recording, false once it saved the study after the seal
 */
async function isReservedByRunHere(
  recording: string,
  starts: ProcessStartsOfList,
): Promise<boolean> {
  return (
    (await recordingWriterOf(recording, 'counts', starts)).kind === 'may-run'
  )
}

/** What a removal found of the writer of one of the study's recordings before it took the storage lock ({@link LearningLibrary.writerVerdictsOf}): the look it judged from, whether a run of this machine, this window's own included, may still write it ({@link RecordingJudge}), and the writer of another window that may ({@link recordingWriterOf}). */
type RemovalWriterVerdict = {
  /** What one cheap look found right before the judgement ({@link lookAtRecording}), which the removal compares under its lock. */
  look: RecordingLook
  isReservedHere: boolean
  ofAnotherWindow: RecordingWriterOfDirectory
}

/**
 * Whether {@link LearningLibrary.removeStudy} keeps a study one of whose recordings has a writer this computer cannot confirm (`refuse`, the default), or moves it (`{ move }`): the learner's choice after that refusal, made in a dialog that names each such recording's host and start.
 * `move` names the writers the learner agreed to, as the refusal gave them. The removal moves the study only while its recordings have exactly those writers; a recording that appeared, or changed, since the dialog keeps the study, and the refusal names the writers anew.
 */
export type UnconfirmedWriterRule =
  'refuse' | { move: readonly UnconfirmedWriter[] }

/**
 * What the learner reads of a recording whose writer may still run and this computer cannot confirm ({@link UnconfirmedWriter} without its directory).
 * - `host` and `startedAt`: the host the recording names and the time it was started
 * - `place`: `another-computer` for a writer on another host, which this computer cannot probe; `this-computer` for a live process of this computer that has the writer's id and that this computer cannot confirm as the writer: one of another user whose start it cannot read, or one that began, by the clock, after the recording (another process that got the id, or the writer itself, run with other rights or seen after a step of the clock); for a recording without its writer's record, or with a record without the writer's start, also a process of another user, as its header's rule says; `unreadable`, without a host or a start, for a recording whose header or writer record stands and could not be read now (a scanner on Windows may hold it, or the file is damaged), which names no writer, so another window may still record it or still have to save its study ({@link recordingWriterOf}: `unreadable`, Cycle 0047 row 251)
 */
export type NamedUnconfirmedWriter =
  | {
      host: string
      startedAt: string
      place: 'another-computer' | 'this-computer'
    }
  | { place: 'unreadable' }

/** A recording whose writer may still run and this computer cannot confirm, as {@link LearningLibrary.removeStudy} answers it with its refusal, so the caller can ask the learner: what the learner reads of it ({@link NamedUnconfirmedWriter}) and its `directory`, which the learner's agreement names ({@link UnconfirmedWriterRule}). */
export type UnconfirmedWriter = NamedUnconfirmedWriter & { directory: string }

/** The writers the removal's cause and dialog name, at least one, in the order the learner reads them. */
export type NamedUnconfirmedWriters = readonly [
  NamedUnconfirmedWriter,
  ...NamedUnconfirmedWriter[],
]

/** The writers of a study's recordings that this computer cannot confirm, at least one, in the order the learner reads them: those on another computer first ({@link unconfirmedWriterRefusal}). */
export type UnconfirmedWriters = readonly [
  UnconfirmedWriter,
  ...UnconfirmedWriter[],
]

/**
 * Words why a removal moved nothing of a study whose recordings have writers this computer cannot confirm, for {@link StudyWriterUnconfirmedError}: the cause this API answers to its callers, after which an outcome line reads "Nothing was deleted." The editor shows it only when the writers changed after the learner's dialog; otherwise it asks the learner in a dialog whose detail begins with the same sentences ({@link unconfirmedWriterSentences}).
 * @param writers - The hosts the recordings name, their starts (ISO times) and the places of their writers.
 * @returns The sentences, with each start in this editor's local time.
 * @example unconfirmedWriterCause([{ host: 'laptop.home-network', startedAt: '2026-10-05T09:00:00.000Z', place: 'another-computer' }]) // => 'Its recording was started on laptop.home-network at 10/5/2026, 9:00:00 AM. Codebook cannot tell from this computer whether an editor window still records it or still has to save it.'
 */
function unconfirmedWriterCause(writers: NamedUnconfirmedWriters): string {
  return unconfirmedWriterSentences(unconfirmedWritersInLocalTime(writers))
}

/**
 * The refusal of a removal whose study has recordings whose writers may still run and this computer cannot confirm: a header names another host (a recording of 0.2.29.0, another format's recording of the same id, or one whose record of its writer could not be written), or a record names another machine, or a live process of this computer has a writer's id and is of another user whose start cannot be read, or began, by the clock, after the recording (for a record without the writer's start, judged as its header is), or a header or a record stands and could not be read now (`unreadable`). This computer cannot tell whether that run still records, or still has to save the study of a recording it has sealed ({@link isSealedRecordingReleased}) (a host name may also be its own earlier one, a clock step moves a computed start, and a writer run with other rights is another user's), so the learner decides; thrown by {@link LearningLibrary.refuseUnlessRemovable} and answered by {@link LearningLibrary.removeStudy} with the host, the start and the place.
 * @example throw new StudyWriterUnconfirmedError([{ host: 'laptop.home-network', startedAt: '2026-10-05T09:00:00.000Z', place: 'another-computer' }])
 */
class StudyWriterUnconfirmedError extends Error {
  /** Each such recording's host, start and place, in the order the learner reads them. */
  readonly writers: UnconfirmedWriters

  constructor(writers: UnconfirmedWriters) {
    super(unconfirmedWriterCause(writers))
    this.writers = writers
  }
}

/** The writer of another window that may still write one recording directory, with that directory ({@link LearningLibrary.writersOfOtherWindows}). */
type WriterOfRecording = { directory: string; writer: WriterOfAnotherWindow }

/**
 * Names the writers of other windows that this computer cannot confirm, for {@link LearningLibrary.refuseUnlessRemovable} once the plain refusal of a writer of this machine is ruled out: every such recording, so the learner agrees to each one that moves.
 * @param writers - The writers of the study's recordings that another window may still write, with their directories.
 * @returns Each such recording's directory, host, start and place, and for an `unreadable` recording its directory and that place alone; writers on another computer come first in the list. None when no writer is unconfirmed.
 * @example
 * unconfirmedWritersOf([{ directory, writer: { kind: 'on-another-host', host: 'laptop.home-network', createdAt } }]) // => [{ directory, host: 'laptop.home-network', startedAt: createdAt, place: 'another-computer' }]
 * unconfirmedWritersOf([{ directory, writer: { kind: 'unreadable' } }]) // => [{ directory, place: 'unreadable' }]
 */
function unconfirmedWritersOf(
  writers: WriterOfRecording[],
): UnconfirmedWriter[] {
  return writers
    .flatMap(({ directory, writer }): UnconfirmedWriter[] => {
      if (writer.kind === 'may-run') return []
      // A recording that could not be read names no host and no start.
      if (writer.kind === 'unreadable')
        return [{ directory, place: 'unreadable' }]
      return [
        {
          directory,
          host: writer.host,
          startedAt: writer.createdAt,
          place:
            writer.kind === 'on-another-host'
              ? 'another-computer'
              : 'this-computer',
        },
      ]
    })
    .sort(
      (one, other) =>
        Number(one.place !== 'another-computer') -
        Number(other.place !== 'another-computer'),
    )
}

/**
 * Says whether the writers the learner agreed to are exactly the writers the removal finds under its lock; called by {@link LearningLibrary.refuseUnlessRemovable} for the learner's `move`.
 * @param found - The unconfirmed writers found under the lock.
 * @param agreed - The writers the learner's dialog named.
 * @returns `true` when both name the same recordings, each with the same host, start and place (an `unreadable` one with that place alone), in any order; `false` when a recording appeared, went, or changed since the dialog.
 * @example isSameWriterSet(found, agreed) // => false when a writer changed after the learner agreed
 */
function isSameWriterSet(
  found: readonly UnconfirmedWriter[],
  agreed: readonly UnconfirmedWriter[],
): boolean {
  const keys = (writers: readonly UnconfirmedWriter[]): string[] =>
    writers
      .map((writer) =>
        JSON.stringify(
          writer.place === 'unreadable'
            ? [writer.directory, writer.place]
            : [writer.directory, writer.host, writer.startedAt, writer.place],
        ),
      )
      .sort()
  return JSON.stringify(keys(found)) === JSON.stringify(keys(agreed))
}

/**
 * Says whether two looks at one recording ({@link lookAtRecording}) found the same: the seal, the header's writer (its process id) and creation time, the writer record's presence, and whether a read may have failed ({@link RecordingLook.mayHaveFailedRead}); for {@link LearningLibrary.verdictUnderLock}, which refuses a removal when another window's start may have changed the recording between them.
 * A seal that came between the two looks keeps them the same: the writer that sealed it is the one judged before, and its run still holds the recording until it has saved its study from a checkpoint taken after the seal ({@link isSealedRecordingReleased}).
 * A read that may have failed in one look and not in the other makes them differ (Cycle 0047 row 251): a header or a record that a look proved absent and the other could not read may be a start's that came between them, and one the learner was asked about as `unreadable` may name a writer now.
 * @param before - The look before the storage lock.
 * @param now - The look under it.
 * @returns `true` when all five agree, or when only a seal came since.
 * @example isSameRecordingLook({ isSealed: false, hasWriterRecord: false }, { isSealed: false, header, hasWriterRecord: true }) // => false: a start wrote the header and the record meanwhile
 */
function isSameRecordingLook(
  before: RecordingLook,
  now: RecordingLook,
): boolean {
  return (
    (before.isSealed === now.isSealed || now.isSealed) &&
    before.hasWriterRecord === now.hasWriterRecord &&
    before.header?.owner.pid === now.header?.owner.pid &&
    before.header?.createdAt === now.header?.createdAt &&
    before.mayHaveFailedRead === now.mayHaveFailedRead
  )
}

/**
 * Says whether two looks at one recording differ only because a read that failed in the look before the lock does not fail in the look under it; for {@link LearningLibrary.verdictUnderLock}, which then words the refusal as a read that changed and not as another window's start.
 * What a failed read hid from the first look is left out of the comparison: the header and the record's presence when the header's read failed (the look has neither), the record's presence when the record's read failed. The seal and what the first look did see (the header's writer and creation time) are still compared, so a header that changed, or a file that appeared where none stood, is another window's.
 * @param before - The look before the storage lock.
 * @param now - The look under it.
 * @returns `true` when `before` may have failed a read, `now` may not, and nothing the first look saw differs; `false` otherwise, also when no read failed before the lock or one fails only under it.
 * @example isSameApartFromFailedRead({ isSealed: false, hasWriterRecord: false, mayHaveFailedRead: true }, { isSealed: false, header, hasWriterRecord: true, mayHaveFailedRead: false }) // => true: the header's read failed before the lock and passes under it
 */
function isSameApartFromFailedRead(
  before: RecordingLook,
  now: RecordingLook,
): boolean {
  if (!before.mayHaveFailedRead || now.mayHaveFailedRead) return false
  // A seal that came between the looks keeps them the same, as in {@link isSameRecordingLook}.
  const isSealSame = before.isSealed === now.isSealed || now.isSealed
  // The header's read failed: the first look has no header and no record to compare.
  if (before.header === undefined) return isSealSame
  // The record's read failed: only the header the first look read is compared.
  return (
    isSealSame &&
    before.header.owner.pid === now.header?.owner.pid &&
    before.header.createdAt === now.header?.createdAt
  )
}

/** The {@link RemovalWriterVerdict} of each recording directory of a study. */
type RemovalWriterVerdicts = Map<string, RemovalWriterVerdict>

/** A writer of another window that may still write a study's recording ({@link LearningLibrary.writersOfOtherWindows}): one of this machine (`may-run`), or one this computer cannot confirm (`on-another-host`, `unconfirmed-here`, and `unreadable` for a recording whose header or record could not be read now). */
type WriterOfAnotherWindow = Extract<
  RecordingWriterOfDirectory,
  { kind: 'may-run' | 'on-another-host' | 'unconfirmed-here' | 'unreadable' }
>

/**
 * Says whether the writer the removal found for a recording under its lock is one of another window that may still write it ({@link WriterOfAnotherWindow}); called by {@link LearningLibrary.writersOfOtherWindows} for each recording of a study.
 * @param writer - The writer of one recording ({@link recordingWriterOf}).
 * @returns `true` for a writer of this machine that may still run (`may-run`), one this computer cannot confirm (`on-another-host`, `unconfirmed-here`) and a recording whose header or record could not be read now (`unreadable`), each of which keeps the study or makes Delete ask first; `false` for a recording that is finished, whose writer is gone, or that this window leaves to itself (`left-to-caller`).
 * @example isWriterOfAnotherWindow({ kind: 'gone', createdAt: '2026-10-05T09:00:00.000Z' }) // => false
 */
const isWriterOfAnotherWindow = (writer: RecordingWriterOfDirectory) =>
  writer.kind === 'may-run' ||
  writer.kind === 'on-another-host' ||
  writer.kind === 'unconfirmed-here' ||
  writer.kind === 'unreadable'

/** What {@link LearningLibrary.removeStudy} has changed so far, read when a step fails to tell `nothing-moved` from `partly-moved`. @example const changes: StudyRemovalChanges = { movedPathCount: 0 } */
type StudyRemovalChanges = {
  /** Paths that went to the system Trash. */
  movedPathCount: number
  /** The ledger's bytes before this removal rewrote it; absent while the ledger is untouched, `null` when the rewrite created the repository ledger file (it was projected from a historical file). */
  ledgerBytesBefore?: Buffer | null
  /** Set when the mover threw for a path at which the same entry is still in place: the Trash itself refused it. */
  trashRefused?: true
  /** Set when the mover threw for a path that could not be looked at afterwards: whether it moved is unknown. */
  moveUnknown?: true
}

/** The format of a study that has an archive: a known format, or `newer` for one this Codebook does not know yet. */
type ArchiveFormat = Exclude<
  StudyCatalogEntry['format'],
  'node-test-history' | 'archive-missing'
>

/** One study of the library directory as {@link LearningLibrary.entries} lists it: its id, the path, the format and the format number of its newest archive. */
type LibraryEntry = {
  id: string
  path: string
  format: ArchiveFormat
  version: number
}

/** The paths of one study under the library directory by kind, as {@link LearningLibrary.studyPaths} finds them. */
type StudyPaths = Awaited<ReturnType<LearningLibrary['studyPaths']>>

/** The stat of a bounded regular archive, as {@link LearningLibrary.archiveStat} reads it. */
type ArchiveStat = Awaited<ReturnType<LearningLibrary['archiveStat']>>

/** Staged archive and catalog metadata produced by {@link LearningLibrary.prepareStudyUnderLock} before writing `<studyId>.commit.json`. */
export interface StagedStudyCommit {
  study: RetainedStudy
  archiveFile: string
  stagedArchiveFile: string
  archiveHash: string
  archiveByteLength: number
  metadataFile: string
  stagedMetadataFile: string
  metadataHash: string
}

/** Retains learner choices and bounded sealed studies across editor restarts without restoring runtime authority. @example const library = new LearningLibrary(directory, workspaceKey) */
/** Maps a preview {@link RetainedStudy} object to its atomic commit handler when invoked through {@link LearningLibrary.saveStudy}, preserving `LearningLibrary.prototype.saveStudy` test hooks without bypassing atomic checkpoint commits. */
const atomicSaveStudyHandlers = new WeakMap<
  RetainedStudy,
  () => Promise<void>
>()

/**
 * Runs an atomic study-checkpoint commit through `library.saveStudy(previewArchive, checkpoint)` so prototype mocks on `LearningLibrary.prototype.saveStudy` still intercept every checkpoint while real calls execute the atomic commit callback.
 * @param library - Target learning library.
 * @param previewArchive - Preview study passed to `saveStudy`.
 * @param checkpoint - Seal and recording directory options forwarded to `saveStudy`.
 * @param commit - Atomic commit callback executed once real `saveStudy` is entered.
 */
export async function runAtomicSaveStudy(
  library: LearningLibrary,
  previewArchive: RetainedStudy,
  checkpoint: {
    isTakenAfterSealedStop?: boolean
    recordingDirectory?: string
  },
  commit: () => Promise<void>,
): Promise<void> {
  atomicSaveStudyHandlers.set(previewArchive, commit)
  try {
    await library.saveStudy(previewArchive, checkpoint)
  } finally {
    atomicSaveStudyHandlers.delete(previewArchive)
  }
}

export class LearningLibrary {
  private writes: Promise<unknown> = Promise.resolve()
  /** Active lock-held operations that bypass `this.writes` to avoid deadlocking a caller that already holds the storage lock; awaited only by {@link flush}. */
  private readonly lockHeldWrites = new Set<Promise<unknown>>()
  /**
   * @param directory - The private directory that holds this workspace's learning.
   * @param workspaceKey - The hash of the workspace the learning belongs to.
   * @param capacity - Reads the Saved Study Limit setting at each admission.
   * @param removalAvailability - Reads at each refused save whether this window can remove a saved study, so the refusal names a removal only while one can work here.
   * @param savedHistoryCount - Counts the node histories that take places of the same limit, up to the given number; the default counts none.
   * @example new LearningLibrary(directory, workspaceKey, () => 64, () => service.studyRemovalAvailability)
   */
  constructor(
    readonly directory: string,
    readonly workspaceKey: WorkspaceKey,
    private readonly capacity: () => unknown = () => undefined,
    private readonly removalAvailability: () => StudyRemovalAvailability = () =>
      'available',
    /** Counts the histories (test and server) that share the saved-study limit, up to the given number; read at each admission so a browser save counts every kind. */
    private readonly savedHistoryCount: (
      places: number,
    ) => Promise<number> = async () => 0,
  ) {}

  /** Resolves the current admission limit when another workspace-bound learner artifact is reserved. @example library.storageLimit() */
  storageLimit(): number {
    return savedStudyLimit(this.capacity())
  }

  /** Lists bounded sidecars without reading image blobs; incomplete catalog writes and pointer-only commits remain visible, and so does what is left of a study whose archive is gone ({@link entriesWithoutArchive}), as an entry that cannot be opened. @example await library.list() */
  async list(): Promise<StudyCatalogEntry[]> {
    const names = await this.libraryNames(),
      entries = await this.entriesWithPointers(names)
    const catalog = (
      await Promise.all(entries.map((entry) => this.catalogEntryOf(entry)))
    ).filter((entry): entry is StudyCatalogEntry => entry !== undefined)
    return [
      ...catalog,
      ...(await this.entriesWithoutArchive(names, entries, new Map())),
    ].sort((left, right) => right.savedAt.localeCompare(left.savedAt))
  }

  /** Reads one catalog entry consistently, resolving `<id>.commit.json` when present or verifying canonical archive/metadata stat stability. */
  private async catalogEntryOf(
    entry: LibraryEntry,
  ): Promise<StudyCatalogEntry | undefined> {
    if (entry.format === 'newer') {
      const stat =
        (await this.archiveStatIfPresent(entry.path)) ??
        (await this.optionalStat(commitPointerPath(this.directory, entry.id)))
      return stat
        ? this.newerEntry(entry.id, stat.mtime, entry.version)
        : undefined
    }
    try {
      return await readWithCommitConsistency({
        learningDirectory: this.directory,
        studyId: entry.id,
        workspaceKey: this.workspaceKey,
        resolvePaths: async () => {
          const storage = STUDY_STORAGE_FORMATS.find(
            (format) => format.version === entry.version,
          )
          return {
            archivePath: entry.path,
            auxPath: storage?.metadataSuffix
              ? join(this.directory, `${entry.id}${storage.metadataSuffix}`)
              : undefined,
          }
        },
        readFromPointer: (pointer) =>
          this.catalogEntryFromPointer(entry, pointer),
        readCanonical: async () => {
          const stat = await this.archiveStatIfPresent(entry.path)
          if (!stat) return undefined
          const unread = this.entryListedUnread(entry, stat)
          if (unread) return unread
          try {
            const metadata = await this.readMetadata(entry.id, entry.version)
            this.assertArchiveUnchanged(metadata.archive, stat)
            return {
              id: entry.id,
              profile: metadata.profile,
              savedAt: metadata.savedAt,
              format: entry.format,
              metadata: 'validated' as const,
              outcome: metadata.finalOutcome,
            }
          } catch (error) {
            return this.entryWithoutCheckpoint(entry, stat, error)
          }
        },
      })
    } catch (error) {
      const stat =
        (await this.archiveStatIfPresent(entry.path).catch(() => undefined)) ??
        (await this.optionalStat(
          commitPointerPath(this.directory, entry.id),
        ).catch(() => undefined))
      if (!stat) return undefined
      return this.entryWithoutCheckpoint(entry, stat, error)
    }
  }

  /** Builds a `newer` catalog entry from an active commit pointer without reading or hashing its archive bytes. */
  private async newerPointerCatalogEntry(
    studyId: StudyId,
    pointer: StudyCommitPointer,
  ): Promise<StudyCatalogEntry> {
    const stat =
      (await this.optionalStat(join(this.directory, pointer.archiveFile))) ??
      (await this.optionalStat(
        join(this.directory, pointer.stagedArchiveFile),
      )) ??
      (await this.optionalStat(commitPointerPath(this.directory, studyId)))
    return this.newerEntry(
      studyId,
      stat ? stat.mtime : new Date(0),
      pointer.studyVersion,
    )
  }

  /** Builds a catalog entry directly from an active `<studyId>.commit.json` pointer using the shared member resolver, never reading full bytes of a newer-format study. */
  private async catalogEntryFromPointer(
    entry: LibraryEntry,
    pointer: StudyCommitPointer,
  ): Promise<StudyCatalogEntry> {
    await this.assertPointerDoesNotDowngrade(entry.id, pointer.studyVersion)
    const storage = STUDY_STORAGE_FORMATS.find(
      (format) => format.version === pointer.studyVersion,
    )
    if (!storage) return this.newerPointerCatalogEntry(entry.id, pointer)
    const archiveMember = await resolveCommitMember(
      join(this.directory, pointer.archiveFile),
      join(this.directory, pointer.stagedArchiveFile),
      pointer.archiveHash,
      MAX_STUDY_ARCHIVE_BYTES,
    )
    if (archiveMember.bytes.length !== pointer.archiveByteLength)
      throw new EvidenceIntegrityError(
        'Committed study archive byte length disagrees with its commit pointer.',
      )
    const format: ArchiveFormat = storage.format
    const pointerEntry: LibraryEntry = {
      id: entry.id,
      path: archiveMember.path,
      format,
      version: pointer.studyVersion,
    }
    const unread = this.entryListedUnread(pointerEntry, archiveMember.stat)
    if (unread) return unread
    const archiveStudy = decodePointerArchive(
      archiveMember.bytes,
      entry.id,
      this.workspaceKey,
      storage.version,
    )
    // Enforce same-format checkpoint ancestry on staged pointer reads so a stale rollback pointer rejected by recovery cannot be listed as validated.
    if (archiveMember.source === 'staged') {
      await assertAdvancesExistingCanonicalArchive(
        this.directory,
        entry.id,
        this.workspaceKey,
        pointer.archiveHash,
        archiveStudy,
      )
    }
    if (
      !pointer.metadataFile ||
      !pointer.stagedMetadataFile ||
      !pointer.metadataHash
    )
      return this.entryWithoutCheckpoint(
        pointerEntry,
        archiveMember.stat,
        new Error('Commit pointer lacks catalog metadata.'),
      )
    // Keep member resolution outside the metadata-error catch so concurrent pointer-unlink drift retries via `readWithCommitConsistency`.
    const metaMember = await resolveCommitMember(
      join(this.directory, pointer.metadataFile),
      join(this.directory, pointer.stagedMetadataFile),
      pointer.metadataHash,
      STUDY_METADATA_LIMIT_BYTES,
    )
    try {
      const metadata = assertPointerMetadataMatchesArchive({
        metadataBytes: metaMember.bytes,
        studyId: entry.id,
        workspaceKey: this.workspaceKey,
        studyVersion: pointer.studyVersion,
        archiveHash: pointer.archiveHash,
        archiveByteLength: pointer.archiveByteLength,
        archiveMtimeMs: archiveMember.stat.mtimeMs,
        stagedStudy: archiveStudy,
      })
      return {
        id: entry.id,
        profile: metadata.profile,
        savedAt: metadata.savedAt,
        format,
        metadata: 'validated',
        outcome: metadata.finalOutcome,
      }
    } catch (error) {
      return this.entryWithoutCheckpoint(
        pointerEntry,
        archiveMember.stat,
        error,
      )
    }
  }

  /**
   * Lists what is left of the studies that have no archive any more, so that their files stay reachable from Saved studies and nothing takes a place of the saved study limit that no list shows; called by {@link list} with its one reading of the library directory.
   * Such a study is found by a catalog sidecar in the library directory or by a recording directory in a recording root, as after the learner removed a study's files by hand and left some. It cannot be opened, repaired or counted as a saved study; {@link studyFiles} names its files and {@link removeStudy} moves them.
   * @param names - The file names of the library directory.
   * @param kept - The studies that have an archive, which are listed by it.
   * @param starts - The process starts of this list, shared by the judgements of the recordings' writers, so each writer's process is asked once ({@link ProcessStartsOfList}).
   * @returns One entry a study without an archive of which something is left ({@link isLeftWithoutArchive}), in the order the studies were found; a study that cannot be inspected is left out, so it never hides the saved studies.
   * @example await this.entriesWithoutArchive(['<id>.study.meta.v3.json'], [], new Map()) // => [{ id, savedAt, format: 'archive-missing', metadata: 'unavailable', outcome: 'Archive missing; remaining files kept' }]
   */
  private async entriesWithoutArchive(
    names: string[],
    kept: LibraryEntry[],
    starts: ProcessStartsOfList,
  ): Promise<StudyCatalogEntry[]> {
    const keptIds = new Set(kept.map((entry) => entry.id))
    // A study with an archive, also one of a newer format, is listed by its archive.
    const candidates = [
      ...new Set([
        ...this.sidecarStudyIds(names),
        ...(await this.recordedStudyIds()),
      ]),
    ].filter((id) => !keptIds.has(id))
    // The candidates are looked at together; their order is kept.
    const left = await Promise.all(
      candidates.map((id) =>
        this.entryWithoutArchive(id, starts).catch(() => undefined),
      ),
    )
    return left.filter((entry) => entry !== undefined)
  }

  /**
   * Finds the studies a catalog sidecar in the library directory belongs to; called by {@link entriesWithoutArchive}.
   * @param names - The file names of the library directory.
   * @returns The study id of every file named like a catalog sidecar of a known format; a file whose prefix is no study id is nobody's and is left out.
   * @example this.sidecarStudyIds(['<id>.study.meta.v3.json', 'x.study.meta.v3.json']) // => ['<id>']
   */
  private sidecarStudyIds(names: string[]): string[] {
    // A step-understanding file, the figures of a summary and the learner's place are sidecars of their study too: left without an archive they are the rest of a study.
    const suffixes = [
      ...STUDY_STORAGE_FORMATS.flatMap((format) =>
        format.metadataSuffix ? [format.metadataSuffix] : [],
      ),
      STEP_UNDERSTANDING_STUDY_SUFFIX,
      STUDY_FIGURES_SUFFIX,
      PLAYBACK_PLACE_SUFFIX,
    ]
    return names.flatMap((name) => {
      const suffix = suffixes.find((candidate) => name.endsWith(candidate))
      return suffix ? this.studyIdNamed(name.slice(0, -suffix.length)) : []
    })
  }

  /** Reads a name as a study id, for the names of sidecars and recording folders that {@link entriesWithoutArchive} looks at. @example this.studyIdNamed('x') // => [], and ['<id>'] for a study id */
  private studyIdNamed(name: string): string[] {
    const parsedId = studyIdSchema.safeParse(name)
    return parsedId.success ? [parsedId.data] : []
  }

  /**
   * Finds the studies that have a recording directory in a recording root; called by {@link entriesWithoutArchive}.
   * @returns The study id of every folder named like one in every recording root ({@link recordedStudyIdsIn}).
   * @example await this.recordedStudyIds() // => ['<id>'] beside '/…/recordings.v2/<id>'
   */
  private async recordedStudyIds(): Promise<string[]> {
    const ids: string[] = []
    for (const storage of RECORDING_STORAGE_FORMATS)
      ids.push(
        ...(await this.recordedStudyIdsIn(
          join(this.directory, storage.directory),
        )),
      )
    return ids
  }

  /**
   * Finds the studies that have a recording directory in one recording root; called by {@link recordedStudyIds} for the root of every recording format.
   * @param root - The recording root.
   * @returns The study id of every folder of the root that is named like one. A root that is absent, replaced by a link or cannot be read gives none, and so does an entry that is no folder.
   * @example await this.recordedStudyIdsIn('/…/recordings.v2') // => ['<id>']
   */
  private async recordedStudyIdsIn(root: string): Promise<string[]> {
    // Only a real directory is read: a listing would follow a link that replaced the root.
    const stat = await this.optionalStat(root).catch(() => undefined)
    if (!stat?.isDirectory()) return []
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    return entries
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => this.studyIdNamed(entry.name))
  }

  /**
   * Builds the catalog entry of one study without an archive of which something is left; called by {@link entriesWithoutArchive} for every study a sidecar or a recording directory names.
   * @param id - The validated study id.
   * @param starts - The process starts of the caller's list ({@link ProcessStartsOfList}).
   * @returns The entry with `format: 'archive-missing'` and `metadata: 'unavailable'`, which has no reason: nothing Retry storage does brings the archive back. Its saved time is the latest modification of what is left. `undefined` when nothing is left that makes the study one ({@link isLeftWithoutArchive}).
   * @throws When a path of the study cannot be inspected.
   * @example (await this.entryWithoutArchive(id, new Map()))?.outcome // => 'Archive missing; remaining files kept'
   */
  private async entryWithoutArchive(
    id: string,
    starts: ProcessStartsOfList,
  ): Promise<StudyCatalogEntry | undefined> {
    const paths = await this.studyPaths(id, undefined)
    // A recording whose writer this computer cannot confirm (on another computer, or a process of this computer it cannot confirm as the writer), or that it could not read now, is listed: the learner reaches the dialog about it with Delete.
    const isLeft = await this.isLeftWithoutArchive(paths, (recording) =>
      isReservedByRunHere(recording, starts),
    )
    if (!isLeft) return undefined
    const modified = await Promise.all(
      [...paths.recordings, ...paths.sidecars].map((path) => lstat(path)),
    )
    return {
      id,
      savedAt: new Date(
        Math.max(...modified.map((stat) => stat.mtimeMs)),
      ).toISOString(),
      format: 'archive-missing',
      metadata: 'unavailable',
      outcome: 'Archive missing; remaining files kept',
    }
  }

  /**
   * Says whether the paths of a study are what is left of a saved study without its archive, which is listed ({@link entriesWithoutArchive}) and may be removed ({@link removeStudy}).
   * A catalog sidecar is written only after an archive, so one without an archive is always such a rest. A recording directory alone is one unless a run of this machine may still write it or holds it sealed ({@link RecordingJudge}): the recording of a run of another window belongs to that run until the run has saved its study from a checkpoint taken after the seal; only then is it sealed and released by its run ({@link isSealedRecordingReleased}), as this window's own sealed recording is at once (this window lists it by its own run state). A recording whose writer this machine cannot confirm (a run on another computer, which it cannot probe, or a live process of this computer it cannot confirm as the writer: one of another user whose start it cannot read, or one that began, by the clock, after the recording), or whose header or writer record it could not read now, is such a rest too, and Delete asks the learner about it ({@link removeStudy}).
   * The list and the removal ask the same question: the list with {@link recordingWriterOf} for every candidate, the removal with what it judged before its lock ({@link isReservedHereUnderLock}).
   * @param paths - The study's paths as {@link studyPaths} found them.
   * @param isReservedHere - Says whether a run of this machine may still write one recording directory ({@link RecordingJudge}).
   * @returns `true` when no archive is left and a sidecar, or a recording no run of this machine may still write or holds sealed, is; `false` for a study with an archive, for one of which nothing is left, and for one that has only recordings a run of this machine may still write or holds sealed.
   * @example
   * await this.isLeftWithoutArchive({ recordings: ['/…/recordings.v2/<id>'], playback: [], sidecars: [], archives: [] }, judge) // => true once that recording is sealed and released by its run
   * await this.isLeftWithoutArchive({ recordings: ['/…/recordings.v2/<id>'], playback: [], sidecars: [], archives: [] }, judge) // => false while a run of another window of this machine holds it sealed, its study not saved after the seal
   */
  private async isLeftWithoutArchive(
    paths: StudyPaths,
    isReservedHere: RecordingJudge,
  ): Promise<boolean> {
    if (paths.archives.length) return false
    return (
      paths.sidecars.length > 0 ||
      this.hasRecordingNoRunHereHolds(paths.recordings, isReservedHere)
    )
  }

  /** Says whether one of a study's recording directories is no reservation of a run of this machine: sealed and released by its run ({@link isSealedRecordingReleased}), abandoned (its writer gone, also a sealed recording's), with a writer this machine cannot confirm (on another computer, or a process of this computer it cannot confirm as the writer), or unread now (`unreadable`); a sealed recording that a run of this machine holds until it has saved its study from a checkpoint taken after the seal is a reservation. Asked by {@link isLeftWithoutArchive} for a study that has neither an archive nor a sidecar. @example await this.hasRecordingNoRunHereHolds(['/…/recordings.v2/<id>'], judge) // => true once that recording is sealed and released by its run; false while that run holds it sealed */
  private async hasRecordingNoRunHereHolds(
    recordings: string[],
    isReservedHere: RecordingJudge,
  ): Promise<boolean> {
    for (const recording of recordings)
      if (!(await isReservedHere(recording))) return true
    return false
  }

  /**
   * Finds the writers of other editor windows that may still write a study's recording directories, as the removal judged them ({@link writerOfAnotherWindowUnderLock}); this process's own recordings are left to this window, which removes no study whose run has not stopped. Asked by {@link refuseUnlessRemovable} before the first move, which lets a writer of this machine that may still run (`may-run`) win over every writer this machine cannot probe.
   * @param recordings - The study's recording directories.
   * @param verdicts - What {@link writerVerdictsOf} found before the lock.
   * @returns The writer of each recording that another window may still write (`may-run`, `on-another-host`, `unconfirmed-here`, `unreadable`), with the recording's directory, in the order of the recordings; none when no other window may write any of them.
   * @example await this.writersOfOtherWindows(['/…/recordings.v2/<id>'], verdicts) // => [{ directory: '/…/recordings.v2/<id>', writer: { kind: 'may-run', createdAt } }] while another window of this machine records that run
   */
  private async writersOfOtherWindows(
    recordings: string[],
    verdicts: RemovalWriterVerdicts,
  ): Promise<WriterOfRecording[]> {
    const writers = await Promise.all(
      recordings.map(async (directory) => ({
        directory,
        writer: await this.writerOfAnotherWindowUnderLock(directory, verdicts),
      })),
    )
    return writers.flatMap(({ directory, writer }): WriterOfRecording[] =>
      isWriterOfAnotherWindow(writer) ? [{ directory, writer }] : [],
    )
  }

  /**
   * Judges the writers of a study's recordings before its removal takes the storage lock; called by {@link removeStudy}.
   * Why before: a judgement can ask the system for a process's start (a PowerShell of up to {@link PROCESS_START_QUERY_TIMEOUT_MS} on Windows), and while this window holds the lock, another window's write (a recording's start, an archive's save, a playback position) is refused at once, not queued ({@link withStorageLock}). Each recording is looked at once and judged once from that look, which its verdict keeps and the removal compares under its lock ({@link verdictUnderLock}).
   * The one judgement leaves this window's own recording to it (`ignored`); whether a run of this machine may still write a recording follows from it, since `counts` differs only there (`may-run` where `ignored` answers `left-to-caller`).
   * @param identity - The validated study id.
   * @returns For each recording directory of the study: the look, whether a run of this machine, this window's own included, may still write it, and the writer of another window that may still write it ({@link recordingWriterOf} with `ignored`).
   * @example await this.writerVerdictsOf(study.id) // => Map { '/…/recordings.v2/<id>' => { look, isReservedHere: true, ofAnotherWindow: { kind: 'may-run', createdAt } } } while another window records that run
   */
  private async writerVerdictsOf(
    identity: string,
  ): Promise<RemovalWriterVerdicts> {
    const starts: ProcessStartsOfList = new Map()
    const verdicts: RemovalWriterVerdicts = new Map()
    for (const recording of await this.recordingPaths(identity)) {
      const look = await lookAtRecording(recording)
      const ofAnotherWindow = await recordingWriterOf(
        recording,
        'ignored',
        starts,
        look,
      )
      verdicts.set(recording, {
        look,
        // This window's own recording is a run's reservation as well as another window's.
        isReservedHere:
          ofAnotherWindow.kind === 'may-run' ||
          ofAnotherWindow.kind === 'left-to-caller',
        ofAnotherWindow,
      })
    }
    return verdicts
  }

  /**
   * Gives a recording's verdict under the storage lock, after one look again and no question to the system: a sealed recording that its run has released ({@link isSealedRecordingReleased}), by a look that proves its header or its writer record absent, has no writer; one whose header or record that look may have failed to read (Cycle 0047 row 239) is compared with the look before the lock like any other, which a look that may have failed differs from unless it may have failed too, and then its verdict was never `finished` (Cycle 0047 row 251); one sealed since the judgement that its run still holds for the save of a checkpoint of its study taken after the seal keeps the verdict of the writer that sealed it; one whose header (its writer and creation time) or writer record changed since, or that appeared since, may have just been started by another window, which the removal does not move; called by {@link isReservedHereUnderLock} and {@link writerOfAnotherWindowUnderLock}.
   * @param recording - The recording directory.
   * @param verdicts - What {@link writerVerdictsOf} found before the lock.
   * @returns `sealed` for a sealed recording its run has released; the verdict found before the lock while the look is the same, or only a seal came since.
   * @throws
   * - "Another editor window has not finished recording and saving this study. …" ({@link STUDY_RECORDED_BY_ANOTHER_WINDOW_MESSAGE}) for a recording that appeared, or whose header or writer record changed, since the judgement; nothing has moved then
   * - "Codebook could not read a recording of this study just now. …" ({@link STUDY_RECORDING_READ_CHANGED_MESSAGE}) when the two looks differ only because a read that may have failed in the look before the lock does not under it, also where that read hid the header or the writer record from the first look ({@link isSameApartFromFailedRead})
   * @example await this.verdictUnderLock('/…/recordings.v2/<id>', verdicts) // => 'sealed' once that recording is sealed and its study saved
   */
  private async verdictUnderLock(
    recording: string,
    verdicts: RemovalWriterVerdicts,
  ): Promise<RemovalWriterVerdict | 'sealed'> {
    const now = await lookAtRecording(recording)
    // A sealed recording that a run of another window still holds for the save of a checkpoint of its study taken after the seal keeps that writer's verdict.
    if (now.isSealed && isSealedRecordingReleased(now)) return 'sealed'
    const before = verdicts.get(recording)
    // A recording that appeared since the judgement may have just been begun by another window.
    if (!before) throw new Error(STUDY_RECORDED_BY_ANOTHER_WINDOW_MESSAGE)
    if (isSameRecordingLook(before.look, now)) return before
    // Looks that differ only because a read that failed before no longer fails name no other window's run: the read is what changed, also where it hid the header or the record from the first look. A file that appeared since (a read failing now that did not before), and a header that changed, may be another window's start.
    throw new Error(
      isSameApartFromFailedRead(before.look, now)
        ? STUDY_RECORDING_READ_CHANGED_MESSAGE
        : STUDY_RECORDED_BY_ANOTHER_WINDOW_MESSAGE,
    )
  }

  /**
   * Answers under the storage lock whether a run of this machine may still write one recording ({@link RecordingJudge}), from the verdict found before the lock ({@link verdictUnderLock}); called by {@link refuseUnlessRemovable} for a study without an archive, with the question the list asks ({@link isLeftWithoutArchive}).
   * @param recording - The recording directory.
   * @param verdicts - What {@link writerVerdictsOf} found before the lock.
   * @returns `false` for a recording sealed and released by its run ({@link isSealedRecordingReleased}); the verdict found before the lock for any other, also for a recording sealed since that its run still holds until it has saved its study from a checkpoint taken after the seal.
   * @throws What {@link verdictUnderLock} throws for a recording that changed or appeared since the judgement.
   * @example
   * await this.isReservedHereUnderLock('/…/recordings.v2/<id>', verdicts) // => false once that recording is sealed and released by its run
   * await this.isReservedHereUnderLock('/…/recordings.v2/<id>', verdicts) // => true, the verdict before the lock, while another window of this machine holds it sealed
   */
  private async isReservedHereUnderLock(
    recording: string,
    verdicts: RemovalWriterVerdicts,
  ): Promise<boolean> {
    const verdict = await this.verdictUnderLock(recording, verdicts)
    return verdict !== 'sealed' && verdict.isReservedHere
  }

  /**
   * Answers under the storage lock which writer of another window may still write one recording, from the verdict found before the lock ({@link verdictUnderLock}); called by {@link writersOfOtherWindows}.
   * @param recording - The recording directory.
   * @param verdicts - What {@link writerVerdictsOf} found before the lock.
   * @returns `finished` for a recording sealed and released by its run ({@link isSealedRecordingReleased}); the verdict found before the lock for any other, also for a recording sealed since that its run still holds until it has saved its study from a checkpoint taken after the seal.
   * @throws What {@link verdictUnderLock} throws for a recording that changed or appeared since the judgement.
   * @example
   * await this.writerOfAnotherWindowUnderLock('/…/recordings.v2/<id>', verdicts) // => { kind: 'finished' } once that recording is sealed and released by its run
   * await this.writerOfAnotherWindowUnderLock('/…/recordings.v2/<id>', verdicts) // => { kind: 'may-run', createdAt } while another window of this machine holds it sealed
   */
  private async writerOfAnotherWindowUnderLock(
    recording: string,
    verdicts: RemovalWriterVerdicts,
  ): Promise<RecordingWriterOfDirectory> {
    const verdict = await this.verdictUnderLock(recording, verdicts)
    return verdict === 'sealed' ? { kind: 'finished' } : verdict.ofAnotherWindow
  }

  /**
   * Refuses the removal of a study before its first move; called by {@link removeStudy} under the storage lock, with the writers it judged before it ({@link writerVerdictsOf}).
   * @param paths - The study's paths as {@link studyPaths} found them.
   * @param verdicts - The writers of the study's recordings, as judged before the lock.
   * @param unconfirmedWriterRule - Whether a recording whose writer this computer cannot confirm keeps the study (`refuse`) or moves with it (`{ move }`, the learner's choice after the refusal, which names the writers they agreed to).
   * @throws
   * - {@link StudyArchiveUnavailableError} for an id that names no study: no archive, and nothing left of one ({@link isLeftWithoutArchive}), as for an id of which nothing is left or only a recording that may still be written
   * - "Another editor window has not finished recording and saving this study. …" ({@link STUDY_RECORDED_BY_ANOTHER_WINDOW_MESSAGE}) while a run of another window of this machine may still write one of its recordings, or holds its finished one until it has saved the study ({@link writersOfOtherWindows}): that window would fail its next append, or save the study without its recording, and save the archive again
   * - {@link StudyWriterUnconfirmedError} with `refuse` while one of its recordings has a writer this computer cannot confirm (`on-another-host`, `unconfirmed-here`, `unreadable`), and with `{ move }` when those writers are not exactly the ones the learner agreed to
   * @example await this.refuseUnlessRemovable(paths, verdicts, 'refuse') // returns for a saved study whose recordings nobody else writes
   */
  private async refuseUnlessRemovable(
    paths: StudyPaths,
    verdicts: RemovalWriterVerdicts,
    unconfirmedWriterRule: UnconfirmedWriterRule,
  ): Promise<void> {
    // What is left of a study without its archive is removed like a study.
    if (
      !paths.archives.length &&
      !(await this.isLeftWithoutArchive(paths, (recording) =>
        this.isReservedHereUnderLock(recording, verdicts),
      ))
    )
      throw new StudyArchiveUnavailableError()
    const writers = await this.writersOfOtherWindows(paths.recordings, verdicts)
    // A writer of this machine that may still run wins over every writer this machine cannot probe: the plain refusal, without the learner's dialog.
    if (writers.some(({ writer }) => writer.kind === 'may-run'))
      throw new Error(STUDY_RECORDED_BY_ANOTHER_WINDOW_MESSAGE)
    const [lead, ...others] = unconfirmedWritersOf(writers)
    if (lead === undefined) return
    // The writers this machine cannot confirm are the learner's to judge, each by name: the removal waits for their choice, and moves only the writers they agreed to.
    if (
      unconfirmedWriterRule === 'refuse' ||
      !isSameWriterSet([lead, ...others], unconfirmedWriterRule.move)
    )
      throw new StudyWriterUnconfirmedError([lead, ...others])
  }

  /**
   * Gives the outcome of a removal whose lock call rejected, for {@link removeStudy}: a recording whose writer this computer cannot confirm is answered with its host, its start and its place, so the caller can ask the learner ({@link StudyWriterUnconfirmedError}); any other failure as {@link removalAfterLockFailure} words it.
   * The lock call rejects only before or in the steps (a lock held by another writer, a refusal, a failed read before the first move), because a failed release goes to `onReleaseFailure` and not to the rejection; so the steps never settled, and the answer is `nothing-moved`.
   * @param error - What the lock call rejected with.
   * @returns `nothing-moved` with `unconfirmedWriter` for such a recording; else `nothing-moved` with the failure as the cause.
   * @example this.outcomeOfFailedRemoval(new Error('Study archive is unavailable.')) // => { outcome: 'nothing-moved', cause: 'Study archive is unavailable.' }
   */
  private outcomeOfFailedRemoval(error: unknown): StudyRemoval {
    if (error instanceof StudyWriterUnconfirmedError) {
      const [lead, ...others] = error.writers
      return {
        outcome: 'nothing-moved',
        cause: error.message,
        unconfirmedWriter: lead,
        ...(others.length ? { otherUnconfirmedWriters: others } : {}),
      }
    }
    return removalAfterLockFailure(undefined, thrownMessage(error))
  }

  /**
   * Says whether an archive format keeps a catalog checkpoint beside the archive, so {@link list} reads one and {@link reconcile} repairs one only for such a study.
   * @param format - The format of a study's newest archive.
   * @returns `true` for `v3` to the newest readable format; `false` for the historical formats and for a newer Codebook's.
   * @example this.keepsCheckpoint('v2') // => false
   */
  private keepsCheckpoint(format: LibraryEntry['format']): boolean {
    // The storage table owns the readable numbered formats, so the next format needs no edit here.
    return STUDY_STORAGE_FORMATS.some(
      (storage) =>
        storage.format === format &&
        storage.version >= CONFIGURED_STUDY_VERSION,
    )
  }

  /**
   * Builds the catalog entry of a study whose checkpoint is never read, before {@link list} reads any metadata: a study of a newer Codebook, and one in a historical format.
   * @param entry - The study as the library directory lists it.
   * @param stat - The stat of its newest archive; its modification time is shown as the saved time.
   * @returns The entry with `metadata: 'unavailable'`, or `undefined` for a study whose checkpoint is read.
   * @example this.entryListedUnread({ id, path, format: 'v2', version: 2 }, stat)?.outcome // => 'Unsupported historical format; original file preserved'
   */
  private entryListedUnread(
    entry: LibraryEntry,
    stat: ArchiveStat,
  ): StudyCatalogEntry | undefined {
    // A study of a newer Codebook is listed with the sentence that says so; none of its bytes are read.
    if (entry.format === 'newer')
      return this.newerEntry(entry.id, stat.mtime, entry.version)
    if (!this.keepsCheckpoint(entry.format))
      return {
        id: entry.id,
        savedAt: stat.mtime.toISOString(),
        format: entry.format,
        metadata: 'unavailable',
        outcome: 'Unsupported historical format; original file preserved',
      }
    return undefined
  }

  /**
   * Refuses a catalog checkpoint that was written for other bytes than the archive now holds, so {@link list} never shows a validated outcome for a changed archive.
   * @param checkpointed - The archive's size and modification time as the checkpoint recorded them.
   * @param stat - The stat of the archive now.
   * @throws When the size or the modification time differs.
   * @example this.assertArchiveUnchanged({ byteLength: 10, modifiedMs: 1 }, { size: 11, mtimeMs: 1 }) // throws 'Archive changed after its catalog checkpoint.'
   */
  private assertArchiveUnchanged(
    checkpointed: { byteLength: number; modifiedMs: number },
    stat: Pick<ArchiveStat, 'size' | 'mtimeMs'>,
  ): void {
    if (
      checkpointed.byteLength !== stat.size ||
      checkpointed.modifiedMs !== stat.mtimeMs
    )
      throw new Error('Archive changed after its catalog checkpoint.')
  }

  /**
   * Builds the catalog entry of a study whose checkpoint could not be read or no longer matches its archive; called by {@link list} with what the read threw.
   * @param entry - The study as the library directory lists it.
   * @param stat - The stat of its newest archive; its modification time is shown as the saved time.
   * @param error - What reading or comparing the checkpoint threw.
   * @returns The `newer` entry for a sidecar a newer Codebook wrote, otherwise the `unverified` entry whose reason carries the error.
   * @example this.entryWithoutCheckpoint(entry, stat, new Error('Catalog metadata is not a regular file.')).outcome // => 'unverified'
   */
  private entryWithoutCheckpoint(
    entry: LibraryEntry,
    stat: ArchiveStat,
    error: unknown,
  ): StudyCatalogEntry {
    // A sidecar a newer Codebook wrote under a known file name is that study's note, not a catalog Retry storage could repair.
    if (error instanceof NewerStudyFormatError)
      return this.newerEntry(entry.id, stat.mtime, error.savedFormat)
    // Missing or stale metadata never falls back to legacy history or certifies success.
    return {
      id: entry.id,
      profile: undefined,
      savedAt: stat.mtime.toISOString(),
      format: entry.format,
      metadata: 'unavailable',
      outcome: 'unverified',
      reason: `Catalog unavailable; retry storage. ${String(error)}`,
    }
  }

  /**
   * Builds the catalog entry of a study a newer Codebook saved: listed and counted, never opened, with the sentence that names both format numbers as its reason; called by {@link list}.
   * @param id - The study.
   * @param modified - When its newest archive was last written, shown as its saved time because the archive itself is not read.
   * @param savedFormat - The format number the study was saved in.
   * @returns The entry with `format: 'newer'` and `metadata: 'unavailable'`.
   * @example this.newerEntry(id, stat.mtime, 5).reason // => 'This study was saved in format 5 by a newer Codebook; …'
   */
  private newerEntry(
    id: string,
    modified: Date,
    savedFormat: number,
  ): StudyCatalogEntry {
    return {
      id,
      savedAt: modified.toISOString(),
      format: 'newer',
      metadata: 'unavailable',
      outcome: 'Saved by a newer Codebook; kept as it is',
      reason: newerStudyFormatMessage(savedFormat),
    }
  }

  /** Prefers v3/v2 by existence, resolves `<id>.commit.json` when present, validates full bytes and never hides corruption with older history. @example await library.readStudy(id) */
  async readStudy(id: string): Promise<RetainedStudy> {
    const identity = studyIdSchema.parse(id)
    return readWithCommitConsistency({
      learningDirectory: this.directory,
      studyId: identity,
      workspaceKey: this.workspaceKey,
      resolvePaths: () => this.resolveCanonicalArchivePaths(identity),
      readFromPointer: async (pointer) =>
        (await this.readArchiveFromPointer(identity, pointer)).study,
      readCanonical: async () =>
        (await this.readArchive(identity, await this.newerFormatOf(identity)))
          .study,
    })
  }

  /** Resolves the highest existing canonical archive and sidecar paths of `identity` for drift detection. */
  private async resolveCanonicalArchivePaths(
    identity: string,
  ): Promise<{ archivePath?: string; auxPath?: string }> {
    for (const storage of STUDY_STORAGE_FORMATS) {
      const archivePath = join(
        this.directory,
        `${identity}${storage.archiveSuffix}`,
      )
      if (await this.optionalStat(archivePath)) {
        return {
          archivePath,
          auxPath: storage.metadataSuffix
            ? join(this.directory, `${identity}${storage.metadataSuffix}`)
            : undefined,
        }
      }
    }
    return {}
  }

  /** Parses and validates archive JSON bytes against expected format version and study identity. */
  private parseArchiveBytes(
    bytes: Buffer,
    identity: string,
    version: number,
  ): RetainedStudy {
    const value: unknown = JSON.parse(bytes.toString())
    // A known file name that holds a newer format is refused as that, before the mismatch below words it as a schema error.
    assertReadableStudyFormat(value)
    if (
      !value ||
      typeof value !== 'object' ||
      !('version' in value) ||
      value.version !== version
    )
      throw new Error(`Version ${version} archive has an incompatible schema.`)
    const study = decodeRetainedStudy(value, this.workspaceKey)
    if (study.id !== identity)
      throw new Error('Archive filename differs from its study identity.')
    return study
  }

  /** Rejects a commit pointer whose `studyVersion` is lower than an existing canonical archive of `identity`. */
  private async assertPointerDoesNotDowngrade(
    identity: string,
    pointerStudyVersion: number,
  ): Promise<void> {
    const highestCanonical = await highestCanonicalArchiveVersion(
      this.directory,
      identity,
    )
    if (
      highestCanonical !== undefined &&
      highestCanonical > pointerStudyVersion
    ) {
      if (highestCanonical > READABLE_STUDY_VERSION)
        throw new NewerStudyFormatError(highestCanonical)
      throw new Error(
        `Commit pointer version ${pointerStudyVersion} downgrades existing archive format ${highestCanonical}.`,
      )
    }
  }

  /** Reads and validates an archive directly from an active `<studyId>.commit.json` pointer. */
  private async readArchiveFromPointer(
    identity: string,
    pointer: StudyCommitPointer,
  ) {
    await this.assertPointerDoesNotDowngrade(identity, pointer.studyVersion)
    const storage = STUDY_STORAGE_FORMATS.find(
      (format) => format.version === pointer.studyVersion,
    )
    if (!storage) throw new NewerStudyFormatError(pointer.studyVersion)
    const member = await resolveCommitMember(
      join(this.directory, pointer.archiveFile),
      join(this.directory, pointer.stagedArchiveFile),
      pointer.archiveHash,
      MAX_STUDY_ARCHIVE_BYTES,
    )
    if (member.bytes.length !== pointer.archiveByteLength)
      throw new EvidenceIntegrityError(
        'Committed study archive byte length disagrees with its commit pointer.',
      )
    const study = decodePointerArchive(
      member.bytes,
      identity,
      this.workspaceKey,
      storage.version,
    )
    // Enforce same-format checkpoint ancestry on staged pointer reads so a stale rollback pointer rejected by recovery is never served.
    if (member.source === 'staged') {
      await assertAdvancesExistingCanonicalArchive(
        this.directory,
        identity,
        this.workspaceKey,
        pointer.archiveHash,
        study,
      )
    }
    return { study, storage, path: member.path, stat: member.stat }
  }

  /**
   * Retains the selected format across I/O so missing modern metadata cannot be mistaken for legacy history; called by {@link readStudy}, {@link readCheckpoint}, {@link saveStudy} and {@link reconcile}.
   * @param identity - The validated study id.
   * @param newerFormat - The format number of the study's archive a newer Codebook saved, as the caller's listing of the library directory found it ({@link newerFormatOf}, {@link newerFormatOfEntry}); `undefined` when there is none.
   * @returns The study with the known format it was read from and its archive path.
   * @throws A {@link NewerStudyFormatError} when `newerFormat` is set or the archive holds a newer format; a {@link StudyArchiveUnavailableError} when no archive exists; what reading or decoding the archive throws.
   * @example await this.readArchive(study.id, undefined) // => { study, storage: { format: 'v3', … }, path: '/…/<id>.study.v3.json' }
   */
  private async readArchive(identity: string, newerFormat: number | undefined) {
    // A file of a format this Codebook does not know yet owns the study: an older file beside it is never read in its place.
    if (newerFormat !== undefined) throw new NewerStudyFormatError(newerFormat)
    // Presence selects the decoder; a broken newer file cannot resurrect an older run.
    for (const storage of STUDY_STORAGE_FORMATS) {
      const path = join(this.directory, `${identity}${storage.archiveSuffix}`)
      if (!(await this.optionalStat(path))) continue
      await this.archiveStat(path)
      const bytes = await readBoundedFile(path, MAX_STUDY_ARCHIVE_BYTES)
      const study = this.parseArchiveBytes(bytes, identity, storage.version)
      return { study, storage, path }
    }
    throw new StudyArchiveUnavailableError()
  }

  /**
   * Finds the format number of a study's archive that a newer Codebook saved, by the file names of the library directory; called by the reads and removals of one study ({@link readStudy}, {@link readCheckpoint}, {@link removeStudy}, {@link studyFiles}) before {@link readArchive} or {@link studyPaths}, which a caller that has listed the library already feeds from its entry instead ({@link newerFormatOfEntry}).
   * @param identity - The validated study id.
   * @returns The highest such number, or `undefined` when every archive of the study has a known format or the directory does not exist.
   * @example await this.newerFormatOf(study.id) // => 5 beside '<id>.study.v5.json'
   */
  private async newerFormatOf(identity: string): Promise<number | undefined> {
    const names = await readdir(this.directory).catch((error: unknown) => {
      if (systemErrorCode(error) === 'ENOENT') return []
      throw error
    })
    const versions = names.flatMap((name) => {
      const newer = newerStudyArchive(name)
      return newer?.id === identity ? [newer.version] : []
    })
    const pointerVersion = await newerCommitPointerVersionOf(
      this.directory,
      identity,
      this.workspaceKey,
    )
    if (pointerVersion !== undefined) versions.push(pointerVersion)
    return versions.length ? Math.max(...versions) : undefined
  }

  /**
   * Reads the format number of a study's newer archive from its entry, so a caller that has listed the library with {@link entries} hands {@link readArchive} what {@link newerFormatOf} would find without listing the directory again.
   * @param entry - The study as the library directory lists it; its newest archive owns it, and a newer format is always above the known ones.
   * @returns
   * - the format number, when the study's newest archive is of a format this Codebook does not know
   * - `undefined` for a study whose newest archive has a known format
   * @example this.newerFormatOfEntry({ id, path: '/…/<id>.study.v5.json', format: 'newer', version: 5 }) // => 5
   */
  private newerFormatOfEntry(entry: LibraryEntry): number | undefined {
    return entry.format === 'newer' ? entry.version : undefined
  }

  /** Qualifies selected history against its exact sidecar (or active commit pointer) while preserving readable partial archives for {@link StudyWorkspace}. @example (await library.readCheckpoint(id)).status // 'saved' */
  async readCheckpoint(id: string): Promise<{
    study: RetainedStudy
    status: 'saved' | 'failed'
    reason?: string
  }> {
    const identity = studyIdSchema.parse(id)
    return readWithCommitConsistency({
      learningDirectory: this.directory,
      studyId: identity,
      workspaceKey: this.workspaceKey,
      resolvePaths: () => this.resolveCanonicalArchivePaths(identity),
      readFromPointer: (pointer) =>
        this.checkpointFromPointer(identity, pointer),
      readCanonical: async () =>
        this.checkpointOf(identity, await this.newerFormatOf(identity)),
    })
  }

  /** Verifies catalog metadata against the decoded archive and stat, returning a qualified checkpoint status. */
  private async qualifyCheckpointMetadata(
    study: RetainedStudy,
    loadMetadataAndStat: () => Promise<{
      metadata: ReturnType<LearningLibrary['parseMetadataBytes']>
      stat: Pick<ArchiveStat, 'size' | 'mtimeMs'>
    }>,
  ): Promise<SavedCheckpoint> {
    try {
      const { metadata, stat } = await loadMetadataAndStat()
      const { archive, ...checkpointedFields } = metadata
      const expectedFields = configuredStudyMetadataSchema
        .omit({ archive: true })
        .strip()
        .parse(study)
      if (
        JSON.stringify(checkpointedFields) !== JSON.stringify(expectedFields) ||
        archive.hash !== sha256(JSON.stringify(study)) ||
        archive.byteLength !== stat.size ||
        archive.modifiedMs !== stat.mtimeMs
      )
        throw new Error('Selected archive differs from its catalog checkpoint.')
      return { study, status: 'saved' }
    } catch (error) {
      // A sidecar of a newer format is that Codebook's note of the study, not an incomplete checkpoint: Retry storage must not write over it.
      if (
        error instanceof NewerStudyFormatError ||
        error instanceof CommitPointerDriftError
      )
        throw error
      return {
        study,
        status: 'failed',
        reason: `History checkpoint incomplete; retry storage. ${String(error)}`,
      }
    }
  }

  /** Qualifies a study checkpoint directly from an already-read `<studyId>.commit.json` pointer without re-entering {@link readWithCommitConsistency}; called by {@link RecordingStore.readContext}. */
  readCheckpointForPointer(
    id: string,
    pointer: StudyCommitPointer,
  ): Promise<SavedCheckpoint> {
    return this.checkpointFromPointer(studyIdSchema.parse(id), pointer)
  }

  /** Loads and validates catalog metadata for an active commit pointer, throwing {@link CommitPointerDriftError} if the pointer changed concurrently so {@link readWithCommitConsistency} can retry. */
  private async loadPointerMetadata(
    identity: string,
    pointer: StudyCommitPointer,
    study: RetainedStudy,
    studyVersion: number,
    stat: Pick<ArchiveStat, 'size' | 'mtimeMs'>,
  ): Promise<{
    metadata: ReturnType<LearningLibrary['parseMetadataBytes']>
    stat: Pick<ArchiveStat, 'size' | 'mtimeMs'>
  }> {
    try {
      const metaMember = await resolveCommitMember(
        join(this.directory, pointer.metadataFile!),
        join(this.directory, pointer.stagedMetadataFile!),
        pointer.metadataHash!,
        STUDY_METADATA_LIMIT_BYTES,
      )
      return {
        metadata: assertPointerMetadataMatchesArchive({
          metadataBytes: metaMember.bytes,
          studyId: study.id,
          workspaceKey: this.workspaceKey,
          studyVersion,
          archiveHash: pointer.archiveHash,
          archiveByteLength: pointer.archiveByteLength,
          archiveMtimeMs: stat.mtimeMs,
          stagedStudy: study,
        }),
        stat,
      }
    } catch (error) {
      const latest = await readCommitPointerIfPresent(
        this.directory,
        identity,
        this.workspaceKey,
      ).catch(() => pointer)
      if (!isSameCommitPointer(latest, pointer))
        throw new CommitPointerDriftError(error)
      throw error
    }
  }

  /** Qualifies one study's checkpoint directly from an active `<studyId>.commit.json` pointer. */
  private async checkpointFromPointer(
    identity: string,
    pointer: StudyCommitPointer,
  ): Promise<SavedCheckpoint> {
    const { study, storage, stat } = await this.readArchiveFromPointer(
      identity,
      pointer,
    )
    if (storage.format === 'legacy-v1') return { study, status: 'saved' }
    if (
      !pointer.metadataFile ||
      !pointer.stagedMetadataFile ||
      !pointer.metadataHash
    )
      return {
        study,
        status: 'failed',
        reason:
          'History checkpoint incomplete; retry storage. Commit pointer lacks catalog metadata.',
      }
    return this.qualifyCheckpointMetadata(study, () =>
      this.loadPointerMetadata(identity, pointer, study, storage.version, stat),
    )
  }

  /**
   * Qualifies one study's archive against its catalog sidecar; the body of {@link readCheckpoint}, also called by {@link reconcile} for each study its one listing of the library found with a known format.
   * @param identity - The validated study id.
   * @param newerFormat - The format number of the study's newer archive, or `undefined` ({@link readArchive}).
   * @returns The study with `saved` when the sidecar matches its archive (always for the first format, which has none), otherwise `failed` with the reason.
   * @throws What {@link readArchive} throws; a {@link NewerStudyFormatError} also for a sidecar a newer Codebook wrote under a known file name beside a readable archive: the study is that Codebook's, as {@link list} shows it, and no failed checkpoint that Retry storage could repair.
   * @example (await this.checkpointOf(study.id, undefined)).status // => 'saved'
   */
  private async checkpointOf(
    identity: string,
    newerFormat: number | undefined,
  ): Promise<SavedCheckpoint> {
    const { study, storage, path } = await this.readArchive(
      identity,
      newerFormat,
    )
    if (storage.format === 'legacy-v1') return { study, status: 'saved' }
    return this.qualifyCheckpointMetadata(study, async () => ({
      metadata: await this.readMetadata(study.id, storage.version),
      stat: await this.archiveStat(path),
    }))
  }

  /** Prefers the repository ledger and projects read-only historical choices without changing their files or hiding corruption. @example await library.readProgress() */
  async readProgress(): Promise<LearnerProgress> {
    await this.initialize()
    // Presence selects the format. An unreadable/newer preferred file cannot resurrect older choices.
    for (const [filename, version] of [
      [PROGRESS_REPOSITORY_FILE, LEARNING_SCHEMA_VERSION_V4],
      [PROGRESS_V4_FILE, LEARNING_SCHEMA_VERSION_V4],
      [PROGRESS_V3_FILE, LEARNING_SCHEMA_VERSION_V3],
      [PROGRESS_V2_FILE, LEARNING_SCHEMA_VERSION_V2],
      ['progress.json', 1],
    ] as const) {
      const path = join(this.directory, filename),
        stat = await this.optionalStat(path)
      if (!stat) continue
      if (!stat.isFile())
        throw new Error(
          `Progress is not a regular file: ${path}. Put the file itself at that path, or move what stands there away, then try again.`,
        )
      const value: unknown = JSON.parse(
        (await readBoundedFile(path, PROGRESS_LIMIT_BYTES)).toString(),
      )
      if (
        !value ||
        typeof value !== 'object' ||
        !('version' in value) ||
        value.version !== version
      )
        throw new Error(
          `Version ${version} progress has an incompatible schema.`,
        )
      return filename === PROGRESS_REPOSITORY_FILE
        ? decodeLearnerProgress(value, this.workspaceKey)
        : projectHistoricalProgress(value, this.workspaceKey)
    }
    return {
      version: LEARNING_SCHEMA_VERSION_V4,
      workspaceKey: this.workspaceKey,
      decisions: [],
    }
  }

  /** Appends an explicit learner intent after re-reading under the cross-window lock. @example await library.decide({id,item:'repository/interface/theme',sourceHash,understood:true,at}) */
  decide(input: LearnerDecision): Promise<LearnerProgress> {
    const decision = learnerIntentSchema.parse(input)
    return this.locked(async () => {
      const progress = await this.readProgress(),
        prior = progress.decisions.find((value) => value.id === decision.id)
      if (prior) {
        if (JSON.stringify(prior) !== JSON.stringify(decision))
          throw new Error(
            'Learner intent ID already describes a different decision.',
          )
        return progress
      }
      if (progress.decisions.length >= MAX_LEARNER_DECISIONS)
        throw new Error(
          'Understanding history is full; no previous decision was removed.',
        )
      const next = { ...progress, decisions: [...progress.decisions, decision] }
      await atomicPrivateWrite(
        join(this.directory, PROGRESS_REPOSITORY_FILE),
        next,
        PROGRESS_LIMIT_BYTES,
      )
      return next
    })
  }

  /**
   * Reads the learner's per-step understanding decisions of a saved browser recording when its replay opens or the selected step changes; called by the Study workspace.
   * @param studyId - The saved study's id.
   * @param limitBytes - The largest allowed file size; tests pass a small one.
   * @returns The file, or `undefined` when the study has none yet (no decision for any step).
   * @throws When the id is no study id, or the file is no bounded regular file, does not match its schema or names another study; the file is left as it is.
   * @example await library.readStepUnderstanding(studyId) // => { version: 1, studyId, decisions: [] }
   */
  readStepUnderstanding(
    studyId: StudyId,
    limitBytes: number = STEP_UNDERSTANDING_LIMIT_BYTES,
  ): Promise<StepUnderstandingFile | undefined> {
    const identity = studyIdSchema.parse(studyId)
    return readStepUnderstandingFile(
      join(this.directory, `${identity}${STEP_UNDERSTANDING_STUDY_SUFFIX}`),
      identity,
      limitBytes,
    )
  }

  /**
   * Draws the figures saved with a browser study's learning summary, with the values of the study itself; called by the Study workspace when its replay opens.
   * @param study - The study as its recording's context holds it, so the figures are those of the summary the replay shows.
   * @returns The figures in the order of their records; none for a study without a summary or without figures.
   * @throws When the file cannot be read or parsed.
   * @example (await library.readFigures(context.study))[0]?.kind // => 'trace-table'
   */
  async readFigures(
    study: Pick<
      RetainedStudy,
      'id' | 'configuration' | 'observations' | 'learningSummary'
    >,
  ): Promise<SavedFigure[]> {
    if (!study.learningSummary) return []
    const saved = await readStudyFigures(
      this.figuresPath(study.id),
      study.id,
      study.learningSummary.explanationId,
    )
    return saved
      ? figuresOfSavedRecords(
          saved.records,
          recordedStopsOfStudy(study.configuration, study.observations),
          saved.version,
        )
      : []
  }
  /** Gives the file beside a study's archive that holds its figures; written by {@link commitStudyCheckpoint}. @example library.figuresPath(study.id) // => '/…/<id>.explainers.v1.json' */
  figuresPath(studyId: StudyId): string {
    return join(
      this.directory,
      `${studyIdSchema.parse(studyId)}${STUDY_FIGURES_SUFFIX}`,
    )
  }

  /**
   * Saves one per-step understanding decision of the learner for a saved browser recording: the file is read, changed and written back under the library's storage lock, the lock {@link removeStudy} takes, so a write never interleaves with a removal or another window's write.
   * The file is written only while the study's archive exists; a study removed meanwhile refuses the write and its step file is not recreated.
   * @param studyId - The saved study's id.
   * @param change - The decision, its hash computed by the extension from the saved step.
   * @param currentSteps - The steps of the material current when the learner pressed, for the cap.
   * @param limitBytes - The largest allowed file size; tests pass a small one.
   * @returns The file as written.
   * @throws When the study has no archive, another window holds the storage lock (`StorageLockHeldError`), or the file cannot be read or written; the previous bytes stay.
   * @example await library.saveStepUnderstanding(studyId, { stepId, stepHash, understood: true, at }, steps)
   */
  saveStepUnderstanding(
    studyId: StudyId,
    change: StepUnderstandingDecision,
    currentSteps: readonly CurrentStepHash[],
    limitBytes: number = STEP_UNDERSTANDING_LIMIT_BYTES,
  ): Promise<StepUnderstandingFile> {
    const identity = studyIdSchema.parse(studyId)
    return this.locked(
      async () => {
        const archives = await this.existingPaths(
          STUDY_STORAGE_FORMATS.map(
            (storage) => `${identity}${storage.archiveSuffix}`,
          ),
        )
        // A study whose archive is gone (removed meanwhile) takes no step file.
        if (!archives.length) throw new Error(STUDY_ARCHIVE_UNAVAILABLE_MESSAGE)
        return updateStepUnderstandingFile(
          join(this.directory, `${identity}${STEP_UNDERSTANDING_STUDY_SUFFIX}`),
          identity,
          change,
          currentSteps,
          limitBytes,
        )
      },
      undefined,
      { targetStudyId: identity },
    )
  }

  /** Saves reader navigation without touching learner decisions or reviving live control on reload. @example await library.select(selection) */
  select(input: RetainedStudySelection): Promise<void> {
    const selection = retainedStudySelectionSchema.parse(input)
    return this.locked(async () => {
      const progress = await this.readProgress()
      // A configured selection names its captured item; no unrelated article gains that evidence or control.
      if (selection.profile === 'repository-browser' && selection.studyId) {
        const study = await this.readStudy(selection.studyId)
        if (
          study.profile !== selection.profile ||
          selection.itemId !==
            `repository/${study.configuration.book.bookId}/${study.configuration.book.nodeId}`
        )
          throw new Error(
            'Configured selection belongs to another retained learning item.',
          )
      }
      await atomicPrivateWrite(
        join(this.directory, PROGRESS_REPOSITORY_FILE),
        { ...progress, selection },
        PROGRESS_LIMIT_BYTES,
      )
    })
  }

  /** Persists exact repository reading/return context in the shared ledger without acknowledging code. @example await library.selectRepository(selection) */
  selectRepository(input: RepositorySelection): Promise<void> {
    const repositorySelection = repositorySelectionSchema.parse(input)
    return this.locked(async () => {
      const progress = await this.readProgress()
      await atomicPrivateWrite(
        join(this.directory, PROGRESS_REPOSITORY_FILE),
        { ...progress, repositorySelection },
        PROGRESS_LIMIT_BYTES,
      )
    })
  }

  /** Saves or conditionally restores {@link StudyWorkspace}'s exact return receipt without overwriting newer navigation. @example await library.rememberRepositoryReturn(previous, cancelled) */
  rememberRepositoryReturn(
    input: LearnerProgress['repositoryReturn'],
    expected?: NonNullable<LearnerProgress['repositoryReturn']>,
  ): Promise<void> {
    const repositoryReturn = repositoryReturnSchema.optional().parse(input),
      expectedReturn = repositoryReturnSchema.optional().parse(expected)
    return this.locked(async () => {
      if (repositoryReturn) await this.readStudy(repositoryReturn.studyId)
      const progress = await this.readProgress()
      // A failed navigation may restore only the receipt it wrote; another window's later return wins.
      if (
        expectedReturn &&
        !isDeepStrictEqual(progress.repositoryReturn, expectedReturn)
      )
        return
      await atomicPrivateWrite(
        join(this.directory, PROGRESS_REPOSITORY_FILE),
        { ...progress, repositoryReturn },
        PROGRESS_LIMIT_BYTES,
      )
    })
  }

  /**
   * Tells whether a study with this id may be saved under the current limit, read without the storage lock; called by {@link RecordingStore.admitsStudy} before a run prepares, so a run on a library that is already full is refused before any input.
   * The answer can be overtaken by another window: {@link saveStudy} applies the same rule again under the lock at save time.
   * @param studyId - The id the study is, or will be, saved under.
   * @returns `true` when the library already holds that study or has room for one more.
   * @throws When the limit setting is invalid for a new study, or the library directory cannot be read.
   * @example
   * await library.admitsStudy('instance_run') // => false on a full library that does not hold it
   */
  async admitsStudy(studyId: StudyId): Promise<boolean> {
    return this.admits(await this.entries(), studyId)
  }

  /**
   * Counts the studies this library keeps now, as its own admission counts them ({@link admits}): for the saved-study count {@link StudyService.status} reports beside the limit, and for the admission of a Node test, to which {@link StudyWorkspace} hands this count ({@link NodeTestHistoryStore}).
   * A study counts by its archive. What is left of a study without its archive is listed ({@link list}) and counts nothing, here as in every admission.
   * @returns The number of saved studies.
   * @throws When the library directory cannot be read.
   * @example
   * await library.savedStudyCount() // => 1
   */
  async savedStudyCount(): Promise<number> {
    return (await this.entries()).length
  }

  /**
   * Counts the places the studies take for the admission of a history: the saved studies by their archive and every study that has only a recording (an open run whose archive is not written yet) once each.
   * Why: a recording's start counts every recording folder, so a history start that counted only archives could take the place a recording had started with, and the recording could then no longer archive. Both starts now count that place, under the one storage lock.
   * Called by {@link StudyWorkspace} for the history repository's admission.
   * @returns The number of distinct study ids that have an archive or a recording folder.
   * @throws When the library directory cannot be read; an unreadable recording root counts none, as {@link recordedStudyIds} reads it.
   * @example await library.takenStudyCount() // => 2 with one archived study and one open recording
   */
  async takenStudyCount(): Promise<number> {
    const ids = new Set((await this.entries()).map((entry) => entry.id))
    for (const id of await this.recordedStudyIds()) ids.add(id)
    return ids.size
  }

  /** Holds the one admission rule for {@link admitsStudy} and {@link saveStudy}: a study already kept is always admitted, a new one only below the limit. @example this.admits(existing, study.id) */
  private async admits(
    existing: { id: string }[],
    studyId: StudyId,
  ): Promise<boolean> {
    // Updating a study already kept is never a new reservation.
    if (existing.some((value) => value.id === studyId)) return true
    const limit = savedStudyLimit(this.capacity())
    const places = limit - existing.length
    if (places <= 0) return false
    // The histories of every kind share the limit: a place is free only while they leave one.
    return (await this.savedHistoryCount(places)) < places
  }

  /**
   * Reads the authoritative persisted archive for `studyId` directly under a caller-held storage lock (bypassing `this.writes` and nested lock acquisition to avoid deadlock).
   * Called by {@link commitStudyCheckpoint} after rolling forward any `<studyId>.commit.json` pointer.
   * @param studyId - Validated study id.
   * @param recordingDirectory - Optional recording folder of the run; when both archive and recording are absent, throws {@link StudyRemovedWithItsRecordingError}.
   * @returns The persisted archive, or `undefined` when this study has not yet been archived.
   */
  readPriorArchiveUnderLock(
    studyId: StudyId,
    recordingDirectory?: string,
  ): Promise<RetainedStudy | undefined> {
    const identity = studyIdSchema.parse(studyId)
    return trackLockHeldPromise(this.lockHeldWrites, async () => {
      await this.initialize()
      const existing = await this.entries()
      const kept = existing.find((value) => value.id === identity)
      if (
        !kept &&
        recordingDirectory !== undefined &&
        (await this.optionalStat(recordingDirectory)) === undefined
      )
        throw new StudyRemovedWithItsRecordingError()
      if (!kept) return undefined
      return (await this.readArchive(kept.id, this.newerFormatOfEntry(kept)))
        .study
    })
  }

  /** Verifies removal state, capacity admission, and monotonic checkpoint advancement before writing a study under lock. */
  private async admitStudyWriteUnderLock(
    study: RetainedStudy,
    recordingDirectory: string | undefined,
  ) {
    const existing = await this.entries()
    const kept = existing.find((value) => value.id === study.id)
    // An archive that left the library with the run's recording was removed with it: written again, the study would come back without its recording. Only a recording that is absent left; a look that fails otherwise fails this save, which Retry storage repeats (Cycle 0047 row 170).
    if (
      !kept &&
      recordingDirectory !== undefined &&
      (await this.optionalStat(recordingDirectory)) === undefined
    )
      throw new StudyRemovedWithItsRecordingError()
    if (!(await this.admits(existing, study.id)))
      throw new Error(
        fullLibraryMessage(
          'save',
          savedStudyLimit(this.capacity()),
          this.removalAvailability(),
        ),
      )
    if (kept)
      assertStudyCheckpoint(
        (await this.readArchive(kept.id, this.newerFormatOfEntry(kept))).study,
        study,
      )
    return STUDY_STORAGE_FORMATS.find(
      (format) => format.version === study.version,
    )!
  }

  /**
   * Validates admission and checkpoint monotonicity and writes immutable staged archive + catalog metadata files under a caller-held storage lock (bypassing `this.writes` and nested lock acquisition).
   * Called by {@link commitStudyCheckpoint} inside {@link SecretWriteGate.withWritePermit} prior to writing `<studyId>.commit.json`.
   * @param input - The projected study archive to stage.
   * @param options - Checkpoint revision and optional recording directory for removal detection.
   * @returns Metadata describing the staged and canonical filenames and SHA-256 digests.
   */
  prepareStudyUnderLock(
    input: RetainedStudy,
    options: { revision: number; recordingDirectory?: string },
  ): Promise<StagedStudyCommit> {
    // Round-trip through JSON before decoding so the in-memory object shape matches the exact bytes written to disk.
    const study = decodeRetainedStudy(
      JSON.parse(JSON.stringify(input)),
      this.workspaceKey,
    )
    return trackLockHeldPromise(this.lockHeldWrites, async () => {
      await this.initialize()
      const storage = await this.admitStudyWriteUnderLock(
        study,
        options.recordingDirectory,
      )
      const archiveFile = `${study.id}${storage.archiveSuffix}`
      const stagedArchiveFile = `${study.id}.staged.${options.revision}.archive.json`
      const stagedArchivePath = join(this.directory, stagedArchiveFile)
      const archiveBytes = JSON.stringify(study)
      if (Buffer.byteLength(archiveBytes) > MAX_STUDY_ARCHIVE_BYTES)
        throw new Error(
          `Storage limit exceeded (${MAX_STUDY_ARCHIVE_BYTES} bytes); existing data was retained.`,
        )
      await atomicPrivateBytes(stagedArchivePath, archiveBytes)
      const archiveHash = sha256(archiveBytes)
      // When canonical already holds identical bytes (same-ms retry or clock rollback), `resolveCommitMember` serves the canonical inode, so build catalog metadata from that surviving inode's stat to keep `archive.modifiedMs` exact.
      const stat = await this.survivingArchiveStat(
        join(this.directory, archiveFile),
        stagedArchivePath,
        archiveHash,
      )
      const metadataFile = `${study.id}${storage.metadataSuffix}`
      const stagedMetadataFile = `${study.id}.staged.${options.revision}.meta.json`
      const metadata = this.buildMetadata(study, stat, archiveHash)
      const metadataBytes = JSON.stringify(metadata)
      if (Buffer.byteLength(metadataBytes) > STUDY_METADATA_LIMIT_BYTES)
        throw new Error(
          `Storage limit exceeded (${STUDY_METADATA_LIMIT_BYTES} bytes); existing data was retained.`,
        )
      await atomicPrivateBytes(
        join(this.directory, stagedMetadataFile),
        metadataBytes,
      )
      return {
        study,
        archiveFile,
        stagedArchiveFile,
        archiveHash,
        archiveByteLength: stat.size,
        metadataFile,
        stagedMetadataFile,
        metadataHash: sha256(metadataBytes),
      }
    })
  }

  /**
   * Replaces one committed projection atomically, retaining bounded partial observations on later failure; once the archive is written, and only when its checkpoint was taken after the seal of the study's recording, the record of the writer of that sealed recording goes ({@link removeWriterRecordsOfSealedRecordings}): that recording waited for this save.
   * A checkpoint was taken after the seal when its archive says its run had stopped, or when its caller says the run's stop had ended after the seal as it was taken, also a stop that failed after the seal (Cycle 0047 row 140); {@link StudyWorkspace} says so for every checkpoint it saves.
   * The run's later saves (an explanation or a learning summary after the stop, Retry storage, the final checkpoint) come after that release, when another window may have removed the study with its recording. A study whose archive and recording have both left the library is therefore never written again: the archive would come back without its recording (Cycle 0047 row 162). The look is made under the storage lock that a removal takes for its moves, so a removal ends either before it or after the write.
   * @param input - The archive to save.
   * @param checkpoint - What the caller knows of the checkpoint the archive was captured at: `isTakenAfterSealedStop` once the run's stop had ended after it sealed the recording ({@link StudyService.hasStopEndedAfterSeal}), and `recordingDirectory`, the directory of the run's recording, for a run that records; left out, only an archive that says `stopped` releases the recording, and the archive is written whatever left the library.
   * @throws A {@link StudyRemovedWithItsRecordingError} when the study's archive and the run's recording directory are both gone (the directory's look answers ENOENT), before anything is written; the error of that look when it fails otherwise, before anything is written, as an ordinary save failure; otherwise when the library is full, when the archive does not advance the study's kept checkpoint ({@link assertStudyCheckpoint}), or when the write fails. A writer record that cannot be removed fails nothing.
   * @example
   * await library.saveStudy(study)
   * await library.saveStudy(archiveAfterAFailedStop, { isTakenAfterSealedStop: true }) // the sealed recording's writer record goes
   * await library.saveStudy(archiveWithASummary, { recordingDirectory }) // throws StudyRemovedWithItsRecordingError after another window removed the study
   */
  saveStudy(
    input: RetainedStudy,
    checkpoint: {
      isTakenAfterSealedStop?: boolean
      recordingDirectory?: string
    } = {},
  ): Promise<void> {
    const atomicCommit = atomicSaveStudyHandlers.get(input)
    if (atomicCommit) {
      atomicSaveStudyHandlers.delete(input)
      return trackLockHeldPromise(this.lockHeldWrites, atomicCommit)
    }
    const study = decodeRetainedStudy(input, this.workspaceKey)
    return this.locked(
      async () => {
        const storage = await this.admitStudyWriteUnderLock(
          study,
          checkpoint.recordingDirectory,
        )
        await atomicPrivateWrite(
          join(this.directory, `${study.id}${storage.archiveSuffix}`),
          study,
          MAX_STUDY_ARCHIVE_BYTES,
        )
        await this.writeMetadata(study)
        // The study's sealed recording no longer waits once an archive taken after the seal is saved; a record that cannot be removed only keeps the recording from other windows while its writer runs.
        await removeWriterRecordsOfSealedRecordings(
          this.directory,
          study,
          checkpoint.isTakenAfterSealedStop === true,
        ).catch(() => undefined)
      },
      undefined,
      { targetStudyId: study.id },
    )
  }

  /**
   * Reads how many saved studies and non-browser histories share the workspace limit and the limit in force, without the storage lock; called by {@link StudyWorkspace} after removals, Retry storage, and limit changes to word library room and decide whether a capacity-refused run would now be admitted.
   * @returns The combined kept count (browser archives plus all listed non-browser histories), and the limit unless the limit setting is invalid.
   * @throws When the library directory cannot be read.
   * @example
   * await library.usage() // => { count: 63, limit: 64 }
   * await library.usage() // => { count: 63 } under an invalid limit setting
   */
  async usage(): Promise<{ count: number; limit?: number }> {
    const count =
      (await this.entries()).length +
      (await this.savedHistoryCount(Number.MAX_SAFE_INTEGER))
    try {
      return { count, limit: savedStudyLimit(this.capacity()) }
    } catch {
      // An invalid setting hides the limit only; the count stays readable.
      return { count }
    }
  }

  /**
   * Moves every file of one saved study to the system Trash as one unit under the storage lock; called by {@link StudyWorkspace} after the learner confirmed the removal.
   * Order, each step skipping a path that does not exist:
   * 1. the recording directories of every recording format whose root is a real directory, and then the record of their writer ({@link recordingOwnerRecordPath}), which is deleted,
   * 2. the raw evidence directory of the study's run, when the caller names one and it is a real directory, and its instance directory when that is left empty,
   * 3. the playback position file when it names this study (a file that cannot be parsed is left alone),
   * 4. the ledger, rewritten only when it can be read and its selection or repository return names this study,
   * 5. the catalog sidecars of every study format,
   * 6. the archives from the lowest format to the highest.
   * The recording goes first and the archive last, so a failure never leaves a recording without its study, and the study stays listed by its highest format until the last move.
   * A study that a newer Codebook saved is not taken apart: nothing of it moves, also when an older archive lies beside the newer one ({@link studyPaths}).
   * What is left of a study whose archive is gone, as {@link list} shows it, is moved in the same order ({@link isLeftWithoutArchive}); the recording of a run that has not saved its study yet is not.
   * Nothing of a study moves while a run of another editor window may still write one of its recordings, or holds its finished one until it has saved the study ({@link writersOfOtherWindows}): the outcome is `nothing-moved` with {@link STUDY_RECORDED_BY_ANOTHER_WINDOW_MESSAGE} for a writer of this machine, and with `unconfirmedWriter` and `otherUnconfirmedWriters`, which name every writer this machine cannot confirm (on another computer, a process of this computer it cannot confirm as the writer, or a recording whose header or writer record it could not read now), unless `unconfirmedWriterRule` is `{ move }` with exactly those writers.
   * @param id - The saved study to remove.
   * @param moveToTrash - Moves one path to the system Trash.
   * @param evidenceDirectory - The directory that holds the raw evidence of the study's run; omitted when it must stay in place.
   * @param unconfirmedWriterRule - `refuse` (the default) keeps a study whose recordings have writers this computer cannot confirm, and answers with each one's host, recording start and place; `{ move }` moves it, after the learner chose so in the dialog that names them, and only while the writers found are the ones it names. No agent or tool path passes `move`.
   * @returns What changed on disk; an expected failure, including a lock held by another writer or one that cannot be released afterwards, an id of which no file is left and a study in a newer format (`nothing-moved` with the sentence of {@link NewerStudyFormatError}), is a result and not a rejection.
   * @throws When `id` is not a study identity.
   * @example
   * await library.removeStudy(study.id, moveToTrash) // => { outcome: 'moved' }
   * await library.removeStudy(study.id, moveToTrash, evidenceDirectory) // the run's raw evidence moves too
   */
  removeStudy(
    id: string,
    moveToTrash: StudyMover,
    evidenceDirectory?: string,
    unconfirmedWriterRule: UnconfirmedWriterRule = 'refuse',
  ): Promise<StudyRemoval> {
    const identity = studyIdSchema.parse(id)
    // The lock call hands a failed release here instead of rejecting, so a rejection comes only from before or in the steps; the steps' own outcome then stands.
    let releaseFailure: unknown
    // The writers of the study's recordings are judged before the storage lock is taken; under it they are only looked at again.
    return (
      this.writerVerdictsOf(identity)
        .then((verdicts) =>
          this.locked(
            async (): Promise<StudyRemoval> => {
              const paths = await this.studyPaths(
                identity,
                await this.newerFormatOf(identity),
              )
              await this.refuseUnlessRemovable(
                paths,
                verdicts,
                unconfirmedWriterRule,
              )
              // An unreadable ledger is left as it is: it cannot name the study to anyone, and it must not keep a full library from making room.
              const progress = await this.readProgress().catch(() => undefined),
                ledger = progress && withoutStudyReferences(progress, identity)
              const changes: StudyRemovalChanges = { movedPathCount: 0 }
              const trash = (path: string) => async (): Promise<void> => {
                // The look right before the move tells the entry that stays from one made again at the path after the move.
                const before = await lstat(path, { bigint: true }).catch(
                  () => undefined,
                )
                try {
                  await moveToTrash(path)
                } catch (error) {
                  const after = await entryAfterRejectedMove(path, before)
                  // Only the same entry still in place is the Trash's own refusal; a mover that rejects after the entry left the library still moved it.
                  if (after.kind === 'still-there') {
                    changes.trashRefused = true
                    throw error
                  }
                  // A path that cannot be looked at may or may not have moved: the removal stops there and says so.
                  if (after.kind === 'unknown') {
                    changes.moveUnknown = true
                    throw new Error(
                      `${thrownMessage(error)}; whether ${path} left the library could not be checked: ${after.cause}`,
                    )
                  }
                }
                changes.movedPathCount += 1
              }
              const steps: (() => Promise<void>)[] = [
                ...paths.recordings.map(trash),
                // The record of the recordings' writer is Codebook's own note and is deleted, not moved; one a failure leaves is swept at a later start of a recording.
                (): Promise<void> =>
                  removeWriterRecord(this.directory, identity),
                // The evidence is inspected at its turn: one that cannot be inspected stops the removal there, so a second removal retries it.
                ...(evidenceDirectory
                  ? [
                      (): Promise<void> =>
                        this.trashEvidence(evidenceDirectory, trash),
                    ]
                  : []),
                ...paths.playback.map(trash),
                // Learner decisions name no study; only the two navigation references to the removed study are dropped.
                ...(ledger
                  ? [(): Promise<void> => this.rewriteLedger(ledger, changes)]
                  : []),
                ...paths.sidecars.map(trash),
                ...paths.archives.map(trash),
              ]
              return this.runRemovalSteps(steps, changes)
            },
            (error) => {
              releaseFailure = error
            },
            { skipStudyId: identity },
          ),
        )
        // A rejection means the steps never settled: the lock was not taken, or something failed before or in them.
        .catch((error): StudyRemoval => this.outcomeOfFailedRemoval(error))
        // A lock that could not be released afterwards is named in the answer, whatever the steps settled.
        .then((outcome) =>
          releaseFailure === undefined
            ? outcome
            : removalAfterLockFailure(outcome, thrownMessage(releaseFailure)),
        )
    )
  }

  /**
   * Finds the paths of one saved study under the library directory, by kind and in the order a removal takes them; the one list {@link removeStudy} moves and {@link studyFiles} shows.
   * The ledger is not among them: it holds the learner's decisions, and a removal rewrites it instead of moving it.
   * @param identity - The validated study id.
   * @param newerFormat - The format number of the study's newer archive, as the caller's listing found it ({@link newerFormatOf}); `undefined` when there is none.
   * @returns The existing recording directories, the playback position file when it names the study, the catalog sidecars, and the archives from the lowest format to the highest (the highest archive is the last move, so the study is listed until then).
   * @throws A {@link NewerStudyFormatError} for a study with an archive in a format this Codebook does not know: which files that format keeps is not known here, so none of the study's files is named, moved or shown, whatever the caller's catalog said.
   * @example await this.studyPaths(study.id, undefined) // => { recordings: [], playback: [], sidecars: ['/…/<id>.study.meta.v3.json'], archives: ['/…/<id>.study.v3.json'] }
   */
  private async studyPaths(
    identity: string,
    newerFormat: number | undefined,
  ): Promise<{
    recordings: string[]
    playback: string[]
    sidecars: string[]
    archives: string[]
  }> {
    // The file of a newer format owns the study, as for a read: an older archive beside it is not removed in its place.
    if (newerFormat !== undefined) throw new NewerStudyFormatError(newerFormat)
    const archives = await this.existingPaths(
      STUDY_STORAGE_FORMATS.toReversed().map(
        (storage) => `${identity}${storage.archiveSuffix}`,
      ),
    )
    const recordings = await this.recordingPaths(identity)
    const sidecars = await this.existingPaths([
      ...STUDY_STORAGE_FORMATS.flatMap((storage) =>
        storage.metadataSuffix ? [`${identity}${storage.metadataSuffix}`] : [],
      ),
      `${identity}${STEP_UNDERSTANDING_STUDY_SUFFIX}`,
      `${identity}${STUDY_FIGURES_SUFFIX}`,
      `${identity}${PLAYBACK_PLACE_SUFFIX}`,
      `${identity}.commit.json`,
    ])
    const directoryNames = await readdir(this.directory).catch(
      (error: unknown) => {
        if (systemErrorCode(error) === 'ENOENT') return []
        throw error
      },
    )
    const stagedNames = directoryNames.filter((name) => {
      const match = STAGED_STUDY_FILE_PATTERN.exec(name)
      return match?.[1] === identity
    })
    for (const name of stagedNames) sidecars.push(join(this.directory, name))
    const playback = await this.playbackPathsNaming(identity)
    return { recordings, playback, sidecars, archives }
  }

  /**
   * Lists the files and folders of one saved study for removal by hand, in the order {@link removeStudy} moves them; called by {@link StudyWorkspace} in a window without a Trash, where Codebook removes nothing itself.
   * The ledger is not listed: {@link forgetAbsentStudies} drops its references once the study is gone.
   * @param id - The saved study.
   * @param evidenceDirectory - The raw evidence directory of the study's run; listed when it is a real directory, omitted when it must stay in place.
   * @returns The existing paths, also those of a study whose archive is gone; empty when the library holds nothing of that study.
   * @throws When `id` is not a study identity, or a path cannot be inspected; a {@link NewerStudyFormatError} for a study a newer Codebook saved, whose files are not listed for removal.
   * @example
   * await library.studyFiles(study.id) // => ['/…/recordings.v2/<id>', '/…/<id>.study.meta.v3.json', '/…/<id>.study.v3.json']
   */
  async studyFiles(id: string, evidenceDirectory?: string): Promise<string[]> {
    const identity = studyIdSchema.parse(id)
    const paths = await this.studyPaths(
      identity,
      await this.newerFormatOf(identity),
    )
    const evidence =
      evidenceDirectory &&
      (await this.optionalStat(evidenceDirectory))?.isDirectory()
        ? [evidenceDirectory]
        : []
    return [
      ...paths.recordings,
      ...evidence,
      ...paths.playback,
      ...paths.sidecars,
      ...paths.archives,
    ]
  }

  /**
   * Drops the ledger's selection and repository return when they name a study the library no longer holds, as after the learner removed its files by hand; called by {@link StudyWorkspace} on Retry storage / refresh, under the storage lock.
   * A reference is only ever written for a saved study, so one that names an absent study outlived it. A ledger that cannot be read is left as it is, and one that names only kept studies is not written.
   * @returns The ids of the absent studies whose references were dropped.
   * @example
   * await library.forgetAbsentStudies() // => ['<instance>_<run>'] after that study's files were removed by hand
   */
  forgetAbsentStudies(): Promise<string[]> {
    return this.locked(async () => {
      const progress = await this.readProgress().catch(() => undefined)
      if (!progress) return []
      const kept = new Set((await this.entries()).map((entry) => entry.id))
      const absent = this.absentStudyReferences(progress, kept)
      if (!absent.length) return []
      const ledger = this.ledgerWithoutStudies(progress, absent)
      await atomicPrivateWrite(
        join(this.directory, PROGRESS_REPOSITORY_FILE),
        ledger,
        PROGRESS_LIMIT_BYTES,
      )
      return absent
    })
  }

  /**
   * Finds the studies the ledger still refers to although the library no longer holds them, for {@link forgetAbsentStudies}.
   * @param progress - The ledger as read.
   * @param kept - The ids of the studies the library holds.
   * @returns The absent study of the selection and of the repository return, each once and in that order; empty when both name kept studies or none.
   * @example this.absentStudyReferences(progress, new Set()) // => ['<instance>_<run>'] for a ledger whose selection names that study
   */
  private absentStudyReferences(
    progress: LearnerProgress,
    kept: ReadonlySet<StudyId>,
  ): string[] {
    return [
      ...new Set(
        [progress.selection?.studyId, progress.repositoryReturn?.studyId]
          .filter((studyId) => studyId !== undefined)
          .filter((studyId) => !kept.has(studyId)),
      ),
    ]
  }

  /**
   * Drops every reference to the given studies from a ledger, for {@link forgetAbsentStudies} before it writes the ledger back.
   * @param progress - The ledger as read.
   * @param studyIds - The absent studies.
   * @returns The ledger without their selection and repository return; a study the ledger does not refer to changes nothing.
   * @example this.ledgerWithoutStudies(progress, ['<instance>_<run>']).selection // => undefined
   */
  private ledgerWithoutStudies(
    progress: LearnerProgress,
    studyIds: string[],
  ): LearnerProgress {
    let ledger: LearnerProgress = progress
    for (const studyId of studyIds)
      ledger = withoutStudyReferences(ledger, studyId) ?? ledger
    return ledger
  }

  /**
   * Runs the steps of a removal in order and stops at the first that fails; called by {@link removeStudy} under the storage lock.
   * @param steps - The moves and the ledger rewrite, in the removal's order.
   * @param changes - What the steps record as changed.
   * @returns `moved` when every step ran, otherwise what {@link failedRemoval} decides.
   * @example await this.runRemovalSteps(steps, changes) // => { outcome: 'moved' }
   */
  private async runRemovalSteps(
    steps: (() => Promise<void>)[],
    changes: StudyRemovalChanges,
  ): Promise<StudyRemoval> {
    try {
      for (const step of steps) await step()
      return { outcome: 'moved' }
    } catch (error) {
      return this.failedRemoval(thrownMessage(error), changes)
    }
  }

  /**
   * Moves the raw evidence directory of the removed study's run when it is a real directory, then removes its instance directory when that is left empty; a step of {@link removeStudy}.
   * An absent path, a file or a symbolic link is left alone and is no error.
   * @param path - The evidence directory the caller named.
   * @param trash - Builds the counted move of one path.
   * @throws When the path cannot be inspected, so the removal stops at this step and a second removal retries it.
   * @example await this.trashEvidence('/…/agent/instance/run', trash)
   */
  private async trashEvidence(
    path: string,
    trash: (path: string) => () => Promise<void>,
  ): Promise<void> {
    const stat = await this.optionalStat(path)
    if (!stat?.isDirectory()) return
    await trash(path)()
    // The agent server creates an instance directory again with its next run, so an empty one is not left behind.
    await rmdir(dirname(path)).catch(() => undefined)
  }

  /** Lists the recording directories of a study in every recording format whose root is a real directory; a root replaced by a symbolic link is never followed. @example await this.recordingPaths(study.id) // => ['/…/recordings.v2/<id>'] */
  private async recordingPaths(identity: string): Promise<string[]> {
    const paths: string[] = []
    for (const storage of RECORDING_STORAGE_FORMATS) {
      const root = await this.optionalStat(
        join(this.directory, storage.directory),
      )
      if (!root?.isDirectory()) continue
      paths.push(
        ...(await this.existingPaths([join(storage.directory, identity)])),
      )
    }
    return paths
  }

  /**
   * Rewrites the ledger without the removed study's references and remembers its bytes from before, so {@link failedRemoval} can write them back when no path moved.
   * @param ledger - The ledger without the references.
   * @param changes - Receives the bytes once the rewrite succeeded.
   * @example await this.rewriteLedger(ledger, changes)
   */
  private async rewriteLedger(
    ledger: LearnerProgress,
    changes: StudyRemovalChanges,
  ): Promise<void> {
    const path = join(this.directory, PROGRESS_REPOSITORY_FILE)
    // A ledger projected from a historical file has no repository file to write back; the write-back removes the one this rewrite creates.
    const bytesBefore = (await this.optionalStat(path))
      ? await readBoundedFile(path, PROGRESS_LIMIT_BYTES)
      : null
    await atomicPrivateWrite(path, ledger, PROGRESS_LIMIT_BYTES)
    changes.ledgerBytesBefore = bytesBefore
  }

  /**
   * Decides the outcome of a removal whose step failed, by what went to the Trash; called by {@link removeStudy} under the storage lock.
   * @param cause - The failed step's message.
   * @param changes - What the removal changed before the failure.
   * @returns
   * - `partly-moved` with `moveUnknown` when whether the last path moved could not be checked: the ledger keeps its rewrite, as for a study that partly moved
   * - `partly-moved` when at least one path went to the Trash
   * - `nothing-moved` when no path moved; a rewritten ledger is written back to its bytes first, and the cause names both failures when that write-back fails
   * Either carries `trashRefused` when the Trash itself refused the move that stopped the removal.
   * @example await this.failedRemoval('Trash refused a.study.v3.json', { movedPathCount: 0, trashRefused: true }) // => { outcome: 'nothing-moved', cause: 'Trash refused a.study.v3.json', trashRefused: true }
   */
  private async failedRemoval(
    cause: string,
    changes: StudyRemovalChanges,
  ): Promise<StudyRemoval> {
    const refusal = changes.trashRefused ? { trashRefused: true as const } : {}
    // A path whose move could not be checked may have left the library: no "nothing moved" is claimed, and a second removal finishes what is left.
    if (changes.moveUnknown)
      return { outcome: 'partly-moved', cause, moveUnknown: true }
    if (changes.movedPathCount > 0)
      return { outcome: 'partly-moved', cause, ...refusal }
    if (changes.ledgerBytesBefore === undefined)
      return { outcome: 'nothing-moved', cause, ...refusal }
    try {
      await this.restoreLedger(changes.ledgerBytesBefore)
      return { outcome: 'nothing-moved', cause, ...refusal }
    } catch (error) {
      // No file of the study left the library, so the study is whole; only the ledger lost its two references to it.
      return {
        outcome: 'nothing-moved',
        cause: `${cause}; the learner ledger could not be written back: ${thrownMessage(error)}`,
        ...refusal,
      }
    }
  }

  /** Puts the repository ledger file back as it was before {@link rewriteLedger}: its bytes, or no file when the rewrite created it. @example await this.restoreLedger(changes.ledgerBytesBefore) */
  private restoreLedger(bytesBefore: Buffer | null): Promise<void> {
    const path = join(this.directory, PROGRESS_REPOSITORY_FILE)
    return bytesBefore === null
      ? unlink(path)
      : atomicPrivateBytes(path, bytesBefore)
  }

  /** Keeps the paths under the library directory that exist, in the given order, so {@link removeStudy} skips what a study never had or an earlier removal already moved. @example await this.existingPaths(['a.study.v3.json']) // => ['/…/a.study.v3.json'] */
  private async existingPaths(names: string[]): Promise<string[]> {
    const existing: string[] = []
    for (const name of names) {
      const path = join(this.directory, name)
      if (await this.optionalStat(path)) existing.push(path)
    }
    return existing
  }

  /** Gives {@link removeStudy} the playback position file when it remembers this study; a file that is absent or cannot be read or parsed remembers nothing and is left in place. @example await this.playbackPathsNaming(study.id) // => ['/…/playback.v1.json'] */
  private async playbackPathsNaming(studyId: StudyId): Promise<string[]> {
    const path = join(this.directory, PLAYBACK_PREFERENCE_FILE)
    const names = await readBoundedFile(path, PLAYBACK_PREFERENCE_LIMIT_BYTES)
      .then((bytes) =>
        playbackPreferenceNamesStudy(JSON.parse(bytes.toString()), studyId),
      )
      .catch(() => false)
    return names ? [path] : []
  }

  /** Explicit Retry repairs current archive sidecars while unsupported historical bytes and a study a newer Codebook saved under a known file name, its archive or its catalog sidecar, stay untouched; the library directory is listed once for all studies. @example await library.reconcile() */
  reconcile(): Promise<void> {
    return this.locked(async (recoveredNames, failedStudyIds) => {
      for (const entry of await this.entries(recoveredNames)) {
        // Skip studies whose commit pointer failed recovery so one corrupt pointer neither crashes reconciliation nor re-certifies a stale canonical archive beside it.
        if (failedStudyIds?.has(entry.id)) continue
        // Only a study whose newest archive has a known format with a checkpoint goes on: a study listed as `newer` by its file name never reaches the read below.
        if (!this.keepsCheckpoint(entry.format)) continue
        // Explicit Retry verifies content too; a matching stat cannot repair or certify a wrong checkpoint hash. The listing found no newer archive for this study, so the read is told of none; a newer format inside a known file is found by the read itself.
        const checkpoint = await this.checkpointOf(entry.id, undefined).catch(
          (error: unknown) => {
            // A known file name that holds a newer Codebook's format, the archive or the sidecar, is that study's and is kept as it is; the other studies are still repaired.
            if (error instanceof NewerStudyFormatError) return undefined
            throw error
          },
        )
        if (checkpoint?.status === 'failed')
          await this.writeMetadata(checkpoint.study)
      }
    })
  }

  /** Returns the canonical archive's stat when canonical already holds `archiveHash` (so materialization keeps canonical's inode), else the freshly staged archive's stat. */
  private async survivingArchiveStat(
    canonicalPath: string,
    stagedPath: string,
    archiveHash: string,
  ) {
    const canonicalStat = await this.archiveStatIfPresent(canonicalPath)
    if (canonicalStat) {
      const canonicalBytes = await readBoundedFile(
        canonicalPath,
        MAX_STUDY_ARCHIVE_BYTES,
      ).catch(() => undefined)
      if (canonicalBytes && sha256(canonicalBytes) === archiveHash)
        return canonicalStat
    }
    return this.archiveStat(stagedPath)
  }

  /** Drains accepted writes (including active lock-held and atomic checkpoint writes) at reader retirement; each caller still observes its own rejected write. @example await library.flush() */
  flush(): Promise<void> {
    return drainSerializedAndLockHeldWrites(
      () => this.writes,
      this.lockHeldWrites,
    )
  }

  /** Creates only private extension storage with durable ancestor directory fsync; called by reads and mutations. @example await this.initialize() */
  private async initialize(): Promise<void> {
    await ensureDurableDirectory(this.directory)
    await chmod(this.directory, PRIVATE_DIRECTORY_MODE)
  }

  /** Distinguishes absence from other failures so unreadable newer data never falls back. @example await this.optionalStat(path) */
  private optionalStat(path: string) {
    return lstat(path).catch((error) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
  }

  /** Gives {@link list} the stat of an archive, or nothing when the archive left the library since the directory was read; any other failure is the archive's own. @example await this.archiveStatIfPresent(path) */
  private archiveStatIfPresent(
    path: string,
  ): Promise<Awaited<ReturnType<LearningLibrary['archiveStat']>> | undefined> {
    return this.archiveStat(path).catch((error: unknown) => {
      if (systemErrorCode(error) === 'ENOENT') return undefined
      throw error
    })
  }

  /** Bounds archives and rejects links/non-files before bytes enter the reader. @example await this.archiveStat(path) */
  private async archiveStat(path: string) {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > MAX_STUDY_ARCHIVE_BYTES)
      throw new Error('Study file is not a bounded regular archive.')
    return stat
  }

  /**
   * Coalesces the archive file names and active `<id>.commit.json` pointers of the library directory into one entry per study, before the retained-study count limit is applied; called by every admission, count and read, and by {@link reconcile}.
   * @param prelistedNames - Optional listing already read under the storage lock.
   * @returns One entry per study with the path, the format and the format number of its newest archive or commit pointer.
   * @example await this.entries() // => [{ id, path: '/…/<id>.study.v3.json', format: 'v3', version: 3 }]
   */
  private async entries(prelistedNames?: string[]): Promise<LibraryEntry[]> {
    return this.entriesWithPointers(
      prelistedNames ?? (await this.libraryNames()),
    )
  }

  /** Re-resolves a study's canonical entry from the library directory after its commit pointer disappeared mid-listing. */
  private async canonicalEntryForStudy(
    id: string,
  ): Promise<LibraryEntry | undefined> {
    const names = await readdir(this.directory).catch(() => [])
    return this.entriesOfNames(names).find((candidate) => candidate.id === id)
  }

  /** Resolves one `<id>.commit.json` file into a catalog listing entry (preserving newer-format pointers as `newer` and corrupt pointer-only studies as `v28`). */
  private async entryOfPointer(
    id: string,
    existing: LibraryEntry | undefined,
  ): Promise<LibraryEntry | undefined> {
    try {
      const pointer = await readCommitPointerIfPresent(
        this.directory,
        id,
        this.workspaceKey,
      )
      if (!pointer)
        return existing ? undefined : this.canonicalEntryForStudy(id)
      const storage = STUDY_STORAGE_FORMATS.find(
        (format) => format.version === pointer.studyVersion,
      )
      return {
        id,
        path: join(this.directory, pointer.archiveFile),
        format: storage ? storage.format : 'newer',
        version: pointer.studyVersion,
      }
    } catch (error) {
      if (error instanceof NewerStudyFormatError) {
        return {
          id,
          path: commitPointerPath(this.directory, id),
          format: 'newer',
          version: error.savedFormat,
        }
      }
      // Count corrupt pointer-only studies so they stay visible and occupy a slot rather than vanishing silently.
      if (existing) return undefined
      return {
        id,
        path: commitPointerPath(this.directory, id),
        format: 'v28',
        version: REDACTED_CITATION_STUDY_VERSION,
      }
    }
  }

  /** Overlays active `<id>.commit.json` pointer entries onto {@link entriesOfNames} so pointer-only studies count in `list`, `admits`, and `usage`. */
  private async entriesWithPointers(names: string[]): Promise<LibraryEntry[]> {
    const byId = new Map(
      this.entriesOfNames(names).map((entry) => [entry.id, entry]),
    )
    for (const name of names) {
      const id = commitPointerStudyIdOf(name)
      if (!id) continue
      const existing = byId.get(id)
      const entry = await this.entryOfPointer(id, existing)
      if (entry && this.ownsStudyOver(entry, existing)) byId.set(id, entry)
    }
    return [...byId.values()]
  }

  /** Reads the file names of the library directory once, creating the directory first; called by {@link entries} and by {@link list}, which also looks for what is left of studies without an archive among them. @example await this.libraryNames() // => ['<id>.study.meta.v3.json', '<id>.study.v3.json'] */
  private async libraryNames(): Promise<string[]> {
    await this.initialize()
    return readdir(this.directory)
  }

  /**
   * Coalesces archive file names into one entry a study; the body of {@link entries}, also called by {@link list} with its one reading of the library directory.
   * The highest format number owns a study, also a number this Codebook does not know yet (`<id>.study.v<n>.json`): such a study is listed and counted as `newer`, so an older file of the same study never stands in for it. A file of that shape whose prefix is no study id is not listed.
   * @param names - The file names of the library directory.
   * @returns One entry a study with the path, the format and the format number of its newest archive.
   * @example this.entriesOfNames(['<id>.study.v2.json', '<id>.study.v3.json']) // => [{ id, path: '/…/<id>.study.v3.json', format: 'v3', version: 3 }]
   */
  private entriesOfNames(names: string[]): LibraryEntry[] {
    const entries = new Map<string, LibraryEntry>()
    for (const name of names) {
      const entry = this.entryOfName(name)
      // A file named like an archive whose prefix is no study id (a stray `x.study.v5.json`) is nobody's study and is skipped.
      if (!entry) continue
      if (this.ownsStudyOver(entry, entries.get(entry.id)))
        entries.set(entry.id, entry)
    }
    // More archives than the maximum (a study restored from the Trash into a full library) stay listed, so the learner can delete them; admission refuses new studies until the count is below the limit.
    return [...entries.values()]
  }

  /**
   * Reads the entry a file of the library directory gives its study; called by {@link entries} for every file name.
   * @param name - A file name of the library directory.
   * @returns The study id with the file's path, format and format number; `undefined` for a file that is no study archive ({@link archiveOfName}) and for one whose prefix is no study id.
   * @example this.entryOfName('x.study.v5.json') // => undefined
   */
  private entryOfName(name: string): LibraryEntry | undefined {
    const archive = this.archiveOfName(name),
      parsedId = studyIdSchema.safeParse(archive?.id)
    if (!archive || !parsedId.success) return undefined
    return {
      id: parsedId.data,
      path: join(this.directory, name),
      format: archive.format,
      version: archive.version,
    }
  }

  /**
   * Says whether an archive owns its study over the one found before; asked by {@link entries} for every archive of the library directory.
   * @param entry - The archive just read.
   * @param prior - The study's archive found so far, `undefined` for the first one.
   * @returns `true` for a study's first archive and for one with a higher format number than the one found before.
   * @example this.ownsStudyOver({ id, path, format: 'v3', version: 3 }, { id, path, format: 'v2', version: 2 }) // => true
   */
  private ownsStudyOver(
    entry: LibraryEntry,
    prior: LibraryEntry | undefined,
  ): boolean {
    return !prior || entry.version > prior.version
  }

  /**
   * Reads which study a file of the library directory is the archive of, and in which format; called by {@link entryOfName} for every file name.
   * @param name - A file name of the library directory.
   * @returns The unvalidated study id with the format and its number: a known format by its suffix, `newer` for a format number this Codebook does not know yet. `undefined` for a file that is no study archive.
   * @example this.archiveOfName('a_b.study.v3.json') // => { id: 'a_b', format: 'v3', version: 3 }
   */
  private archiveOfName(
    name: string,
  ): { id: string; format: ArchiveFormat; version: number } | undefined {
    const storage = STUDY_STORAGE_FORMATS.find((format) =>
      name.endsWith(format.archiveSuffix),
    )
    if (storage)
      return {
        id: name.slice(0, -storage.archiveSuffix.length),
        format: storage.format,
        version: storage.version,
      }
    const newer = newerStudyArchive(name)
    return newer && { ...newer, format: 'newer' }
  }

  /** Parses and validates bounded catalog metadata bytes for one study and format version. */
  private parseMetadataBytes(bytes: Buffer, id: string, version: number) {
    const value: unknown = JSON.parse(bytes.toString())
    // The format number is read before the schema, as for an archive: a sidecar of a newer Codebook is refused as that.
    assertReadableStudyFormat(value)
    const metadata = retainedStudyMetadataSchema.parse(value)
    if (
      metadata.version !== version ||
      metadata.id !== id ||
      metadata.workspaceKey !== this.workspaceKey
    )
      throw new Error(
        'Catalog metadata belongs to another study, workspace or format.',
      )
    return metadata
  }

  /** Validates bounded sidecar identity before showing its last validated outcome in the catalog. @example await this.readMetadata(id) */
  private async readMetadata(id: string, version: number) {
    const storage = STUDY_STORAGE_FORMATS.find(
      (format) => format.version === version,
    )
    if (!storage?.metadataSuffix)
      throw new Error('This archive format has no catalog checkpoint.')
    const path = join(this.directory, `${id}${storage.metadataSuffix}`)
    if (!(await lstat(path)).isFile())
      throw new Error('Catalog metadata is not a regular file.')
    return this.parseMetadataBytes(
      await readBoundedFile(path, STUDY_METADATA_LIMIT_BYTES),
      id,
      version,
    )
  }

  /** Builds the validated metadata object for `study` and its archive stat + hash. */
  private buildMetadata(
    study: RetainedStudy,
    stat: Pick<ArchiveStat, 'size' | 'mtimeMs'>,
    archiveHash: string,
  ) {
    const {
      version,
      workspaceKey,
      id,
      profile,
      createdAt,
      savedAt,
      state,
      terminal,
      finalOutcome,
      materialSignature,
    } = study
    return retainedStudyMetadataSchema.parse({
      version,
      workspaceKey,
      id,
      profile,
      createdAt,
      savedAt,
      state,
      terminal,
      finalOutcome,
      materialSignature,
      archive: {
        byteLength: stat.size,
        modifiedMs: stat.mtimeMs,
        hash: archiveHash,
      },
    })
  }

  /** Writes the sidecar after the archive while the shared writer lock still protects their relationship. @example await this.writeMetadata(study) */
  private async writeMetadata(study: RetainedStudy): Promise<void> {
    const storage = STUDY_STORAGE_FORMATS.find(
      (format) => format.version === study.version,
    )!
    const stat = await this.archiveStat(
      join(this.directory, `${study.id}${storage.archiveSuffix}`),
    )
    const metadata = this.buildMetadata(
      study,
      stat,
      sha256(JSON.stringify(study)),
    )
    await atomicPrivateWrite(
      join(this.directory, `${study.id}${storage.metadataSuffix}`),
      metadata,
      STUDY_METADATA_LIMIT_BYTES,
    )
  }

  /**
   * Serializes this owner and excludes other windows; rolls forward any `<studyId>.commit.json` pointer before running `operation`.
   * @param operation - The write to run under the lock.
   * @param onReleaseFailure - Told what removing the lock threw after the write ended, or that the release left the lock in place; only {@link removeStudy} asks, to name the lock in its answer ({@link removalAfterLockFailure}). Every other write returns its result whole.
   * @example this.locked(() => save())
   */
  private locked<Value>(
    operation: (
      recoveredNames?: string[],
      failedStudyIds?: ReadonlySet<string>,
    ) => Promise<Value>,
    onReleaseFailure?: (error: unknown) => void,
    recoveryOptions?: { skipStudyId?: string; targetStudyId?: string },
  ): Promise<Value> {
    const pending = this.writes.then(async () => {
      await this.initialize()
      return withStorageLock(
        this.directory,
        async () => {
          const recovery = await recoverCommittedPointersUnderLock(
            this.directory,
            this.workspaceKey,
            recoveryOptions,
          )
          return operation(
            recovery.changed ? undefined : recovery.names,
            recovery.failedStudyIds,
          )
        },
        undefined,
        undefined,
        undefined,
        onReleaseFailure,
      )
    })
    this.writes = pending.catch(() => undefined)
    return pending
  }
}
