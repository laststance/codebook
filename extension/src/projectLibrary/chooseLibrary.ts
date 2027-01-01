import type { WorkspaceKey } from '../domainTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { firstWhere } from './firstWhere'
import type { KnownLibrary, LibraryStorage } from './libraryStorage'
import {
  comparedFolder,
  foldersHere,
  isRefusedBy,
  isSameIdentity,
  latestFirst,
} from './notedFolders'
import type { OpenedProject } from './openedProject'
import type { OutsideLooks } from './outsideLooks'
import type { NotedFolder, ProjectRecord } from './projectRecord'

/** What the choice of a library reads. */
export type LibrarySurroundings = {
  storage: LibraryStorage
  looks: OutsideLooks
}

/** Names a new library could have in the order they are given: the path's SHA-256, as every version names one, and a name by the path and the folder for a path whose name was given to a project that was renamed since. */
function namesOf({ path, folder }: OpenedProject): WorkspaceKey[] {
  const identity = folder?.identity
  return [
    sha256(path),
    ...(identity
      ? [sha256(JSON.stringify([path, identity.number, identity.createdAt]))]
      : []),
  ]
}

/** Tells whether the opened folder is a snapshot of a noted one, which has its number and its time: the original still stands on its own disk then. */
async function isCopyOf(
  noted: NotedFolder,
  project: OpenedProject,
  looks: OutsideLooks,
): Promise<boolean> {
  if (noted.path === project.path) return false
  const original = await looks.folderAt(noted.path)
  return (
    typeof original === 'object' &&
    original.device !== project.folder?.device &&
    isSameIdentity(original.identity, noted.identity)
  )
}

/**
 * Tells whether a library was used by the opened folder, whatever its path was then.
 * One without a record was made by an older Codebook, or its note could not be written: its name tells. Where only the path tells, two first commits that differ leave it open: a new project, or a new history of the old one, so the learner is asked ({@link findMovedProject}).
 * @example await isOfOpenedFolder(library, project, looks) // => true after a rename
 */
export async function isOfOpenedFolder(
  library: Pick<KnownLibrary, 'key' | 'record'>,
  project: OpenedProject,
  looks: OutsideLooks,
): Promise<boolean> {
  if (!library.record) return namesOf(project).includes(library.key)
  const { folders } = library.record
  const noted = folders.find(
    (folder) => comparedFolder(folder, project) === 'same',
  )
  if (noted) return !(await isCopyOf(noted, project, looks))
  return (
    folders.some((folder) => comparedFolder(folder, project) === 'uncertain') &&
    (await comparedByCommit(library.record, project)) !== 'other'
  )
}

/**
 * Finds the libraries that the opened folder used. There can be several: an older Codebook made one under each name of a project, and a window makes an empty one when it cannot read a record.
 * @returns First those that were used under this name, then the others, each with the one seen last in front.
 */
async function librariesOfFolder(
  project: OpenedProject,
  libraries: readonly KnownLibrary[],
  looks: OutsideLooks,
): Promise<KnownLibrary[]> {
  const own: KnownLibrary[] = []
  for (const library of libraries)
    if (await isOfOpenedFolder(library, project, looks)) own.push(library)
  const isUsedHere = ({ record }: KnownLibrary): boolean =>
    !record || foldersHere(record, project).length > 0
  own.sort(latestFirst(({ record }) => record?.folders))
  return [
    ...own.filter(isUsedHere),
    ...own.filter((library) => !isUsedHere(library)),
  ]
}

/**
 * Finds the libraries that another folder used at this path and whose project is this one by its first commit and its place in the repository: it was cloned again, restored from a backup or brought to a new computer.
 * @returns The one that was used here last in front. Git is asked only where there is one to compare.
 */
async function librariesOfSameProjectHere(
  project: OpenedProject,
  libraries: readonly KnownLibrary[],
): Promise<KnownLibrary[]> {
  const here = []
  for (const library of libraries)
    if (
      foldersHere(library.record, project).length &&
      (await comparedByCommit(library.record, project)) === 'same'
    )
      here.push(library)
  return here.sort(latestFirst(({ record }) => foldersHere(record, project)))
}

/**
 * Compares the project of a library with the opened one by their first commits.
 * @param record - What the library's `project.json` says.
 * @param project - The opened project.
 * @returns `same` for one first commit and one place in the repository, `other` for two first commits and for two places of one repository, `unknown` where one is not known.
 * @example await comparedByCommit(library.record, project) // => 'same' for a second clone
 */
export async function comparedByCommit(
  record: ProjectRecord | undefined,
  project: OpenedProject,
): Promise<'same' | 'other' | 'unknown'> {
  const noted = record?.commit,
    opened = noted && (await project.commit())
  if (!opened) return 'unknown'
  return opened.first === noted.first && opened.place === noted.place
    ? 'same'
    : 'other'
}

/** Names a library for a project that has none. */
async function newKey(
  project: OpenedProject,
  libraries: readonly KnownLibrary[],
): Promise<WorkspaceKey> {
  const taken = new Set(libraries.map(({ key }) => key))
  const free = namesOf(project).find((key) => !taken.has(key))
  if (free !== undefined) return free
  const commit = await project.commit()
  // Several libraries of this path can be taken and refused on a disk that numbers no folders.
  for (let number = 1; ; number += 1) {
    const key = sha256(
      JSON.stringify([project.path, commit?.first ?? '', number]),
    )
    if (!taken.has(key)) return key
  }
}

/**
 * Answers which library the opened project has, without a question to the learner. It is the one place that knows how a project is told by its folder, its path and its first commit; everything else asks {@link ProjectLibrary.key}.
 *
 * 1. The library with replays that this folder used, whatever its path was then ({@link librariesOfFolder}).
 * 2. The library with replays that another folder of the same project used at this path ({@link librariesOfSameProjectHere}).
 * 3. An empty one of this folder, then of this path.
 * 4. A new one.
 *
 * Where another folder used a library at this path and nobody can say whether it was this project, the library is left to {@link findMovedProject}, which asks. Called once in a window, by {@link ProjectLibrary.open}.
 * @param project - The opened project.
 * @param libraries - The libraries of the editor, as the storage gave them.
 * @param surroundings - The storage and the looks at other folders.
 * @returns The library's key.
 * @example await chooseLibrary(project, [], { storage, looks }) // => sha256('/work/shop')
 */
export async function chooseLibrary(
  project: OpenedProject,
  libraries: readonly KnownLibrary[],
  { storage, looks }: LibrarySurroundings,
): Promise<WorkspaceKey> {
  const firstWithReplays = (
    candidates: readonly KnownLibrary[],
  ): Promise<KnownLibrary | undefined> =>
    firstWhere(candidates, ({ key }) => storage.holdsReplays(key))
  // A No counts also where the other one of two windows took the replays before.
  const unrefused = libraries.filter(
    ({ record }) => !isRefusedBy(record, project),
  )
  const own = await librariesOfFolder(project, unrefused, looks)
  const ownWithReplays = await firstWithReplays(own)
  if (ownWithReplays) return ownWithReplays.key
  const here = await librariesOfSameProjectHere(project, unrefused)
  const empty = own[0] ?? here[0]
  return (
    (await firstWithReplays(here))?.key ??
    empty?.key ??
    newKey(project, libraries)
  )
}
