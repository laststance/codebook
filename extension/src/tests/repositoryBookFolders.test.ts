import assert from 'node:assert/strict'
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { LearningLibrary } from '../learningLibrary'
import { RepositoryBookStore } from '../repositoryBook'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { bookHarness, workspaceKey } from './utils/bookHarness'
import { copyBook } from './utils/copyBook'

/** The ids of 63 earlier questions, `question-1` first. */
const EARLIER_QUESTIONS = Array.from(
  { length: 63 },
  (_, index) => `question-${index + 1}`,
)

/** Fills a library's own folder: the published `architecture` and 63 earlier questions. @example const { books, ownFolder, laterFolder } = await fullLibrary(context) */
async function fullLibrary(context: TestContext) {
  const harness = await bookHarness(context)
  await harness.books.publish(harness.intent)
  const ownFolder = harness.library.directory
  await copyBook(ownFolder, 'architecture', EARLIER_QUESTIONS)
  return { ...harness, ownFolder, laterFolder: join(ownFolder, 'books') }
}

/** Reads every book file of a folder as its name and hash, which is what a window with an older Codebook lists and reads there. @example assert.deepEqual(await bookFiles(ownFolder), before) */
async function bookFiles(folder: string): Promise<[string, string][]> {
  const names = (await readdir(folder))
    .filter((name) => name.includes('.book.'))
    .sort()
  return Promise.all(
    names.map(async (name): Promise<[string, string]> => [
      name,
      sha256((await readFile(join(folder, name))).toString('base64')),
    ]),
  )
}

/** Awaits the refusal of a call and gives what a chat reads of it. @example (await refusalOf(books.publish(intent))).code // => 'BOOK_CONFLICT' */
async function refusalOf(call: Promise<unknown>) {
  const refusal: unknown = await call.then(
    () => undefined,
    (error: unknown) => error,
  )
  assert.ok(refusal instanceof StudyError, String(refusal))
  return refusal.describe()
}

// Value: protects=a learner who asks the 65th and the 66th question about one repository: each question gets its book, every earlier book stays as it was, and each opens by its exact id; fails_when=the publication is refused, an earlier file moves or changes (a window with an older Codebook reads the first 64 by them), or a book of either folder does not open; no_claim=the run that follows the publication (studyAdmission.test.ts)
test('the sixty-fifth and the sixty-sixth question about a repository publish their books beside the first sixty-four, which stay as they are', async (context) => {
  // Arrange
  const { books, intent, ownFolder, laterFolder } = await fullLibrary(context)
  const firstBooks = await bookFiles(ownFolder)
  assert.equal(firstBooks.length, 64)

  // Act
  const sixtyFifth = await books.publish({ ...intent, bookId: 'login' })
  const sixtySixth = await books.publish({ ...intent, bookId: 'checkout' })

  // Assert
  assert.equal(sixtyFifth.revision, 1)
  assert.equal(sixtySixth.revision, 1)
  assert.deepEqual(await bookFiles(ownFolder), firstBooks)
  assert.deepEqual(await readdir(laterFolder), [
    'checkout.book.v2.json',
    'login.book.v2.json',
  ])
  assert.equal((await books.list()).total, 66)
  const opened = [
    await books.read('question-1', 1),
    await books.readDefinition('login', 1),
    await books.read('checkout', 1),
  ]
  assert.deepEqual(
    opened.map(({ bookId, revision, latestRevision }) => [
      bookId,
      revision.document.title,
      latestRevision,
    ]),
    [
      ['question-1', 'Module architecture', 1],
      ['login', 'Module architecture', 1],
      ['checkout', 'Module architecture', 1],
    ],
  )
})

// Value: protects=the learner's private files: the second folder and its books are readable by the learner alone, as the library itself; fails_when=the folder or a file gets a group or an other bit, also when the folder stood there with wider ones; no_claim=Windows, which has no such bits
test(
  'the folder of the later books and its files are as private as the library',
  { skip: process.platform === 'win32' && 'Windows has no POSIX modes.' },
  async (context) => {
    // Arrange: a restored backup left the folder with wider modes.
    const { books, intent, laterFolder } = await fullLibrary(context)
    await mkdir(laterFolder, { mode: 0o755 })

    // Act
    await books.publish({ ...intent, bookId: 'login' })

    // Assert
    const folder = await lstat(laterFolder)
    const file = await lstat(join(laterFolder, 'login.book.v2.json'))
    assert.equal(folder.mode & 0o777, 0o700)
    assert.equal(file.mode & 0o777, 0o600)
  },
)

// Value: protects=a later book over its whole life: its next revision and a lost answer find it where it stands; fails_when=the second revision goes to the other folder, or the repeated publication makes another revision
test('a later book gets its next revision in its own file, and a repeated publication recovers the first receipt', async (context) => {
  // Arrange: the first folder has room again, after a file was taken out by hand.
  const { books, intent, ownFolder, laterFolder } = await fullLibrary(context)
  const login = { ...intent, bookId: 'login' }
  const receipt = await books.publish(login)
  await rm(join(ownFolder, 'question-63.book.v2.json'))

  // Act
  const second = await books.publish({
    ...login,
    key: 'second',
    expectedRevision: 1,
    document: { ...intent.document, title: 'Clearer title' },
  })
  const repeated = await books.publish(login)

  // Assert
  assert.equal(second.revision, 2)
  assert.deepEqual(repeated, receipt)
  assert.deepEqual(await readdir(laterFolder), ['login.book.v2.json'])
  assert.equal((await bookFiles(ownFolder)).length, 63)
  assert.equal((await books.read('login', 1)).latestRevision, 2)
})

// Value: protects=the meaning of an id that replays and reading places name: it stays one book, whichever folder has it; fails_when=a new book takes the id of a book of the other folder, so an old address opens other content
test('an id that a book of either folder has is taken for a new book, also once the first folder has room again', async (context) => {
  // Arrange: a file was taken out of the first folder by hand.
  const { books, intent, ownFolder } = await fullLibrary(context)
  await books.publish({ ...intent, bookId: 'login' })
  await rm(join(ownFolder, 'question-63.book.v2.json'))
  const other = { ...intent, key: 'another' }

  // Act
  const ofLaterBook = await refusalOf(
    books.publish({ ...other, bookId: 'login' }),
  )
  const ofFirstBook = await refusalOf(
    books.publish({ ...other, bookId: 'question-1' }),
  )
  await books.publish({ ...other, bookId: 'search' })

  // Assert
  assert.equal(ofLaterBook.code, 'BOOK_CONFLICT')
  assert.match(ofLaterBook.message, /^Book login exists at revision 1\./)
  assert.equal(ofFirstBook.code, 'BOOK_CONFLICT')
  assert.match(ofFirstBook.message, /^Book question-1 exists at revision 1\./)
  // A new id takes the free place of the first folder.
  assert.equal((await readdir(ownFolder)).includes('search.book.v2.json'), true)
})

// Value: protects=two windows with one full library that answer a question at the same moment: one book results and the other chat is told; fails_when=both write it, one writes over the other, or the same publication sent twice makes two receipts; no_claim=two processes (withStorageLock's own tests)
test('two windows that publish one new id into a full library at once make one book', async (context) => {
  // Arrange
  const { books, intent, sources, ownFolder, laterFolder } =
    await fullLibrary(context)
  const otherWindow = new RepositoryBookStore(
    sources,
    new LearningLibrary(ownFolder, workspaceKey),
  )
  context.after(() => otherWindow.dispose())
  const login = { ...intent, bookId: 'login' }

  // Act
  const answers = await Promise.allSettled([
    books.publish({ ...login, key: 'window-one' }),
    otherWindow.publish({ ...login, key: 'window-two' }),
  ])
  const sameTwice = await Promise.all([
    books.publish({ ...intent, bookId: 'checkout' }),
    otherWindow.publish({ ...intent, bookId: 'checkout' }),
  ])

  // Assert
  assert.deepEqual(answers.map(({ status }) => status).sort(), [
    'fulfilled',
    'rejected',
  ])
  const refused = answers.find(({ status }) => status === 'rejected')
  assert.ok(refused?.status === 'rejected')
  assert.match(String(refused.reason), /Book login exists at revision 1\./)
  assert.deepEqual(sameTwice[0], sameTwice[1])
  assert.deepEqual(await readdir(laterFolder), [
    'checkout.book.v2.json',
    'login.book.v2.json',
  ])
  assert.equal((await books.read('login', 1)).latestRevision, 1)
})

// Value: protects=the room of the first folder being counted in books: a book with a file of each format takes one place; fails_when=its two files count twice, so the 64th book goes to the second folder; no_claim=how an older Codebook counts (the same way, by id)
test('a book with a file of both formats counts as one of the sixty-four', async (context) => {
  // Arrange: 63 books, one of them with both files.
  const { books, intent, path, library } = await bookHarness(context)
  await books.publish(intent)
  await copyBook(library.directory, 'architecture', EARLIER_QUESTIONS.slice(1))
  const stored = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(
    join(library.directory, 'architecture.book.v1.json'),
    JSON.stringify({ ...stored, version: 1 }),
  )

  // Act
  await books.publish({ ...intent, bookId: 'sixty-fourth' })
  await books.publish({ ...intent, bookId: 'sixty-fifth' })

  // Assert
  const { books: listed, total } = await books.list()
  assert.equal(total, 65)
  assert.equal(new Set(listed.map(({ bookId }) => bookId)).size, listed.length)
  assert.equal(
    (await bookFiles(library.directory)).some(([name]) =>
      name.startsWith('sixty-fourth'),
    ),
    true,
  )
  assert.deepEqual(await readdir(join(library.directory, 'books')), [
    'sixty-fifth.book.v2.json',
  ])
})

// Value: protects=an old book whose file has the first format, in either folder: its next revision stands beside that file and keeps the one before; fails_when=the revision goes to the other folder, where the first format's file would no longer be found with it
test('a later book of the first format gets its next revision beside its file', async (context) => {
  // Arrange
  const { books, intent, laterFolder } = await fullLibrary(context)
  await books.publish({ ...intent, bookId: 'login' })
  const written = join(laterFolder, 'login.book.v2.json')
  const stored = JSON.parse(await readFile(written, 'utf8'))
  await writeFile(
    join(laterFolder, 'login.book.v1.json'),
    JSON.stringify({ ...stored, version: 1 }),
  )
  await rm(written)

  // Act
  await books.publish({
    ...intent,
    bookId: 'login',
    key: 'second',
    expectedRevision: 1,
  })

  // Assert
  assert.deepEqual(await readdir(laterFolder), [
    'login.book.v1.json',
    'login.book.v2.json',
  ])
  assert.equal((await books.read('login', 1)).latestRevision, 2)
})

// Value: protects=the list of a large library: the books of the latest questions are described, the older ones are counted and named, and the ones that were opened stay in the list; fails_when=the list holds more than it says, an older book is neither listed nor named, or an opened one disappears from it; no_claim=the pane's words (repository-return-qa.mjs)
test('the list describes the sixty-four books written last and the opened ones, and names the ids of the older ones', async (context) => {
  // Arrange: 63 questions a minute apart from January 2026 on, `architecture` in 2025, two of now.
  const { books, intent, path } = await fullLibrary(context)
  await utimes(path, new Date('2025-06-01'), new Date('2025-06-01'))
  await books.publish({ ...intent, bookId: 'login' })
  await books.publish({ ...intent, bookId: 'checkout' })

  // Act
  const latest = await books.list()
  const withOpenedBook = await books.list(['architecture'])
  const withBothOlderBooks = await books.list(['question-1', 'architecture'])
  const withUnknownBook = await books.list(['never-published'])

  // Assert
  assert.equal(latest.total, 66)
  assert.equal(latest.books.length, 64)
  assert.deepEqual(latest.unlistedBookIds, ['question-1', 'architecture'])
  assert.equal(
    latest.books.some(({ bookId }) => bookId === 'login'),
    true,
  )
  assert.equal(withOpenedBook.books.length, 65)
  assert.deepEqual(withOpenedBook.unlistedBookIds, ['question-1'])
  assert.equal(withBothOlderBooks.books.length, 66)
  assert.deepEqual(withBothOlderBooks.unlistedBookIds, [])
  assert.deepEqual(withOpenedBook.books[0], {
    bookId: 'architecture',
    revision: 1,
    title: 'Module architecture',
    firstNodeId: 'module',
    revisions: [1],
    status: 'available',
  })
  assert.deepEqual(withUnknownBook, latest)
})

// Value: protects=a library after a copy or a restored backup gave every file one time: nothing is lost, every window lists the same books, and the next book is among them; fails_when=a book is no longer readable or the list changes from one read to the next
test('books whose files all got one time from a copy keep one list and still open by their ids', async (context) => {
  // Arrange
  const { books, intent, ownFolder } = await fullLibrary(context)
  await books.publish({ ...intent, bookId: 'login' })
  const copiedAt = new Date('2026-02-01')
  for (const folder of [ownFolder, join(ownFolder, 'books')])
    for (const [name] of await bookFiles(folder))
      await utimes(join(folder, name), copiedAt, copiedAt)

  // Act
  const first = await books.list()
  const second = await books.list()
  await books.publish({ ...intent, bookId: 'zoom' })
  const afterNextBook = await books.list()

  // Assert
  assert.deepEqual(first, second)
  assert.deepEqual(first.unlistedBookIds, ['question-9'])
  assert.equal((await books.read('question-9', 1)).latestRevision, 1)
  assert.equal(
    afterNextBook.books.some(({ bookId }) => bookId === 'zoom'),
    true,
  )
})

// Value: protects=a library after a crash between the making of the folder and the end of the file: nothing is listed that is no book, and the same publication succeeds; fails_when=the empty folder or the unfinished file breaks the list or the next publication
test('a publication that a crash ended behind the making of the folder is repeated with success', async (context) => {
  // Arrange
  const { books, intent, laterFolder } = await fullLibrary(context)
  await mkdir(laterFolder, { mode: 0o700 })
  await writeFile(
    join(laterFolder, 'login.book.v2.json.0f2c.tmp'),
    '{"version":2,',
  )

  // Act
  const before = await books.list()
  await books.publish({ ...intent, bookId: 'login' })

  // Assert
  assert.equal(before.total, 64)
  assert.equal((await books.list()).total, 65)
  assert.equal((await books.read('login', 1)).latestRevision, 1)
})

// Value: protects=the learner's storage when a link stands in the place of the second folder: nothing is written or read through it, the first 64 books stay listed and open, and the reason names what to do without a private path; fails_when=a book is written behind the link, the whole list fails, or the reason shows the storage folder; no_claim=a file system that has no links
test('a link in the place of the second folder is refused, named in the list and never followed', async (context) => {
  // Arrange: the folder was moved away and linked.
  const { books, intent, directory, laterFolder } = await fullLibrary(context)
  await books.publish({ ...intent, bookId: 'login' })
  const elsewhere = join(directory, 'elsewhere')
  await rename(laterFolder, elsewhere)
  await symlink(elsewhere, laterFolder, 'junction')

  // Act
  const ofNewBook = await refusalOf(
    books.publish({ ...intent, bookId: 'checkout' }),
  )
  const ofLaterBook = await refusalOf(books.readDefinition('login', 1))
  const list = await books.list()

  // Assert
  assert.equal(ofNewBook.code, 'BOOK_UNAVAILABLE')
  assert.match(ofNewBook.cause, /That path is a link/)
  assert.equal(ofLaterBook.code, 'BOOK_UNAVAILABLE')
  assert.deepEqual(await readdir(elsewhere), ['login.book.v2.json'])
  assert.equal(list.total, 64)
  assert.deepEqual(list.books.at(-1), {
    bookId: 'books/',
    status: 'unavailable',
    reason:
      "Folder for later books is not a regular directory: <storage>/books. That path is a link, and Codebook writes through no link. Put the folder it points to in the link's place, or remove the link (Codebook then makes an empty folder there), then try again.",
  })
  assert.equal((await books.read('question-1', 1)).latestRevision, 1)
})

// Value: protects=a chat whose new question cannot be published because something blocks the folder of the later books while the first folder has room: it learns which folder, why and what to do, and is not told of a stored book that never was; the first book stays readable; fails_when=the message calls the new book a stored one, leaves out the folder or its reason, or shows the storage folder's path; no_claim=whether the refusal is needed (the id could stand in that folder)
test('a new book is refused with the blocked folder and its reason, also while the first folder has room', async (context) => {
  // Arrange: one book, and a file in the place of the second folder.
  const { books, intent, library } = await bookHarness(context)
  await books.publish(intent)
  await writeFile(join(library.directory, 'books'), 'no folder')

  // Act
  const refusal = await refusalOf(books.publish({ ...intent, bookId: 'login' }))

  // Assert
  assert.equal(refusal.code, 'BOOK_UNAVAILABLE')
  assert.equal(
    refusal.message,
    'Codebook cannot tell whether book login exists, because it could not look in the folder for later books (books/). Folder for later books is not a regular directory: <storage>/books. What stands at that path is not a folder. Rename it or move it elsewhere, then try again.',
  )
  assert.equal((await books.read('architecture', 1)).latestRevision, 1)
})

// Value: protects=a learner whose system does not let Codebook look into the folder of the later books: the refusal names that folder beside the system's words; fails_when=the message says that a stored book is unavailable, or names no folder; no_claim=Windows, and a user who may read every folder
test(
  'a new book is refused with the reason of the system when the folder for later books cannot be searched',
  {
    skip:
      (process.platform === 'win32' || process.getuid?.() === 0) &&
      'The modes of a folder keep nobody out here.',
  },
  async (context) => {
    // Arrange
    const { books, intent, library } = await bookHarness(context)
    await books.publish(intent)
    const laterFolder = join(library.directory, 'books')
    await mkdir(laterFolder, { mode: 0o000 })

    // Act
    const refusal = await refusalOf(
      books.publish({ ...intent, bookId: 'login' }),
    ).finally(() => chmod(laterFolder, 0o700))

    // Assert
    assert.equal(
      refusal.message,
      "Codebook cannot tell whether book login exists, because it could not look in the folder for later books (books/). EACCES: permission denied, lstat '<storage>/books/login.book.v2.json'",
    )
    assert.equal(
      (await books.publish({ ...intent, bookId: 'login' })).revision,
      1,
    )
  },
)

// Value: protects=the one case in which an id stands in both folders: a window with an older Codebook, which knows the first folder alone, published it there again after a file was taken out by hand; fails_when=this Codebook reads another book under the id than the older one does, writes over the later file, or lists the id twice
test('an id that stands in both folders is the book of the first one, and the other file stays', async (context) => {
  // Arrange
  const { books, intent, ownFolder, laterFolder } = await fullLibrary(context)
  await books.publish({
    ...intent,
    bookId: 'login',
    document: { ...intent.document, title: 'Of the second folder' },
  })
  const laterFile = await bookFiles(laterFolder)
  await rm(join(ownFolder, 'question-63.book.v2.json'))
  await copyBook(ownFolder, 'architecture', ['login'])

  // Act
  const opened = await books.read('login', 1)
  await books.publish({
    ...intent,
    bookId: 'login',
    key: 'second',
    expectedRevision: 1,
  })
  const list = await books.list()

  // Assert
  assert.equal(opened.revision.document.title, 'Module architecture')
  assert.equal(list.total, 64)
  assert.equal(list.books.find(({ bookId }) => bookId === 'login')?.revision, 2)
  assert.deepEqual(await bookFiles(laterFolder), laterFile)
})
