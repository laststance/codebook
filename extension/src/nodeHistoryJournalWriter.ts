import { lstat, readFile, rm, open, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import {
  HISTORY_PUBLICATION_LOCK_RETRY_DELAY_MS,
  HISTORY_PUBLICATION_LOCK_WAIT_MS,
  NODE_TEST_HISTORY_WRITER_FILE,
  PRIVATE_FILE_MODE,
  STORAGE_LOCK_RELEASE_ATTEMPTS,
  STORAGE_LOCK_RELEASE_RETRY_DELAY_MS,
} from './constants'
import type {
  HistorySealStatus,
  HistoryTypes,
  HistoryWriterRules,
} from './historyStorageDescriptor'
import { sha256 } from './runtimeSupport/utils/sha256'
import { atomicPrivateWrite } from './utils/atomicPrivateWrite'
import { currentStorageOwner } from './utils/currentStorageOwner'
import { cutHistoryReason } from './utils/cutHistoryReason'
import { holdsLearnerFiles } from './utils/holdsLearnerFiles'
import { isSameStorageMachine } from './utils/isSameStorageMachine'
import { maskStopInspections } from './utils/maskStopInspections'
import { placeStorageLock } from './utils/placeStorageLock'
import {
  readRecordedOwner,
  type RecordedOwner,
  type StorageOwnerIdentity,
} from './utils/readRecordedOwner'
import { removeStaleStorageLock } from './utils/removeStaleStorageLock'
import { StorageLockHeldError } from './utils/storageLockHeldError'
import { systemErrorCode } from './utils/systemErrorCode'

/** The file names of a history's folder that the store and its writer share. */
export const HISTORY_HEADER_FILE = 'header.json'
export const HISTORY_JOURNAL_FILE = 'events.jsonl'
export const HISTORY_SEAL_FILE = 'sealed.json'
/** The largest header a history is written with and read from. */
export const HISTORY_HEADER_LIMIT_BYTES = 8_388_608
/** The lock file of a history's folder by which the publications of every window take turns ({@link withHistoryPublicationTurn}); present only while one publication runs. */
const HISTORY_PUBLICATION_LOCK_FILE = 'publication.lock'

/** The last publication queued for each history folder of this process, settled whatever its outcome ({@link withHistoryPublicationTurn}); a folder leaves the map once its last queued publication settled. */
const publicationTurns = new Map<string, Promise<void>>()

/** The publication locks this process placed and whose release left them in place, by path ({@link releaseHistoryPublicationLock}): this process's next publication into that folder removes such a lock while it still names this process. A lock this process did not place is never in it, also one that names its process id. */
const unreleasedPublicationLocks = new Set<string>()

/** What a publication does when another window keeps the history's publication lock for the whole {@link HISTORY_PUBLICATION_LOCK_WAIT_MS}: `refuse` runs nothing and throws (a learning material), `publish` runs it without the lock (a seal or a journal entry, whose evidence is never held back longer). */
type WhenPublicationLockStaysHeld = 'refuse' | 'publish'

/**
 * Says whether nothing stands at a publication lock's path; called by {@link removeOwnPublicationLock} and {@link takeOverLeftPublicationLock} after a removal.
 * @param lockPath - The history's {@link HISTORY_PUBLICATION_LOCK_FILE}.
 * @returns `true` when the path holds nothing; `false` when something stands there, and when the look fails for another reason (something may stand there).
 * @example await isLockPathFree('/…/node-tests.v1/<study id>/publication.lock') // => true once the lock was removed
 */
function isLockPathFree(lockPath: string): Promise<boolean> {
  return lstat(lockPath).then(
    () => false,
    (error: unknown) => systemErrorCode(error) === 'ENOENT',
  )
}

/**
 * Removes the publication lock at a path while it names this process; called by {@link releaseHistoryPublicationLock} for each attempt and by {@link takeOverLeftPublicationLock} for a lock that an earlier release of this process left.
 * @param lockPath - The history's {@link HISTORY_PUBLICATION_LOCK_FILE}.
 * @param holder - The owner record this process places.
 * @returns `true` once the path holds no lock of this process: removed now, gone (its folder removed or moved with it), or another window's; `false` while it may still be this process's, because its owner could not be read or its removal failed.
 * @example await removeOwnPublicationLock('/…/node-tests.v1/<study id>/publication.lock', holder) // => true
 */
async function removeOwnPublicationLock(
  lockPath: string,
  holder: RecordedOwner & StorageOwnerIdentity,
): Promise<boolean> {
  const owner = await readRecordedOwner(lockPath)
  // An owner that cannot be read leaves a present lock that may be this process's.
  if (!owner) return isLockPathFree(lockPath)
  if (owner.pid !== holder.pid || !isSameStorageMachine(owner, holder))
    return true
  return unlink(lockPath).then(
    () => true,
    (error: unknown) => systemErrorCode(error) === 'ENOENT',
  )
}

/**
 * Releases the publication lock this process placed once its publication ended, trying again {@link STORAGE_LOCK_RELEASE_ATTEMPTS} times {@link STORAGE_LOCK_RELEASE_RETRY_DELAY_MS} apart, as the storage lock's release does (on Windows a scanner can hold the file for a moment); called by {@link publishUnderHistoryLock}. Never throws: the publication's own result stands.
 * @param lockPath - The history's {@link HISTORY_PUBLICATION_LOCK_FILE}.
 * @param holder - The owner record this process placed.
 * @example await releaseHistoryPublicationLock('/…/node-tests.v1/<study id>/publication.lock', holder)
 */
async function releaseHistoryPublicationLock(
  lockPath: string,
  holder: RecordedOwner & StorageOwnerIdentity,
): Promise<void> {
  for (let attemptsLeft = STORAGE_LOCK_RELEASE_ATTEMPTS; ; attemptsLeft -= 1) {
    if (await removeOwnPublicationLock(lockPath, holder)) {
      unreleasedPublicationLocks.delete(lockPath)
      return
    }
    // A lock still left after the last attempt is removed by this process's next publication into the folder.
    if (attemptsLeft <= 1) {
      unreleasedPublicationLocks.add(lockPath)
      return
    }
    await delay(STORAGE_LOCK_RELEASE_RETRY_DELAY_MS)
  }
}

/**
 * Removes a present publication lock that holds no publication: one this process's own release left, or one whose window is gone, taken over by one window at a time ({@link removeStaleStorageLock}); called by {@link holdHistoryPublicationLock} after a try found the lock present.
 * @param lockPath - The history's {@link HISTORY_PUBLICATION_LOCK_FILE}.
 * @param holder - The owner record this process places.
 * @param holderStarts - The process starts read during this wait, so a live holder's start is read once for the whole wait.
 * @returns `true` when the path is free now, so the next try needs no pause; `false` while a lock stands there: a live window's, or one that could not be removed.
 * @example await takeOverLeftPublicationLock(lockPath, holder, new Map()) // => true for the lock of a window that crashed
 */
async function takeOverLeftPublicationLock(
  lockPath: string,
  holder: RecordedOwner & StorageOwnerIdentity,
  holderStarts: Map<number, Promise<string | undefined>>,
): Promise<boolean> {
  // Only a lock this process placed is its own leftover; any other is judged by its owner, also one that names this process id.
  if (unreleasedPublicationLocks.has(lockPath))
    await removeOwnPublicationLock(lockPath, holder)
  else
    await removeStaleStorageLock(
      lockPath,
      holder,
      undefined,
      holderStarts,
    ).catch(() => false)
  return isLockPathFree(lockPath)
}

/**
 * Places a history's publication lock ({@link HISTORY_PUBLICATION_LOCK_FILE}), waiting while another window holds it, at most {@link HISTORY_PUBLICATION_LOCK_WAIT_MS}; called by {@link publishUnderHistoryLock} once this process's earlier publications into the folder settled, so this process never waits for a lock of its own.
 * Why: the turn of {@link withHistoryPublicationTurn} orders this window's seal, journal entries and learning material only; the lock orders them against another window's, so a seal or an entry that withdraws a stop never lands between a material's last citation check and its rename (F3). The lock names its owner from the moment it exists ({@link placeStorageLock}), and the folder is never made here, so a folder that is gone stays gone.
 * @param historyDirectory - The history's folder.
 * @returns The lock's release once it is placed; `undefined` when another live window kept it for the whole wait.
 * @throws What placing the lock throws for another reason than a lock that is present, for example `ENOENT` for a folder that is gone.
 * @example const release = await holdHistoryPublicationLock('/…/node-tests.v1/<study id>') // => a release, or undefined after 2 s of another window's lock
 */
async function holdHistoryPublicationLock(
  historyDirectory: string,
): Promise<(() => Promise<void>) | undefined> {
  const lockPath = join(historyDirectory, HISTORY_PUBLICATION_LOCK_FILE)
  const holder = { pid: process.pid, ...(await currentStorageOwner()) }
  const holderStarts = new Map<number, Promise<string | undefined>>()
  const deadline = performance.now() + HISTORY_PUBLICATION_LOCK_WAIT_MS
  for (;;) {
    try {
      await placeStorageLock(lockPath, holder)
      return (): Promise<void> =>
        releaseHistoryPublicationLock(lockPath, holder)
    } catch (error) {
      if (systemErrorCode(error) !== 'EEXIST') throw error
    }
    // A lock that holds no publication is taken over and tried again at once; a live window's is waited for until the bound.
    if (await takeOverLeftPublicationLock(lockPath, holder, holderStarts))
      continue
    if (performance.now() >= deadline) return undefined
    await delay(HISTORY_PUBLICATION_LOCK_RETRY_DELAY_MS)
  }
}

/**
 * Runs one publication under the history's publication lock, the cross-window half of {@link withHistoryPublicationTurn}, which calls it once this process's earlier publications into the folder settled.
 * @param historyDirectory - The history's folder.
 * @param publish - The publication, told whether it holds the lock: `false` only for `publish` without it, when another window may be publishing into the folder meanwhile.
 * @param whenLockStaysHeld - What to do when the lock cannot be had ({@link WhenPublicationLockStaysHeld}); also when placing it fails for another reason (a folder that is gone, a full disk).
 * @returns What `publish` returned.
 * @throws {@link StorageLockHeldError} for `refuse` while another window kept the lock for the whole wait, and for `refuse` what placing the lock threw; nothing is published then. What `publish` threw.
 * @example await publishUnderHistoryLock(historyDirectory, (holdsPublicationLock) => this.publishSeal(status, reason, journal, holdsPublicationLock), 'publish')
 */
async function publishUnderHistoryLock<Value>(
  historyDirectory: string,
  publish: (holdsPublicationLock: boolean) => Promise<Value>,
  whenLockStaysHeld: WhenPublicationLockStaysHeld,
): Promise<Value> {
  let release: (() => Promise<void>) | undefined
  try {
    release = await holdHistoryPublicationLock(historyDirectory)
  } catch (error) {
    // A lock that cannot be placed holds no evidence back; a learning material is refused with what placing it threw.
    if (whenLockStaysHeld === 'refuse') throw error
  }
  if (!release) {
    if (whenLockStaysHeld === 'refuse')
      throw new StorageLockHeldError(
        'Another Codebook window is publishing into this history (its seal, a journal entry or a learning material); nothing was written.',
      )
    return publish(false)
  }
  try {
    return await publish(true)
  } finally {
    await release()
  }
}

/**
 * Runs one publication into a history's folder once the publications of the same folder queued before it in this process have settled, and under the history's publication lock, which orders it against the publications of every other window ({@link publishUnderHistoryLock}): the seal (or the removal of a history that holds nothing to replay, made only under the lock), a test history's journal entries other than an output, and a learning material with the citation check it was last checked by take turns, so neither a seal nor an entry that withdraws a stop lands between a material's last check and its rename, in this window or another (F3), unless another window waited out the lock for its seal or entry (the material then checks again after its rename).
 * Called by {@link HistoryJournalWriter.finish} for the seal, by {@link HistoryJournalWriter.append} for an entry that can change what a material may cite, and by {@link NodeHistoryStore.saveLearningMaterial} for the material.
 * @param historyDirectory - The history's folder, named by the same path by the store and by the writer the store made for it.
 * @param publish - The publication; it starts once the earlier ones of the folder settled, also when they failed, and is told whether it holds the publication lock (`false` only for `publish` without it).
 * @param whenLockStaysHeld - What to do when another window keeps the publication lock for the whole {@link HISTORY_PUBLICATION_LOCK_WAIT_MS}: `refuse` for a learning material, `publish` for a seal or an entry ({@link WhenPublicationLockStaysHeld}).
 * @returns What `publish` returned.
 * @throws What `publish` threw, and for `refuse` the {@link StorageLockHeldError} of a lock another window kept; a failed publication does not hold back the next one.
 * @example await withHistoryPublicationTurn(historyDirectory, () => atomicPrivateWrite(sealPath, seal, limitBytes), 'publish')
 */
export function withHistoryPublicationTurn<Value>(
  historyDirectory: string,
  publish: (holdsPublicationLock: boolean) => Promise<Value>,
  whenLockStaysHeld: WhenPublicationLockStaysHeld,
): Promise<Value> {
  const earlier = publicationTurns.get(historyDirectory) ?? Promise.resolve()
  const publication = earlier.then(() =>
    publishUnderHistoryLock(historyDirectory, publish, whenLockStaysHeld),
  )
  const settled = publication.then(
    () => undefined,
    () => undefined,
  )
  publicationTurns.set(historyDirectory, settled)
  // The folder's entry goes once no later publication queued behind this one, so the map holds only folders with a publication in flight.
  void settled.then(() => {
    if (publicationTurns.get(historyDirectory) === settled)
      publicationTurns.delete(historyDirectory)
  })
  return publication
}

/**
 * Serializes fsynced journal appends so every kind of evidence keeps one verified timeline, for any history profile: the profile's rules decide what an entry may follow, the writer decides durability. The first failed entry ends that timeline; the verified prefix can still be sealed as partial.
 * Built by a profile's storage descriptor ({@link HistoryStorageDescriptor.createWriter}) and returned by {@link NodeTestHistoryStore.start}; its subclasses add the entry methods of their profile.
 * It separates closed to new appends from draining accepted appends: an entry accepted before the seal began is written, then the seal follows; one offered after is refused at the call.
 * @example await writer.finish('partial', 'Cancelled by the learner.')
 */
/** The failure of an append an entry or byte bound refused; a live run's header tells it from a disk failure ({@link ChromeExtensionHistoryRecorder.livePartialCode}). */
export class HistoryLimitReachedError extends Error {}

/**
 * The refusal of an entry that would use the room a profile keeps free for its closing entries ({@link HistoryWriterRules.reserveFor}).
 * Unlike a limit, it ends nothing: the writer goes on accepting the entries that may use the reserve, and the seal still names the size limit.
 */
export class HistoryReserveReachedError extends HistoryLimitReachedError {}

/**
 * Words a limit refusal as a reserve refusal when the entry ran into the room its profile keeps for closing entries, else as a plain limit; called by {@link HistoryJournalWriter} for the event and the byte limit.
 * @param reserve - The room the refused entry may not use; absent for an entry with no reserve.
 * @param message - The refusal's words.
 * @returns A {@link HistoryReserveReachedError} with a reserve, else a {@link HistoryLimitReachedError}.
 * @example limitRefusal({ bytes: 4096, entries: 3 }, 'Node history reached its event limit.') instanceof HistoryReserveReachedError // => true
 */
function limitRefusal(
  reserve: { bytes: number; entries: number } | undefined,
  message: string,
): HistoryLimitReachedError {
  return reserve
    ? new HistoryReserveReachedError(message)
    : new HistoryLimitReachedError(message)
}

export class HistoryJournalWriter<Types extends HistoryTypes> {
  private sequence = 0
  private entries = 0
  /** Journal bytes written by confirmed entries; anything beyond them is a torn write. */
  private confirmedBytes = 0
  /** The first refused or failed entry; later evidence would follow a gap. */
  private failure?: Error
  /** Whether an entry or byte bound refused an entry. */
  private limitReached = false
  private pending: Promise<void> = Promise.resolve()
  private closed = false
  /** Set when the seal began: new appends are refused, the accepted ones still drain. */
  private closing = false
  /** Set by {@link abandon}: a seal still in flight checks it before it publishes `sealed.json`. */
  private abandoned = false
  private finishOperation?: Promise<string | undefined>
  /** The SHA-256 of the journal this writer sealed; `undefined` before the seal and after an abandoned one. */
  private sealedHash?: string
  /** Set when the seal removed the folder because the history held nothing to replay. */
  private removedAsEmpty = false
  /** Set once the store was told that this writer closed ({@link NodeHistoryJournalWriter.reportClosed}). */
  private closedReported = false

  constructor(
    private readonly directory: string,
    private currentHeader: Types['Header'],
    private readonly onClosed: () => void,
    protected readonly rules: HistoryWriterRules<Types>,
  ) {}

  /** The history's header as its file holds it; an entry can raise its version ({@link writeEntry}). @example writer.header.studyId */
  get header(): Types['Header'] {
    return this.currentHeader
  }

  /**
   * Counts the entries this writer confirmed, the journal's entry count once sealed; read by {@link StudyService.sealNodeHistory}, which keeps it for the run's outcome: a replay needs at least one entry.
   * @example writer.entryCount // => 4
   */
  get entryCount(): number {
    return this.entries
  }

  /**
   * Fsyncs and seals the journal; after a failed entry only the verified prefix can be sealed, as partial; called by {@link StudyService.stopRecord}.
   * The profile's rules decide whether `complete` is honest; a repeated or concurrent call joins the first one, so Save, Stop and a self-exit at once give one seal. The seal is published in the history's publication turn ({@link withHistoryPublicationTurn}), after a learning material whose publication is in flight in this window or another, so it never lands between that material's last citation check and its write; a lock another window keeps for the whole wait holds the seal back no longer, and a history that holds nothing to replay is then sealed instead of removed.
   * @param status - `complete` for evidence the caller verified as whole, else `partial`.
   * @param reason - Why a partial history ended.
   * @returns The SHA-256 of the sealed journal, the run's `recording.contextHash`; `undefined` when the writer was abandoned before the call (nothing is sealed, nothing throws).
   * @throws When the profile refuses `complete`, the journal holds bytes no entry confirmed, the seal cannot be written, or the writer is abandoned while this seal is in flight (a `sealed.json` it already published is removed again, and a history that holds nothing to replay keeps its folder).
   * @example await writer.finish('partial', 'Cancelled by the learner.') // => 'a3f…'
   */
  finish(
    status: HistorySealStatus,
    reason?: string,
  ): Promise<string | undefined> {
    if (this.closed) return Promise.resolve(this.sealedHash)
    if (this.finishOperation) return this.finishOperation
    const operation = (async () => {
      this.closing = true
      // Every entry accepted before this call is ahead of the seal in the queue.
      await this.pending
      this.rules.assertSealable(status, Boolean(this.failure))
      const path = join(this.directory, HISTORY_JOURNAL_FILE),
        journal = await readFile(path)
      // A write torn by an I/O failure leaves bytes no entry confirmed; sealing them would certify a journal readers must refuse.
      if (journal.byteLength !== this.confirmedBytes) {
        this.failure ??= new Error(
          'Node history journal has bytes its writer never confirmed.',
        )
        throw new Error(
          'Node history journal has bytes its writer never confirmed; it remains an interrupted prefix.',
        )
      }
      // What the seal publishes, or the folder it removes, waits for a learning material whose publication is in flight, in this window or another, and holds the next one back (F3); another window's lock holds the seal back for its wait at most.
      return withHistoryPublicationTurn(
        this.directory,
        (holdsPublicationLock) =>
          this.publishSeal(status, reason, journal, holdsPublicationLock),
        'publish',
      )
    })().catch((error: unknown) => {
      // An abandoned writer stays closed; any other failed seal may be tried again.
      if (!this.abandoned) {
        this.closing = false
        this.finishOperation = undefined
      }
      throw error
    })
    this.finishOperation = operation
    return operation
  }

  /**
   * Removes a history that holds nothing to replay, or publishes the seal of its verified journal; the part of {@link finish} that runs in the history's publication turn ({@link withHistoryPublicationTurn}), once the accepted entries are written and the journal holds no byte they did not confirm.
   * @param status - `complete` or `partial`, as {@link finish} takes it.
   * @param reason - Why a partial history ended.
   * @param journal - The journal's bytes, as the entries confirmed them.
   * @param holdsPublicationLock - Whether the seal holds the history's publication lock; without it (another window kept the lock for the whole wait) a history that holds nothing to replay is sealed, never removed, because that window may be renaming a learning material into the folder.
   * @returns The SHA-256 of the sealed journal, also for a history removed as empty.
   * @throws When the seal cannot be written, or the writer was abandoned while it was in flight (a `sealed.json` already published is removed again, and a history that holds nothing to replay keeps its folder).
   * @example await withHistoryPublicationTurn(this.directory, (holdsPublicationLock) => this.publishSeal('partial', 'Cancelled by the learner.', journal, holdsPublicationLock)) // => 'a3f…'
   */
  private async publishSeal(
    status: HistorySealStatus,
    reason: string | undefined,
    journal: Buffer,
    holdsPublicationLock: boolean,
  ): Promise<string> {
    // A history that holds nothing to replay: its folder is removed when it seals, so it is listed nowhere and takes no place of the saved study limit (D6, F85). A folder that cannot be removed is sealed as any other, and so is one a seal without the lock finds: another window may be renaming a learning material into it.
    if (
      holdsPublicationLock &&
      this.rules.holdsNothingToReplay(this.entries) &&
      // Learning material or understanding marks saved before the first entry keep the folder, sealed as any other (F274).
      !(await holdsLearnerFiles(this.directory))
    ) {
      // An abandon that landed while the seal waited for its turn or looked for learner files: the folder was reported interrupted, so it stays.
      if (this.abandoned)
        throw new Error(
          'Node history seal was abandoned before it was published.',
        )
      if (
        await rm(this.directory, { recursive: true, force: true }).then(
          () => true,
          () => false,
        )
      ) {
        this.sealedHash = sha256(journal)
        this.removedAsEmpty = true
        this.closed = true
        this.reportClosed()
        return this.sealedHash
      }
    }
    const seal = this.rules.buildSeal({
      studyId: this.header.studyId,
      status,
      reason: reason === undefined ? undefined : cutHistoryReason(reason),
      journal,
      entryCount: this.entries,
      endedAt: new Date().toISOString(),
      ...(this.failure ? { appendFailure: this.failure } : {}),
      limitReached: this.limitReached,
    })
    await atomicPrivateWrite(
      join(this.directory, HISTORY_SEAL_FILE),
      seal,
      this.rules.sealLimitBytes,
      // A seal that finishes after the writer was abandoned (a timeout) never publishes: the folder was reported interrupted.
      () => {
        if (this.abandoned)
          throw new Error(
            'Node history seal was abandoned before it was published.',
          )
      },
      // The hash is recorded, and the writer closed, in the tick the rename resolved: the temporary file's cleanup still awaited after it must hide a published seal neither from the recorder's deadline nor from this window's listing, which would read it as recording.
      () => {
        this.sealedHash = seal.journalHash
        this.closed = true
        this.reportClosed()
      },
    )
    // An abandon that landed during the publish itself: the folder was reported interrupted, so the file just published goes again.
    if (this.abandoned) {
      this.sealedHash = undefined
      await rm(join(this.directory, HISTORY_SEAL_FILE), { force: true })
      throw new Error(
        'Node history seal was abandoned before it was published.',
      )
    }
    this.sealedHash = seal.journalHash
    this.closed = true
    // The seal is published first: another window never finds neither the seal nor the record. The removal is awaited by nobody, so a stalled file system cannot hold back a seal that already stands; a record that stays is ignored once the seal exists.
    void this.removeWriterRecord()
    this.reportClosed()
    return seal.journalHash
  }

  /** The hash of the seal this writer published, `undefined` until `sealed.json` stands; read by the recorder's seal bound so a published seal is never abandoned. */
  // fallow-ignore-next-line unused-class-member
  get publishedSealHash(): string | undefined {
    return this.abandoned ? undefined : this.sealedHash
  }

  /** Whether the seal removed this history's folder because it held nothing to replay, so no resource for it answers; read by the recorder to tell a removed history from a sealed one. @example writer.wasRemovedAsEmpty */
  // fallow-ignore-next-line unused-class-member
  get wasRemovedAsEmpty(): boolean {
    return this.removedAsEmpty
  }

  /** The first failure that ended the timeline, if any; read by the run's resource to report a history that is failing while the run lives. @example writer.appendFailure?.message */
  get appendFailure(): Error | undefined {
    return this.failure
  }

  /** Settles, never rejecting, once every entry offered so far is on the disk or was refused; read by a producer that offers its entries in parts. @example await writer.whenWritten() */
  whenWritten(): Promise<void> {
    return this.pending
  }

  /** Whether an entry offered now is refused: the writer is sealing, sealed or abandoned, or an earlier entry failed. @example writer.refusesEntries */
  protected get refusesEntries(): boolean {
    return this.failure !== undefined || this.closed || this.closing
  }

  /**
   * Marks the writer failed without an append having failed: a producer that met a fault of its own (a sink that threw, an entry it could not place) says so, so no later entry follows the gap and the seal reads partial with this cause. The mark takes its place in the queue: entries accepted before it are still written.
   * @param error - What went wrong; the first failure stands.
   * @example writer.markFailed(new Error('A stop was captured after the response.'))
   */
  // Called by the shared node run sink through its writer port, which static analysis cannot trace to this class.
  // fallow-ignore-next-line unused-class-member
  markFailed(error: Error): void {
    this.pending = this.pending.then(() => {
      this.failure ??= error
    })
  }

  /**
   * Marks a failed or timed-out finalization as an interrupted prefix so library readers do not show it as live; a seal still in flight publishes nothing afterwards, and one already published stays (a no-op).
   * @returns Settles, never rejecting, once the removal of the writer's record was tried. With the record gone, another window reads the history as interrupted too; a record that could not be removed keeps the history live for other windows until this editor's process ends ({@link removeWriterRecord}). This window reads it as interrupted at once, so the run's own callers need not wait.
   * @example await writer.abandon() // with the record gone, another window's store reads the history as interrupted
   */
  abandon(): Promise<void> {
    // A seal whose rename resolved stays sealed: the store was told and another window may list it sealed, so a late abandon (the temporary file's cleanup still awaited) retracts nothing.
    if (this.sealedHash !== undefined) return Promise.resolve()
    this.abandoned = true
    this.closed = true
    this.closing = false
    // Other windows read the history as interrupted once the record is gone (F260).
    const recordRemoved = this.removeWriterRecord()
    this.reportClosed()
    return recordRemoved
  }

  /** Tells the store once that this writer no longer writes, from the publish's own tick, the seal's end, a removal of an empty history or an abandon, whichever comes first. @example this.reportClosed() */
  private reportClosed(): void {
    if (this.closedReported) return
    this.closedReported = true
    this.onClosed()
  }

  /** Removes the record of the editor process that writes this history ({@link writeNodeTestWriterRecord}); a record that stays is ignored once its process is gone, and by the seal. @example await this.removeWriterRecord() */
  private removeWriterRecord(): Promise<void> {
    return rm(join(this.directory, NODE_TEST_HISTORY_WRITER_FILE), {
      force: true,
    }).catch(() => undefined)
  }

  /**
   * Queues one entry behind the accepted ones; the entry is numbered, checked against the profile's rules and made durable when its turn comes, so callers in one synchronous step get consecutive numbers in call order.
   * An entry that can change what a learning material may cite is written in the history's publication turn ({@link withHistoryPublicationTurn}), as the seal is: a test history's stop can carry its run's withdrawal of the stops' attribution (F3), which must never land between a material's last citation check and its write, in this window or another.
   * @param input - The entry without its sequence.
   * @param canChangeCitations - `true` for an entry written in the publication turn; {@link NodeTestHistoryWriter} passes it for every entry but an output.
   * @returns Settles when the entry is durable; rejects when it is refused, and the writer then accepts nothing more.
   * @throws Rejects at the call when the seal began or the writer is closed; later, with the profile's refusal, the I/O failure, or the closed writer's refusal when the writer was abandoned while the entry waited for the publication turn (nothing is written then).
   * @example await this.append({ type: 'output', elapsedMs: 1, channel: 'stdout', text: 'ready' })
   * @example await this.append({ type: 'stop', … }, true) // written once a material's publication in flight ended
   */
  protected append(
    input: Omit<Types['Entry'], 'sequence'>,
    canChangeCitations = false,
  ): Promise<void> {
    // Acceptance is decided here, in the caller's turn: an entry offered after the seal began is refused, one offered before it is written.
    if (this.closed || this.closing)
      return Promise.reject(
        this.failure
          ? this.afterFailure(this.failure)
          : new Error('Node history is already sealing or sealed.'),
      )
    const operation = this.pending.then(async () => {
      const { entry, reserve } = this.acceptEntry(input)
      const line = Buffer.from(`${JSON.stringify(entry)}\n`)
      // An entry that can change what a material may cite waits for a material's publication in flight, in this window or another; any other is written at once.
      if (canChangeCitations)
        await withHistoryPublicationTurn(
          this.directory,
          () => {
            // A writer abandoned while the entry waited for its turn was reported interrupted, so the entry is refused; a seal's drain without an abandon still writes it.
            if (this.abandoned)
              throw new Error('Node history is already sealing or sealed.')
            return this.writeEntry(entry, line, reserve)
          },
          'publish',
        )
      else await this.writeEntry(entry, line, reserve)
      this.sequence = entry.sequence
      this.entries++
      this.confirmedBytes += line.byteLength
      this.rules.commit(entry)
    })
    // Later entries and the seal wait for this one without inheriting its rejection.
    this.pending = operation.catch((error: unknown) => {
      // An entry refused only by the reserve leaves the timeline whole: later entries may still follow.
      if (error instanceof HistoryReserveReachedError) return
      this.failure ??= error instanceof Error ? error : new Error(String(error))
    })
    return operation
  }

  /**
   * Numbers one queued entry and checks it against the writer's state, the profile's event limit and its rules, before any byte is written; called by {@link append} when the entry's turn comes.
   * @param input - The entry without its sequence.
   * @returns The numbered entry and the room its profile keeps free for closing entries, when the entry may not use it.
   * @throws The earlier failure, a closed writer, the event limit (a reserve refusal when only the kept room is left) or the profile's refusal.
   * @example this.acceptEntry({ type: 'output', elapsedMs: 1, channel: 'stdout', text: 'ready' }).entry.sequence // => 1
   */
  private acceptEntry(input: Omit<Types['Entry'], 'sequence'>): {
    entry: Types['Entry']
    reserve: { bytes: number; entries: number } | undefined
  } {
    // Evidence after a failed entry would follow a gap, so the verified prefix ends at the first failure.
    if (this.failure) throw this.afterFailure(this.failure)
    if (this.closed)
      throw new Error('Node history is already sealing or sealed.')
    // The one door of every entry to a journal: what a stop inspected is masked by the debugger state saved with it, whichever run took it.
    const entry = this.rules.parseEntry(
      maskStopInspections({ ...input, sequence: this.sequence + 1 }),
    )
    // The room a profile keeps free for its closing entries is off limits to the entries it names.
    const reserve = this.rules.reserveFor?.(entry)
    if (this.entries >= this.rules.maxEntries - (reserve?.entries ?? 0)) {
      this.limitReached = true
      throw limitRefusal(reserve, 'Node history reached its event limit.')
    }
    this.rules.check(entry)
    return { entry, reserve }
  }

  /**
   * Writes one checked entry, after the header it needs when the history's present one is too old for it ({@link HistoryWriterRules.headerFor}): the header first, so no reader meets the entry under a header that does not announce it.
   * Called by {@link append} once the entry may be written.
   * @param entry - The numbered entry.
   * @param line - Its JSON line.
   * @param reserve - The room kept free for closing entries, when this entry may not use it.
   * @throws What replacing the header or appending the line throws; the header then stands without the entry, which every reader of that header accepts.
   * @example await this.writeEntry(entry, line, undefined)
   */
  private async writeEntry(
    entry: Types['Entry'],
    line: Buffer,
    reserve: { bytes: number; entries: number } | undefined,
  ): Promise<void> {
    const header = this.rules.headerFor?.(entry, this.currentHeader)
    if (header !== undefined) {
      await atomicPrivateWrite(
        join(this.directory, HISTORY_HEADER_FILE),
        header,
        HISTORY_HEADER_LIMIT_BYTES,
      )
      this.currentHeader = header
    }
    await this.appendLine(line, reserve)
  }

  /**
   * Appends one checked line to the journal and flushes it, refusing a line past the profile's byte limit (less the kept room); called by {@link writeEntry} after {@link acceptEntry}.
   * @param line - The entry's JSON line.
   * @param reserve - The room kept free for closing entries, when this entry may not use it.
   * @throws The storage limit (a reserve refusal when only the kept room is left) or the I/O failure.
   * @example await this.appendLine(Buffer.from('{"type":"output"}\n'), undefined)
   */
  private async appendLine(
    line: Buffer,
    reserve: { bytes: number; entries: number } | undefined,
  ): Promise<void> {
    const path = join(this.directory, HISTORY_JOURNAL_FILE),
      handle = await open(path, 'a', PRIVATE_FILE_MODE)
    try {
      const stat = await handle.stat()
      if (
        stat.size + line.byteLength >
        this.rules.journalLimitBytes - (reserve?.bytes ?? 0)
      ) {
        this.limitReached = true
        throw limitRefusal(
          reserve,
          'Node history reached its storage limit; existing evidence remains readable.',
        )
      }
      await handle.writeFile(line)
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  /** Words the refusal of an entry that follows a failed one. */
  private afterFailure(failure: Error): Error {
    return new Error(
      `Node history stopped accepting evidence after an earlier entry failed: ${failure.message}`,
    )
  }
}
