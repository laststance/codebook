import type { Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import {
  PROJECT_RECORD_FILE,
  PROJECT_RECORD_LIMIT_BYTES,
  PROJECT_RECORDS_READ_AT_ONCE,
} from '../constants'
import type { WorkspaceKey } from '../domainTypes'
import { atomicPrivateWrite } from '../utils/atomicPrivateWrite'
import { ensureDurableDirectory } from '../utils/ensureDurableDirectory'
import { mapWithConcurrencyLimit } from '../utils/mapWithConcurrencyLimit'
import { readRegularFileWithinLimit } from '../utils/readRegularFileWithinLimit'
import { retryWhileStorageLockHeld } from '../utils/retryWhileStorageLockHeld'
import { systemErrorCode } from '../utils/systemErrorCode'
import { withStorageLock } from '../utils/withStorageLock'

import type { OpenedProject } from './openedProject'
import {
  parseProjectRecord,
  type ProjectRecord,
  type ProjectRecordRead,
} from './projectRecord'
import { citesFilesOf } from './savedTraces'

/** One library of the editor: the folder that holds what was saved of one project. */
export type KnownLibrary = {
  /** The name of its folder, which every file in it repeats; given once and never changed. */
  key: WorkspaceKey
  /** What its `project.json` says, where one stands that this Codebook reads. */
  record?: ProjectRecord
  /** Whether its `project.json` must stay as it is: a newer Codebook wrote it, or the disk did not give it. */
  isRecordKept: boolean
}

/** What a library's record is to say from now on, made of what it says now; `undefined` leaves it. */
type RecordChange = (
  record: ProjectRecord | undefined,
) => ProjectRecord | undefined

/** The libraries of one editor, as the search for a project's library needs them. */
export type LibraryStorage = {
  directoryOf: (key: WorkspaceKey) => string
  /**
   * Reads which project each library belongs to; none where the storage is not there yet.
   * @throws When the disk does not give the list: nobody knows then what is there.
   */
  readLibraries: () => Promise<KnownLibrary[]>
  /** Says whether anything to replay is saved in a library; opening a project alone makes an empty one. */
  holdsReplays: (key: WorkspaceKey) => Promise<boolean>
  /** Says whether a library cites files of the opened project ({@link citesFilesOf}). */
  citesFilesOf: (key: WorkspaceKey, project: OpenedProject) => Promise<boolean>
  /**
   * Changes the `project.json` of one library. What another window noted meanwhile is read first and stays.
   * @returns `written`; `unchanged` when the change had nothing to say; `kept` for a record that must stay as it is.
   * @throws When the storage cannot be written; the record is unchanged then.
   */
  changeRecord: (
    key: WorkspaceKey,
    change: RecordChange,
  ) => Promise<'written' | 'unchanged' | 'kept'>
}

/** The folder of a library is named by a SHA-256; whatever else lies there is no library. */
const LIBRARY_NAME = /^[a-f0-9]{64}$/

/** A study's archive or its commit pointer, of any format. */
const STUDY_FILE = /\.(?:study\.v\d+|commit)\.json$/

/** The folder of one kind of recording or replay, of any format; what was deleted and still waits for the Trash is none. */
const REPLAY_FOLDER = /^(?!removed-histories\.)[a-z-]+\.v\d+$/

/** Looks for a study, a recording or a replay in a library by the names of its files alone. @returns `false` also for a folder that cannot be read. */
async function holdsReplaysIn(directory: string): Promise<boolean> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    () => [],
  )
  if (entries.some((entry) => STUDY_FILE.test(entry.name))) return true
  for (const entry of entries)
    if (
      entry.isDirectory() &&
      REPLAY_FOLDER.test(entry.name) &&
      (await readdir(join(directory, entry.name)).catch(() => [])).length > 0
    )
      return true
  return false
}

/**
 * Opens the folder that holds the libraries of this editor.
 *
 * Every change of a `project.json` holds the lock of this folder, so two windows that open two folders of one project at once both stand in it at the end. It is not the lock of a library: a window that saves a replay never waits for a note.
 * @param learningRoot - The folder; it need not be there yet.
 * @param disk - Reads a `project.json` and the list of libraries; a test gives a disk that fails.
 * @returns The libraries in it.
 * @example (await libraryStorageAt('/storage/learning').readLibraries()).length // => 40
 */
export function libraryStorageAt(
  learningRoot: string,
  {
    readFile = readRegularFileWithinLimit,
    readDirectory = readdir,
  }: Partial<{
    readFile: typeof readRegularFileWithinLimit
    readDirectory: (
      path: string,
      options: { withFileTypes: true },
    ) => Promise<Dirent[]>
  }> = {},
): LibraryStorage {
  const directoryOf = (key: WorkspaceKey): string => join(learningRoot, key)
  const readRecord = async (key: WorkspaceKey): Promise<ProjectRecordRead> => {
    try {
      const bytes = await readFile(
        join(directoryOf(key), PROJECT_RECORD_FILE),
        PROJECT_RECORD_LIMIT_BYTES,
      )
      // A folder, a pipe or a file too large stands in its place.
      return bytes
        ? parseProjectRecord(bytes.toString('utf8'))
        : { kind: 'kept' }
    } catch (error) {
      return { kind: systemErrorCode(error) === 'ENOENT' ? 'none' : 'kept' }
    }
  }
  /** Lists the folders of the libraries. */
  const listLibraries = async (): Promise<Dirent[]> => {
    try {
      const entries = await readDirectory(learningRoot, { withFileTypes: true })
      return entries.filter(
        (entry) => entry.isDirectory() && LIBRARY_NAME.test(entry.name),
      )
    } catch (error) {
      // Nothing was ever saved in this editor.
      if (systemErrorCode(error) === 'ENOENT') return []
      throw error
    }
  }
  const change: LibraryStorage['changeRecord'] = async (key, makeRecord) => {
    const read = await readRecord(key)
    if (read.kind === 'kept') return 'kept'
    const record = makeRecord(read.kind === 'record' ? read.record : undefined)
    if (!record) return 'unchanged'
    await ensureDurableDirectory(directoryOf(key))
    await atomicPrivateWrite(
      join(directoryOf(key), PROJECT_RECORD_FILE),
      record,
      PROJECT_RECORD_LIMIT_BYTES,
    )
    return 'written'
  }
  return {
    directoryOf,
    async readLibraries() {
      const entries = await listLibraries()
      // A thousand files opened at once can be more than the system gives this process.
      return mapWithConcurrencyLimit(
        entries,
        PROJECT_RECORDS_READ_AT_ONCE,
        async ({ name }) => {
          const read = await readRecord(name)
          return {
            key: name,
            ...(read.kind === 'record' ? { record: read.record } : {}),
            isRecordKept: read.kind === 'kept',
          }
        },
      )
    },
    holdsReplays: (key) => holdsReplaysIn(directoryOf(key)),
    citesFilesOf: (key, project) => citesFilesOf(directoryOf(key), project),
    changeRecord: (key, makeRecord) =>
      retryWhileStorageLockHeld(() =>
        withStorageLock(learningRoot, () => change(key, makeRecord)),
      ),
  }
}
