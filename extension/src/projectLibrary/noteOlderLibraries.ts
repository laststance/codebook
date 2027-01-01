import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { z } from 'zod'

import {
  EDITOR_FOLDER_RECORD_FILE,
  EDITOR_FOLDER_RECORD_LIMIT_BYTES,
  EDITOR_FOLDERS_READ_LIMIT,
  PROJECT_RECORD_VERSION,
} from '../constants'
import type { WorkspaceKey } from '../domainTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { readRegularFileWithinLimit } from '../utils/readRegularFileWithinLimit'

import type { LibrarySurroundings } from './chooseLibrary'
import type { KnownLibrary } from './libraryStorage'

/** What the editor writes for a folder on this computer; a remote folder has another address, and a workspace file another field. */
const editorFolderSchema = z.object({ folder: z.string().startsWith('file:') })

/** A folder on a server of the network, whose way is not looked at: that would call the server. */
const NETWORK_FOLDER = /^\\\\/

/**
 * Turns the address of a folder into its path as Codebook names a library by it; called for each folder of the editor's list.
 * @param address - The address, as the editor writes one.
 * @param isWindows - Whether the path is one of Windows; this system unless a test names another.
 * @returns The path. On Windows its drive letter is a capital one, as in every real path, and the editor writes it small.
 * @throws When the address is none of a file on this system.
 * @example pathOfAddress('file:///c%3A/work/shop', true) // => 'C:\\work\\shop'
 */
export function pathOfAddress(
  address: string,
  isWindows = process.platform === 'win32',
): string {
  const path = fileURLToPath(address, { windows: isWindows })
  return isWindows
    ? path.replace(/^[a-z]:/, (drive) => drive.toUpperCase())
    : path
}

/** Reads which folder one entry of the editor's list stands for. @returns Its path; `undefined` for every other shape, since the file is the editor's own and nobody promised it. */
async function folderOfEntry(entry: string): Promise<string | undefined> {
  try {
    const bytes = await readRegularFileWithinLimit(
      join(entry, EDITOR_FOLDER_RECORD_FILE),
      EDITOR_FOLDER_RECORD_LIMIT_BYTES,
    )
    return pathOfAddress(
      editorFolderSchema.parse(JSON.parse(String(bytes))).folder,
    )
  } catch {
    return undefined
  }
}

/**
 * Lists the folders the editor remembers having opened on this computer. It keeps one small file for each, `workspaceStorage/<id>/workspace.json`.
 * One file is read after the other, so a list of thousands leaves the editor's other reads alone.
 * @param editorFolders - The editor's `workspaceStorage` folder.
 * @returns Their paths as they were opened; none when the editor keeps no such list.
 * @example await foldersOpenedInEditor('/Users/ada/Library/Application Support/Code/User/workspaceStorage') // => ['/Users/ada/work/shop', …]
 */
async function foldersOpenedInEditor(editorFolders: string): Promise<string[]> {
  const entries = await readdir(editorFolders).catch(() => [])
  const folders: string[] = []
  for (const entry of entries.slice(0, EDITOR_FOLDERS_READ_LIMIT)) {
    const folder = await folderOfEntry(join(editorFolders, entry))
    if (folder !== undefined) folders.push(folder)
  }
  return folders
}

/** Writes a library's first `project.json`: the path that gave the library its name, and the folder where it still stands. A window that opened the project meanwhile knows more, so its note stays. Nothing is written about a place that gives no answer: the next window looks again. */
async function noteFolder(
  key: WorkspaceKey,
  path: string,
  { storage, looks }: LibrarySurroundings,
): Promise<void> {
  const folder = await looks.folderAt(path)
  if (folder === 'unknown') return
  await storage.changeRecord(key, (record) =>
    record
      ? undefined
      : {
          formatVersion: PROJECT_RECORD_VERSION,
          folders: [
            {
              path,
              identity: folder === 'gone' ? undefined : folder.identity,
            },
          ],
        },
  )
}

/**
 * Notes the projects of the libraries that a Codebook before 0.2.217.0 made. Such a library is named by the SHA-256 of its project's path and says nothing else, but the editor remembers the folders it opened, and only the right one has that SHA-256.
 *
 * Why at once and not when each project is opened: a folder that still stands is noted with its number, so a rename after the update needs no question. One that is gone is noted by its path, and the learner is asked.
 * Called by {@link ProjectLibrary.open} after the library is open, once in a window; it ends at the first look when every library with a replay is noted.
 *
 * @param libraries - The libraries as the window read them.
 * @param editorFolders - The editor's `workspaceStorage` folder.
 * @param surroundings - The storage and the looks at other folders.
 * @throws When the storage cannot be written; the libraries noted before stay noted.
 * @example await noteOlderLibraries(libraries, '/Users/ada/Library/Application Support/Code/User/workspaceStorage', { storage, looks })
 */
export async function noteOlderLibraries(
  libraries: readonly KnownLibrary[],
  editorFolders: string,
  surroundings: LibrarySurroundings,
): Promise<void> {
  const unnoted = new Set<WorkspaceKey>()
  for (const { key, record, isRecordKept } of libraries)
    if (
      !record &&
      !isRecordKept &&
      (await surroundings.storage.holdsReplays(key))
    )
      unnoted.add(key)
  if (!unnoted.size) return
  /** Notes the library that a path gave its name. */
  const noteLibraryOf = async (path: string): Promise<boolean> => {
    const key = sha256(path)
    if (!unnoted.delete(key)) return false
    await noteFolder(key, path, surroundings)
    return true
  }
  const throughLinks: string[] = []
  for (const path of await foldersOpenedInEditor(editorFolders))
    if (!(await noteLibraryOf(path)) && !NETWORK_FOLDER.test(path))
      throughLinks.push(path)
  // The name was made of the real path, and the editor keeps the one that was opened.
  for (const path of throughLinks) {
    if (!unnoted.size) return
    await noteLibraryOf(await surroundings.looks.realPathOf(path))
  }
}
