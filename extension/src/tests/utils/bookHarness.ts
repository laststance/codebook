import { join } from 'node:path'
import type { TestContext } from 'node:test'

import { LearningLibrary } from '../../learningLibrary'
import { RepositoryBookStore } from '../../repositoryBook'
import type { BookDocument, BookPublishIntent } from '../../repositorySchemas'

import { repositoryHarness } from './repositoryHarness'

/** The workspace that the harness's library belongs to. */
export const workspaceKey = '1'.repeat(64)
/** The hash of the one source the harness's book cites. */
export const sourceHash =
  '5e707638ceba927d6f9dbef0ee9935ebc85198b1f6bc55531c8dc64a1e13846b'

/** Builds real tracked source and independent shared storage for book publication regressions. @example const { books, intent } = await bookHarness(context) */
export async function bookHarness(context: TestContext) {
  const source = await repositoryHarness(context)
  await source.track('src/module.ts')
  const library = new LearningLibrary(
      join(source.directory, '.learning'),
      workspaceKey,
    ),
    books = new RepositoryBookStore(source.sources, library)
  context.after(() => books.dispose())
  const document: BookDocument = {
    title: 'Module architecture',
    summary: 'Source-derived module state.',
    nodes: [
      {
        id: 'module',
        title: 'Module',
        sections: [{ title: 'Price', text: 'The module exports price 24.' }],
        anchors: [
          { path: 'src/module.ts', hash: sourceHash, startLine: 1, endLine: 2 },
        ],
        observations: [],
      },
    ],
    edges: [],
  }
  const intent: BookPublishIntent = {
    bookId: 'architecture',
    key: 'first',
    expectedRevision: 0,
    document,
  }
  return {
    ...source,
    library,
    books,
    intent,
    path: join(library.directory, 'architecture.book.v2.json'),
  }
}
