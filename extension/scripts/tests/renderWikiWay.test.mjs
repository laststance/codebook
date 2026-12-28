import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { renderWikiPages } from '../../skills/codebook/render-wiki.mjs'

/** An invented project: a kiln that dries clay, with one folder of which the pages of these tests do not tell unless they say so. */
const KILN_FILES = {
  'src/heat.ts':
    'export const heatTo = (degrees) => degrees\nconst limit = 900\n',
  'src/shelf.ts': 'export const shelfOf = (pot) => pot\n',
  'probe/readProbe.ts': 'export const readProbe = () => 0\n',
}

/**
 * Renders a Wiki of the invented project and answers its pages.
 * Called by every test of this file; a refusal of the renderer fails it.
 * @param pages - Each page with its `path` and what the test is about; the rest is filled in. An `href="source src/heat.ts:2"` in the article becomes the link that opens this line, as pages of every release hold them; `linksTo` puts one to the first line of a file into the article.
 * @param manifestFields - Fields of the manifest, such as `language`.
 * @param files - The files of the project by path, all indexed.
 * @param render - The renderer; the shipped one when omitted.
 * @returns The pages by path.
 * @example (await rendered([{ path: 'index.html' }])).get('index.html') // => '<!doctype html>…'
 */
async function rendered(
  pages,
  manifestFields = {},
  files = KILN_FILES,
  render = renderWikiPages,
) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-way-test-')),
  )
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), text)
    }
    const addressOf = (path, line) =>
      `vscode://laststance.codebook/source?root=${encodeURIComponent(root)}&amp;path=${encodeURIComponent(path)}&amp;line=${line}&amp;sha256=${createHash('sha256').update(files[path]).digest('hex')}`
    const { pages: html } = await render(
      {
        schemaVersion: 1,
        readerVersion: 2,
        repositoryRoot: root,
        generated: { revision: '1234567890', at: '2026-12-28' },
        includedSources: Object.entries(files).map(([path, text]) => ({
          path,
          sha256: createHash('sha256').update(text).digest('hex'),
        })),
        excludedPaths: [],
        assets: [],
        pages: pages.map(({ linksTo, ...page }) => {
          const contentHtml =
            page.contentHtml ??
            `<h2 id="top">It heats</h2><p>Slowly.${linksTo ? ` <a href="source ${linksTo}:1">source</a>` : ''}</p>`
          return {
            title: page.path,
            section: 'Kiln',
            sources: [{ path: 'src/heat.ts', line: 1 }],
            outline: [{ id: 'top', label: 'It heats' }],
            ...page,
            contentHtml: contentHtml.replace(
              /href="source ([^":]+):(\d+)"/g,
              (_link, path, line) => `href="${addressOf(path, line)}"`,
            ),
          }
        }),
        ...manifestFields,
      },
      {
        projectRoot: root,
        outputDirectory: join(root, 'wiki'),
      },
    )
    return html
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** The chapters of a page's list: each name with whether it stands open. @example chaptersOf(html) // => { Kiln: 'open' } */
const chaptersOf = (html) =>
  Object.fromEntries(
    [
      ...html.matchAll(
        /<details class="chapter-group"( open)?><summary class="group-label">([^<]*)<\/summary>/g,
      ),
    ].map(([, open, name]) => [name, open ? 'open' : 'closed']),
  )

/** The path above a page's title as text, a link with its address behind it. @example pathOf(html) // => 'Kiln / a.html' */
const pathOf = (html) =>
  [
    .../<nav class="page-path"[^>]*><ol[^>]*>(.*?)<\/ol><\/nav><h1/
      .exec(html)[1]
      .matchAll(/<li[^>]*>(?:<a href="([^"]*)">)?([^<]*)/g),
  ]
    .map(([, href, words]) => (href ? `${words} (${href})` : words))
    .join(' / ')

/**
 * What the field above the chapters can find of a Wiki by its files: each page and section with its files and the names on the cited lines.
 * @param html - Any page of the Wiki.
 * @returns The files by the address of the page or the section.
 * @example filesFoundOf(html) // => { 'index.html#top': { 'src/heat.ts': ['heatTo'] } }
 */
function filesFoundOf(html) {
  const [, attributes, items] =
    /<ul class="heading-hits"([^>]*)>([\s\S]*?)<\/ul><\/nav>/.exec(html)
  const listOf = (name, mark) =>
    new RegExp(`${name}="([^"]*)"`).exec(attributes)?.[1].split(mark) ?? []
  const [files, names] = [listOf('data-files', '\n'), listOf('data-names', ' ')]
  return Object.fromEntries(
    [
      ...items.matchAll(
        /<li hidden(?: data-cited="([^"]*)")?><a (?:class="hit-page" )?href="([^"]*)"/g,
      ),
    ].map(([, cited, href]) => [
      href,
      Object.fromEntries(
        (cited ?? '')
          .split(' ')
          .filter(Boolean)
          .map((entry) => entry.split(':'))
          .map(([file, held]) => [
            files[file],
            (held ?? '')
              .split(',')
              .filter(Boolean)
              .map((name) => names[name]),
          ]),
      ),
    ]),
  )
}

// Value: protects=a reader who opens a large Wiki sees its chapters first, and one who opens a small one sees every page at once; fails_when=a Wiki of 12 pages closes a chapter, one of 13 keeps the others open, or the chapter of the open page is closed; why_new=Cycle 0209; seam=none; no_claim=that a browser opens and closes them (wiki-reader-dom-qa.mjs)
for (const [pageCount, others] of [
  [12, 'open'],
  [13, 'closed'],
])
  test(`in a Wiki of ${pageCount} pages the chapter of the open page is open and the other ones are ${others}`, async () => {
    // Arrange
    const pages = Array.from({ length: pageCount }, (_unused, index) => ({
      path: index ? `part-${index}.html` : 'index.html',
      section: ['Clay', 'Kiln', 'Glaze'][index % 3],
    }))

    // Act
    const page = (await rendered(pages)).get('part-1.html')

    // Assert
    assert.deepEqual(chaptersOf(page), {
      Clay: others,
      Kiln: 'open',
      Glaze: others,
    })
  })

// Value: protects=a reader who lands on a page from a search or a link and wants to know where it stands; fails_when=a page above it is missing or its link is wrong from a folder, a page without one names another page, or the name of a chapter with one page of the same name stands there twice; why_new=Cycle 0209; seam=none
test('the path above a title names the chapter, every page above it with its link, and the page itself', async () => {
  // Arrange
  const pages = [
    { path: 'index.html', title: 'Overview', section: 'Overview' },
    { path: 'kiln/heat.html', title: 'Heat & time' },
    {
      path: 'kiln/limits/top.html',
      title: 'The `limit`',
      parent: 'kiln/heat.html',
    },
    {
      path: 'broken.html',
      title: 'A broken probe',
      parent: 'kiln/limits/top.html',
    },
  ]

  // Act
  const html = await rendered(pages)

  // Assert
  assert.deepEqual(
    Object.fromEntries([...html].map(([path, page]) => [path, pathOf(page)])),
    {
      'index.html': 'Overview',
      'kiln/heat.html': 'Kiln / Heat &amp; time',
      'kiln/limits/top.html':
        'Kiln / Heat &amp; time (../heat.html) / The limit',
      'broken.html':
        'Kiln / Heat &amp; time (kiln/heat.html) / The limit (kiln/limits/top.html) / A broken probe',
    },
  )
})

// Value: protects=a reader who remembers a file, a folder or a name of the code and looks for the section that explains it; fails_when=a file stands twice for a section, a name of a cited line is lost, the words of a document count as names, a file of the source list belongs to no page, or a name that only the page's own introduction cites is lost because a section cites the same file; why_new=Cycle 0209; seam=none; no_claim=what the field finds with it (wiki-reader-dom-qa.mjs)
test('the search knows the files each section cites, once each and with the names on the cited lines, and with the page what stands in no section', async () => {
  // Arrange
  const files = { ...KILN_FILES, 'docs/clay.md': '# Clay\n\nDry it first.\n' }
  const pages = [
    {
      path: 'index.html',
      contentHtml:
        '<p>It stops at <a href="source src/heat.ts:2">a limit</a>, <a href="source src/shelf.ts:1">on a shelf</a>.</p>' +
        '<h2 id="top">It heats</h2><p><a href="source src/heat.ts:1">Slowly</a>, and <a href="source src/heat.ts:1">evenly</a>.</p>' +
        '<h2 id="clay">Wet clay breaks</h2><p>Dry it <a href="source docs/clay.md:3">first</a>.</p>',
      outline: [
        { id: 'top', label: 'It heats' },
        { id: 'clay', label: 'Wet clay breaks' },
      ],
    },
    { path: 'probe.html', linksTo: 'probe/readProbe.ts' },
  ]

  // Act
  const html = await rendered(pages, {}, files)

  // Assert
  assert.deepEqual(filesFoundOf(html.get('probe.html')), {
    'index.html': {
      'src/heat.ts': ['limit'],
      'src/shelf.ts': ['export', 'const', 'shelfOf', 'pot'],
    },
    'index.html#top': {
      'src/heat.ts': ['export', 'const', 'heatTo', 'degrees'],
    },
    'index.html#clay': { 'docs/clay.md': [] },
    'probe.html': { 'src/heat.ts': [] },
    'probe.html#top': {
      'probe/readProbe.ts': ['export', 'const', 'readProbe'],
    },
  })
})

// Value: protects=a reader who looks for a file that is shown in a figure and in no sentence; fails_when=the figure's file counts for the page alone or for the section after it, or a commented slot counts; why_new=Cycle 0209; seam=none
test('the search finds a section by the files of its figures and the names on their lines', async () => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      contentHtml:
        '<h2 id="top">It heats</h2><p>Slowly.</p><figure data-codebook-explainer="notes"></figure><h2 id="way">The way</h2><p>One step.</p><figure data-codebook-diagram="way"></figure>',
      outline: [
        { id: 'top', label: 'It heats' },
        { id: 'way', label: 'The way' },
      ],
      explainers: {
        version: 1,
        records: [
          {
            id: 'notes',
            kind: 'numbered-callouts',
            title: 'The shelf',
            point: 'A shelf holds one pot.',
            code: { path: 'src/shelf.ts', line: 1, endLine: 1 },
            callouts: [{ line: 1, has: 'shelfOf', text: 'What stands on it.' }],
          },
        ],
      },
      diagrams: [
        {
          id: 'way',
          title: 'The way',
          caption: 'From the kiln to the probe.',
          kind: 'flow',
          nodes: [
            {
              id: 'probe',
              label: 'Probe',
              sources: [
                {
                  path: 'probe/readProbe.ts',
                  line: 1,
                  endLine: 1,
                  quote: 'export const readProbe = () => 0',
                },
              ],
            },
          ],
          edges: [],
        },
      ],
    },
  ]

  // Act
  const html = await rendered(pages)

  // Assert
  assert.deepEqual(filesFoundOf(html.get('index.html')), {
    'index.html': { 'src/heat.ts': [] },
    'index.html#top': { 'src/shelf.ts': ['export', 'const', 'shelfOf', 'pot'] },
    'index.html#way': {
      'probe/readProbe.ts': ['export', 'const', 'readProbe'],
    },
  })
})

// Value: protects=a value that Codebook hides everywhere else; fails_when=a hidden value of a cited line, or the words that a chat wrote beside a citation and nobody compared with the source, stand in the search of every page; why_new=Cycle 0209; seam=none
test('a hidden value on a cited line and words that a chat wrote beside a citation reach no page', async () => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      linksTo: 'src/door.ts',
      cited: [{ path: 'src/heat.ts', line: 1, has: 'unchecked zq81holdback' }],
    },
  ]

  // Act
  const html = await rendered(
    pages,
    {},
    {
      ...KILN_FILES,
      'src/door.ts': "export const doorPassword = 'zq81holdback', openAt = 7\n",
    },
  )

  // Assert
  assert.deepEqual(filesFoundOf(html.get('index.html')), {
    'index.html': { 'src/heat.ts': [] },
    'index.html#top': {
      'src/door.ts': ['export', 'const', 'doorPassword', 'openAt'],
    },
  })
  assert.doesNotMatch(html.get('index.html'), /zq81|unchecked/)
})

// Value: protects=the size of every page over a file that a tool wrote; fails_when=the names behind the part of a line that a page shows are listed, or the name at the cut is listed by its half; why_new=Cycle 0209: names come from the whole cited line; seam=none
test('of a very long cited line the search knows the names on its first 400 characters', async () => {
  // Arrange
  const line = `${'x = 1; '.repeat(55)}first = 2; halfOfThisNameIsCut = 3; behindTheCut = 4`

  // Act
  const html = await rendered(
    [{ path: 'index.html', linksTo: 'dist/made.js' }],
    {},
    { ...KILN_FILES, 'dist/made.js': `${line}\n` },
  )

  // Assert
  assert.equal(line.indexOf('halfOfThisNameIsCut') < 400, true)
  assert.equal(line.indexOf('IsCut') > 395, true)
  assert.deepEqual(filesFoundOf(html.get('index.html'))['index.html#top'], {
    'dist/made.js': ['first'],
  })
})

// Value: protects=a Wiki without figures in an installation whose search for secrets is missing; fails_when=its pages are refused for the search of names alone, or show names of lines that nobody searched; why_new=Cycle 0209; seam=a copy of the skill without the built extension
test('without the search for secrets a page is drawn and found by its files alone', async (context) => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-skill-alone-'))
  context.after(() => rm(folder, { recursive: true, force: true }))
  await cp(
    fileURLToPath(new URL('../../skills/codebook', import.meta.url)),
    folder,
    { recursive: true },
  )
  const alone = await import(
    pathToFileURL(join(folder, 'render-wiki.mjs')).href
  )

  // Act
  const html = await rendered(
    [{ path: 'index.html', linksTo: 'src/shelf.ts' }],
    {},
    KILN_FILES,
    alone.renderWikiPages,
  )

  // Assert
  assert.deepEqual(filesFoundOf(html.get('index.html'))['index.html#top'], {
    'src/shelf.ts': [],
  })
})

/** A word of letters for a number, so that no two of a test are alike and none is the beginning of another. @example wordOf(12) // => 'bc' */
const wordOf = (number) =>
  [...String(number)].map((digit) => 'abcdefghij'[Number(digit)]).join('')

/**
 * Forty pages with five sections each, every one with a line of its own in one large file.
 * @param sentence - The sentence below each heading.
 * @param nameCount - The names on each cited line.
 * @returns The pages, and the files of the project.
 */
const largeWikiOf = (sentence, nameCount) => {
  const pages = Array.from({ length: 40 }, (_unused, index) => {
    const ids = Array.from({ length: 5 }, (_same, at) => `rule-${at}`)
    return {
      path: index ? `part-${index}.html` : 'index.html',
      contentHtml: ids
        .map(
          (id, at) =>
            `<h2 id="${id}">Rule ${wordOf(index * 5 + at)}</h2><p>${sentence} <a href="source src/rules.ts:${index * 5 + at + 1}">Here</a></p>`,
        )
        .join(''),
      outline: ids.map((id) => ({ id, label: id })),
    }
  })
  const lines = Array.from({ length: 200 }, (_unused, at) =>
    Array.from(
      { length: nameCount },
      (_name, order) => `heatOfTheShelf_${wordOf(at * nameCount + order)}`,
    ).join(' '),
  )
  return { pages, files: { ...KILN_FILES, 'src/rules.ts': lines.join('\n') } }
}
/** The hidden list of a page, with its attributes. */
const searchListOf = (html) =>
  /<ul class="heading-hits"[^>]*>[\s\S]*?<\/ul><\/nav>/.exec(html)[0]

// Value: protects=the size of every page of a Wiki that cites much, and what a reader finds in it; fails_when=the list grows past 64 KiB by the names, or a list that is too large loses the files or the first sentences before the names; why_new=Cycle 0209; seam=none
test('the search of a Wiki that cites very many names keeps its headings, sentences and files and leaves the names out', async () => {
  // Arrange
  const { pages, files } = largeWikiOf('It holds.', 16)

  // Act
  const page = (await rendered(pages, {}, files)).get('index.html')
  const list = searchListOf(page)

  // Assert
  assert.ok(list.length <= 65_536, `${list.length} characters`)
  assert.deepEqual(filesFoundOf(page)['part-39.html#rule-4'], {
    'src/rules.ts': [],
  })
  assert.ok(list.includes('<span class="hit-sentence">It holds.</span>'))
})

// Value: protects=a reader who looks for a function in an ordinary large Wiki, most of whose list is first sentences; fails_when=the names go with the sentences that fill the list; why_new=review of Cycle 0209: 32 pages with six sections each lost every name; seam=none
test('the search of a Wiki with many long sentences keeps the names and leaves the sentences out', async () => {
  // Arrange
  const { pages, files } = largeWikiOf(
    `${'最後の客が帰るまで窯の火は落とさない、'.repeat(9)}。`,
    2,
  )

  // Act
  const page = (await rendered(pages, {}, files)).get('index.html')
  const list = searchListOf(page)

  // Assert
  assert.ok(list.length <= 65_536, `${list.length} characters`)
  assert.equal(list.includes('hit-sentence'), false)
  assert.deepEqual(filesFoundOf(page)['part-39.html#rule-4'], {
    'src/rules.ts': ['heatOfTheShelf_dji', 'heatOfTheShelf_djj'],
  })
})

// Value: protects=a reader who looks for a section whose list says each thing in a link to the line that proves it; fails_when=links into the source count as links to other pages and the section is taken for a list of these, or such a list is offered as a section; why_new=review of Cycle 0209; seam=none
test('a section of links into the source can be found, and one of links to pages or the web is still a list that leads elsewhere', async () => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      contentHtml:
        '<h2 id="top">What to change when</h2><ul><li><a href="source src/heat.ts:2">Burn hotter than nine hundred</a></li><li><a href="source src/shelf.ts:1">Put two pots on a shelf</a></li></ul>' +
        '<h2 id="more">Read on</h2><ul><li><a href="probe.html">The probe</a></li><li><a href="https://example.org/clay">Clay</a></li></ul>',
      outline: [
        { id: 'top', label: 'What to change when' },
        { id: 'more', label: 'Read on' },
      ],
    },
    { path: 'probe.html' },
  ]

  // Act
  const html = await rendered(pages)

  // Assert
  assert.deepEqual(Object.keys(filesFoundOf(html.get('index.html'))), [
    'index.html',
    'index.html#top',
    'probe.html',
    'probe.html#top',
  ])
})

// Value: protects=a screen reader and a browser's translation, which read a Wiki written in another language with the rules of English; fails_when=words of the author stand without their language, Codebook's own words beside them take that language, or a Wiki without the field, or with one that is no language, changes; why_new=Cycle 0209: pages in Japanese said that they were English; seam=none
test('the words of the author declare the language of the Wiki and Codebook’s own words English, and a Wiki that names no language declares none', async () => {
  // Arrange
  const pages = [{ path: 'index.html' }, { path: 'heat.html' }]
  const declaredIn = (html) =>
    [...html.matchAll(/<([a-z]+)(?: class="([^"]*)")?[^>]*? lang="([^"]*)"/g)]
      .map(([, tag, name, language]) => `${name ?? tag}: ${language}`)
      .filter((entry, index, all) => all.indexOf(entry) === index)

  // Act
  const inPortuguese = (await rendered(pages, { language: 'pt-BR' })).get(
    'index.html',
  )
  const without = (await rendered(pages)).get('index.html')
  const withNoLanguage = (
    await rendered(pages, { language: 'pt" onclick="run()' })
  ).get('index.html')

  // Assert
  assert.deepEqual(declaredIn(inPortuguese), [
    'html: en',
    'chapter-list: pt-BR',
    'li: pt-BR',
    'wiki-article: pt-BR',
    'page-path: en',
    'ol: pt-BR',
    'summary: en',
    'outline: pt-BR',
  ])
  assert.deepEqual(declaredIn(without), ['html: en'])
  assert.deepEqual(declaredIn(withNoLanguage), ['html: en'])
  assert.doesNotMatch(withNoLanguage, /onclick/)
})

// Value: protects=a reader who would take the silence of a Wiki about a folder for the absence of code or documents there; fails_when=a folder no page cites is not named, a folder of documents is passed over in a Wiki whose index was made with documents, one with a cited file is named, or a Wiki that cites every folder says something; why_new=Cycle 0209; seam=none
test('Index details names the folders with indexed files of which no page cites one, documents too where the index was made with them, and says nothing where there is none', async () => {
  // Arrange
  const files = {
    ...KILN_FILES,
    'src/old/heat.ts': 'export const old = 0\n',
    'probe/deep/wire.ts': 'export const wire = 1\n',
    'docs/clay.md': '# Clay\n',
    'docs/glaze/colours.md': '# Colours\n',
    'kiln.ts': 'export {}\n',
  }
  const sentenceOf = (html) =>
    /<p>No page cites[\s\S]*?<\/p>/.exec(html.get('index.html'))?.[0] ?? null

  // Act
  const some = await rendered([{ path: 'index.html' }], {}, files)
  const fromADraft = await rendered(
    [{ path: 'index.html' }],
    { indexedKinds: ['.md', '.ts'] },
    files,
  )
  const none = await rendered([
    { path: 'index.html', linksTo: 'probe/readProbe.ts' },
  ])

  // Assert
  assert.equal(
    sentenceOf(some),
    '<p>No page cites a file of these folders: <code>probe</code> (2 files), <code>src/old</code> (1 file).</p>',
  )
  assert.equal(
    sentenceOf(fromADraft),
    '<p>No page cites a file of these folders: <code>docs</code> (2 files), <code>probe</code> (2 files), <code>src/old</code> (1 file).</p>',
  )
  assert.equal(sentenceOf(none), null)
})

// Value: protects=a reader who wants to know what was left out; fails_when=the line ends behind its colon; why_new=Cycle 0209: a draft always says what it leaves out, mostly nothing; seam=none
test('Index details says Nothing where a Wiki leaves nothing out, and that it is not recorded where the Wiki does not say', async () => {
  // Arrange
  const lineOf = (html) =>
    /<p>Excluded: [^<]*<\/p>/.exec(html.get('index.html'))[0]

  // Act
  const lines = []
  for (const excludedPaths of [[], ['dist', 'old/*.ts'], undefined])
    lines.push(
      lineOf(await rendered([{ path: 'index.html' }], { excludedPaths })),
    )

  // Assert
  assert.deepEqual(lines, [
    '<p>Excluded: Nothing</p>',
    '<p>Excluded: dist, old/*.ts</p>',
    '<p>Excluded: Not recorded</p>',
  ])
})

// Value: protects=a reader of a page just below the size the reader opens; fails_when=the sentence on the folders left out makes a page too large and it is published all the same, or a page that fits with nothing to say is refused for the place of that sentence; why_new=Cycle 0209: the sentence is known only after every citation has resolved; seam=none
test('a page that only the sentence on the folders left out makes too large is refused, and the same page without that sentence is not', async () => {
  // Arrange: a page that takes the limit of 2 MiB exactly while every folder is cited.
  const pageOf = (letters) => ({
    path: 'index.html',
    contentHtml: `<h2 id="top">It heats</h2><p>Slowly. ${'a'.repeat(letters)}</p>`,
  })
  const cited = { 'src/heat.ts': 'export const heat = 1\n' }
  const sizeOf = (html) => Buffer.byteLength(html.replace(/(?<!\r)\n/g, '\r\n'))
  const small = (await rendered([pageOf(1)], {}, cited)).get('index.html')
  const letters = 2_097_152 - sizeOf(small) + 1

  // Act
  const whole = await rendered([pageOf(letters)], {}, cited)
  const refusal = await rendered(
    [pageOf(letters)],
    {},
    {
      ...cited,
      'probe/readProbe.ts': 'export const readProbe = () => 0\n',
    },
  ).then(
    () => 'rendered',
    (error) => error.message,
  )

  // Assert
  assert.equal(sizeOf(whole.get('index.html')), 2_097_152)
  assert.match(refusal, /^Wiki page index\.html renders to \d+ bytes/)
})
