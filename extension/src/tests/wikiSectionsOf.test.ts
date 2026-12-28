import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { WIKI_READER_ELEMENT_IDS } from '../constants'
import { wikiSectionsOf } from '../utils/wikiSectionsOf'

const QUEUE_HASH = 'a'.repeat(64)
const STORE_HASH = 'b'.repeat(64)
const SOURCES = [
  { path: 'src/queue.ts', sha256: QUEUE_HASH },
  { path: 'src/store.ts', sha256: STORE_HASH },
]

/** The address a published article links a line with. */
const linkTo = (path: string, line: number): string =>
  `<a href="vscode://laststance.codebook/source?root=%2Frepo&amp;path=${encodeURIComponent(path)}&amp;line=${line}&amp;sha256=${QUEUE_HASH}">here</a>`

// Protects: a link below an answer leads to the heading that the reader sees, under the name the outline gives it. Fails when a citation is counted for another section, or an address does not open its heading.
test('each section of a page is listed by the name its outline gives it, with the lines its article cites', () => {
  // Arrange
  const pages = [
    {
      path: 'guides/the queue.html',
      title: 'The `Queue`',
      outline: [
        { id: 'retry', label: 'How `push()` tries again' },
        { id: 'theme-toggle', label: 'Theme toggle' },
        { id: '再送', label: '再送のしくみ' },
      ],
      contentHtml: [
        `<p>${linkTo('src/queue.ts', 3)}</p>`,
        `<h2 id="retry">Again</h2><p>${linkTo('src/queue.ts', 40)} ${linkTo('src/store.ts', 7)} ${linkTo('src/queue.ts', 40)} ${linkTo('src/gone.ts', 1)}</p>`,
        `<h2 id="theme-toggle">Theme</h2><p>${linkTo('src/store.ts', 9)}</p>`,
        `<h2 id="再送">再送</h2><p>${linkTo('src/store.ts', 11)}</p>`,
      ].join('\n'),
      // What an earlier Codebook left behind when it updated the article says nothing any more.
      cited: [{ path: 'src/store.ts', line: 500, heading: 'retry' }],
    },
  ]

  // Act
  const sections = wikiSectionsOf(pages, SOURCES)

  // Assert
  assert.deepEqual(sections, [
    {
      address: 'guides/the%20queue.html',
      label: 'The Queue',
      cited: [{ path: 'src/queue.ts', line: 3, sha256: QUEUE_HASH }],
    },
    {
      address: 'guides/the%20queue.html#retry',
      label: 'The Queue › How push() tries again',
      cited: [
        { path: 'src/queue.ts', line: 40, sha256: QUEUE_HASH },
        { path: 'src/store.ts', line: 7, sha256: STORE_HASH },
      ],
    },
    // The publisher gives a heading another id where the reader's own page uses it.
    {
      address: 'guides/the%20queue.html#page-theme-toggle',
      label: 'The Queue › Theme toggle',
      cited: [{ path: 'src/store.ts', line: 9, sha256: STORE_HASH }],
    },
    {
      address: 'guides/the%20queue.html#%E5%86%8D%E9%80%81',
      label: 'The Queue › 再送のしくみ',
      cited: [{ path: 'src/store.ts', line: 11, sha256: STORE_HASH }],
    },
  ])
})

// Protects: a section is named for its own lines alone. Fails when a link of the article counts for the section after it, for one that is commented out, or for a heading the outline does not name.
test('a source link belongs to the nearest heading above it that the outline names', () => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      title: 'Overview',
      outline: [
        { id: 'start', label: 'Where it starts' },
        { id: 'end', label: 'Where it ends' },
      ],
      contentHtml: [
        `<p>First ${linkTo('src/queue.ts', 1)}.</p>`,
        `<h2 class="part" title="a > b" id='start'>Where it starts</h2><p>${linkTo('src/queue.ts', 10)}</p>`,
        `<!-- <h2 id="end">Old</h2>${linkTo('src/queue.ts', 99)} -->`,
        `<h3 id="detail">A detail</h3><p>${linkTo('src/queue.ts', 20)}</p>`,
        `<pre>&lt;h2 id="end"&gt;</pre><p>${linkTo('src/store.ts', 30)}</p>`,
        `<h2 id=end>Where it ends</h2><p>${linkTo('src/store.ts', 40)}</p>`,
      ].join('\n'),
    },
  ]

  // Act
  const sections = wikiSectionsOf(pages, SOURCES)

  // Assert
  assert.deepEqual(
    sections.map(({ address, label, cited }) => ({
      address,
      label,
      lines: cited.map(({ path, line }) => `${path}:${line}`),
    })),
    [
      { address: 'index.html', label: 'Overview', lines: ['src/queue.ts:1'] },
      {
        address: 'index.html#start',
        label: 'Overview › Where it starts',
        lines: ['src/queue.ts:10', 'src/queue.ts:20', 'src/store.ts:30'],
      },
      {
        address: 'index.html#end',
        label: 'Overview › Where it ends',
        lines: ['src/store.ts:40'],
      },
    ],
  )
})

// Protects: a page whose chat wrote its own heading list. Fails when a citation under a heading that the list leaves out is named by nothing, or by the wrong section.
test('a citation under a heading that the outline leaves out belongs to the one above it', () => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      title: 'Overview',
      outline: [{ id: 'start', label: 'Where it starts' }],
      contentHtml: `<h2 id="first">First</h2><p>${linkTo('src/queue.ts', 5)}</p><h2 id="start">Where it starts</h2><h3 id="detail">A detail</h3><p>${linkTo('src/queue.ts', 20)}</p>`,
    },
  ]

  // Act
  const sections = wikiSectionsOf(pages, SOURCES)

  // Assert
  assert.deepEqual(
    sections.map(({ address, label }) => [address, label]),
    [
      ['index.html', 'Overview'],
      ['index.html#start', 'Overview › Where it starts'],
    ],
  )
})

// Protects: "Explained in" below an answer. Fails when a heading whose id is written with a character reference, which a browser and the publisher read as the outline's id, is not found, so its lines count for the section above it.
test('a heading whose id is written with a character reference is the one the outline names', () => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      title: 'Overview',
      outline: [
        { id: 'send', label: 'Sending' },
        { id: 'retry', label: 'Trying again' },
      ],
      contentHtml: `<h2 id="send">Sending</h2><p>${linkTo('src/queue.ts', 5)}</p><h2 id="&#114;etry">Trying again</h2><p>${linkTo('src/queue.ts', 20)}</p>`,
    },
  ]

  // Act
  const sections = wikiSectionsOf(pages, SOURCES)

  // Assert
  assert.deepEqual(
    sections.map(({ address, cited }) => [
      address,
      cited.map(({ line }) => line),
    ]),
    [
      ['index.html#send', [5]],
      ['index.html#retry', [20]],
    ],
  )
})

// Protects: a section whose lines stand in its figure alone, which is where many explain most. Fails when a figure counts for another section, for its slot in a comment, or for nothing; no_claim: which figures a page has
test('the lines of a figure belong to the heading above the place where it is drawn', () => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      title: 'Overview',
      outline: [
        { id: 'way', label: 'The way' },
        { id: 'code', label: 'The code' },
      ],
      diagrams: [
        {
          id: 'one',
          nodes: [{ sources: [{ path: 'src/queue.ts', line: 3, endLine: 9 }] }],
          edges: [{ sources: [{ path: 'src/store.ts', line: 7, endLine: 7 }] }],
        },
      ],
      explainers: {
        version: 1,
        records: [
          {
            kind: 'numbered-callouts',
            id: 'one',
            code: { path: 'src/queue.ts', line: 40, endLine: 60 },
            callouts: [],
          },
        ],
      },
      contentHtml:
        '<h2 id="way">The way</h2><!-- <figure data-codebook-explainer="one"></figure> --><figure data-codebook-diagram="one"></figure><h2 id="code">The code</h2><figure data-codebook-explainer="one"></figure>',
    },
  ]

  // Act
  const sections = wikiSectionsOf(pages, SOURCES)

  // Assert
  assert.deepEqual(
    sections.map(({ address, cited }) => ({ address, cited })),
    [
      {
        address: 'index.html#way',
        cited: [
          { path: 'src/queue.ts', line: 3, endLine: 9, sha256: QUEUE_HASH },
          { path: 'src/store.ts', line: 7, endLine: 7, sha256: STORE_HASH },
        ],
      },
      {
        address: 'index.html#code',
        cited: [
          { path: 'src/queue.ts', line: 40, endLine: 60, sha256: QUEUE_HASH },
        ],
      },
    ],
  )
})

// Protects: an answer never leads to a section for lines that are gone. Fails when the line number of an earlier commit counts for the file of today; no_claim: how the figure is drawn
test('lines that a change took out of a file name no section', () => {
  // Arrange
  const part = { title: 'Order', text: 'Why.', path: 'src/queue.ts' }
  const pages = [
    {
      path: 'index.html',
      title: 'Overview',
      outline: [{ id: 'change', label: 'The change' }],
      explainers: {
        version: 3,
        records: [
          {
            kind: 'literate-diff',
            id: 'change',
            commit: '8c04d7e',
            parts: [
              { ...part, change: 'removed', line: 60 },
              { ...part, change: 'added', line: 12 },
            ],
          },
        ],
      },
      contentHtml:
        '<h2 id="change">The change</h2><figure data-codebook-explainer="change"></figure>',
    },
  ]

  // Act
  const sections = wikiSectionsOf(pages, SOURCES)

  // Assert
  assert.deepEqual(
    sections.map(({ cited }) => cited),
    [[{ path: 'src/queue.ts', line: 12, sha256: QUEUE_HASH }]],
  )
})

// Protects: the conversation of a Wiki whose manifest somebody edited by hand. Fails when one odd entry takes every answer off the page.
test('an entry that is no page is passed over, and odd fields of a page count as missing', () => {
  // Arrange
  const pages = [
    7,
    null,
    { title: 'No path' },
    {
      path: 'half \ud800.html',
      title: 'Half',
      outline: 'none',
      diagrams: [7, { id: 'way', nodes: 'none', edges: [{ sources: [7] }] }],
      explainers: { records: 'none' },
      contentHtml: linkTo('src/queue.ts', 3),
    },
  ]

  // Act
  const sections = wikiSectionsOf(pages, SOURCES)

  // Assert
  assert.deepEqual(sections, [
    {
      address: 'half%20%EF%BF%BD.html',
      label: 'Half',
      cited: [{ path: 'src/queue.ts', line: 3, sha256: QUEUE_HASH }],
    },
  ])
})

// Protects: the editor, which reads the articles of an earlier Wiki on its own thread. Fails when unfinished markup makes the search for headings take time that grows with its square.
test('an article full of unfinished tags is read at once', () => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      title: 'Broken',
      outline: [{ id: 'end', label: 'The end' }],
      contentHtml: `${'<h2 class="'.repeat(40_000)}${'<a <!--'.repeat(40_000)}`,
    },
  ]
  const startedAtMs = performance.now()

  // Act
  const sections = wikiSectionsOf(pages, SOURCES)

  // Assert
  assert.deepEqual(sections, [])
  // gstack-timing-ok: the bounded look is the contract; a look to the end of the text at each tag took 18 s on this input
  assert.ok(performance.now() - startedAtMs < 2_000)
})

// Protects: links to headings such as “Theme toggle”. Fails when the shell gets an element with a new id that the publisher then takes from the headings of a page.
test('every id of the reader’s shell is known, so a link leads to a heading that was published under another id', async () => {
  // Arrange
  const shell = await readFile(
    join(__dirname, '..', '..', 'skills', 'codebook', 'reader-shell.html'),
    'utf8',
  )

  // Act
  const unknownIds = Array.from(
    shell.matchAll(/\sid="([^"]+)"/g),
    ([, id]) => id!,
  ).filter((id) => !WIKI_READER_ELEMENT_IDS.has(id))

  // Assert
  assert.deepEqual(unknownIds, [])
})
