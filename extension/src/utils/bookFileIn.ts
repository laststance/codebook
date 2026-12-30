import type { Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

import { BOOK_STORAGE_FORMATS } from '../constants'

import { systemErrorCode } from './systemErrorCode'

/** The file a book is read from: where it stands, what stands there (looked at without following a link), and the format its name tells. */
export interface StoredBookFile {
  folder: string
  path: string
  stat: Stats
  version: (typeof BOOK_STORAGE_FORMATS)[number]['version']
}

/**
 * Finds the file of one book in one folder by its exact names, without listing the folder; called by {@link RepositoryBookStore} for each of a library's two folders.
 * @param folder - The folder to look in; one that is absent holds no book.
 * @param bookId - The validated id.
 * @returns The file of the newest format that is there ({@link BOOK_STORAGE_FORMATS}), or `undefined` when the folder has none of this book.
 * @throws When the path cannot be looked at for another reason than its absence.
 * @example
 * (await bookFileIn('/library', 'architecture'))?.path // => '/library/architecture.book.v2.json', also beside an 'architecture.book.v1.json'
 * await bookFileIn('/library', 'unknown')              // => undefined
 */
export async function bookFileIn(
  folder: string,
  bookId: string,
): Promise<StoredBookFile | undefined> {
  for (const { suffix, version } of BOOK_STORAGE_FORMATS) {
    const path = join(folder, `${bookId}${suffix}`)
    const stat = await lstat(path).catch((error: unknown) => {
      if (systemErrorCode(error) === 'ENOENT') return undefined
      throw error
    })
    if (stat) return { folder, path, stat, version }
  }
  return undefined
}
