import { lstat } from 'node:fs/promises'

/**
 * Orders the books of a library by the time their files were written, so that its list can keep to the latest without reading a book; called by {@link RepositoryBookStore.list}.
 * @param files - The path of each book's file, by book id.
 * @returns The ids, the one written last first. Books written at the same time stand by id, so that every window names the same ones. A file whose time cannot be read counts as the oldest.
 * @example await bookIdsNewestFirst(new Map([['first', '/library/first.book.v2.json'], ['second', '/library/second.book.v2.json']])) // => ['second', 'first']
 */
export async function bookIdsNewestFirst(
  files: ReadonlyMap<string, string>,
): Promise<string[]> {
  const written = await Promise.all(
    [...files].map(async ([bookId, path]) => ({
      bookId,
      writtenAtMs: await lstat(path).then(
        (stat) => stat.mtimeMs,
        () => 0,
      ),
    })),
  )
  return written
    .toSorted(
      (left, right) =>
        right.writtenAtMs - left.writtenAtMs ||
        (left.bookId < right.bookId ? -1 : 1),
    )
    .map(({ bookId }) => bookId)
}
