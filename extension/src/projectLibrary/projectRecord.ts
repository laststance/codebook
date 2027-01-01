import { z } from 'zod'

import { PROJECT_RECORD_VERSION } from '../constants'

const wholeNumber = z.string().regex(/^\d+$/)

/** A folder as its disk names it, whatever its path is: a rename or a move on the same disk keeps both, a copy and a clone get their own. */
const folderIdentitySchema = z.strictObject({
  /** The folder's number (`ino`) as text: one of NTFS can be larger than a JavaScript number holds. */
  number: wholeNumber,
  /** When it was made (`birthtimeNs`); a Linux disk gives the number of a deleted folder to a new one, and only this tells them apart. */
  createdAt: wholeNumber,
})
/** @example const folder: FolderIdentity = { number: '2744933635', createdAt: '1798755500137254279' } */
export type FolderIdentity = z.infer<typeof folderIdentitySchema>

/** Where a project stands in a Git repository: its first commit, which every clone has, and its folder there. */
export const projectCommitSchema = z.strictObject({
  first: z.string().regex(/^[0-9a-f]{40,64}$/),
  /** The folder's path from the repository's root, as `git rev-parse --show-prefix` writes it; empty for the root. */
  place: z.string(),
})
/** @example const commit: ProjectCommit = { first: '07c4eb7ecf67bf6b8a2485837e23eb92a1885a39', place: 'packages/app/' } */
export type ProjectCommit = z.infer<typeof projectCommitSchema>

/** A folder at the path it had then. */
const folderAtPathSchema = z.looseObject({
  /** The folder's real path. */
  path: z.string().min(1),
  /** Absent for a folder that was gone before this version could note it ({@link noteOlderLibraries}), and on a disk that numbers no folders: the path is all that is known then. */
  identity: folderIdentitySchema.optional(),
})
const notedFolderSchema = folderAtPathSchema.extend({
  /** When it was opened last; absent while it was not opened with this version. */
  seenAt: z.iso.datetime().optional(),
})
/** One folder that used a library, where it stood when it was seen last. @example const folder: NotedFolder = { path: '/work/shop', identity: { number: '27', createdAt: '1798755500137254279' }, seenAt: '2027-01-01T00:00:00.000Z' } */
export type NotedFolder = z.infer<typeof notedFolderSchema>

const projectRecordSchema = z.looseObject({
  formatVersion: z.literal(PROJECT_RECORD_VERSION),
  /** Every folder that used this library, the one seen last at the end. A project renamed and its new clone under the old name are two, and both keep it. */
  folders: z.array(notedFolderSchema),
  /** Of the folder whose repository was read last. */
  commit: projectCommitSchema.optional(),
  /** The folders whose learner answered *No* when asked whether these replays are theirs, each at the path it had then. */
  refusedBy: z.array(folderAtPathSchema).optional(),
})
/**
 * What `project.json` in a library's folder says of the project it belongs to.
 * Changed by {@link LibraryStorage.changeRecord} when the project is opened; the saved studies beside it are not touched.
 * @example const record: ProjectRecord = { formatVersion: 1, folders: [{ path: '/work/shop', identity: { number: '27', createdAt: '1798755500137254279' }, seenAt: '2027-01-01T00:00:00.000Z' }] }
 */
export type ProjectRecord = z.infer<typeof projectRecordSchema>

/** What was read of a library's `project.json`. */
export type ProjectRecordRead =
  /** There is none, or a text that is no record: an older Codebook made the library. */
  | { kind: 'none' }
  /** The disk did not give it, or a newer Codebook wrote it. Nobody knows what it says, so it is never written over and its library is never offered. */
  | { kind: 'kept' }
  | { kind: 'record'; record: ProjectRecord }

/**
 * Reads the text of a `project.json`; called by {@link libraryStorageAt}.
 * @param text - The whole file.
 * @returns What it says.
 * @example parseProjectRecord('{"formatVersion":1,"folders":[{"path":"/work/shop"}]}') // => { kind: 'record', record: { formatVersion: 1, folders: [{ path: '/work/shop' }] } }
 */
export function parseProjectRecord(text: string): ProjectRecordRead {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { kind: 'none' }
  }
  const version =
    typeof parsed === 'object' && parsed !== null
      ? Reflect.get(parsed, 'formatVersion')
      : undefined
  if (typeof version === 'number' && version > PROJECT_RECORD_VERSION)
    return { kind: 'kept' }
  const result = projectRecordSchema.safeParse(parsed)
  return result.success
    ? { kind: 'record', record: result.data }
    : { kind: 'none' }
}
