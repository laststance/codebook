import { MOVED_PROJECT_SEARCH_BOUND_MS } from '../constants'
import type { WorkspaceKey } from '../domainTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { settledWithin } from '../utils/settledWithin'

import { chooseLibrary, type LibrarySurroundings } from './chooseLibrary'
import { findMovedProject, type MovedProject } from './findMovedProject'
import type { KnownLibrary, LibraryStorage } from './libraryStorage'
import {
  withAcceptance,
  withOpenedFolder,
  withoutOutdatedRefusals,
  withRefusal,
} from './notedFolders'
import { noteOlderLibraries } from './noteOlderLibraries'
import type { OpenedProject } from './openedProject'
import type { ProjectCommit, ProjectRecord } from './projectRecord'

/** What a window gives to find the library of its project. */
type Surroundings = LibrarySurroundings & {
  /** The editor's `workspaceStorage` folder, which remembers the folders it opened; absent where the editor names none. */
  editorFolders?: string
}

/**
 * Notes that the opened folder uses a library, so the library is found again after the next rename.
 * The folder is written before Git is asked for the first commit, which takes a second in a long history: a window that closes meanwhile has noted what a rename needs. The commit is read at every start, since a cloned starter often gets a history of its own later.
 * @throws When the storage cannot be written.
 */
async function noteProject(
  storage: LibraryStorage,
  key: WorkspaceKey,
  project: OpenedProject,
): Promise<void> {
  await storage.changeRecord(key, (record) => withOpenedFolder(record, project))
  const commit = await project.commit()
  if (!commit) return
  await storage.changeRecord(key, (record) =>
    !record ||
    (record.commit?.first === commit.first &&
      record.commit.place === commit.place)
      ? undefined
      : { ...record, commit },
  )
}

/** Ends each *No* that the opened folder said under another name, in every library that names it. @throws When the storage cannot be written. */
async function endOutdatedRefusals(
  storage: LibraryStorage,
  libraries: readonly KnownLibrary[],
  project: OpenedProject,
): Promise<void> {
  for (const { key, record } of libraries)
    if (withoutOutdatedRefusals(record, project))
      await storage.changeRecord(key, (now) =>
        withoutOutdatedRefusals(now, project),
      )
}

/**
 * What became of an answer to the question.
 * - `done`: it is written.
 * - `not-asked`: the question no longer stands, because another window answered it or the folder is back.
 * - `unchecked`: a disk did not answer in time whether it still stands.
 * - `unreadable`: the disk does not give the `project.json` any more.
 *
 * Nothing changed for the last three.
 */
export type AnswerOutcome = 'done' | 'not-asked' | 'unchecked' | 'unreadable'

/**
 * The library of the opened project: the folder of the editor's storage that holds its studies, recordings, articles and progress.
 *
 * Why it exists: the folder's name, the key, was the SHA-256 of the project's path, so a project that was renamed or moved had an empty library while its replays lay on the disk. The key is a name given once now, and `project.json` beside the data says whose it is. Nothing that is saved is rewritten.
 * Opened once in a window by {@link StudyWorkspace.initialize}; {@link SavedReplays} asks it for replays of another folder when the library is empty.
 * @example const { key, directory } = await ProjectLibrary.open({ storage: libraryStorageAt('/storage/learning'), looks: outsideLooks }, await openedProjectAt('/work/shop'), report)
 */
export class ProjectLibrary {
  /** The search for replays to ask about that runs now. */
  private search: Promise<MovedProject | undefined> | undefined
  /** What the last search that ended found. */
  private found: MovedProject | undefined
  /** How many times the learner said *No* in this window: what a search found that began before the last one is old. */
  private refusals = 0

  /**
   * @param key - The library's name, which every saved file repeats.
   * @param project - The opened project.
   * @param surroundings - The storage and the looks at other folders.
   * @param noted - Ends once this window's notes are written or failed: this library's `project.json`, then those of the libraries of older versions. The library is used meanwhile.
   */
  private constructor(
    readonly key: WorkspaceKey,
    private readonly project: OpenedProject,
    private readonly surroundings: LibrarySurroundings,
    readonly noted: Promise<void>,
  ) {}

  /** The library's folder. */
  get directory(): string {
    return this.surroundings.storage.directoryOf(this.key)
  }

  /**
   * Finds the library of a project ({@link chooseLibrary}) and notes the project's folder in it.
   * @param surroundings - Where the libraries and the editor's list of folders lie, and the looks at other folders.
   * @param project - The opened project ({@link openedProjectAt}).
   * @param onNoteFailure - Told why a `project.json` could not be written; the library opens all the same.
   * @returns The library.
   * @example (await ProjectLibrary.open({ storage, looks }, await openedProjectAt('/work/store'), report)).key // => the key it had as /work/shop
   */
  static async open(
    { storage, looks, editorFolders }: Surroundings,
    project: OpenedProject,
    onNoteFailure: (error: unknown) => void,
  ): Promise<ProjectLibrary> {
    const surroundings = { storage, looks }
    let libraries: readonly KnownLibrary[]
    try {
      libraries = await storage.readLibraries()
    } catch (error) {
      // Nobody knows whose the library of this path is, so it opens as in every version before, and nothing is noted.
      onNoteFailure(error)
      return new ProjectLibrary(
        sha256(project.path),
        project,
        surroundings,
        Promise.resolve(),
      )
    }
    const key = await chooseLibrary(project, libraries, surroundings)
    /** Writes the notes one after the other; the libraries of older versions wait, so they never keep a window from opening. */
    const note = async (): Promise<void> => {
      await noteProject(storage, key, project).catch(onNoteFailure)
      await endOutdatedRefusals(storage, libraries, project).catch(
        onNoteFailure,
      )
      if (editorFolders !== undefined)
        await noteOlderLibraries(libraries, editorFolders, surroundings).catch(
          onNoteFailure,
        )
    }
    return new ProjectLibrary(key, project, surroundings, note())
  }

  /** What the learner is asked about, as the last search found it; a list that is drawn again without a look at the disk shows it. */
  get lastFound(): MovedProject | undefined {
    return this.found
  }

  /** Searches anew, or joins the search that runs. */
  private searchNow(): Promise<MovedProject | undefined> {
    const refusalsBefore = this.refusals
    // A library of an older version can be asked about once its folder is noted.
    this.search ??= this.noted
      .then(() => findMovedProject(this.project, this.key, this.surroundings))
      .then(
        (found) =>
          (this.found = this.refusals === refusalsBefore ? found : undefined),
      )
      .finally(() => {
        this.search = undefined
      })
    return this.search
  }

  /**
   * Finds replays that were likely saved in this project, where its folder alone does not tell ({@link findMovedProject}); asked at every reading of a list that has none.
   * @param onLateFind - Told when a search that took longer than {@link MOVED_PROJECT_SEARCH_BOUND_MS} ends with a find, which {@link lastFound} then gives.
   * @returns What the learner is asked about; `undefined` when there is nothing, or nothing was found in time.
   * @example (await library.movedProject(() => list.refresh()))?.path // => '/Volumes/old/shop'
   */
  async movedProject(
    onLateFind: () => void = () => undefined,
  ): Promise<MovedProject | undefined> {
    const search = this.searchNow()
    if (await settledWithin(search, MOVED_PROJECT_SEARCH_BOUND_MS))
      return search
    // Nobody waits for it any more: a search that fails finds nothing.
    void search.then(
      (found) => found && onLateFind(),
      () => undefined,
    )
    return undefined
  }

  /** Looks again whether the learner is still asked about a library. A search that runs began before, so its answer may be old. */
  private async isStillAsked(key: WorkspaceKey): Promise<boolean> {
    await this.search?.catch(() => undefined)
    return (await this.searchNow())?.key === key
  }

  /** Writes an answer once it is known that the question still stands. */
  private async answer(
    key: WorkspaceKey,
    change: (record: ProjectRecord, commit?: ProjectCommit) => ProjectRecord,
  ): Promise<AnswerOutcome> {
    const check = Promise.all([this.isStillAsked(key), this.project.commit()])
    if (!(await settledWithin(check, MOVED_PROJECT_SEARCH_BOUND_MS)))
      return 'unchecked'
    const [isAsked, commit] = await check
    if (!isAsked) return 'not-asked'
    const written = await this.surroundings.storage.changeRecord(
      key,
      (record) => record && change(record, commit),
    )
    // Without a record there is nothing to change: it went since the look.
    return written === 'written' ? 'done' : 'unreadable'
  }

  /**
   * Gives the replays the learner was asked about to the opened folder: from the next start of the window on, their library is the one found for this folder. Called for the answer *Show them here*.
   * @param key - The key of the library the learner was asked about.
   * @returns What became of the answer.
   * @throws When the storage cannot be written; nothing changed then.
   * @example if ((await library.showHere(moved.key)) === 'done') reloadWindow()
   */
  async showHere(key: WorkspaceKey): Promise<AnswerOutcome> {
    return this.answer(key, (record, commit) => ({
      ...withAcceptance(record, this.project),
      commit: commit ?? record.commit,
    }))
  }

  /**
   * Keeps the answer *No*, so this folder is not asked about those replays again while it has this name.
   * @param key - The key of the library the learner was asked about.
   * @returns What became of the answer.
   * @throws When the storage cannot be written; the next window asks again then.
   * @example await library.refuse(moved.key) // => 'done'
   */
  async refuse(key: WorkspaceKey): Promise<AnswerOutcome> {
    const outcome = await this.answer(key, (record) =>
      withRefusal(record, this.project),
    )
    if (outcome === 'done') {
      this.refusals += 1
      this.found = undefined
    }
    return outcome
  }
}
