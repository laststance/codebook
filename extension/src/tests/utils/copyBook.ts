import { readFile, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { MS_PER_MINUTE } from '../../constants'
import { repositoryBookV2Schema } from '../../repositorySchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { bookIntentDigest } from '../../utils/bookIntentDigest'

/**
 * Writes a stored book again under other ids, each a valid book of its own, so that a test gets a library of many questions without the time their publications take.
 * @param folder - The folder the book stands in; the copies go there too.
 * @param bookId - A book published once.
 * @param copies - The ids of the copies. The files are written in January 2026, a minute apart in this order.
 * @example await copyBook(library.directory, 'architecture', ['question-1', 'question-2']) // question-2 is the later one
 */
export async function copyBook(
  folder: string,
  bookId: string,
  copies: readonly string[],
): Promise<void> {
  const book = repositoryBookV2Schema.parse(
    JSON.parse(await readFile(join(folder, `${bookId}.book.v2.json`), 'utf8')),
  )
  const { hash: _hash, ...content } = book.revisions[0]!
  for (const [index, copyId] of copies.entries()) {
    // The digest and the hash cover the id, so each copy gets its own; the members keep their order.
    const copied = {
      ...content,
      inputDigest: bookIntentDigest({
        bookId: copyId,
        key: content.key,
        expectedRevision: content.expectedRevision,
        document: content.document,
      }),
    }
    const path = join(folder, `${copyId}.book.v2.json`)
    await writeFile(
      path,
      JSON.stringify({
        ...book,
        bookId: copyId,
        revisions: [{ ...copied, hash: sha256(JSON.stringify(copied)) }],
      }),
    )
    const writtenAt = new Date(Date.UTC(2026, 0, 1) + index * MS_PER_MINUTE)
    await utimes(path, writtenAt, writtenAt)
  }
}
