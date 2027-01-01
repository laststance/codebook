import {
  NOTED_FOLDERS_LIMIT,
  PROJECT_RECORD_REFUSALS_LIMIT,
  PROJECT_RECORD_VERSION,
} from '../constants'

import type { OpenedProject } from './openedProject'
import type {
  FolderIdentity,
  NotedFolder,
  ProjectRecord,
} from './projectRecord'

/** Tells whether a folder that is found now is the noted one, at the path it was noted at. Its time may be earlier: APFS pulls it back when a tool sets an older time. A new folder that got the number of a deleted one is made later. @example isStillFolder({ number: '27', createdAt: '200' }, { number: '27', createdAt: '100' }) // => true */
export function isStillFolder(
  noted: FolderIdentity,
  found: FolderIdentity,
): boolean {
  return (
    noted.number === found.number &&
    BigInt(found.createdAt) <= BigInt(noted.createdAt)
  )
}

/**
 * Compares a noted folder with the opened one.
 * At its own path the number and a time that is not later are enough. At another path number and time must be the same: a number is local to its disk.
 * @param noted - The folder as a `project.json` names it.
 * @param project - The opened project.
 * @returns `same`, `other`, or `uncertain` at one path where one of the two identities is not known: the path is all that tells then, as in every version before.
 * @example comparedFolder({ path: '/work/shop', identity }, { path: '/work/store', folder: { device, identity }, commit }) // => 'same' after a rename
 */
export function comparedFolder(
  noted: NotedFolder,
  { path, folder }: OpenedProject,
): 'same' | 'other' | 'uncertain' {
  const opened = folder?.identity
  if (noted.path !== path)
    return isSameIdentity(noted.identity, opened) ? 'same' : 'other'
  if (!noted.identity || !opened) return 'uncertain'
  return isStillFolder(noted.identity, opened) ? 'same' : 'other'
}

/** Tells whether two identities are known and name one folder, whatever its path is. @example isSameIdentity(noted.identity, project.folder?.identity) // => true after a rename */
export function isSameIdentity(
  left: FolderIdentity | undefined,
  right: FolderIdentity | undefined,
): boolean {
  return (
    left !== undefined &&
    left.number === right?.number &&
    left.createdAt === right.createdAt
  )
}

/** Tells whether a noted folder can be the opened one. */
function mayBeOpened(noted: NotedFolder, project: OpenedProject): boolean {
  return comparedFolder(noted, project) !== 'other'
}

/** Tells whether a *No* was said by the learner of this folder, while it stood at this path. */
function isRefusalOf(refusing: NotedFolder, project: OpenedProject): boolean {
  return refusing.path === project.path && mayBeOpened(refusing, project)
}

/** Tells whether a *No* was said by the learner of this folder while it had another name: it ends once the folder is opened under this one. */
function isOutdatedRefusal(
  refusing: NotedFolder,
  { path, folder }: OpenedProject,
): boolean {
  return (
    refusing.path !== path &&
    isSameIdentity(refusing.identity, folder?.identity)
  )
}

/**
 * Ends each *No* that the opened folder said under another name, so that a folder that is renamed, opened and named back is asked again.
 * @param record - What the file says now.
 * @param project - The opened project.
 * @returns The new record; `undefined` when there is no such *No*, as in nearly every library.
 * @example withoutOutdatedRefusals(record, project)?.refusedBy // => []
 */
export function withoutOutdatedRefusals(
  record: ProjectRecord | undefined,
  project: OpenedProject,
): ProjectRecord | undefined {
  const refusedBy = record?.refusedBy?.filter(
    (refusing) => !isOutdatedRefusal(refusing, project),
  )
  return record && refusedBy?.length !== record.refusedBy?.length
    ? { ...record, refusedBy }
    : undefined
}

/** Tells whether the learner of the opened folder said *No* to a library's replays. @example isRefusedBy(library.record, project) // => false */
export function isRefusedBy(
  record: ProjectRecord | undefined,
  project: OpenedProject,
): boolean {
  return Boolean(
    record?.refusedBy?.some((refusing) => isRefusalOf(refusing, project)),
  )
}

/** Gives the folders of a library that were noted at the opened path. @example foldersHere(library.record, project).length // => 0 after every one of them was renamed */
export function foldersHere(
  record: ProjectRecord | undefined,
  project: OpenedProject,
): NotedFolder[] {
  return record?.folders.filter(({ path }) => path === project.path) ?? []
}

/** Says when the last one of some folders was opened; an empty text when none was with this version. */
function lastSeen(folders: readonly NotedFolder[] = []): string {
  return folders.reduce(
    (latest, { seenAt = '' }) => (seenAt > latest ? seenAt : latest),
    '',
  )
}

/**
 * Makes the order of libraries in which the one whose folders were opened last comes first.
 * @param foldersOf - The folders of a library that count.
 * @returns A comparison for `sort`.
 * @example libraries.sort(latestFirst(({ record }) => record?.folders))
 */
export function latestFirst<Library>(
  foldersOf: (library: Library) => readonly NotedFolder[] | undefined,
): (left: Library, right: Library) => number {
  return (left, right) =>
    lastSeen(foldersOf(right)).localeCompare(lastSeen(foldersOf(left)))
}

/**
 * Says in a library's record that the opened folder uses it now; the other folders in it stay.
 * @param record - What the file says now.
 * @param project - The opened project.
 * @returns The new record, the opened folder at its end.
 * @example withOpenedFolder(record, project).folders.at(-1)?.path // => '/work/store'
 */
export function withOpenedFolder(
  record: ProjectRecord | undefined,
  project: OpenedProject,
): ProjectRecord {
  const noted = record?.folders ?? []
  const identity =
    project.folder?.identity ??
    noted.find((folder) => mayBeOpened(folder, project))?.identity
  return {
    ...record,
    formatVersion: PROJECT_RECORD_VERSION,
    folders: [
      ...noted.filter((folder) => !mayBeOpened(folder, project)),
      { path: project.path, identity, seenAt: new Date().toISOString() },
    ].slice(-NOTED_FOLDERS_LIMIT),
  }
}

/** Leaves out the earlier *No* of the opened folder. */
function otherRefusals(
  { refusedBy = [] }: ProjectRecord,
  project: OpenedProject,
): NotedFolder[] {
  return refusedBy.filter((refusing) => !isRefusalOf(refusing, project))
}

/**
 * Keeps in a library's record that the learner of the opened folder said *No*. The folder is none of its folders then, also where another window brought it in before.
 * @param record - What the file says now.
 * @param project - The opened project.
 * @returns The new record.
 * @example isRefusedBy(withRefusal(record, project), project) // => true
 */
export function withRefusal(
  record: ProjectRecord,
  project: OpenedProject,
): ProjectRecord {
  return {
    ...record,
    // Where only the path tells, the noted folder is the one that used the library before.
    folders: record.folders.filter(
      (folder) => comparedFolder(folder, project) !== 'same',
    ),
    refusedBy: [
      ...otherRefusals(record, project),
      { path: project.path, identity: project.folder?.identity },
    ].slice(-PROJECT_RECORD_REFUSALS_LIMIT),
  }
}

/**
 * Keeps in a library's record that the learner of the opened folder said its replays are this project's.
 * @param record - What the file says now.
 * @param project - The opened project.
 * @returns The new record, without an earlier *No* of this folder.
 * @example isRefusedBy(withAcceptance(record, project), project) // => false
 */
export function withAcceptance(
  record: ProjectRecord,
  project: OpenedProject,
): ProjectRecord {
  return {
    ...withOpenedFolder(record, project),
    refusedBy: otherRefusals(record, project),
  }
}
