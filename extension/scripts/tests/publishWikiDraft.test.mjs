import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  cp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  prepareWikiStage,
  publishWikiDraft,
} from '../../skills/codebook/publish-wiki.mjs'

import {
  commitAll,
  draftWith,
  projectWith,
  writeFiles,
} from './utils/draftedProject.mjs'

const FILES = {
  'README.md': '# Mailer\n\nSends letters.\n',
  'src/queue.ts':
    'export function send(letter) {\n  waiting.push(letter)\n}\n\nexport function flush() {\n  post(waiting)\n}\n',
  'src/env.ts': "export const API_KEY = 'zq81-hold-me-back-77'\n",
  'pnpm-lock.yaml': 'lockfileVersion: 9\n',
  '.env': 'TOKEN=zq81-hold-me-back-77\n',
}
const PLAN = {
  language: 'en',
  pages: [
    { path: 'index.html', section: 'Start', title: 'What it sends' },
    { path: 'guides/queue.html', section: 'Start', title: 'The queue' },
  ],
}
const PAGES = {
  'wiki.json': PLAN,
  'index.html':
    '<h2>Letters</h2><p>It <a href="source:README.md#Sends letters">sends letters</a>. See <a href="guides/queue.html">the queue</a>.</p>',
  'guides/queue.html':
    '<h2>How a letter waits</h2><p>A letter <a href="source:src/queue.ts#waiting.push(letter)">waits</a> until <a href="source:src/queue.ts:99#export function flush">the next flush</a>.</p><figure data-codebook-diagram="way"></figure>',
  'guides/queue.figures.json': {
    diagrams: [
      {
        id: 'way',
        kind: 'flow',
        title: 'The way of a letter',
        caption: 'A letter goes from send to post.',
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
              { path: 'src/queue.ts', line: 5, endLine: 6, has: 'flush() {' },
            ],
          },
        ],
        edges: [
          {
            id: 'letter',
            from: 'send',
            to: 'flush',
            label: 'letter',
            kind: 'data',
            sources: [{ path: 'src/queue.ts', has: 'post(waiting)' }],
          },
        ],
      },
    ],
  },
}

/** The refusal of a publish. @example await refusalOf({ ...project, draftDirectory }) */
const refusalOf = (options) =>
  publishWikiDraft(options).then(
    () => assert.fail('The draft was published.'),
    (error) => error.message,
  )

// Value: protects=pages alone become a Wiki whose links open the cited lines; fails_when=a hash, a revision, a line, a heading, a source or a quotation that the chat did not write is missing or wrong
test('a draft of pages is published as a Wiki with its index, its lines, its headings and its quotations', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(project, PAGES)

  // Act
  const published = await publishWikiDraft({
    ...project,
    draftDirectory: draft,
  })

  // Assert
  const manifest = JSON.parse(
    await readFile(join(project.outputDirectory, 'codebook-wiki.json'), 'utf8'),
  )
  const [, queue] = manifest.pages
  assert.equal(published.publishedFiles > 0, true)
  assert.match(manifest.generated.revision, /^[0-9a-f]{40}$/)
  assert.equal(manifest.language, 'en')
  assert.deepEqual(
    manifest.includedSources.map((source) => source.path),
    ['README.md', 'src/env.ts', 'src/queue.ts'],
  )
  assert.deepEqual(queue.outline, [
    { id: 'how-a-letter-waits', label: 'How a letter waits' },
  ])
  assert.deepEqual(queue.sources, [{ path: 'src/queue.ts', line: 2 }])
  assert.deepEqual(
    queue.cited.map(({ line, heading }) => [line, heading]),
    [
      [2, 'how-a-letter-waits'],
      [5, 'how-a-letter-waits'],
    ],
  )
  assert.match(queue.contentHtml, /path=src%2Fqueue\.ts&(?:amp;)?line=5&/)
  const [way] = queue.diagrams
  assert.equal(way.nodes[0].sources[0].quote, 'export function send(letter) {')
  assert.equal(
    way.nodes[1].sources[0].quote,
    'export function flush() {\n  post(waiting)',
  )
  assert.equal(way.edges[0].sources[0].line, 6)
})

// Value: protects=a chat repairs a draft once instead of once for each fault; fails_when=the second page's fault is told only after the first is repaired, or something is published
test('one refusal names the problems of all pages, and nothing is published', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(project, {
    ...PAGES,
    'index.html':
      '<h2>Letters</h2><p>It <a href="source:README.md#Receives letters">sends</a>.</p>',
    'guides/queue.html':
      '<h2>Queue</h2><p onclick="go()">It <a href="source:src/gone.ts#x">waits</a>.</p>',
    'guides/queue.figures.json': {},
    'extra.html': '<h2>Extra</h2>',
  })

  // Act
  const refusal = await refusalOf({ ...project, draftDirectory: draft })

  // Assert
  assert.match(refusal, /- index\.html: README\.md has no line with/)
  assert.match(refusal, /- guides\/queue\.html: “src\/gone\.ts” names no file/)
  assert.match(refusal, /- extra\.html belongs to no page of wiki\.json/)
  assert.match(refusal, /onclick/)
  await assert.rejects(stat(project.outputDirectory), { code: 'ENOENT' })
})

// Value: protects=the first page can be looked at before the rest is written; fails_when=a part of the pages cannot be drawn, reads as a finished Wiki, or changes the candidate
test('a part of the pages can be drawn, and a Wiki with a missing page is not published', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft, stage } = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html': PAGES['index.html'],
  })

  // Act
  const preview = await publishWikiDraft({
    ...project,
    draftDirectory: draft,
    renderOnly: true,
  })
  const refusal = await refusalOf({ ...project, draftDirectory: draft })

  // Assert
  assert.deepEqual(preview.notWritten, ['guides/queue.html'])
  assert.match(
    await readFile(join(preview.preview, 'index.html'), 'utf8'),
    /What it sends/,
  )
  assert.match(
    await readFile(join(preview.preview, 'guides/queue.html'), 'utf8'),
    /This page is not written yet\./,
  )
  assert.deepEqual(await readdir(stage), ['codebook-publication.json'])
  assert.match(refusal, /not written: guides\/queue\.html/)
})

// Value: protects=no page tells of a text that is gone; fails_when=a file that changed while the pages were written is published unread, or reading it again does not help
test('a page over a file that changed since it was read waits until the file was read again', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(project, PAGES)
  await writeFile(
    join(project.projectRoot, 'src/queue.ts'),
    `const waiting = []\n${FILES['src/queue.ts']}`,
  )

  // Act
  const refusal = await refusalOf({ ...project, draftDirectory: draft })
  const published = await publishWikiDraft({
    ...project,
    draftDirectory: draft,
    // A chat may write the path as its shell completes it.
    readAgain: ['./src/queue.ts'],
  }).catch((error) => error.message)

  // Assert
  assert.match(refusal, /src\/queue\.ts \(cited by guides\/queue\.html\)/)
  assert.match(refusal, /--read-again/)
  // The figure's range moved with the file, so its lines are read again too.
  assert.match(published, /src\/queue\.ts:5 does not hold .*line 6 does/)
})

// Value: protects=a secret of the project reaches no page, no manifest and no answer; fails_when=a credential file can be cited, or a hidden value is quoted
test('neither a credential file nor a hidden value can be cited', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(project, {
    'wiki.json': { pages: [PLAN.pages[0]] },
    'index.html':
      '<h2>Keys</h2><p><a href="source:.env#TOKEN=">one</a> <a href="source:src/env.ts#hold-me-back">two</a></p><figure data-codebook-diagram="key"></figure>',
    'index.figures.json': {
      diagrams: [
        {
          id: 'key',
          kind: 'flow',
          title: 'Key',
          caption: 'Where the key is.',
          nodes: [
            {
              id: 'env',
              label: 'env',
              sources: [{ path: 'src/env.ts', has: 'export const API_KEY' }],
            },
          ],
          edges: [],
        },
      ],
    },
  })

  // Act
  const refusal = await refusalOf({ ...project, draftDirectory: draft })

  // Assert
  assert.match(refusal, /“\.env” names no file/)
  assert.match(refusal, /src\/env\.ts hides the line that holds these words/)
  assert.match(refusal, /src\/env\.ts:1 can hold a secret, so it is not quoted/)
  assert.equal(refusal.includes('zq81'), false)
})

// Value: protects=a project without Git gets a Wiki, and a Wiki in a visible folder never explains itself; fails_when=the index is empty, or holds what a tool installed or the pages of the Wiki
test('a project without Git is indexed from its folders, without installed files and without the Wiki itself', async (context) => {
  // Arrange
  const project = {
    ...(await projectWith(
      context,
      { ...FILES, 'node_modules/post/index.js': 'module.exports = {}\n' },
      { isInGit: false },
    )),
  }
  project.outputDirectory = join(project.projectRoot, 'wiki')
  const first = await draftWith(project, PAGES)
  await publishWikiDraft({ ...project, draftDirectory: first.draft })

  // Act: an update, now that the Wiki's own pages stand in the project.
  const second = await draftWith(project, {})
  await publishWikiDraft({ ...project, draftDirectory: second.draft })

  // Assert
  const manifest = JSON.parse(
    await readFile(join(project.outputDirectory, 'codebook-wiki.json'), 'utf8'),
  )
  assert.equal(manifest.generated.revision, undefined)
  assert.deepEqual(
    manifest.includedSources.map((source) => source.path),
    ['README.md', 'src/env.ts', 'src/queue.ts'],
  )
})

// Value: protects=two Wikis of one project, and a folder the chat made by itself, are not taken for a draft; fails_when=pages are published into another Wiki
test('a folder that no preparation made for this Wiki is no draft', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(project, PAGES)
  await writeFiles(project.projectRoot, {
    'mine/draft/index.html': '<h2>x</h2>',
  })

  // Act
  const own = await refusalOf({
    ...project,
    draftDirectory: join(project.projectRoot, 'mine/draft'),
  })
  const other = await refusalOf({
    ...project,
    outputDirectory: join(project.projectRoot, '.codebook/other'),
    draftDirectory: draft,
  })

  // Assert
  assert.match(own, /is no draft that --prepare made/)
  assert.match(other, /is no draft that --prepare made/)
})

// Value: protects=a chat that placed a page wrongly repairs it at once; fails_when=the refusal does not say which of the three mistakes it was, or names it on one page only
test('a page below a page that does not exist, below itself or below one of another chapter is refused by what is wrong', async (context) => {
  // Arrange
  const project = await projectWith(context, {
    'src/a.ts': 'export const a = 1\n',
  })
  const page = (path, section, parent) => ({
    path,
    section,
    title: path,
    parent,
  })
  const { draft } = await draftWith(project, {
    'wiki.json': {
      pages: [
        page('index.html', 'Start'),
        page('gone.html', 'Start', 'nowhere.html'),
        page('one.html', 'Start', 'two.html'),
        page('two.html', 'Start', 'one.html'),
        page('other.html', 'Parts', 'index.html'),
      ],
    },
    ...Object.fromEntries(
      ['index', 'gone', 'one', 'two', 'other'].map((name) => [
        `${name}.html`,
        '<h2>A</h2><p><a href="source:src/a.ts#export const a">One</a></p>',
      ]),
    ),
  })

  // Act
  const refusal = await publishWikiDraft({
    ...project,
    draftDirectory: draft,
  }).then(
    () => '',
    (error) => error.message,
  )

  // Assert
  for (const sentence of [
    'gone.html stands below “nowhere.html”, which is no page of this Wiki.',
    'one.html stands below itself: following parent leads back to one.html.',
    'two.html stands below itself: following parent leads back to two.html.',
    'other.html of the section “Parts” stands below index.html of “Start”.',
  ])
    assert.ok(refusal.includes(sentence), `${sentence}\n---\n${refusal}`)
})

/** A draft of one page. @example onePage('<h2>One</h2>', { diagrams: [] }) */
const onePage = (contentHtml, figures, plan = {}) => ({
  'wiki.json': { language: 'en', pages: [PLAN.pages[0]], ...plan },
  'index.html': contentHtml,
  ...(figures === undefined ? {} : { 'index.figures.json': figures }),
})

/** A drawing of one box that cites the given sources. */
const boxCiting = (...sources) => ({
  diagrams: [
    {
      id: 'way',
      kind: 'flow',
      title: 'The way',
      caption: 'One box.',
      nodes: [{ id: 'box', label: 'box', sources }],
      edges: [],
    },
  ],
})

// Value: protects=a secret of the project stays out of a diagram, whoever wrote the quotation; fails_when=a quotation that the chat typed is not searched, or a value that one file of the page hides is quoted from another file
test('a diagram quotes no line that holds a hidden value of any file its page cites', async (context) => {
  // Arrange
  const project = await projectWith(context, {
    ...FILES,
    'src/use.ts':
      "import { API_KEY } from './env'\nconnect('zq81-hold-me-back-77')\n",
  })
  const typed = await draftWith(
    project,
    onePage(
      '<h2>Key</h2><figure data-codebook-diagram="way"></figure>',
      boxCiting({
        path: 'src/env.ts',
        line: 1,
        endLine: 1,
        quote: "export const API_KEY = 'zq81-hold-me-back-77'",
      }),
    ),
  )
  const repeated = await draftWith(
    project,
    onePage(
      '<h2>Key</h2><figure data-codebook-diagram="way"></figure>',
      boxCiting(
        { path: 'src/env.ts', has: 'export const API_KEY' },
        { path: 'src/use.ts', has: 'connect(' },
      ),
    ),
  )

  // Act
  const refusals = [
    await refusalOf({ ...project, draftDirectory: typed.draft }),
    await refusalOf({ ...project, draftDirectory: repeated.draft }),
  ]

  // Assert
  assert.match(refusals[0], /src\/env\.ts:1 can hold a secret/)
  assert.match(refusals[1], /src\/use\.ts/)
  assert.equal(refusals.join().includes('zq81'), false)
})

// Value: protects=the links of a page beside a figure that tells of deleted lines; fails_when=the number of a line of an earlier commit opens today's file, or stops the page
test('lines that a change took out of a file are no source of today', async (context) => {
  // Arrange: the third line went, and today's file is shorter. Only the figure tells of this file.
  const project = await projectWith(context, {
    'src/dock.ts': 'open()\nload()\nsort()\n',
    'src/boat.ts': 'sail()\n',
  })
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: project.projectRoot,
    encoding: 'utf8',
  }).trim()
  await writeFiles(project.projectRoot, { 'src/dock.ts': 'open()\nload()\n' })
  commitAll(project.projectRoot)
  const { draft } = await draftWith(
    project,
    onePage(
      '<h2>Dock</h2><p>It <a href="source:src/boat.ts#sail()">sails</a>.</p><figure data-codebook-explainer="gone"></figure>',
      {
        explainers: {
          version: 3,
          records: [
            {
              id: 'gone',
              kind: 'literate-diff',
              title: 'What went',
              point: 'Nothing is sorted any more.',
              commit,
              parts: [
                {
                  title: 'No order',
                  text: 'The boats come as they are.',
                  change: 'removed',
                  path: 'src/dock.ts',
                  line: 3,
                  has: 'sort()',
                },
              ],
            },
          ],
        },
      },
    ),
  )

  // Act
  await publishWikiDraft({ ...project, draftDirectory: draft })

  // Assert
  const { pages } = JSON.parse(
    await readFile(join(project.outputDirectory, 'codebook-wiki.json'), 'utf8'),
  )
  assert.deepEqual(pages[0].sources, [{ path: 'src/boat.ts', line: 1 }])
})

// Value: protects=what the plan leaves out stays out, and a chat finds the fault it is told of in its own file; fails_when=an excluded file is cited and indexed, or a refusal quotes an address that Codebook wrote
test('a file that the plan leaves out cannot be cited, and a quotation mark in the words is named where it stands', async (context) => {
  // Arrange
  const project = await projectWith(context, {
    ...FILES,
    'internal/plan.ts': 'export const plan = "later"\n',
  })
  const excluded = await draftWith(
    project,
    onePage(
      '<h2>Plan</h2><p><a href="source:internal/plan.ts#export const plan">plan</a></p>',
      undefined,
      { excludedPaths: ['internal/'] },
    ),
  )
  const unread = await draftWith(
    project,
    onePage(
      '<h2>Plan</h2><p><a href="source:internal/plan.ts#plan = "later"">plan</a></p>',
    ),
  )

  // Act
  const refusals = [
    await refusalOf({ ...project, draftDirectory: excluded.draft }),
    await refusalOf({ ...project, draftDirectory: unread.draft }),
  ]

  // Assert
  assert.match(refusals[0], /names no file that this Wiki can cite/)
  assert.match(refusals[1], /it starts: <a href="source:internal/)
  assert.equal(refusals[1].includes('vscode://'), false)
})

// Value: protects=a figure of the project's folders; fails_when=a row for a file that no page links, of a kind without code, stops the page
test('a file tree shows files that no line cites', async (context) => {
  // Arrange
  const project = await projectWith(context, {
    ...FILES,
    Dockerfile: 'FROM scratch\n',
    'config/app.yaml': 'port: 1\n',
  })
  const { draft } = await draftWith(
    project,
    onePage(
      '<h2>Files</h2><p>It <a href="source:README.md#Sends letters">sends</a>.</p><figure data-codebook-explainer="tree"></figure>',
      {
        explainers: {
          version: 3,
          records: [
            {
              id: 'tree',
              kind: 'annotated-file-tree',
              title: 'Where things are',
              point: 'The settings stand beside the code.',
              files: [
                { path: 'Dockerfile', role: 'The image.' },
                { path: 'config/app.yaml', role: 'The settings.' },
              ],
            },
          ],
        },
      },
    ),
  )

  // Act
  await publishWikiDraft({ ...project, draftDirectory: draft })

  // Assert
  assert.match(
    await readFile(join(project.outputDirectory, 'index.html'), 'utf8'),
    /app\.yaml/,
  )
})

// Value: protects=files of the project whose names begin like the Wiki's folder; fails_when=`wiki.ts` beside `wiki/` counts as the Wiki's own and cannot be cited
test('a file beside a visible Wiki folder that only begins with its name is source', async (context) => {
  // Arrange
  const project = await projectWith(context, {
    ...FILES,
    'wiki.ts': 'export const wiki = 1\n',
  })
  project.outputDirectory = join(project.projectRoot, 'wiki')
  const { draft } = await draftWith(
    project,
    onePage(
      '<h2>Wiki</h2><p><a href="source:wiki.ts#export const wiki">one</a></p>',
    ),
  )

  // Act
  await publishWikiDraft({ ...project, draftDirectory: draft })

  // Assert
  const manifest = JSON.parse(
    await readFile(join(project.outputDirectory, 'codebook-wiki.json'), 'utf8'),
  )
  assert.deepEqual(manifest.pages[0].sources, [{ path: 'wiki.ts', line: 1 }])
})

// Value: protects=pictures whose names hold a space or another sign that an address writes otherwise; fails_when=such a picture is left out and the page refused
test('a picture is found by the address that a page writes for it', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(
    project,
    onePage(
      '<h2>Shot</h2><p><a href="source:README.md#Sends letters">It</a> <img src=" shots/my%20shot.png " alt="A letter"></p>',
    ),
  )
  await writeFiles(draft, {
    'shots/my shot.png': Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
  })

  // Act
  await publishWikiDraft({ ...project, draftDirectory: draft })

  // Assert
  const picture = await stat(join(project.outputDirectory, 'shots/my shot.png'))
  assert.equal(picture.isFile(), true)
})

// Value: protects=browsers and screen readers read a page in its language; fails_when=a first Wiki without a language, or with a word in place of its tag, is published
test('a first Wiki names its language by a tag', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const page =
    '<h2>One</h2><p><a href="source:README.md#Sends letters">It</a></p>'
  const without = await draftWith(
    project,
    onePage(page, undefined, { language: undefined }),
  )
  const named = await draftWith(
    project,
    onePage(page, undefined, { language: 'Japanese' }),
  )

  // Act
  const refusals = [
    await refusalOf({ ...project, draftDirectory: without.draft }),
    await refusalOf({ ...project, draftDirectory: named.draft }),
  ]

  // Assert
  for (const refusal of refusals)
    assert.match(
      refusal,
      /wiki\.json needs “language”, the tag of the language/,
    )
})

// Value: protects=a chat sees where the work lies in a language that Codebook does not know as code; fails_when=the answer says that such a project holds nothing
test('a preparation names the kinds of files that it does not count as code', async (context) => {
  // Arrange
  const project = await projectWith(context, {
    'README.md': '# Bakery\n',
    'lib/oven.ex': 'defmodule Oven do\nend\n',
    'lib/bread.ex': 'defmodule Bread do\nend\n',
    'mix.exs': 'defmodule Mix do\nend\n',
  })

  // Act
  const { repository } = await prepareWikiStage(project)

  // Assert
  assert.deepEqual(repository, {
    codeFiles: 0,
    folders: [],
    otherFiles: { '.ex': 2, '.exs': 1 },
    documents: ['README.md'],
  })
})

// Value: protects=a hidden value of one file of a page, wherever a chat's words repeat it; fails_when=a refusal quotes words that hold the value which another cited file hides, or an address behind which it stands
test('a refusal repeats no value that any file of the page hides', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(
    project,
    onePage(
      '<h2>Key</h2><p><a href="source:src/env.ts#export const API_KEY">The key</a> <a href="source:src/queue.ts#send(zq81-hold-me-back-77)">goes</a> <a href="source:src/gone.ts#zq81-hold-me-back-77">out</a>.</p>',
    ),
  )

  // Act
  const refusal = await refusalOf({ ...project, draftDirectory: draft })

  // Assert
  assert.match(refusal, /src\/queue\.ts hold a part that Codebook hides/)
  assert.match(refusal, /“src\/gone\.ts” names no file/)
  assert.equal(refusal.includes('zq81'), false)
})

// Value: protects=what the plan leaves out; fails_when=a link in the project that leads there brings its text back into the Wiki
test('a link of the project to a file that the plan leaves out cannot be cited', async (context) => {
  // Arrange
  const project = await projectWith(context, {
    ...FILES,
    'private/data.ts': 'export const data = 1\n',
  })
  await symlink('private/data.ts', join(project.projectRoot, 'alias.ts'))
  commitAll(project.projectRoot)
  const { draft } = await draftWith(
    project,
    onePage(
      '<h2>Data</h2><p><a href="source:alias.ts#export const data">data</a></p>',
      undefined,
      { excludedPaths: ['private/'] },
    ),
  )

  // Act
  const refusal = await refusalOf({ ...project, draftDirectory: draft })

  // Assert
  assert.match(refusal, /“alias\.ts” names no file that this Wiki can cite/)
})

// Value: protects=the candidate of the chat that prepared it, and pages whose files nobody compared; fails_when=a copy of a draft is published by its path, or a damaged list of the source files counts as “nothing changed”
test('neither a copy of a draft nor one whose list of source files is damaged is published', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { scratch, draft } = await draftWith(project, PAGES)
  const copy = join(project.projectRoot, '.codebook/scratch/run-copied')
  await cp(scratch, copy, { recursive: true })
  await writeFile(join(scratch, 'sources.json'), '{"src/queue.ts":"9f')

  // Act
  const refusals = [
    await refusalOf({ ...project, draftDirectory: join(copy, 'draft') }),
    await refusalOf({ ...project, draftDirectory: draft }),
  ]

  // Assert
  assert.match(refusals[0], /is no draft that --prepare made/)
  assert.match(
    refusals[1],
    /list of the source files of this draft cannot be read/,
  )
  await assert.rejects(stat(project.outputDirectory), { code: 'ENOENT' })
})

// Value: protects=a hidden value of any file that a page reads, however it comes to read it; fails_when=a file that only a figure reaches by itself, that only an editor link names or that only the text cites is left out of what a diagram, a link or a figure's words are held against
for (const [reach, page] of [
  [
    'a figure that measures a folder',
    onePage(
      '<h2>Size</h2><figure data-codebook-explainer="size"></figure><figure data-codebook-diagram="way"></figure>',
      {
        ...boxCiting({ path: 'src/use.ts', has: 'connect(' }),
        explainers: {
          version: 3,
          records: [
            {
              id: 'size',
              kind: 'treemap',
              title: 'Where the lines are',
              point: 'Most lines are here.',
              root: 'src',
              measure: 'lines',
              depth: 1,
            },
          ],
        },
      },
    ),
  ],
  [
    'an address of the editor in the text',
    onePage(
      '<h2>Key</h2><p><a href="EDITOR_LINK">The key</a></p><figure data-codebook-diagram="way"></figure>',
      boxCiting({ path: 'src/use.ts', has: 'connect(' }),
    ),
  ],
  [
    'the text, beside the words of a figure',
    onePage(
      '<h2>Key</h2><p><a href="source:src/env.ts#export const API_KEY">The key</a></p><figure data-codebook-explainer="tree"></figure>',
      {
        explainers: {
          version: 3,
          records: [
            {
              id: 'tree',
              kind: 'annotated-file-tree',
              title: 'Where things are',
              point: 'One file uses the key.',
              files: [
                { path: 'src/use.ts', role: 'Sends zq81-hold-me-back-77.' },
              ],
            },
          ],
        },
      },
    ),
  ],
])
  test(`nothing of a page shows a value of a file that it reaches by ${reach}`, async (context) => {
    // Arrange
    const files = {
      ...FILES,
      'src/use.ts': "connect('zq81-hold-me-back-77')\n",
    }
    const project = await projectWith(context, files)
    const hash = createHash('sha256').update(files['src/env.ts']).digest('hex')
    const { draft } = await draftWith(project, {
      ...page,
      'index.html': page['index.html'].replace(
        'EDITOR_LINK',
        `vscode://laststance.codebook/source?root=${encodeURIComponent(project.projectRoot)}&amp;path=src%2Fenv.ts&amp;line=1&amp;sha256=${hash}`,
      ),
    })

    // Act
    const refusal = await refusalOf({ ...project, draftDirectory: draft })

    // Assert
    assert.match(refusal, /because it can be a secret|can hold a secret/)
    assert.equal(refusal.includes('zq81'), false)
  })

// Value: protects=the names that the search of every page offers; fails_when=a piece of a value that one cited file hides stands among them, because another cited file uses the value on a line of its own
test('no page of the Wiki offers a piece of a hidden value to its search', async (context) => {
  // Arrange: the two files are cited on two pages, so no page hides the one behind the other.
  const project = await projectWith(context, {
    ...FILES,
    'src/use.ts': "connect('zq81-hold-me-back-77')\n",
  })
  const { draft } = await draftWith(project, {
    'wiki.json': PLAN,
    'index.html':
      '<h2>Key</h2><p><a href="source:src/env.ts#export const API_KEY">The key</a></p>',
    'guides/queue.html':
      '<h2>Use</h2><p>It <a href="source:src/use.ts#connect(">connects</a>.</p>',
  })

  // Act
  await publishWikiDraft({ ...project, draftDirectory: draft })

  // Assert
  const pages = await Promise.all(
    ['index.html', 'guides/queue.html'].map((name) =>
      readFile(join(project.outputDirectory, name), 'utf8'),
    ),
  )
  const names = pages.map((html) => / data-names="([^"]*)"/.exec(html)[1])
  assert.equal(pages.join().includes('zq81'), false)
  // Each page offers the same names, those of the shown parts of both lines.
  assert.deepEqual(names, ['export const API_KEY', 'export const API_KEY'])
})

// Value: protects=a chat repairs all pages in one go; fails_when=a wrong citation on one page hides the wrong figure of the next one and the dead link of a third
test('a wrong citation, a wrong figure and a dead link on three pages stand in one answer', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const cited = '<a href="source:README.md#Sends letters">It</a>'
  const { draft } = await draftWith(project, {
    'wiki.json': {
      language: 'en',
      pages: ['index', 'figure', 'link'].map((name) => ({
        path: `${name}.html`,
        section: 'Start',
        title: name,
      })),
    },
    'index.html': `<h2>One</h2><p>${cited} <a href="source:README.md#Receives">x</a></p>`,
    'figure.html': `<h2>Two</h2><p>${cited}</p><figure data-codebook-diagram="way"></figure>`,
    'figure.figures.json': {
      diagrams: [
        {
          ...boxCiting({ path: 'README.md', has: 'Sends letters' }).diagrams[0],
          kind: 'circle',
        },
      ],
    },
    'link.html': `<h2>Three</h2><p>${cited} <a href="gone.html">there</a></p>`,
  })

  // Act
  const refusal = await refusalOf({ ...project, draftDirectory: draft })

  // Assert
  assert.match(refusal, /index\.html: README\.md has no line with “Receives”/)
  assert.match(refusal, /figure\.html[^]*kind/)
  assert.match(refusal, /link\.html → gone\.html/)
})

// Value: protects=files outside the project: a cloned repository or a tool can leave a link in a draft; fails_when=the text behind a link stands in a page of the preview or in an answer
for (const [name, linked, target] of [
  ['the page itself', 'guides/queue.html', 'outside/page.html'],
  ['the folder of the page', 'guides', 'outside'],
  ['the figures of the page', 'guides/queue.figures.json', 'outside/page.html'],
])
  test(`a draft in which ${name} is a link is refused, and nothing behind the link is read`, async (context) => {
    // Arrange
    const project = await projectWith(context, FILES)
    const outside = join(project.projectRoot, '..', `outside-${randomUUID()}`)
    context.after(() => rm(outside, { recursive: true, force: true }))
    const words = '<h2>Private</h2><p>kept beside the project</p>'
    await writeFiles(outside, {
      'outside/page.html': words,
      'outside/queue.html': words,
    })
    const { draft } = await draftWith(project, PAGES)
    await rm(join(draft, linked), { recursive: true })
    await symlink(join(outside, target), join(draft, linked))

    // Act
    const refusal = await refusalOf({ ...project, draftDirectory: draft })
    const drawn = await publishWikiDraft({
      ...project,
      draftDirectory: draft,
      renderOnly: true,
    }).catch((error) => error.message)

    // Assert
    assert.match(refusal, /is a link, and Codebook follows none in a draft/)
    assert.doesNotMatch(
      `${refusal}${JSON.stringify(drawn)}`,
      /kept beside the project/,
    )
  })

// Value: protects=files outside the draft; fails_when=a plan can name a page above its folder, whose text is then read
test('a page that the plan places outside the Wiki is refused before it is read', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(project, {
    ...PAGES,
    'wiki.json': {
      language: 'en',
      pages: [...PLAN.pages, { path: '../a.html', section: 'S', title: 'A' }],
    },
  })

  // Act
  const refusal = await refusalOf({ ...project, draftDirectory: draft })

  // Assert
  assert.match(refusal, /“\.\.\/a\.html”; it has to lead to a place inside/)
})

// Value: protects=one answer that names every fault of a draft; fails_when=a figures file that holds no object ends the publisher with an error of its own that names no file
for (const text of ['null', '[]', '"way"'])
  test(`a figures file that holds ${text} is named with what it has to hold`, async (context) => {
    // Arrange
    const project = await projectWith(context, FILES)
    const { draft } = await draftWith(project, PAGES)
    await writeFile(join(draft, 'guides/queue.figures.json'), text)

    // Act
    const refusal = await refusalOf({ ...project, draftDirectory: draft })

    // Assert
    assert.match(refusal, /guides\/queue\.figures\.json: has to be an object/)
  })

// Value: protects=files outside the candidate; fails_when=the manifest, a picture or a folder of the candidate is written through a link before the link is refused
for (const [name, linked] of [
  ['the manifest', 'codebook-wiki.json'],
  ['a picture', 'letter.png'],
  ['the folder of a picture', 'pictures'],
])
  test(`nothing is written through a link that stands for ${name} of the candidate`, async (context) => {
    // Arrange
    const project = await projectWith(context, FILES)
    const { draft, stage } = await draftWith(project, {
      ...PAGES,
      'index.html': `${PAGES['index.html']}<p><img src="letter.png" alt="a letter"><img src="pictures/queue.png" alt="the queue"></p>`,
      'letter.png': 'a picture',
      'pictures/queue.png': 'another picture',
    })
    const outside = join(project.projectRoot, '..', `outside-${randomUUID()}`)
    context.after(() => rm(outside, { recursive: true, force: true }))
    await writeFiles(outside, { file: 'of the learner', 'folder/a.txt': 'a' })
    const isFolder = linked === 'pictures'
    await rm(join(stage, linked), { recursive: true, force: true })
    await symlink(
      join(outside, isFolder ? 'folder' : 'file'),
      join(stage, linked),
    )

    // Act
    const refusal = await refusalOf({ ...project, draftDirectory: draft })

    // Assert
    assert.match(refusal, /is a link, and Codebook writes through none/)
    assert.equal(
      await readFile(join(outside, 'file'), 'utf8'),
      'of the learner',
    )
    assert.deepEqual(await readdir(join(outside, 'folder')), ['a.txt'])
  })

// Value: protects=a page over a file that is newer than its draft; fails_when=that file changes after the page was looked at, and the page is published without a word
test('a cited file that came after the preparation and then changed waits until it was read again', async (context) => {
  // Arrange: the file is written while the chat works, and changes after the first look at the page.
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(project, PAGES)
  await writeFiles(project.projectRoot, {
    'src/stamp.ts': 'export const stamp = () => 1\n',
  })
  await writeFiles(draft, {
    'index.html':
      '<h2>Letters</h2><p>Each gets <a href="source:src/stamp.ts#export const stamp">a stamp</a>. See <a href="guides/queue.html">the queue</a>.</p>',
  })
  const options = { ...project, draftDirectory: draft }
  await publishWikiDraft({ ...options, renderOnly: true })
  await writeFiles(project.projectRoot, {
    'src/stamp.ts': 'export const stamp = () => 2\n',
  })

  // Act
  const refusal = await refusalOf(options)
  const published = await publishWikiDraft({
    ...options,
    readAgain: ['src/stamp.ts'],
  })

  // Assert
  assert.match(refusal, /src\/stamp\.ts \(cited by index\.html\)/)
  assert.equal(published.publishedFiles > 0, true)
})

// Value: protects=the revision a Wiki names: a reader finds the cited text there or is told that they cannot; fails_when=a Wiki that cites a file Git does not know yet calls the working tree clean
test('a Wiki that cites a file which Git does not track yet says that the project is changed', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  await writeFiles(project.projectRoot, {
    'src/stamp.ts': 'export const stamp = () => 1\n',
  })
  const { draft } = await draftWith(project, PAGES)

  // Act
  await publishWikiDraft({ ...project, draftDirectory: draft })

  // Assert
  const { generated } = JSON.parse(
    await readFile(join(project.outputDirectory, 'codebook-wiki.json'), 'utf8'),
  )
  assert.equal(generated.workingTree, 'Changed: src/stamp.ts')
})

// Value: protects=the search of a page and its list of sections; fails_when=the text of a heading that stands in an attribute is offered as a section nobody can find on the page
test('the search offers no section for a heading that only an attribute holds', async (context) => {
  // Arrange
  const project = await projectWith(context, FILES)
  const { draft } = await draftWith(project, {
    ...PAGES,
    'index.html': PAGES['index.html'].replace(
      '<p>',
      '<p title="<h2>Phantom</h2>">',
    ),
  })

  // Act
  await publishWikiDraft({ ...project, draftDirectory: draft })

  // Assert
  const html = await readFile(
    join(project.outputDirectory, 'index.html'),
    'utf8',
  )
  assert.equal(html.match(/Phantom/g).length, 1)
})
