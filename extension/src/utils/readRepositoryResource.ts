import { BOOK_LIST_LIMIT, BOOK_UNLISTED_IDS_LIMIT } from '../constants'
import { StudyError } from '../errors'
import type { RepositoryBookList } from '../repositoryBook'
import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'

/**
 * Tells a chat about the books that the list leaves out, so that it can still open one the learner asks for; called by {@link readRepositoryResource}.
 * @param list - The library's list.
 * @param firstRevisionOf - Gives the address of a book's first revision, which every book has.
 * @returns How many older books are kept, the ids of the latest of them and how to read one; `undefined` while the list holds every book.
 * @example olderBooksOf({ books, total: 71, unlistedBookIds: ['login', …] }, (bookId) => `codebook://<instance>/books/${bookId}/1`)?.count // => 7
 */
function olderBooksOf(
  { books, total, unlistedBookIds }: RepositoryBookList,
  firstRevisionOf: (bookId: string) => string,
) {
  if (!unlistedBookIds.length) return undefined
  return {
    count: unlistedBookIds.length,
    bookIds: unlistedBookIds.slice(0, BOOK_UNLISTED_IDS_LIMIT),
    qualification: `books describes ${books.length} of ${total} books, the ${BOOK_LIST_LIMIT} written last. Every older one is kept and opens by its exact id: bookIds names up to ${BOOK_UNLISTED_IDS_LIMIT} of them, the latest first. Read ${firstRevisionOf('<bookId>')} for its nodes and its latestRevision, then use codebook_open_book as for any other.`,
  }
}

/** Resolves canonical instance-owned book history and copied source without substituting current or latest content. @example await readRepositoryResource(service, bookUri) */
export async function readRepositoryResource(
  service: StudyService,
  uri: string,
): Promise<ResourceContent> {
  const url = new URL(uri),
    store = service.repositoryStore(url.hostname)
  if (
    url.toString() !== uri ||
    url.protocol !== 'codebook:' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    url.port
  )
    throw new StudyError(
      'INVALID_REFERENCE',
      'Use a returned canonical repository URI.',
    )
  const json = (value: unknown): ResourceContent => ({
    uri,
    mimeType: 'application/json',
    text: JSON.stringify(value),
  })
  const bookUri = (bookId: string, revision: number) =>
    `codebook://${service.instanceId}/books/${bookId}/${revision}`
  if (url.pathname === '/repository') {
    const list = await store.list()
    return json({
      instanceId: service.instanceId,
      workspaceKey: store.library.workspaceKey,
      total: list.total,
      books: list.books.map((book) => ({
        ...book,
        uri: book.revision ? bookUri(book.bookId, book.revision) : undefined,
        revisions: book.revisions?.map((revision) => ({
          revision,
          uri: bookUri(book.bookId, revision),
        })),
      })),
      // Present only while older books stand beside the listed ones.
      older: olderBooksOf(list, (bookId) => bookUri(bookId, 1)),
      helpUri: 'codebook://help/repository',
      qualification:
        'Storage validation only; read the exact revision to verify each retained observation link. Authored relationships are source interpretation, never observed execution.',
    })
  }
  const match =
    /^\/books\/([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\/([1-9]\d*)(?:\/sources\/(0|[1-9]\d*))?$/.exec(
      url.pathname,
    )
  if (
    !match?.[1] ||
    !match[2] ||
    !Number.isSafeInteger(Number(match[2])) ||
    (match[3] !== undefined && !Number.isSafeInteger(Number(match[3])))
  )
    throw new StudyError(
      'INVALID_REFERENCE',
      'Unknown repository resource; copy a returned URI.',
    )
  const book = await store.read(match[1], Number(match[2]))
  service.repositoryStore(url.hostname)
  if (match[3] !== undefined) {
    const source = book.revision.sources[Number(match[3])]
    if (!source)
      throw new StudyError(
        'INVALID_REFERENCE',
        'No cited source with this index in the selected revision.',
      )
    // An MCP resource read answers the exact bytes; codebook_read_resource answers the numbered copy in their place, so an agent that declares a stop on this revision takes its line from Codebook.
    return {
      uri,
      mimeType: 'text/plain',
      text: source.text,
      citedSource: source,
    }
  }
  return json({
    ...book,
    revision: {
      ...book.revision,
      sources: book.revision.sources.map(
        ({ text: _text, ...source }, index) => ({
          ...source,
          uri: `${bookUri(book.bookId, book.revision.revision)}/sources/${index}`,
        }),
      ),
    },
    interpretation: 'Source-derived · Agent interpretation',
    sourceCheckScope:
      'Per-file acquisition/check times; never an atomic whole-workspace snapshot.',
  })
}
