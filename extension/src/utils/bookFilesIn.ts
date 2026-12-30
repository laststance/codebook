import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { BOOK_STORAGE_FORMATS } from '../constants'

import { bookIdOfFileName } from './bookIdOfFileName'

/**
 * Finds the books of one folder by the names of its files, so that counting them reads none; called by {@link RepositoryBookStore} for the list, and for the room in the library's own folder.
 * @param folder - An existing folder.
 * @returns For each book id the path of the file it is read from: the newest format's when the book has a file of each ({@link BOOK_STORAGE_FORMATS}), so a book counts once. A file that is no book's is left out ({@link bookIdOfFileName}).
 * @throws When the folder cannot be listed.
 * @example
 * await bookFilesIn('/library') // => Map { 'architecture' => '/library/architecture.book.v2.json' } beside 'architecture.book.v1.json', 'X.book.v1.json' and 'writer.lock'
 */
export async function bookFilesIn(
  folder: string,
): Promise<ReadonlyMap<string, string>> {
  const files = new Map<string, string>()
  const names = await readdir(folder)
  // The preferred format comes last, so its file takes the place of an older one.
  for (const { suffix } of BOOK_STORAGE_FORMATS.toReversed())
    for (const name of names) {
      const bookId = name.endsWith(suffix) ? bookIdOfFileName(name) : undefined
      if (bookId) files.set(bookId, join(folder, name))
    }
  return files
}
