import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  codeLeftOutOf,
  renderWikiPages,
} from '../../skills/codebook/render-wiki.mjs'

const sha256Of = (text) => createHash('sha256').update(text).digest('hex')

/** Makes a project folder. Called by the tests below. @returns Its real path. */
async function projectOf(context) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-source-names-')),
  )
  context.after(() => rm(root, { recursive: true, force: true }))
  return root
}

/** Writes the manifest of one page that cites the first of the given files. @param files - File text by relative path. */
const manifestOf = (root, files, contentHtml = '') => ({
  schemaVersion: 1,
  readerVersion: 2,
  repositoryRoot: root,
  assets: [],
  generated: { at: '2026-12-28T00:00:00Z' },
  includedSources: Object.entries(files).map(([path, text]) => ({
    path,
    sha256: sha256Of(text),
  })),
  pages: [
    {
      path: 'index.html',
      title: 'Overview',
      section: 'Guide',
      contentHtml: `<h2 id="flow">Flow</h2><p>Text.</p>${contentHtml}`,
      sources: [{ path: Object.keys(files)[0], line: 1 }],
      outline: [{ id: 'flow', label: 'Flow' }],
    },
  ],
})

const render = (manifest, root) =>
  renderWikiPages(manifest, {
    projectRoot: root,
    outputDirectory: join(root, '.codebook/wiki'),
  })

// Windows refuses `?` and `:` in a name.
const NAMES =
  process.platform === 'win32'
    ? ['C#/Door/Door.cs', '100% & more/a+b.ts']
    : ['C#/Door/Door.cs', 'docs/what?.ts', 'a:b/c.ts', '100% & more/a+b.ts']

// Value: protects=a repository whose folders are named as people name them: the file the publisher names as left out can be indexed, cited and opened; fails_when=a sign that an address reads as its own refuses the file, or stands in the link unencoded; no_claim=that the editor opens it
test('a source whose path holds #, ?, :, % or & is asked for, indexed and cited, and its link names the same file', async (context) => {
  // Arrange
  const root = await projectOf(context)
  const text = 'class Door {}\n'
  for (const path of NAMES) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }

  // Act
  const leftOut = await codeLeftOutOf(
    { includedSources: [], excludedPaths: [] },
    NAMES,
    root,
  )
  const citedPaths = []
  for (const path of NAMES) {
    const inline = new URLSearchParams({
      root,
      path,
      line: '1',
      sha256: sha256Of(text),
    })
    const { pages } = await render(
      manifestOf(
        root,
        { [path]: text },
        `<p><a href="vscode://laststance.codebook/source?${String(inline).replaceAll('&', '&amp;')}">It opens</a></p>`,
      ),
      root,
    )
    const addresses = [
      ...pages
        .get('index.html')
        .matchAll(/href="(vscode:\/\/laststance\.codebook\/source[^"]*)"/g),
    ].map(([, address]) => new URL(address.replaceAll('&amp;', '&')))
    citedPaths.push(
      addresses.map((address) => address.searchParams.get('path')),
    )
  }

  // Assert: the link of the sentence, the source list's and the one that opens the page's first source.
  assert.deepEqual(leftOut, NAMES)
  assert.deepEqual(
    citedPaths,
    NAMES.map((path) => [path, path, path]),
  )
})

// Value: protects=an author whose index is refused: they learn which entry is wrong and why; fails_when=the refusal names no entry, or repeats a control character that breaks its line; no_claim=none
test('an index entry that cannot be read is refused with its path and what is wrong with it', async (context) => {
  // Arrange
  const root = await projectOf(context)
  const entries = [
    { path: 'a\\b.ts', sha256: 'a'.repeat(64) },
    { path: 'a\nb.ts', sha256: 'a'.repeat(64) },
    { path: '../a.ts', sha256: 'a'.repeat(64) },
    { path: 'a.ts', sha256: 'abc' },
    { sha256: 'a'.repeat(64) },
  ]

  // Act
  const refusals = []
  for (const entry of entries) {
    const manifest = manifestOf(root, { 'a.ts': '' })
    manifest.includedSources = [entry]
    refusals.push(
      await render(manifest, root).then(
        () => 'published',
        (error) => error.message,
      ),
    )
  }
  const askedFor = await codeLeftOutOf(
    { includedSources: [], excludedPaths: [] },
    ['a\\b.ts', 'a\nb.ts'],
    root,
  )

  // Assert
  assert.deepEqual(refusals, [
    'The Wiki cannot index its includedSources entry "a\\\\b.ts": its name holds a backslash, which is a separator on Windows. Leave it out of includedSources.',
    'The Wiki cannot index its includedSources entry "a\\nb.ts": its name holds the control character U+000A. Leave it out of includedSources.',
    'The Wiki cannot index its includedSources entry "../a.ts": it is no path below the project, written with “/”. Leave it out of includedSources.',
    'The Wiki\'s includedSources entry "a.ts" needs sha256, the SHA-256 of the whole file as 64 lower-case hexadecimal digits.',
    'The Wiki cannot index its includedSources entry null: it is no path below the project, written with “/”. Leave it out of includedSources.',
  ])
  assert.deepEqual(askedFor, [])
})
