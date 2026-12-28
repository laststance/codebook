import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  prepareWikiStage,
  publishWiki,
  publishWikiDraft,
  wikiDraftStatus,
} from '../../skills/codebook/publish-wiki.mjs'

import {
  commitAll,
  draftWith,
  projectWith,
  writeFiles,
} from './utils/draftedProject.mjs'

const QUEUE =
  'export function send(letter) {\n  waiting.push(letter)\n}\n\nexport function flush() {\n  post(waiting)\n}\n'
const FILES = {
  'README.md': '# Mailer\n\nSends letters.\n',
  'src/queue.ts': QUEUE,
  'src/post.ts': 'export const post = (letters) => letters.length\n',
  '.gitignore': '.codebook/\n',
}
/** A picture of one pixel. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const DRAFT = {
  'wiki.json': {
    language: 'ja',
    pages: [
      { path: 'index.html', section: '概要', title: '何を送るか' },
      { path: 'queue.html', section: '概要', title: '待ち行列' },
    ],
  },
  'index.html':
    '<h2>手紙</h2><p><a href="source:README.md#Sends letters">手紙を送ります</a>。<img src="letter.png" alt="手紙"></p>',
  'queue.html':
    '<h2>待つ</h2><p><a href="source:src/queue.ts#waiting.push(letter)">入れて</a>、<a href="source:src/queue.ts#post(waiting)">まとめて送ります</a>。</p><figure data-codebook-diagram="way"></figure>',
  'queue.figures.json': {
    diagrams: [
      {
        id: 'way',
        title: '手紙の道',
        caption: 'send から flush へ。',
        kind: 'flow',
        nodes: [
          {
            id: 'send',
            label: 'send',
            sources: [{ path: 'src/queue.ts', has: 'export function send' }],
          },
          {
            id: 'flush',
            label: 'flush',
            sources: [
              { path: 'src/queue.ts', line: 5, endLine: 7, has: 'flush() {' },
            ],
          },
        ],
        edges: [],
      },
    ],
  },
}

const manifestOf = async ({ outputDirectory }) =>
  JSON.parse(
    await readFile(join(outputDirectory, 'codebook-wiki.json'), 'utf8'),
  )

/** Publishes the first Wiki of a project, with a picture. */
async function publishedProject(context) {
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(project, DRAFT)
  await writeFile(join(draft, 'letter.png'), PIXEL)
  await publishWikiDraft({ ...project, draftDirectory: draft })
  return project
}

// Value: protects=an update that has nothing to change; fails_when=a link, a heading, a figure, a picture, the language or a file of the learner is lost on the way from the Wiki into a draft and back
test('an update without a change gives the same pages, index and pictures, and keeps the files of the learner', async (context) => {
  // Arrange
  const project = await publishedProject(context)
  await writeFiles(project.outputDirectory, { 'my-notes.txt': 'mine\n' })
  const before = await manifestOf(project)

  // Act
  const prepared = await prepareWikiStage(project)
  await publishWikiDraft({ ...project, draftDirectory: prepared.draft })

  // Assert
  const after = await manifestOf(project)
  assert.deepEqual(prepared.update, { added: [], changed: [], removed: [] })
  assert.deepEqual(after.pages, before.pages)
  assert.deepEqual(after.includedSources, before.includedSources)
  assert.equal(after.language, 'ja')
  assert.deepEqual(
    await readFile(join(project.outputDirectory, 'letter.png')),
    PIXEL,
  )
  assert.equal(
    await readFile(join(project.outputDirectory, 'my-notes.txt'), 'utf8'),
    'mine\n',
  )
})

// Value: protects=every page that a change reaches is looked at again; fails_when=an added, changed or removed file is not named, a page over a changed file is published unread, or its links open the old lines
test('an update names what changed with the pages that cite it, and its links follow their words to the new lines', async (context) => {
  // Arrange
  const project = await publishedProject(context)
  await writeFiles(project.projectRoot, {
    'src/queue.ts': `const waiting = []\n${QUEUE}`,
    'src/stamp.ts': 'export const stamp = 1\n',
    'docs/post.md': '# Post\n',
  })
  await rm(join(project.projectRoot, 'src/post.ts'))
  commitAll(project.projectRoot)

  // Act
  const { draft, update } = await prepareWikiStage(project)
  const unread = await publishWikiDraft({
    ...project,
    draftDirectory: draft,
  }).catch((error) => error.message)
  // The chat reads the file again and corrects the range of its figure.
  const figures = join(draft, 'queue.figures.json')
  await writeFile(
    figures,
    (await readFile(figures, 'utf8'))
      .replace('"line": 5', '"line": 6')
      .replace('"endLine": 7', '"endLine": 8'),
  )
  await publishWikiDraft({
    ...project,
    draftDirectory: draft,
    readAgain: ['src/queue.ts'],
  })

  // Assert
  assert.deepEqual(update, {
    added: ['docs/post.md', 'src/stamp.ts'],
    changed: ['src/queue.ts (cited by queue.html)'],
    removed: ['src/post.ts'],
  })
  assert.match(unread, /src\/queue\.ts \(cited by queue\.html\)/)
  const { pages, includedSources } = await manifestOf(project)
  assert.deepEqual(
    pages[1].cited.map(({ line }) => line),
    [3, 7],
  )
  assert.deepEqual(
    includedSources.map(({ path }) => path),
    ['README.md', 'docs/post.md', 'src/queue.ts', 'src/stamp.ts'],
  )
})

// Value: protects=a Wiki of an earlier Codebook, which kept no words beside its links; fails_when=its links are lost, or a line that nobody knows any more is guessed instead of named
test('an update of an earlier Wiki finds the words of its links in the text it was made from', async (context) => {
  // Arrange: the Wiki as an earlier version wrote it, in a project whose file changed since, once with and once without the old text in Git.
  const project = await publishedProject(context)
  const manifestPath = join(project.outputDirectory, 'codebook-wiki.json')
  const receiptPath = join(project.outputDirectory, 'codebook-publication.json')
  const manifest = await manifestOf(project)
  for (const page of manifest.pages) delete page.cited
  delete manifest.indexedKinds
  await rm(receiptPath)
  await writeFile(manifestPath, JSON.stringify(manifest))
  await writeFiles(project.projectRoot, {
    'src/queue.ts': `const waiting = []\n${QUEUE}`,
  })

  // Act
  const known = await prepareWikiStage({ ...project, adoptExisting: true })
  await rm(join(project.projectRoot, '.git'), { recursive: true })
  const unknown = await prepareWikiStage({ ...project, adoptExisting: true })

  // Assert
  assert.match(
    await readFile(join(known.draft, 'queue.html'), 'utf8'),
    /href="source:src\/queue\.ts:2#waiting\.push\(letter\)"/,
  )
  assert.equal(known.update.linksWithoutWords, undefined)
  assert.deepEqual(unknown.update.linksWithoutWords, [
    'queue.html: src/queue.ts:2',
    'queue.html: src/queue.ts:6',
  ])
  assert.match(
    await readFile(join(unknown.draft, 'queue.html'), 'utf8'),
    /href="source:src\/queue\.ts:2"/,
  )
})

// Value: protects=the Wiki that stands: a draft goes into it once; fails_when=a published draft can be published again over a newer Wiki
test('a draft that was published is refused, with the way to change the Wiki', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(project, {
    ...DRAFT,
    'index.html':
      '<h2>手紙</h2><p><a href="source:README.md#Sends letters">送ります</a>。</p>',
  })
  await publishWikiDraft({ ...project, draftDirectory: draft })

  // Act / Assert
  await assert.rejects(
    publishWikiDraft({ ...project, draftDirectory: draft }),
    /This draft was published already.*run --prepare/,
  )
})

/** Publishes a manifest as an earlier skill wrote one, for a project whose files are committed. */
async function publishedByEarlierSkill(context, files, pages, fields = {}) {
  const project = await projectWith(context, files)
  const { stage } = await prepareWikiStage(project)
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: project.projectRoot,
    encoding: 'utf8',
  }).trim()
  const hashOf = (path) =>
    createHash('sha256').update(files[path]).digest('hex')
  const linkTo = (path, line, words) =>
    `<a href="vscode://laststance.codebook/source?root=${encodeURIComponent(project.projectRoot)}&amp;path=${encodeURIComponent(path)}&amp;line=${line}&amp;sha256=${hashOf(path)}">${words}</a>`
  const { indexed = Object.keys(files), ...rest } = fields
  await writeFile(
    join(stage, 'codebook-wiki.json'),
    JSON.stringify({
      schemaVersion: 1,
      readerVersion: 2,
      repositoryRoot: project.projectRoot,
      language: 'en',
      generated: { revision, at: '2026-12-01T00:00:00.000Z' },
      includedSources: indexed.map((path) => ({ path, sha256: hashOf(path) })),
      excludedPaths: [],
      assets: [],
      pages: pages(linkTo),
      ...rest,
    }),
  )
  await publishWiki({ ...project, stageDirectory: stage })
  return project
}

// Value: protects=an earlier Wiki comes back as it was; fails_when=its first source, a label, a file that no page links or a kind of file is lost, a file that Git ignores counts as removed or as a part of the revision, or a link to a line without words stops the update
test('an update without a change keeps the sources, the index and the links of an earlier Wiki', async (context) => {
  // Arrange
  const project = await publishedByEarlierSkill(
    context,
    {
      '.gitignore': 'build/\n.codebook/\n',
      'src/a.ts': 'export function a() {\n  return 1\n}\n',
      'build/routes.ts': 'export const routes = []\n',
      'src/look.css': 'a { color: red }\n',
      Makefile: 'all:\n\ttrue\n',
    },
    (linkTo) => [
      {
        path: 'index.html',
        section: 'Start',
        title: 'One',
        contentHtml: `<h2 id="one">One</h2><p>${linkTo('src/a.ts', 3, 'ends')} ${linkTo('build/routes.ts', 1, 'routes')}</p>`,
        outline: [{ id: 'one', label: 'One' }],
        sources: [
          { path: 'Makefile', line: 1, label: 'How to build' },
          { path: 'src/a.ts', line: 1, label: 'Begins' },
          { path: 'src/a.ts', line: 2, label: 'Answers' },
        ],
      },
    ],
    { indexed: ['Makefile', 'build/routes.ts', 'src/a.ts', 'src/look.css'] },
  )
  const before = await manifestOf(project)

  // Act
  const prepared = await prepareWikiStage(project)
  await publishWikiDraft({ ...project, draftDirectory: prepared.draft })

  // Assert
  const after = await manifestOf(project)
  assert.deepEqual(prepared.update, { added: [], changed: [], removed: [] })
  assert.deepEqual(after.pages[0].sources.slice(0, 3), before.pages[0].sources)
  assert.equal(after.pages[0].contentHtml, before.pages[0].contentHtml)
  assert.deepEqual(after.includedSources, before.includedSources)
  // Nobody finds the text of an ignored file in the revision.
  assert.equal(after.generated.workingTree, 'Changed: build/routes.ts')
})

// Value: protects=no page stands over a file that changed unseen; fails_when=a file that only a source list names, or one longer than a mebibyte, changes without a word, or a long file counts as removed
test('a change is named also of a long file and of one that only the source list names', async (context) => {
  // Arrange
  const long = `# Log\n\n${'A line of the log.\n'.repeat(70_000)}`
  const project = await publishedByEarlierSkill(
    context,
    {
      '.gitignore': '.codebook/\n',
      'docs/log.md': long,
      'src/rules.ts': 'export const LIMIT = 20\n',
      'src/a.ts': 'export const a = 1\n',
    },
    (linkTo) => [
      {
        path: 'index.html',
        section: 'Start',
        title: 'One',
        contentHtml: `<h2 id="one">One</h2><p>${linkTo('docs/log.md', 1, 'the log')}</p>`,
        outline: [{ id: 'one', label: 'One' }],
        sources: [
          { path: 'src/rules.ts', line: 1, label: 'the limit' },
          { path: 'docs/log.md', line: 1 },
        ],
      },
    ],
    { indexed: ['docs/log.md', 'src/a.ts', 'src/rules.ts'] },
  )
  const unchanged = await prepareWikiStage(project)
  await writeFiles(project.projectRoot, {
    'docs/log.md': `${long}One more.\n`,
    'src/rules.ts': '// moved\nexport const LIMIT = 30\n',
  })

  // Act
  const { draft, update } = await prepareWikiStage(project)
  const refusal = await publishWikiDraft({
    ...project,
    draftDirectory: draft,
  }).then(
    () => 'published',
    (error) => error.message,
  )

  // Assert
  assert.deepEqual(unchanged.update, { added: [], changed: [], removed: [] })
  assert.deepEqual(update, {
    added: [],
    changed: [
      'docs/log.md (cited by index.html)',
      'src/rules.ts (cited by index.html)',
    ],
    removed: [],
    // The earlier text of so long a file is not asked of Git.
    linksWithoutWords: ['index.html: docs/log.md:1'],
  })
  assert.match(
    refusal,
    /no longer the text their pages were written from: .*docs\/log\.md.*src\/rules\.ts/,
  )
  // The line of the source list is looked for by its words.
  assert.match(
    refusal,
    /src\/rules\.ts has no line with “export const LIMIT = 20”/,
  )
})

// Value: protects=a link stays on its line although an earlier Codebook updated the Wiki in between and left the old words behind; fails_when=the words of another text move the link
test('the words of an earlier text do not move a link', async (context) => {
  // Arrange: `cited` tells of the time before; since then the file and the link have changed.
  const project = await publishedByEarlierSkill(
    context,
    {
      '.gitignore': '.codebook/\n',
      'src/a.ts': 'first()\nsecond()\nold()\n',
    },
    (linkTo) => [
      {
        path: 'index.html',
        section: 'Start',
        title: 'One',
        contentHtml: `<h2 id="one">One</h2><p>${linkTo('src/a.ts', 2, 'the second')}</p>`,
        outline: [{ id: 'one', label: 'One' }],
        sources: [{ path: 'src/a.ts', line: 2 }],
        cited: [{ path: 'src/a.ts', line: 2, has: 'old()', heading: 'one' }],
      },
    ],
    { indexed: ['src/a.ts'], citedAt: '2026-11-01T00:00:00.000Z' },
  )

  // Act
  const { draft } = await prepareWikiStage(project)

  // Assert
  assert.match(
    await readFile(join(draft, 'index.html'), 'utf8'),
    /source:src\/a\.ts:2#second\(\)/,
  )
})

// Value: protects=a chat that has to read many changed files knows all their names; fails_when=the answer ends in “and N more” and no other place names them
test('a long list of changes stands whole in a file that the answer names', async (context) => {
  // Arrange
  const names = Array.from({ length: 50 }, (_, index) => `src/part${index}.ts`)
  const textOf = (value) => (name) => [name, `export const v = ${value}\n`]
  const project = await projectWith(context, {
    '.gitignore': '.codebook/\n',
    ...Object.fromEntries(names.map(textOf(1))),
  })
  const first = await draftWith(project, {
    'wiki.json': {
      language: 'en',
      pages: [{ path: 'index.html', section: 'Start', title: 'Parts' }],
    },
    'index.html': `<h2>Parts</h2><p>${names.map((name) => `<a href="source:${name}#export const v">v</a>`).join(' ')}</p>`,
  })
  await publishWikiDraft({ ...project, draftDirectory: first.draft })
  await writeFiles(
    project.projectRoot,
    Object.fromEntries(names.map(textOf(2))),
  )

  // Act
  const { draft, update } = await prepareWikiStage(project)
  const refusal = await publishWikiDraft({
    ...project,
    draftDirectory: draft,
  }).catch((error) => error.message)

  // Assert
  const whole = JSON.parse(await readFile(update.wholeLists, 'utf8'))
  const [, listed] = /the whole list: ([^)]+)\)/.exec(refusal)
  assert.equal(update.changed.at(-1), 'and 10 more')
  assert.equal(whole.changed.length, 50)
  assert.equal(
    (await readFile(listed, 'utf8')).trimEnd().split('\n').length,
    50,
  )
})

// Value: protects=a hidden value while an earlier Wiki is written back; fails_when=the line that uses the value of another file of the page is copied into a page of the draft or into its plan
test('an update writes no line into its draft that repeats a value which another file of the page hides', async (context) => {
  // Arrange: the earlier Wiki kept no words, so each link takes the whole line.
  const project = await publishedByEarlierSkill(
    context,
    {
      '.gitignore': '.codebook/\n',
      'src/env.ts': "export const API_KEY = 'zq81-hold-me-back-77'\n",
      'src/use.ts': "connect('zq81-hold-me-back-77')\n",
    },
    (linkTo) => [
      {
        path: 'index.html',
        section: 'Start',
        title: 'One',
        contentHtml: `<h2 id="one">One</h2><p>${linkTo('src/env.ts', 1, 'The key')} ${linkTo('src/use.ts', 1, 'goes out')}.</p>`,
        outline: [{ id: 'one', label: 'One' }],
        sources: [
          { path: 'src/use.ts', line: 1, label: 'The use' },
          { path: 'src/env.ts', line: 1 },
        ],
      },
    ],
    { indexed: ['src/env.ts', 'src/use.ts'] },
  )

  // Act
  const { draft } = await prepareWikiStage(project)

  // Assert
  const written = await Promise.all(
    ['index.html', 'wiki.json'].map((name) =>
      readFile(join(draft, name), 'utf8'),
    ),
  )
  assert.match(written[0], /source:src\/use\.ts:1"/)
  assert.equal(written.join().includes('zq81'), false)
})

// Value: protects=a page never stands over a text that nobody read; fails_when=a cited file that was away while the update was prepared comes back as another text and the page is published
test('a cited file that comes back changed after the preparation is read again first', async (context) => {
  // Arrange
  const project = await publishedProject(context)
  const file = join(project.projectRoot, 'src/queue.ts')
  await rm(file)
  const { draft, update } = await prepareWikiStage(project)
  await writeFile(file, QUEUE.replace('push(letter)', 'push(letter) // twice'))

  // Act
  const refusal = await publishWikiDraft({
    ...project,
    draftDirectory: draft,
  }).then(
    () => 'published',
    (error) => error.message,
  )

  // Assert
  assert.deepEqual(update.removed, ['src/queue.ts (cited by queue.html)'])
  assert.match(
    refusal,
    /no longer the text their pages were written from: src\/queue\.ts/,
  )
})

// Value: protects=a chat that asks for the state of its update after more files changed; fails_when=the answer leads to the longer lists of the preparation, which name other files than changed now
test('the state of an update names the changes of now, also where the lists of its preparation are outdated', async (context) => {
  // Arrange: 50 files changed before the preparation; afterwards one of them is as it was.
  const names = Array.from({ length: 50 }, (_, index) => `src/part${index}.ts`)
  const textOf = (value) => (name) => [name, `export const v = ${value}\n`]
  const project = await projectWith(context, {
    '.gitignore': '.codebook/\n',
    ...Object.fromEntries(names.map(textOf(1))),
  })
  const first = await draftWith(project, {
    'wiki.json': {
      language: 'en',
      pages: [{ path: 'index.html', section: 'Start', title: 'Parts' }],
    },
    'index.html':
      '<h2>Parts</h2><p><a href="source:src/part0.ts#export const v">v</a></p>',
  })
  await publishWikiDraft({ ...project, draftDirectory: first.draft })
  await writeFiles(
    project.projectRoot,
    Object.fromEntries(names.map(textOf(2))),
  )
  const { scratch, update } = await prepareWikiStage(project)
  await writeFile(join(scratch, 'notes.md'), 'Every part has a value.\n')

  // Act
  const before = await wikiDraftStatus(project)
  await writeFiles(
    project.projectRoot,
    Object.fromEntries([textOf(1)('src/part7.ts')]),
  )
  const after = await wikiDraftStatus(project)

  // Assert
  assert.equal(before.drafts[0].update.wholeLists, update.wholeLists)
  assert.equal(after.drafts[0].update.wholeLists.changed.length, 49)
  assert.equal(
    after.drafts[0].update.wholeLists.changed.includes('src/part7.ts'),
    false,
  )
})
