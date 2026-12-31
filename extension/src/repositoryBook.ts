import { chmod, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import {
  BOOK_FILE_LIMIT_BYTES,
  BOOK_INPUT_LIMIT_BYTES,
  BOOK_LATER_FOLDER,
  BOOK_LATER_FOLDER_SUBJECT,
  BOOK_LIST_LIMIT,
  BOOK_MAX_REVISIONS,
  BOOK_OWN_FOLDER_LIMIT,
  BOOK_PREPARE_TIMEOUT_MS,
  BOOK_REVISION_LIMIT_BYTES,
  BOOK_SCHEMA_VERSION_V2,
  BOOK_STORAGE_FORMATS,
  PRIVATE_DIRECTORY_MODE,
} from './constants'
import type { StudyId } from './domainTypes'
import { StudyArchiveUnavailableError, StudyError } from './errors'
import type { LearningLibrary, SavedCheckpoint } from './learningLibrary'
import { RecordingStore } from './recordingStore'
import {
  bookIdSchema,
  bookPublishIntentSchema,
  type BookDocument,
  type BookObservationBinding,
  type BookPublishIntent,
  type BookRevision,
  type RepositoryBook,
} from './repositorySchemas'
import type { RepositorySourceService } from './repositorySource'
import { sha256 } from './runtimeSupport/utils/sha256'
import { atomicPrivateWrite } from './utils/atomicPrivateWrite'
import { bookFileIn, type StoredBookFile } from './utils/bookFileIn'
import { bookFilesIn } from './utils/bookFilesIn'
import { bookIdsNewestFirst } from './utils/bookIdsNewestFirst'
import { bookIntentDigest } from './utils/bookIntentDigest'
import { bookObservationHash } from './utils/bookObservationHash'
import { causeRootsFor } from './utils/causeRootsFor'
import { ensureDurableStorageFolder } from './utils/ensureDurableDirectory'
import { laterBooksFolderOf } from './utils/laterBooksFolderOf'
import { projectRecording } from './utils/projectRecording'
import { readBoundedFile } from './utils/readBoundedFile'
import { sanitizeCause } from './utils/sanitizeCause'
import { validateRepositoryBook } from './utils/validateRepositoryBook'
import { withStorageLock } from './utils/withStorageLock'

/** One book of a library's list: what it is called and which revisions it has, or why it cannot be read. */
export interface ListedBook {
  bookId: string
  revision?: number
  title?: string
  firstNodeId?: string
  revisions?: number[]
  status: 'available' | 'unavailable'
  reason?: string
}

/** What {@link RepositoryBookStore.list} answers. */
export interface RepositoryBookList {
  /** The books written last, at most {@link BOOK_LIST_LIMIT}, and those the caller asked for, sorted by id. */
  books: ListedBook[]
  /** How many books the library keeps, in both of its folders. */
  total: number
  /** The ids of the kept books that `books` leaves out, the one written last first. */
  unlistedBookIds: string[]
}

/**
 * Owns the immutable book history beside {@link LearningLibrary}; agents publish text without navigation or understanding authority.
 * No book is ever removed. The first {@link BOOK_OWN_FOLDER_LIMIT} stand in the library's own folder, where a window with an older Codebook goes on reading them, and every later one in {@link BOOK_LATER_FOLDER} below it. A book stays where it was published first, with the files of both formats.
 * A book is looked for in the library's own folder first. No Codebook publishes an id that it finds in either folder. Only an older Codebook, which does not know the second folder, could publish such an id again, and only after files were taken out of the full folder by hand: then the book in the library's own folder is the one that every Codebook reads, and the other file stays as it is.
 * @example await books.publish(intent)
 */
export class RepositoryBookStore {
  private readonly pending = new Set<Promise<unknown>>()
  private readonly retirement = new AbortController()
  lastTiming?: { preparationMs: number; queueMs: number; heldMs: number }
  constructor(
    readonly sources: RepositorySourceService,
    readonly library: LearningLibrary,
    private readonly now = Date.now,
  ) {}

  /**
   * Lists the books written last, read one at a time; of the others it reads none, however many there are. Called for the Repository Wiki ({@link RepositoryReader}) and for a chat ({@link readRepositoryResource}).
   * A book that cannot be read is listed with the reason and hides no other one. A link in the place of the second folder is such an entry too, named `books/`.
   * The time is that of the file. A copy or a restored backup can change it: then other books are listed, and each still opens by its id.
   * @param openedBookIds - Books that are listed whatever their age: the ones opened in the Repository Wiki. An id that no book has is passed over.
   * @returns The listed books, how many there are, and the ids of the others.
   * @example await books.list() // => { books: [{ bookId: 'architecture', revision: 2, … }, …], total: 71, unlistedBookIds: ['first-question', …] }
   */
  async list(
    openedBookIds: Iterable<string> = [],
  ): Promise<RepositoryBookList> {
    await mkdir(this.library.directory, {
      recursive: true,
      mode: PRIVATE_DIRECTORY_MODE,
    })
    const inOwnFolder = await bookFilesIn(this.library.directory)
    const later = await this.laterBookFiles()
    // The library's own folder goes before the second one, as in every read by id.
    const files = new Map([...later.files, ...inOwnFolder])
    const newestFirst = await bookIdsNewestFirst(files)
    const listedIds = new Set(newestFirst.slice(0, BOOK_LIST_LIMIT))
    for (const bookId of openedBookIds)
      if (files.has(bookId)) listedIds.add(bookId)
    const books: ListedBook[] = []
    for (const bookId of [...listedIds].sort())
      books.push(await this.describe(bookId))
    if (later.refusal !== undefined)
      books.push(this.unavailable(`${BOOK_LATER_FOLDER}/`, later.refusal))
    return {
      books,
      total: files.size,
      unlistedBookIds: newestFirst.filter((bookId) => !listedIds.has(bookId)),
    }
  }

  /** Finds the books of the second folder for {@link list}; a folder that Codebook refuses to read answers its refusal, so that the books of the library's own folder stay listed. @example await this.laterBookFiles() // => { files: Map { 'later' => '/…/books/later.book.v2.json' } } */
  private async laterBookFiles(): Promise<{
    files: ReadonlyMap<string, string>
    refusal?: unknown
  }> {
    try {
      const folder = await laterBooksFolderOf(this.library.directory)
      return { files: folder ? await bookFilesIn(folder) : new Map() }
    } catch (refusal) {
      return { files: new Map(), refusal }
    }
  }

  /** Describes one stored book for {@link list}: its title and revisions, or why it cannot be read. @example await this.describe('architecture') // => { bookId: 'architecture', revision: 2, revisions: [1, 2], status: 'available', … } */
  private async describe(bookId: string): Promise<ListedBook> {
    try {
      const book = await this.readStored(bookId)
      if (!book) throw new Error('Book disappeared.')
      const latest = book.revisions.at(-1)!
      return {
        bookId,
        revision: latest.revision,
        title: latest.document.title,
        firstNodeId: latest.document.nodes[0]!.id,
        revisions: book.revisions.map((revision) => revision.revision),
        status: 'available',
      }
    } catch (error) {
      return this.unavailable(bookId, error)
    }
  }

  /** Words a listed entry that cannot be read. The reason reaches the agent and the reader: a read failure names the storage folder or the repository, which it shows as <storage> and <workspace> (F264). @example this.unavailable('architecture', error).status // => 'unavailable' */
  private unavailable(bookId: string, error: unknown): ListedBook {
    return {
      bookId,
      status: 'unavailable',
      reason: this.reasonOf(error),
    }
  }

  /** Words a storage failure without the private paths it names; called by {@link unavailable} and {@link refuseSearch}. @example this.reasonOf(error) // => "EACCES: permission denied, scandir '<storage>/books'" */
  private reasonOf(error: unknown): string {
    return sanitizeCause(
      error,
      causeRootsFor([this.library.directory], this.sources.workspace),
    )
  }

  /** Reads an exact retained revision and verifies each linked checkpoint; current source drift remains separate from copied bytes. @example await books.read('architecture', 1) */
  async read(bookId: string, revision: number) {
    const { revision: selected, latestRevision } = await this.readDefinition(
      bookId,
      revision,
    )
    const links = [],
      checkpoints = new Map<StudyId, Promise<SavedCheckpoint>>()
    const recordings = new RecordingStore(
      this.library.directory,
      this.library.workspaceKey,
    )
    const recorded = new Map<
      StudyId,
      Promise<{
        index: Awaited<ReturnType<RecordingStore['read']>>
        context: Awaited<ReturnType<RecordingStore['readContextAsRecorded']>>
      }>
    >()
    // Failed history is an unavailable destination, not an invented observation or a lost article.
    for (const binding of selected.observations) {
      try {
        await this.verifyBinding(binding, checkpoints)
        let recording: {
          status: 'available' | 'unavailable'
          reason?: string
          outcome?: string
        }
        try {
          let pending = recorded.get(binding.studyId)
          if (!pending) {
            pending = Promise.all([
              recordings.read(binding.studyId),
              // Compared with the observation hash the article pinned; no value of it leaves here.
              recordings.readContextAsRecorded(binding.studyId),
            ]).then(([index, context]) => ({ index, context }))
            recorded.set(binding.studyId, pending)
          }
          const { index, context } = await pending,
            projection = projectRecording(
              index,
              context.context,
              binding.elapsedMs,
            )
          if (
            !projection.observation ||
            projection.observation.id !== binding.observationId ||
            bookObservationHash(projection.observation) !==
              binding.observationHash
          )
            throw new Error(
              'The recording does not contain this exact observation.',
            )
          recording = { status: 'available', outcome: index.status }
        } catch (error) {
          recording = {
            status: 'unavailable',
            reason: `Recording unavailable: ${String(error)}`,
          }
        }
        links.push({ ...binding, status: 'available' as const, recording })
      } catch (error) {
        links.push({
          ...binding,
          status: 'unavailable' as const,
          reason: String(error),
          recording: {
            status: 'unavailable' as const,
            reason: 'The linked observation checkpoint is unavailable.',
          },
        })
      }
    }
    return { bookId, revision: selected, latestRevision, links }
  }

  /** Acquires exact immutable article content for reading or runtime binding without loading unrelated recording destinations. @example await books.readDefinition('architecture', 1) */
  async readDefinition(bookId: string, revision: number) {
    const book = await this.readStored(bookId),
      selected = book?.revisions.find((value) => value.revision === revision)
    if (!book || !selected)
      throw new StudyError(
        'BOOK_UNAVAILABLE',
        `Book ${bookId} revision ${revision} is unavailable; no other revision was selected.`,
      )
    return {
      bookId,
      revision: selected,
      latestRevision: book.revisions.at(-1)!.revision,
    }
  }

  /** Owns preparation and final write through settlement, so transport loss cannot release a running writer. @example await books.publish(intent, signal) */
  publish(input: BookPublishIntent, signal?: AbortSignal) {
    if (this.retirement.signal.aborted)
      return Promise.reject(
        new StudyError(
          'SERVER_STOPPING',
          'Repository book storage is retired.',
        ),
      )
    const pending = this.publishOwned(
      input,
      AbortSignal.any([this.retirement.signal, ...(signal ? [signal] : [])]),
    )
    this.pending.add(pending)
    void pending.then(
      () => this.pending.delete(pending),
      () => this.pending.delete(pending),
    )
    return pending
  }

  /** Stops new preparation and drains accepted I/O without treating cancellation as rollback. @example await books.dispose() */
  async dispose(): Promise<void> {
    this.retirement.abort()
    await Promise.allSettled([...this.pending])
  }

  /** Drains accepted publications when an MCP instance retires while the local historical reader remains usable. @example await books.flush() */
  async flush(): Promise<void> {
    await Promise.allSettled([...this.pending])
  }

  /** Resolves retries before mutable preparation, then prepares → locks → revalidates → atomically publishes. @example await this.publishOwned(intent, signal) */
  private async publishOwned(input: BookPublishIntent, signal: AbortSignal) {
    const intent = bookPublishIntentSchema.parse(input),
      digest = bookIntentDigest(intent),
      startedAt = this.now(),
      deadlineAt = startedAt + BOOK_PREPARE_TIMEOUT_MS
    if (
      Buffer.byteLength(JSON.stringify(intent.document)) >
      BOOK_INPUT_LIMIT_BYTES
    )
      throw new StudyError(
        'LIMIT_EXCEEDED',
        `Book document exceeds ${BOOK_INPUT_LIMIT_BYTES} bytes.`,
      )
    // A committed response remains recoverable after the cited files or checkpoints disappear.
    const previous = await this.readStored(intent.bookId),
      recovered = this.recover(previous, intent.key, digest)
    if (recovered) return recovered
    this.assertActive(deadlineAt, signal)
    this.assertRevision(previous, intent.expectedRevision)
    this.assertLearningIdentities(previous, intent)
    const prepared = await this.sources.prepare(
      intent.document.nodes.flatMap((node) => node.anchors),
      { deadlineAt, signal },
    )
    const observations = await this.bindObservations(
      intent.document,
      deadlineAt,
      signal,
    )
    const queuedAt = this.now()
    this.assertActive(deadlineAt, signal)
    return withStorageLock(this.library.directory, async () => {
      const acquiredAt = this.now(),
        current = await this.readStored(intent.bookId),
        receipt = this.recover(current, intent.key, digest)
      if (receipt) return receipt
      this.assertActive(deadlineAt, signal)
      this.assertRevision(current, intent.expectedRevision)
      const priorRevisions = current?.revisions ?? []
      if (priorRevisions.length >= BOOK_MAX_REVISIONS)
        throw new StudyError(
          'LIMIT_EXCEEDED',
          `Book already retains ${BOOK_MAX_REVISIONS} revisions; no revision was removed. Write the next one as a second book.`,
        )
      const sourceChecks = await prepared.revalidate()
      // Final checkpoint checks share the same writer ownership as archive/learner/recorder saves.
      const checkpoints = new Map<StudyId, Promise<SavedCheckpoint>>()
      for (const binding of observations) {
        this.assertActive(deadlineAt, signal)
        await this.verifyBinding(binding, checkpoints)
      }
      const revision = this.sealedRevision(intent, digest, {
        sources: prepared.sources,
        sourceChecks,
        observations,
      })
      const book = validateRepositoryBook(
        {
          version: BOOK_SCHEMA_VERSION_V2,
          workspaceKey: this.library.workspaceKey,
          bookId: intent.bookId,
          revisions: [...priorRevisions, revision],
        },
        this.library.workspaceKey,
        intent.bookId,
      )
      this.assertBookFits(book)
      const folder = await this.folderFor(intent.bookId)
      await prepared.verifyIdentities()
      this.assertActive(deadlineAt, signal)
      // Once the atomic writer begins, await its actual outcome even if its requester disconnects.
      await atomicPrivateWrite(
        join(folder, `${intent.bookId}${BOOK_STORAGE_FORMATS[0].suffix}`),
        book,
        BOOK_FILE_LIMIT_BYTES,
      )
      this.lastTiming = {
        preparationMs: queuedAt - startedAt,
        queueMs: acquiredAt - queuedAt,
        heldMs: this.now() - acquiredAt,
      }
      return this.receipt(intent.bookId, revision)
    })
  }

  /**
   * Gives the folder that a publication writes to; called by {@link publishOwned} under the storage lock, after every check that could refuse it, so that a refused one makes no folder.
   * @param bookId - The validated id.
   * @returns The folder in which the book stands already; for a new book the library's own one while it has room, else the second one, made private like the first.
   * @throws What {@link storedFileOf} throws; also when a link or a file took the place of the second folder since then.
   * @example await this.folderFor('sixty-fifth') // => '/…/learning/<key>/books'
   */
  private async folderFor(bookId: string): Promise<string> {
    const stored = await this.storedFileOf(bookId)
    if (stored) return stored.folder
    const { directory } = this.library
    if ((await bookFilesIn(directory)).size < BOOK_OWN_FOLDER_LIMIT)
      return directory
    const folder = join(directory, BOOK_LATER_FOLDER)
    // A crash behind this line leaves an empty folder, which the next publication uses.
    await ensureDurableStorageFolder(
      BOOK_LATER_FOLDER_SUBJECT,
      folder,
      directory,
    )
    await chmod(folder, PRIVATE_DIRECTORY_MODE)
    return folder
  }

  /** Refuses a revision that the book's file has no room for beside the earlier ones; called by {@link publishOwned} before it writes the file, whose own check of the size names no code. @throws A `LIMIT_EXCEEDED` {@link StudyError}. @example this.assertBookFits(book) */
  private assertBookFits(book: RepositoryBook): void {
    if (Buffer.byteLength(JSON.stringify(book)) > BOOK_FILE_LIMIT_BYTES)
      throw new StudyError(
        'LIMIT_EXCEEDED',
        `With this revision the book exceeds ${BOOK_FILE_LIMIT_BYTES} bytes; previous revisions remain intact. Every revision keeps the whole text of every cited file: cite fewer long files, or write a second book.`,
      )
  }

  /**
   * Makes the immutable revision a publication adds, with the hash of its content; called by {@link publishOwned} under the storage lock.
   * @param intent - What the publication asked for.
   * @param digest - The digest of that intent ({@link bookIntentDigest}).
   * @param copied - The copied sources, when each was read and read again, and the bound observations.
   * @returns The revision that follows the expected one.
   * @throws A `LIMIT_EXCEEDED` {@link StudyError} for a revision larger than a book may hold.
   * @example this.sealedRevision(intent, digest, copied).revision // => intent.expectedRevision + 1
   */
  private sealedRevision(
    intent: BookPublishIntent,
    digest: string,
    copied: Pick<BookRevision, 'sources' | 'sourceChecks' | 'observations'>,
  ): BookRevision {
    // The hash covers the members in this order.
    const content = {
      revision: intent.expectedRevision + 1,
      key: intent.key,
      inputDigest: digest,
      expectedRevision: intent.expectedRevision,
      publishedAt: new Date(this.now()).toISOString(),
      document: intent.document,
      sources: copied.sources,
      sourceChecks: copied.sourceChecks,
      observations: copied.observations,
    }
    const revision = { ...content, hash: sha256(JSON.stringify(content)) }
    if (Buffer.byteLength(JSON.stringify(revision)) > BOOK_REVISION_LIMIT_BYTES)
      throw new StudyError(
        'LIMIT_EXCEEDED',
        `Book revision exceeds ${BOOK_REVISION_LIMIT_BYTES} bytes; previous revisions remain intact. It keeps the whole text of every cited file: cite fewer long files, or write a second book for some of them.`,
      )
    return revision
  }

  /** Pins each exact saved observation and its partial outcome before publication; aliases require matching primary source. @example await this.bindObservations(document, deadlineAt, signal) */
  private async bindObservations(
    document: BookDocument,
    deadlineAt: number,
    signal: AbortSignal,
  ): Promise<BookObservationBinding[]> {
    const bindings: BookObservationBinding[] = []
    const checkpoints = new Map<StudyId, SavedCheckpoint>()
    for (const node of document.nodes) {
      for (const [linkIndex, link] of node.observations.entries()) {
        this.assertActive(deadlineAt, signal)
        let checkpoint = checkpoints.get(link.studyId)
        if (!checkpoint) {
          checkpoint = await this.readLinkedCheckpoint(link.studyId)
          checkpoints.set(link.studyId, checkpoint)
        }
        const observation = checkpoint.study.observations.find(
          (value) => value.id === link.observationId,
        )
        if (
          checkpoint.status !== 'saved' ||
          !observation ||
          observation.source.hash !== link.sourceHash
        )
          throw new StudyError(
            'BOOK_UNAVAILABLE',
            `Invalid observation ${link.studyId}/${link.observationId} for ${node.id}.`,
            checkpoint.reason ??
              'Discover a saved checkpoint with this exact observation and source hash.',
          )
        bindings.push({
          ...link,
          nodeId: node.id,
          linkIndex,
          itemId: observation.itemId,
          observationHash: bookObservationHash(observation),
          elapsedMs: observation.elapsedMs,
          outcome: checkpoint.study.finalOutcome,
        })
      }
      if (
        node.learningItemId &&
        !bindings.some(
          (binding) =>
            binding.nodeId === node.id &&
            binding.itemId === node.learningItemId &&
            binding.sourceHash === node.anchors[0]!.hash,
        )
      )
        throw new StudyError(
          'BOOK_UNAVAILABLE',
          `Runtime learning identity for ${node.id} lacks a linked observation with the same primary source.`,
        )
    }
    return bindings
  }

  /**
   * Reads the saved checkpoint a book link names; called when a revision's links are bound and by {@link verifyBinding}.
   * @param studyId - The saved study the link names.
   * @returns The study's checkpoint.
   * @throws A `BOOK_UNAVAILABLE` {@link StudyError} naming the study when the library no longer holds it (the learner deleted it), instead of the library's bare sentence; any other read failure as it is.
   * @example await this.readLinkedCheckpoint(link.studyId)
   */
  private readLinkedCheckpoint(studyId: StudyId): Promise<SavedCheckpoint> {
    return this.library.readCheckpoint(studyId).catch((error: unknown) => {
      // Only the library's own class says that the archive is gone; another failure with the same words is passed on.
      if (!(error instanceof StudyArchiveUnavailableError)) throw error
      throw new StudyError(
        'BOOK_UNAVAILABLE',
        `Linked saved study ${studyId} is no longer in the study library; it was deleted or never saved.`,
        'Remove or replace the links to this study; no replacement observation was selected.',
      )
    })
  }

  /** Revalidates captured facts against the independent saved checkpoint on commit and every public read. @example await this.verifyBinding(binding) */
  private async verifyBinding(
    binding: BookObservationBinding,
    checkpoints = new Map<StudyId, Promise<SavedCheckpoint>>(),
  ): Promise<void> {
    let pending = checkpoints.get(binding.studyId)
    if (!pending) {
      pending = this.readLinkedCheckpoint(binding.studyId)
      checkpoints.set(binding.studyId, pending)
    }
    const checkpoint = await pending,
      observation = checkpoint.study.observations.find(
        (value) => value.id === binding.observationId,
      )
    if (
      checkpoint.status !== 'saved' ||
      !observation ||
      observation.itemId !== binding.itemId ||
      observation.source.hash !== binding.sourceHash ||
      observation.elapsedMs !== binding.elapsedMs ||
      bookObservationHash(observation) !== binding.observationHash
    )
      throw new StudyError(
        'BOOK_UNAVAILABLE',
        `Linked observation ${binding.studyId}/${binding.observationId} is missing or changed.`,
        checkpoint.reason ??
          'Rediscover the saved study; no replacement observation was selected.',
      )
  }

  /**
   * Reads one bounded regular file and validates all immutable history before returning any revision.
   * @param bookId - The book's id.
   * @returns The book, or `undefined` when neither folder has a file of it.
   * @throws A `BOOK_UNAVAILABLE` {@link StudyError}: the one of {@link storedFileOf} when a folder could not be searched, else one that says the stored book cannot be read.
   * @example await this.readStored('architecture')
   */
  private async readStored(
    bookId: string,
  ): Promise<RepositoryBook | undefined> {
    const stored = await this.storedFileOf(bookIdSchema.parse(bookId))
    if (!stored) return undefined
    const { path, stat, version } = stored
    try {
      if (!stat.isFile() || stat.size > BOOK_FILE_LIMIT_BYTES)
        throw new Error('Book is not a bounded regular file.')
      const value: unknown = JSON.parse(
        (await readBoundedFile(path, BOOK_FILE_LIMIT_BYTES)).toString(),
      )
      if (
        !value ||
        typeof value !== 'object' ||
        !('version' in value) ||
        value.version !== version
      )
        throw new Error(`Version ${version} book has an incompatible schema.`)
      return validateRepositoryBook(value, this.library.workspaceKey, bookId)
    } catch (error) {
      throw new StudyError(
        'BOOK_UNAVAILABLE',
        `Stored book ${bookId} is unavailable; no older revision was substituted.`,
        String(error),
      )
    }
  }

  /**
   * Finds the one file a book is read from, in the library's own folder first and then in the second one; called by {@link readStored} and by {@link folderFor}. The presence of a preferred file is authoritative: a file that cannot be read never sends the reader to another one.
   * @param bookId - The validated id.
   * @returns The file, or `undefined` when no book has the id.
   * @throws A `BOOK_UNAVAILABLE` {@link StudyError} for a folder that cannot be searched: a link or a file stands in the place of the second one, or the system does not let Codebook look into it. The book could stand there, so no caller may take it for a new one.
   * @example (await this.storedFileOf('architecture'))?.folder // => '/…/learning/<key>'
   */
  private async storedFileOf(
    bookId: string,
  ): Promise<StoredBookFile | undefined> {
    const { directory } = this.library
    const inOwnFolder = await bookFileIn(directory, bookId).catch(
      (error: unknown) =>
        this.refuseSearch(bookId, 'the folder for the first books', error),
    )
    if (inOwnFolder) return inOwnFolder
    return laterBooksFolderOf(directory)
      .then((folder) => (folder ? bookFileIn(folder, bookId) : undefined))
      .catch((error: unknown) =>
        this.refuseSearch(
          bookId,
          `the folder for later books (${BOOK_LATER_FOLDER}/)`,
          error,
        ),
      )
  }

  /**
   * Refuses a book whose file could not be looked for; called by {@link storedFileOf} for each of the two folders. Its message holds the reason, because a learner's notice and the pane show the message alone.
   * @param bookId - The id that was looked for; whether such a book exists is not known.
   * @param folder - What the folder is, as the sentence names it.
   * @param error - Why it could not be searched.
   * @throws Always, a `BOOK_UNAVAILABLE` {@link StudyError}.
   * @example
   * this.refuseSearch('login', 'the folder for later books (books/)', error)
   * // throws "Codebook cannot tell whether book login exists, because it could not look in the folder for later books (books/). EACCES: permission denied, lstat '<storage>/books/login.book.v2.json'"
   */
  private refuseSearch(bookId: string, folder: string, error: unknown): never {
    const reason = this.reasonOf(error)
    throw new StudyError(
      'BOOK_UNAVAILABLE',
      `Codebook cannot tell whether book ${bookId} exists, because it could not look in ${folder}. ${reason}`,
      reason,
    )
  }

  /** Returns the original immutable publication identity, independent of current source or connection lifetime. @example this.receipt(bookId, revision) */
  private receipt(bookId: string, revision: BookRevision) {
    return {
      bookId,
      revision: revision.revision,
      hash: revision.hash,
      publishedAt: revision.publishedAt,
    }
  }
  /** Recovers exact intent without duplicating revisions; a reused key with changed content fails explicitly. @example this.recover(book, key, digest) */
  private recover(
    book: RepositoryBook | undefined,
    key: string,
    digest: string,
  ) {
    const prior = book?.revisions.find((revision) => revision.key === key)
    if (!prior || !book) return undefined
    if (prior.inputDigest !== digest)
      throw new StudyError(
        'BOOK_CONFLICT',
        `Publication key ${key} already names different input.`,
      )
    return this.receipt(book.bookId, prior)
  }
  /**
   * Reads the revision a publication must expect in order to replace a book; called by {@link assertRevision} before it compares the two.
   * @param book - The stored book, or `undefined` when none exists under the id.
   * @returns The number of the last stored revision, or 0 when there is no book or no revision.
   * @example
   * this.currentRevision(undefined) // => 0
   * this.currentRevision(book)      // => 1 for a book published once
   */
  private currentRevision(book: RepositoryBook | undefined): number {
    return book?.revisions.at(-1)?.revision ?? 0
  }
  /**
   * Rejects a publication whose expected revision is not the book's current one, before preparation and again after the queue wait; called by {@link publishOwned}.
   * For a book that exists the refusal says what exists and the two ways on (replace it with the current revision as the expected one, or keep it and publish under another book id), because an agent that only read "read the current book" ran on the article it found.
   * @param book - The stored book, or `undefined` when none exists under the id.
   * @param expected - The revision the publication expects to replace; 0 creates the book.
   * @throws A `BOOK_CONFLICT` {@link StudyError} when `expected` differs from the current revision.
   * @example
   * this.assertRevision(book, 0)
   * // throws "Book interface exists at revision 1. To replace it, publish the complete document again with expectedRevision 1; to keep it, publish under another book id. A run stops only on lines its article's node cites, so publish your own citations before you start."
   */
  private assertRevision(
    book: RepositoryBook | undefined,
    expected: number,
  ): void {
    const current = this.currentRevision(book)
    if (expected === current) return
    // A book that does not exist yet has no revision to replace or to keep.
    if (!book || current === 0)
      throw new StudyError(
        'BOOK_CONFLICT',
        `Expected book revision ${expected}, current ${current}; read the current book before retrying.`,
      )
    throw new StudyError(
      'BOOK_CONFLICT',
      `Book ${book.bookId} exists at revision ${current}. To replace it, publish the complete document again with expectedRevision ${current}; to keep it, publish under another book id. A run stops only on lines its article's node cites, so publish your own citations before you start.`,
    )
  }
  /** Rejects rebinding before source/checkpoint I/O so agents receive actionable conflict recovery. @example this.assertLearningIdentities(book, intent) */
  private assertLearningIdentities(
    book: RepositoryBook | undefined,
    intent: BookPublishIntent,
  ): void {
    const identities = new Map(
      book?.revisions.flatMap((revision) =>
        revision.document.nodes.map((node) => [
          node.id,
          node.learningItemId ?? `repository/${intent.bookId}/${node.id}`,
        ]),
      ),
    )
    for (const node of intent.document.nodes) {
      const previous = identities.get(node.id),
        next = node.learningItemId ?? `repository/${intent.bookId}/${node.id}`
      if (previous !== undefined && previous !== next)
        throw new StudyError(
          'BOOK_CONFLICT',
          `Learning identity changed for ${node.id}. Keep its original learningItemId or omit it as in the retained revision.`,
          'Add observation links without changing existing article identities, or deliberately create a new article identity.',
        )
    }
  }
  /** Checks cancellation/deadline before starting writes without abandoning already accepted atomic I/O. @example this.assertActive(deadlineAt, signal) */
  private assertActive(deadlineAt: number, signal: AbortSignal): void {
    if (signal.aborted || this.now() >= deadlineAt)
      throw new StudyError(
        'BOOK_UNAVAILABLE',
        'Book preparation expired or was cancelled; previous content was retained.',
      )
  }
}
