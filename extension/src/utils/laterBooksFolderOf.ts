import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

import { BOOK_LATER_FOLDER, BOOK_LATER_FOLDER_SUBJECT } from '../constants'

import { describeNoStorageFolder } from './describeNoStorageFolder'
import { systemErrorCode } from './systemErrorCode'

/**
 * Gives the second folder of a library, the one for the books published once the library's own folder is full; called by {@link RepositoryBookStore} for the list and for a book that the own folder does not hold.
 * @param libraryDirectory - The library's own folder.
 * @returns The folder's path, or `undefined` while no book needed it.
 * @throws When a link or anything else that is no folder stands there ({@link describeNoStorageFolder}): Codebook reads private storage through no link.
 * @example await laterBooksFolderOf('/storage/learning/<key>') // => '/storage/learning/<key>/books' once a 65th book was published
 */
export async function laterBooksFolderOf(
  libraryDirectory: string,
): Promise<string | undefined> {
  const folder = join(libraryDirectory, BOOK_LATER_FOLDER)
  const standing = await lstat(folder).catch((error: unknown) => {
    if (systemErrorCode(error) === 'ENOENT') return undefined
    throw error
  })
  if (!standing) return undefined
  if (!standing.isDirectory())
    throw new Error(
      describeNoStorageFolder(BOOK_LATER_FOLDER_SUBJECT, folder, standing),
    )
  return folder
}
