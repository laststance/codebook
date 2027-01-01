import type { WorkspaceKey } from '../domainTypes'

import {
  comparedByCommit,
  isOfOpenedFolder,
  type LibrarySurroundings,
} from './chooseLibrary'
import { firstWhere } from './firstWhere'
import {
  comparedFolder,
  foldersHere,
  isRefusedBy,
  isStillFolder,
  latestFirst,
} from './notedFolders'
import type { OpenedProject } from './openedProject'
import type { OutsideLooks } from './outsideLooks'
import type { NotedFolder, ProjectRecord } from './projectRecord'

/** Replays that may be the opened project's: only the learner can say. */
export type MovedProject = {
  /** The library they lie in. */
  key: WorkspaceKey
  /** Where the folder stood that used them last. */
  path: string
  /** Why the learner is asked: `same-path` when another folder stood at the opened path, `folder-gone` when the folder is no longer where it was. */
  reason: 'same-path' | 'folder-gone'
}

/** Tells whether a noted folder is still at its path. An empty one, a link to the opened project and another folder at its path do not count as it; a place that gives no answer does, since nobody may call it gone. */
async function standsAtItsPath(
  noted: NotedFolder,
  project: OpenedProject,
  looks: OutsideLooks,
): Promise<boolean> {
  // The opened folder stands there, and it is another one.
  if (noted.path === project.path) return false
  const found = await looks.folderAt(noted.path)
  if (typeof found === 'string') return found === 'unknown'
  if (found.isEmpty || found.realPath === project.path) return false
  return (
    !noted.identity ||
    !found.identity ||
    isStillFolder(noted.identity, found.identity)
  )
}

/** Tells whether no folder of a library is where it was noted. */
async function isGone(
  { folders }: ProjectRecord,
  project: OpenedProject,
  looks: OutsideLooks,
): Promise<boolean> {
  for (const noted of folders)
    if (await standsAtItsPath(noted, project, looks)) return false
  return true
}

/** A library with replays that may be this project's. */
type Candidate = { key: WorkspaceKey; record: ProjectRecord }

/** Tells whether another folder used a library at the opened path, or one of which only the path is known. */
function isOfAnotherFolderHere(
  record: ProjectRecord,
  project: OpenedProject,
): boolean {
  return foldersHere(record, project).some(
    (folder) => comparedFolder(folder, project) !== 'same',
  )
}

/** Tells whether two first commits say that a library is of another project. Where only the path tells the folder, a new history of the same project looks alike, so they do not end the question. */
async function isOfAnotherProject(
  record: ProjectRecord,
  project: OpenedProject,
): Promise<boolean> {
  return (
    !record.folders.some(
      (folder) => comparedFolder(folder, project) === 'uncertain',
    ) && (await comparedByCommit(record, project)) === 'other'
  )
}

/** Lists the libraries that may be asked about, the one seen last in front: with a replay, not refused, and not of another project by its first commit. */
async function candidatesFor(
  project: OpenedProject,
  openedKey: WorkspaceKey,
  storage: LibrarySurroundings['storage'],
): Promise<Candidate[]> {
  const candidates: Candidate[] = []
  for (const { key, record } of await storage.readLibraries())
    if (
      record &&
      key !== openedKey &&
      !isRefusedBy(record, project) &&
      (await storage.holdsReplays(key)) &&
      !(await isOfAnotherProject(record, project))
    )
      candidates.push({ key, record })
  return candidates.sort(latestFirst(({ record }) => record.folders))
}

/** Makes the question about a library: it names the folder that used it last and is not the opened one. */
function questionAbout(
  { key, record }: Candidate,
  project: OpenedProject,
): MovedProject {
  if (isOfAnotherFolderHere(record, project))
    return { key, path: project.path, reason: 'same-path' }
  const others = record.folders.filter(
    (folder) => comparedFolder(folder, project) !== 'same',
  )
  const last = others.at(-1) ?? record.folders.at(-1)
  return { key, path: last?.path ?? project.path, reason: 'folder-gone' }
}

/** Finds the library the learner is asked about, by the best reason ({@link findMovedProject}). */
async function bestCandidate(
  project: OpenedProject,
  candidates: readonly Candidate[],
  { storage, looks }: LibrarySurroundings,
): Promise<Candidate | undefined> {
  const [lastHere] = candidates
    .filter(({ record }) => isOfAnotherFolderHere(record, project))
    .sort(latestFirst(({ record }) => foldersHere(record, project)))
  if (lastHere) return lastHere
  // Another window of this folder took the replays since this one opened: its learner said yes already, and this window only has to start again.
  const taken = await firstWhere(candidates, (library) =>
    isOfOpenedFolder(library, project, looks),
  )
  if (taken) return taken
  const gone: Candidate[] = []
  for (const candidate of candidates)
    if (await isGone(candidate.record, project, looks)) gone.push(candidate)
  return (
    (await firstWhere(
      gone,
      async ({ record }) =>
        (await comparedByCommit(record, project)) === 'same',
    )) ?? firstWhere(gone, ({ key }) => storage.citesFilesOf(key, project))
  )
}

/**
 * Finds saved replays that were likely made in the opened project, where its folder alone does not tell.
 * Called by {@link ProjectLibrary.movedProject} for a project without a replay of its own, before the Learning Library says that none is saved. The best reason goes first:
 *
 * 1. They were used at this very path when another folder stood there, and no commit says whether it was this project.
 * 2. Their folder is gone, and the first commit and the place in the repository are the same.
 * 3. Their folder is gone, no commit tells, and they cite a file of this project ({@link LibraryStorage.citesFilesOf}).
 *
 * Two first commits that differ are two projects, as are two places in one repository, and nothing is asked. A library whose `project.json` cannot be read is not asked about: nobody can say where its folder stood.
 * @param project - The opened project.
 * @param openedKey - The key of its own library, which is not asked about.
 * @param surroundings - The storage and the looks at other folders.
 * @returns For the best reason the one seen last; `undefined` when there is none, and for one this folder's learner said *No* to.
 * @example (await findMovedProject(project, key, { storage, looks }))?.path // => '/work/shop'
 */
export async function findMovedProject(
  project: OpenedProject,
  openedKey: WorkspaceKey,
  surroundings: LibrarySurroundings,
): Promise<MovedProject | undefined> {
  const found = await bestCandidate(
    project,
    await candidatesFor(project, openedKey, surroundings.storage),
    surroundings,
  )
  return found && questionAbout(found, project)
}
