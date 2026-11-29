import { readFile, rm, open } from 'node:fs/promises'
import { join } from 'node:path'

import { NODE_TEST_HISTORY_WRITER_FILE, PRIVATE_FILE_MODE } from './constants'
import type {
  HistoryTypes,
  HistoryWriterRules,
} from './historyStorageDescriptor'
import { sha256 } from './runtimeSupport/utils/sha256'
import { atomicPrivateWrite } from './utils/atomicPrivateWrite'
import { cutHistoryReason } from './utils/cutHistoryReason'
import { holdsLearnerFiles } from './utils/holdsLearnerFiles'

/** The file names of a history's folder that the store and its writer share. */
export const HISTORY_HEADER_FILE = 'header.json'
export const HISTORY_JOURNAL_FILE = 'events.jsonl'
export const HISTORY_SEAL_FILE = 'sealed.json'

/** The last publication queued for each history folder of this process, settled whatever its outcome ({@link withHistoryPublicationTurn}); a folder leaves the map once its last queued publication settled. */
const publicationTurns = new Map<string, Promise<void>>()

/**
 * Runs one publication into a history's folder once the publications of the same folder queued before it in this process have settled: the seal (or the removal of a history that holds nothing to replay) and a learning material with the citation check it was last checked by take turns, so a seal never lands between a material's check and its rename (F3).
 * Called by {@link HistoryJournalWriter.finish} for the seal and by {@link NodeHistoryStore.saveLearningMaterial} for the material. The turn orders this window's writer and store only; another window's writer publishes its seal outside it.
 * @param historyDirectory - The history's folder, named by the same path by the store and by the writer the store made for it.
 * @param publish - The publication; it starts once the earlier ones of the folder settled, also when they failed.
 * @returns What `publish` returned.
 * @throws What `publish` threw; a failed publication does not hold back the next one.
 * @example await withHistoryPublicationTurn(historyDirectory, () => atomicPrivateWrite(sealPath, seal, limitBytes))
 */
export function withHistoryPublicationTurn<Value>(
  historyDirectory: string,
  publish: () => Promise<Value>,
): Promise<Value> {
  const earlier = publicationTurns.get(historyDirectory) ?? Promise.resolve()
  const publication = earlier.then(publish)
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
    readonly header: Types['Header'],
    private readonly onClosed: () => void,
    protected readonly rules: HistoryWriterRules<Types>,
  ) {}

  /**
   * Counts the entries this writer confirmed, the journal's entry count once sealed; read by {@link StudyService.sealNodeHistory}, which keeps it for the run's outcome: a replay needs at least one entry.
   * @example writer.entryCount // => 4
   */
  get entryCount(): number {
    return this.entries
  }

  /**
   * Fsyncs and seals the journal; after a failed entry only the verified prefix can be sealed, as partial; called by {@link StudyService.stopRecord}.
   * The profile's rules decide whether `complete` is honest; a repeated or concurrent call joins the first one, so Save, Stop and a self-exit at once give one seal. The seal is published in the history's publication turn ({@link withHistoryPublicationTurn}), after a learning material of this window whose publication is in flight, so it never lands between that material's last citation check and its write.
   * @param status - `complete` for evidence the caller verified as whole, else `partial`.
   * @param reason - Why a partial history ended.
   * @returns The SHA-256 of the sealed journal, the run's `recording.contextHash`; `undefined` when the writer was abandoned before the call (nothing is sealed, nothing throws).
   * @throws When the profile refuses `complete`, the journal holds bytes no entry confirmed, the seal cannot be written, or the writer is abandoned while this seal is in flight (a `sealed.json` it already published is removed again).
   * @example await writer.finish('partial', 'Cancelled by the learner.') // => 'a3f…'
   */
  finish(
    status: 'complete' | 'partial',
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
      // What the seal publishes, or the folder it removes, waits for a learning material of this window whose publication is in flight, and holds the next one back (F3).
      return withHistoryPublicationTurn(this.directory, () =>
        this.publishSeal(status, reason, journal),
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
   * @returns The SHA-256 of the sealed journal, also for a history removed as empty.
   * @throws When the seal cannot be written, or the writer was abandoned while it was in flight (a `sealed.json` already published is removed again).
   * @example await withHistoryPublicationTurn(this.directory, () => this.publishSeal('partial', 'Cancelled by the learner.', journal)) // => 'a3f…'
   */
  private async publishSeal(
    status: 'complete' | 'partial',
    reason: string | undefined,
    journal: Buffer,
  ): Promise<string> {
    // A history that holds nothing to replay: its folder is removed when it seals, so it is listed nowhere and takes no place of the saved study limit (D6, F85). A folder that cannot be removed is sealed as any other.
    if (
      this.rules.holdsNothingToReplay(this.entries) &&
      // Learning material or understanding marks saved before the first entry keep the folder, sealed as any other (F274).
      !(await holdsLearnerFiles(this.directory)) &&
      (await rm(this.directory, { recursive: true, force: true }).then(
        () => true,
        () => false,
      ))
    ) {
      this.sealedHash = sha256(journal)
      this.removedAsEmpty = true
      this.closed = true
      this.reportClosed()
      return this.sealedHash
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
   * @param input - The entry without its sequence.
   * @returns Settles when the entry is durable; rejects when it is refused, and the writer then accepts nothing more.
   * @throws Rejects at the call when the seal began or the writer is closed; later, with the profile's refusal or the I/O failure.
   * @example await this.append({ type: 'output', elapsedMs: 1, channel: 'stdout', text: 'ready' })
   */
  protected append(input: Omit<Types['Entry'], 'sequence'>): Promise<void> {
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
      await this.appendLine(line, reserve)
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
    const entry = this.rules.parseEntry({
      ...input,
      sequence: this.sequence + 1,
    })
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
   * Appends one checked line to the journal and flushes it, refusing a line past the profile's byte limit (less the kept room); called by {@link append} after {@link acceptEntry}.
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
