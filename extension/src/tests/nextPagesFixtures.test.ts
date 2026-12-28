import assert from 'node:assert/strict'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { z } from 'zod'

import { findNextPagesSource } from '../utils/findNextPagesSource'
import { readNextRouteManifests } from '../utils/readNextRouteManifests'
import { resolveNextPagesRoute } from '../utils/resolveNextPagesRoute'

import { removeTestFolder } from './utils/removeTestFolder'

// What a Next 16.4.3 dev server (`next dev --webpack`) wrote for an application made up for it, after a request for each of its pages; the folder's pages-files.json says how it was measured. Its Pages manifest holds what a hand-written one can only guess: the entries Next adds itself, a dynamic page and an API route.
const MEASURED = join(
  __dirname,
  '../../src/tests/fixtures/next-pages/reading-room-visited',
)
const PAGES = '.next/dev/server/pages-manifest.json'

/** Creates a temporary workspace with the given folders (empty), which the test removes afterwards. @example await workspaceWithFolders(context, ['src/pages']) */
async function workspaceWithFolders(
  context: TestContext,
  folders: readonly string[],
): Promise<string> {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-measured-pages-')),
  )
  context.after(() => removeTestFolder(workspace))
  for (const folder of folders)
    await mkdir(join(workspace, folder), { recursive: true })
  return workspace
}

/** Reads the measured Pages manifest (route → compiled page). @example await measuredPagesManifest() */
async function measuredPagesManifest(): Promise<Record<string, string>> {
  return z
    .record(z.string(), z.string())
    .parse(
      JSON.parse(await readFile(join(MEASURED, 'pages-manifest.json'), 'utf8')),
    )
}

/** Writes a tiny stand-in (never application code) for each page source file the measured application's pages-files.json lists. @example await writeMeasuredPagesFiles(workspace) */
async function writeMeasuredPagesFiles(workspace: string): Promise<void> {
  const { pagesFiles } = z
    .object({ measured: z.string(), pagesFiles: z.array(z.string()) })
    .parse(
      JSON.parse(await readFile(join(MEASURED, 'pages-files.json'), 'utf8')),
    )
  for (const path of pagesFiles) {
    await mkdir(dirname(join(workspace, path)), { recursive: true })
    await writeFile(
      join(workspace, path),
      'export default function Page() {}\n',
    )
  }
}

// Value: protects=the workspace reader finding the root page in the manifest of an application whose other pages are compiled too; fails_when=another entry of the manifest is taken for /, or the missing App paths manifest stops the read; seam=the measured manifest copied into a temporary workspace; no_claim=a live dev server
test('the root page is read from the manifest a Next 16 dev server wrote after every page was opened', async (context) => {
  // Arrange
  const workspace = await workspaceWithFolders(context, [
    'src/pages',
    '.next/dev/server',
  ])
  await copyFile(join(MEASURED, 'pages-manifest.json'), join(workspace, PAGES))
  // Act
  const manifests = await readNextRouteManifests({ workspace, entryPath: '/' })
  // Assert
  assert.deepEqual(manifests, {
    kind: 'pages',
    route: '/',
    compiledPath: 'pages/index.js',
  })
})

// Value: protects=the workspace reader finding a dynamic page as Next itself names it; fails_when=/books/7 is not matched by the entry /books/[id], or its compiled path is changed; seam=the measured manifest copied into a temporary workspace; no_claim=a live dev server
test('a dynamic page is read from the manifest a Next 16 dev server wrote', async (context) => {
  // Arrange
  const workspace = await workspaceWithFolders(context, [
    'src/pages',
    '.next/dev/server',
  ])
  await copyFile(join(MEASURED, 'pages-manifest.json'), join(workspace, PAGES))
  // Act
  const manifests = await readNextRouteManifests({
    workspace,
    entryPath: '/books/7',
  })
  // Assert
  assert.deepEqual(manifests, {
    kind: 'pages',
    route: '/books/[id]',
    compiledPath: 'pages/books/[id].js',
  })
})

// Value: protects=the entries Next adds itself (_app, _error, _document) and an API route standing beside a static page without changing its match; fails_when=/hours is matched by another entry; seam=the measured manifest; no_claim=how routes of equal shape are ordered (the hand-written manifests)
test('a static page is matched beside the entries Next adds to its Pages manifest', async () => {
  // Arrange
  const manifest = await measuredPagesManifest()
  // Act
  const resolution = resolveNextPagesRoute(manifest, '/hours')
  // Assert
  assert.deepEqual(resolution, {
    kind: 'matched',
    route: '/hours',
    compiledPath: 'pages/hours.js',
  })
})

// Value: protects=a page that the server has not compiled staying unmatched instead of falling to a neighbour; fails_when=/books is answered by /books/[id] or by the API route /api/books; seam=the measured manifest; no_claim=what the run says about it
test('an address without a page is not matched by a dynamic page or an API route beside it', async () => {
  // Arrange
  const manifest = await measuredPagesManifest()
  // Act
  const resolution = resolveNextPagesRoute(manifest, '/books')
  // Assert
  assert.deepEqual(resolution, { kind: 'unmatched' })
})

// Value: protects=finding the root page's source among page files that also hold a dynamic page and an API route; fails_when=the lookup picks another file or misses src/pages/index.tsx; seam=stand-in files at the measured paths; no_claim=the application's source text
test('the source of the root page is found beside a dynamic page and an API route', async (context) => {
  // Arrange
  const workspace = await workspaceWithFolders(context, [])
  await writeMeasuredPagesFiles(workspace)
  // Act
  const lookup = await findNextPagesSource(workspace, 'pages/index.js')
  // Assert
  assert.deepEqual(lookup, {
    kind: 'found',
    path: 'src/pages/index.tsx',
    folder: 'src/pages',
  })
})

// Value: protects=finding a dynamic page's source by the compiled path Next writes for it; fails_when=the brackets of its name are read as a pattern or the file is not found; seam=stand-in files at the measured paths; no_claim=the application's source text
test('the source of a dynamic page is found by the path Next compiled it to', async (context) => {
  // Arrange
  const workspace = await workspaceWithFolders(context, [])
  await writeMeasuredPagesFiles(workspace)
  // Act
  const lookup = await findNextPagesSource(workspace, 'pages/books/[id].js')
  // Assert
  assert.deepEqual(lookup, {
    kind: 'found',
    path: 'src/pages/books/[id].tsx',
    folder: 'src/pages',
  })
})
