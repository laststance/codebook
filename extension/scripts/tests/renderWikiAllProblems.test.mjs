import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { publishWikiDraft } from '../../skills/codebook/publish-wiki.mjs'
import { renderWikiPages } from '../../skills/codebook/render-wiki.mjs'

import { draftWith, projectWith } from './utils/draftedProject.mjs'

/** The files of an invented project: a mill that grinds corn. */
const MILL = {
  'grind.ts': 'export const grind = (corn) => corn.flour\nconst speed = 3\n',
  'sieve.ts': 'export const sieve = (flour) => flour\n',
}

/**
 * Renders a Wiki of the invented project that has to be refused.
 * @param context - The test, which removes the project.
 * @param pages - Each page with its `path` and what is wrong with it; the rest is filled in. `href="source grind.ts:2"` becomes the link that opens this line.
 * @param changeFiles - Text that replaces that of a file after the Wiki took its hash.
 * @returns The refusal.
 * @example await refusalOf(context, [{ path: 'index.html', title: '' }]) // => 'Wiki page index.html needs title, section and contentHtml.'
 */
async function refusalOf(context, pages, changeFiles = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codebook-mill-')))
  context.after(() => rm(root, { recursive: true, force: true }))
  for (const [path, text] of Object.entries({ ...MILL, ...changeFiles }))
    await writeFile(join(root, path), text)
  const hashOf = (path) =>
    createHash('sha256')
      .update(MILL[path] ?? '')
      .digest('hex')
  const manifest = {
    schemaVersion: 1,
    readerVersion: 2,
    repositoryRoot: root,
    generated: { at: '2026-12-28T00:00:00Z' },
    includedSources: Object.keys(MILL).map((path) => ({
      path,
      sha256: hashOf(path),
    })),
    excludedPaths: [],
    assets: [],
    pages: pages.map((page) => ({
      title: `Page ${page.path}`,
      section: 'Mill',
      sources: [{ path: 'grind.ts', line: 1 }],
      outline: [],
      ...page,
      contentHtml: (page.contentHtml ?? '<p>It grinds.</p>').replace(
        /href="source ([^":]+):(\d+)"/g,
        (_link, path, line) =>
          `href="vscode://laststance.codebook/source?root=${encodeURIComponent(root)}&amp;path=${path}&amp;line=${line}&amp;sha256=${hashOf(path)}"`,
      ),
    })),
  }
  return renderWikiPages(manifest, {
    projectRoot: root,
    outputDirectory: join(root, 'wiki'),
  }).then(
    () => 'published',
    (error) => error.message,
  )
}

/** A diagram with one part. @param overrides - Fields of its one source, which quotes the first line of `grind.ts`. */
const diagramOf = (id, overrides = {}) => ({
  id,
  kind: 'flow',
  title: 'The way of the corn',
  caption: 'It is ground.',
  nodes: [
    {
      id: 'grind',
      label: 'grind',
      sources: [
        {
          path: 'grind.ts',
          line: 1,
          endLine: 1,
          quote: 'export const grind = (corn) => corn.flour',
          ...overrides,
        },
      ],
    },
  ],
  edges: [],
})
/** Numbered Callouts for the first line of `sieve.ts`. @param has - What the callout says the line holds. */
const calloutsOf = (id, has) => ({
  version: 1,
  records: [
    {
      id,
      kind: 'numbered-callouts',
      title: 'The sieve',
      point: 'It keeps the bran back.',
      code: { path: 'sieve.ts', line: 1, endLine: 1 },
      callouts: [{ line: 1, has, text: 'What falls through.' }],
    },
  ],
})

// Value: protects=a chat that repairs its pages: one answer tells it everything, where a page with six mistakes needed six tries; fails_when=a check of a page, or a page, waits until another one is repaired, or a mistake is told twice; why_new=review of Cycle 0209; seam=none; no_claim=that the chat repairs them
test('one answer names six different faults of one page and the one of a second page', async (context) => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      contentHtml:
        '<h2 id="korn">Corn</h2><form><p style="color:red">It grinds <a href="gone.html">fast</a>.</p></form>' +
        '<p>At <a href="source sieve.ts:9">a speed</a>.</p>' +
        '<figure data-codebook-explainer="sieve"></figure><figure data-codebook-diagram="way"></figure>',
      outline: [{ id: 'korn', label: 'Corn' }],
      explainers: calloutsOf('sieve', 'const bran'),
      diagrams: [diagramOf('way', { quote: 'export const mill' })],
    },
    { path: 'sieve.html', sources: [{ path: 'sieve.ts', line: 40 }] },
  ]

  // Act
  const refusal = await refusalOf(context, pages)

  // Assert
  assert.equal(
    refusal,
    [
      'The pages of the Wiki have these problems. Correct them all:',
      '- Wiki page index.html must contain article sections, not a document, form or script: it holds <form>.',
      '- Wiki page index.html must give its elements only the attributes an article needs (id, class, href, alt, title, width, height, colspan, rowspan, scope, headers, lang, dir, role, aria-*, open, start, reversed, datetime, cite, data-codebook-diagram and data-codebook-explainer, and src on an image): its <p> holds style.',
      '- Wiki page index.html: 1 place in the figures (explainers) must be corrected:',
      '  - “sieve” callouts[0].line: sieve.ts:1 does not hold the piece in “has”, and no other line does. Line 1 is “export const sieve = (flour) => flour”.',
      '- index.html: Diagram source quote does not match grind.ts:1-1. Cite at most 40 exact lines.',
      '- sieve.html: Wiki source line is out of range: sieve.ts:40.',
      '- 1 link or image of an article leads nowhere inside the Wiki. Correct the address, or remove the link and keep its words:',
      '  - index.html → gone.html: the Wiki has no page or image gone.html',
      '- 1 source link of an article does not open the cited line. Read the source again and correct:',
      '  - index.html → sieve.ts:9: the file has 2 lines',
    ].join('\n'),
  )
})

// Value: protects=a page with several mistakes of one kind; fails_when=only the first element or the first attribute is named, one is named twice, or what goes with a refused element (its attribute, its missing end, the text of a script) is told as a second mistake; why_new=review of Cycle 0209; seam=none
test('a page names every different element and attribute it must not hold once, and nothing that goes with them', async (context) => {
  // Arrange
  const contentHtml =
    '<h1 class="x" onclick="a()">Mill</h1><main><p align="left">a</p><p align="right">b</p></main>' +
    '<table><tr><td bgcolor="red" align="left">c</td></tr></table>' +
    '<style>p > b { color: red }</style><meta charset="utf-8"><h1>Again</h1>'

  // Act
  const refusal = await refusalOf(context, [
    { path: 'index.html', contentHtml },
  ])

  // Assert
  assert.equal(
    refusal,
    [
      'The pages of the Wiki have these problems. Correct them all:',
      '- Wiki page index.html must contain article sections, not a document, form or script: it holds <h1>, <main>, <style>, <meta>.',
      '- Wiki page index.html must give its elements only the attributes an article needs (id, class, href, alt, title, width, height, colspan, rowspan, scope, headers, lang, dir, role, aria-*, open, start, reversed, datetime, cite, data-codebook-diagram and data-codebook-explainer, and src on an image): its <p> holds align, its <td> holds bgcolor, its <td> holds align.',
    ].join('\n'),
  )
})

// Value: protects=a chat that would go after a mistake that is none; fails_when=a link to a place on a page that is refused itself, or into a figure that is refused, is called wrong, a parent that is refused reads as missing, or one changed file is told for each of a page's citations; why_new=review of Cycle 0209; seam=none
test('what follows from another fault is not told as a fault of its own', async (context) => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      contentHtml:
        '<p><a href="torn.html#corn">Corn</a> <a href="untitled.html#top">Top</a> <a href="#codebook-diagram-3-way">The way</a> <a href="source sieve.ts:1">Sieve</a></p><figure data-codebook-diagram="way"></figure>',
      sources: [
        { path: 'grind.ts', line: 1 },
        { path: 'sieve.ts', line: 1 },
      ],
      diagrams: [diagramOf('way', { quote: 'export const mill' })],
    },
    {
      path: 'torn.html',
      contentHtml: '<h2 id="corn">Corn</h2><p title="a>b</p>',
    },
    { path: 'untitled.html', title: '' },
    { path: 'below.html', parent: 'untitled.html' },
  ]

  // Act
  const refusal = await refusalOf(context, pages, {
    'sieve.ts': 'export const sieve = null\n',
  })

  // Assert
  assert.equal(
    refusal,
    [
      'The pages of the Wiki have these problems. Correct them all:',
      '- Wiki page untitled.html needs title, section and contentHtml.',
      '- index.html: Wiki source changed: sieve.ts. Refresh its content and citations.',
      '- index.html: Diagram source quote does not match grind.ts:1-1. Cite at most 40 exact lines.',
      '- Wiki page torn.html has markup the publisher cannot read exactly as a browser does; write a < of the text as &lt;, close every tag and every quotation mark, quote an attribute value, name an attribute once and write an id as plain text, with & as &amp;; it starts: <p title="a>b</p>',
    ].join('\n'),
  )
})

// Value: protects=the chat whose diagram has several mistakes; fails_when=the second wrong quotation, or that of the second diagram, is told only after the first one is repaired; why_new=review of Cycle 0209; seam=none
test('one answer names the wrong quotations of all diagrams of a page and the diagram that has no form', async (context) => {
  // Arrange
  const pages = [
    {
      path: 'index.html',
      contentHtml:
        '<figure data-codebook-diagram="one"></figure><figure data-codebook-diagram="two"></figure><figure data-codebook-diagram="three"></figure>',
      diagrams: [
        diagramOf('one', { quote: 'export const mill' }),
        diagramOf('two', { path: 'sieve.ts', quote: 'export const mill' }),
        { ...diagramOf('three'), kind: 'tree' },
      ],
    },
  ]

  // Act
  const refusal = await refusalOf(context, pages)

  // Assert
  assert.equal(
    refusal,
    [
      'index.html: Diagram three: Its kind has to be flow or sequence.',
      '  Diagram source quote does not match grind.ts:1-1. Cite at most 40 exact lines.',
      '  Diagram source quote does not match sieve.ts:1-1. Cite at most 40 exact lines.',
    ].join('\n'),
  )
})

// Value: protects=a chat that wrote headings and no outline, in another alphabet; fails_when=the refusal speaks of an outline without the id, does not say which form an id has, or tells an id that two headings share like one of a wrong form; why_new=review of Cycle 0209; seam=none (the shipped publisher and a draft)
test('a heading whose id is not Latin and two headings with one id are refused by page, id and rule', async (context) => {
  // Arrange
  const project = await projectWith(context, MILL)
  const { draft } = await draftWith(project, {
    'wiki.json': {
      language: 'ja',
      pages: [{ path: 'index.html', section: '粉', title: 'ひき臼' }],
    },
    'index.html':
      '<h2 id="粉">粉になるまで</h2><p><a href="source:grind.ts#export const grind">ひく</a>。</p>' +
      '<h2 id="speed">速さ</h2><p>三。</p><h2 id="speed">もう一度</h2><p>三。</p>',
  })

  // Act
  const refusal = await publishWikiDraft({
    ...project,
    draftDirectory: draft,
  }).then(
    () => 'published',
    (error) => error.message,
  )

  // Assert
  assert.equal(
    refusal,
    [
      'The pages of the Wiki have these problems. Correct them all:',
      '- Wiki page index.html: the id “粉” of a heading has the wrong form; an id begins with a Latin letter and holds only Latin letters, digits, “_” and “-”.',
      '- Wiki page index.html: the id “speed” is that of two headings; give each heading an id of its own.',
    ].join('\n'),
  )
})

// Value: protects=the chat's context: an answer over a Wiki whose every page has a mistake stays readable; fails_when=every one of them is told, or their number is not; why_new=review of Cycle 0209: one page can have several refusals now; seam=none
test('of 43 pages with a fault the answer names 40 and counts the other three', async (context) => {
  // Arrange
  const pages = Array.from({ length: 43 }, (_unused, index) => ({
    path: index ? `part-${index}.html` : 'index.html',
    contentHtml: '<h1>Corn</h1>',
  }))

  // Act
  const lines = (await refusalOf(context, pages)).split('\n')

  // Assert
  assert.equal(lines.length, 42)
  assert.match(lines[40], /^- Wiki page part-39\.html must contain/)
  assert.equal(lines[41], '- and 3 more')
})
