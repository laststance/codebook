import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

import { WIKI_FIGURE_SCRIPT_HASHES } from '../constants'
import { servedWikiPageHtml } from '../utils/servedWikiPageHtml'

import {
  DOOR_CALLOUTS,
  DOOR_SOURCES,
  DOOR_TABLE,
  type ExplainerRecord,
  loadExplainerModule,
} from './utils/explainerRecords'
import { removeTestFolder } from './utils/removeTestFolder'

/** The skill folder of this checkout; tests run from `dist/tests`. */
const SKILL_FOLDER = join(__dirname, '..', '..', 'skills', 'codebook')

/** The part of the publisher's renderer the tests call. */
type Renderer = {
  renderWikiPages: (
    manifest: unknown,
    options: { projectRoot: string; outputDirectory: string },
  ) => Promise<Map<string, string>>
}

/** A page of a test Wiki: its content and figures, and what differs from a plain page. */
type TestPage = {
  path?: string
  parent?: string
  contentHtml?: string
  records?: readonly ExplainerRecord[]
  version?: number
  source?: string
}

/**
 * Renders a Wiki of a new temporary project with the bundled publisher's renderer.
 * Called by the tests of this file; the project holds the given files, all of them indexed.
 * @param context - The test, which removes the project when it ends.
 * @param files - The project's files.
 * @param pages - The Wiki's pages; the first is `index.html`.
 * @param skillFolder - The skill whose renderer draws; this checkout's when omitted.
 * @returns The pages by path, or the refusal's sentence, each with the project's folder written as `/project`.
 */
async function renderedWiki(
  context: TestContext,
  files: Record<string, string>,
  pages: readonly TestPage[],
  skillFolder = SKILL_FOLDER,
): Promise<Map<string, string> | string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wiki-figures-')),
  )
  context.after(() => removeTestFolder(folder))
  // A page's title names the project's folder, so the folder has a fixed name.
  const projectRoot = join(folder, 'house')
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(projectRoot, path)), { recursive: true })
    await writeFile(join(projectRoot, path), text)
  }
  const { renderWikiPages } = (await import(
    pathToFileURL(join(skillFolder, 'render-wiki.mjs')).href
  )) as Renderer
  const firstFile = Object.keys(files)[0]
  const withoutFolder = (text: string): string =>
    text
      .replaceAll(projectRoot, '/project')
      .replaceAll(encodeURIComponent(projectRoot), '%2Fproject')
  try {
    const rendered = await renderWikiPages(
      {
        schemaVersion: 1,
        readerVersion: 2,
        repositoryRoot: projectRoot,
        generated: { at: '2026-12-26T00:00:00Z' },
        excludedPaths: [],
        assets: [],
        includedSources: Object.entries(files).map(([path, text]) => ({
          path,
          sha256: createHash('sha256').update(text).digest('hex'),
        })),
        pages: pages.map((page) => ({
          path: page.path ?? 'index.html',
          title: 'The door',
          section: 'Guide',
          ...(page.parent ? { parent: page.parent } : {}),
          sources: [{ path: page.source ?? firstFile, line: 1 }],
          outline: [],
          contentHtml:
            (page.contentHtml ?? '<p>About the door.</p>') +
            (page.records ?? [])
              .map(
                ({ id }) => `<figure data-codebook-explainer="${id}"></figure>`,
              )
              .join(''),
          ...(page.records
            ? {
                explainers: {
                  version: page.version ?? 1,
                  records: page.records,
                },
              }
            : {}),
        })),
      },
      { projectRoot, outputDirectory: join(projectRoot, '.codebook/wiki') },
    )
    return new Map(
      [...rendered].map(([path, html]) => [path, withoutFolder(html)]),
    )
  } catch (error) {
    return withoutFolder((error as Error).message)
  }
}

/** The page a rendered Wiki opens with. @throws When the Wiki was refused. */
function entryOf(outcome: Map<string, string> | string): string {
  assert.ok(typeof outcome !== 'string', String(outcome))
  return outcome.get('index.html') ?? ''
}

/** The invented project's files as text. */
const DOOR_FILES = Object.fromEntries(
  Object.entries(DOOR_SOURCES).map(([path, lines]) => [
    path,
    `${lines.join('\n')}\n`,
  ]),
)

/** The hashes of the inline scripts of a page, as a policy names them. */
const scriptHashesOf = (html: string): string[] =>
  [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, script]) =>
    createHash('sha256')
      .update(script ?? '')
      .digest('base64'),
  )

// Value: protects=the learner who opens a page with figures in the reader or from disk; fails_when=the page's script changed and its hash is not on the reader's list, or the page's own policy does not name it, so the figures cannot be operated; why_new=Cycle 0198; seam=none (the real renderer); surviving=the browser's own check (Reader DOM check)
test('the script of a page with figures is the one the reader lets run, and the page’s own policy names it', async (context) => {
  // Arrange
  const { explainerScript } = await loadExplainerModule()

  // Act
  const page = entryOf(
    await renderedWiki(context, DOOR_FILES, [
      { source: 'src/bell.ts', records: [DOOR_CALLOUTS] },
    ]),
  )
  const [shellHash, figureHash] = scriptHashesOf(page)

  // Assert
  assert.equal(
    figureHash,
    createHash('sha256').update(explainerScript()).digest('base64'),
  )
  assert.equal(WIKI_FIGURE_SCRIPT_HASHES.at(-1), figureHash)
  assert.ok(
    page.includes(
      `script-src 'self' 'sha256-${shellHash}' 'sha256-${figureHash}';`,
    ),
  )
})

// Value: protects=every page that needs no figure, and the reader's cache and diffs of committed Wikis: it carries neither style nor script of figures; fails_when=a page without figures changes because another page has one, or because its field is empty; why_new=Cycle 0198 (acceptance criterion 6); seam=none (the real renderer)
test('a page without a figure carries nothing of the figures, also beside a page that has one', async (context) => {
  // Act
  const alone = entryOf(
    await renderedWiki(context, DOOR_FILES, [
      { contentHtml: '<p>About the door.</p>' },
      { path: 'bell.html', source: 'src/bell.ts' },
    ]),
  )
  const besideFigures = entryOf(
    await renderedWiki(context, DOOR_FILES, [
      { contentHtml: '<p>About the door.</p>', records: [] },
      { path: 'bell.html', source: 'src/bell.ts', records: [DOOR_TABLE] },
    ]),
  )

  // Assert
  assert.equal(besideFigures, alone)
  assert.equal(scriptHashesOf(alone).length, 1)
  assert.equal(alone.match(/<style>/g)?.length, 1)
  assert.doesNotMatch(alone, /explainer|xp-/)
})

// Value: protects=a learner's secret whose name and value stand on different lines of a file; fails_when=the search reads only the shown lines, so a value without its name is printed or repeated by a refusal; why_new=outside review of Cycle 0198's plan (secrets); seam=none (the real search and renderer)
test('a figure hides a secret whose name stands above the shown lines, and a refusal does not repeat it', async (context) => {
  // Arrange: the shown lines start below the name of the secret.
  const files = {
    'src/door.ts': [
      'export const apiKey =',
      '  "sample-low-entropy"',
      'export const angle = 90',
      'export const speed = 2',
      'export const label = "Door"',
      '',
    ].join('\n'),
  }
  const record = {
    ...DOOR_CALLOUTS,
    code: { path: 'src/door.ts', line: 2, endLine: 5 },
    callouts: [
      { line: 3, has: 'angle = 90', text: 'A whole opening.' },
      { line: 4, has: 'speed = 2', text: 'Slow.' },
      { line: 5, has: 'label =', text: 'Shown on the bell.' },
    ],
  }
  const citesTheValue = {
    ...record,
    callouts: [
      { line: 2, has: 'sample-low-entropy', text: 'The key.' },
      ...record.callouts.slice(1),
    ],
  }

  // Act
  const page = entryOf(
    await renderedWiki(context, files, [{ records: [record] }]),
  )
  const refusal = await renderedWiki(context, files, [
    { records: [citesTheValue] },
  ])

  // Assert
  assert.ok(
    page.includes('<span data-line="2" class="xp-line">  [masked]\n</span>'),
  )
  assert.equal(page.includes('sample-low-entropy'), false)
  assert.equal(
    refusal,
    'Wiki page index.html: 1 place in the figures (explainers) must be corrected:\n- “open-lines” callouts[0].line: the piece in “has” touches a part that Codebook hides because it can be a secret. Cite another piece of the line, or another line.',
  )
})

// Value: protects=a learner's secrets when the installation is broken: no figure without the search; fails_when=a missing search is passed over and the lines are printed as the file has them; why_new=Cycle 0198; seam=a copy of the skill folder without the extension's compiled files
test('a publisher without the search for secrets draws no figure, and still renders a page without one', async (context) => {
  // Arrange
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-skill-alone-')),
  )
  context.after(() => removeTestFolder(folder))
  const skillAlone = join(folder, 'skills', 'codebook')
  await cp(SKILL_FOLDER, skillAlone, { recursive: true })
  const files = { 'src/door.ts': DOOR_FILES['src/door.ts'] ?? '' }

  // Act
  const withFigure = await renderedWiki(
    context,
    files,
    [{ records: [DOOR_CALLOUTS] }],
    skillAlone,
  )
  const without = await renderedWiki(context, files, [{}], skillAlone)

  // Assert
  assert.equal(
    withFigure,
    'Codebook could not load its search for secrets, so it draws no figure from source. Install the verified Codebook VSIX again, or build the extension in a checkout of Codebook.',
  )
  assert.match(entryOf(without), /<p>About the door\.<\/p>/)
})

// Value: protects=the learner whose reader opens the cited line in the editor that serves the Wiki; fails_when=a figure's link is not one the reader binds to its editor; why_new=Cycle 0198 (acceptance criterion 5); seam=the reader's own preparation of a page; surviving=the editor opening the line (native check)
test('every link of a figure opens its line in the editor that serves the page, in all four editors', async (context) => {
  // Arrange
  const page = entryOf(
    await renderedWiki(context, DOOR_FILES, [
      { source: 'src/bell.ts', records: [DOOR_TABLE] },
    ]),
  )
  const figureOf = (html: string): string =>
    /<figure class="codebook-explainer"[\s\S]*?<\/figure>/.exec(html)?.[0] ?? ''

  // Act
  const schemes = (
    ['vscode', 'cursor', 'devin', 'antigravity-ide'] as const
  ).map((editorScheme) => [
    ...new Set(
      [
        ...figureOf(
          servedWikiPageHtml(page, {
            editorScheme,
            clientAddress: '/w/t/codebook-qa.js',
            publication: undefined,
          }),
        ).matchAll(/href="([a-z-]+):\/\/laststance\.codebook\/source\?/g),
      ].map(([, scheme]) => scheme),
    ),
  ])

  // Assert: two conditions and three rows, each with its link.
  assert.equal(figureOf(page).match(/<a href="/g)?.length, 5)
  assert.ok(
    figureOf(page).includes(
      'href="vscode://laststance.codebook/source?root=%2Fproject&amp;path=src%2Fdoor.ts&amp;line=4&amp;sha256=',
    ),
  )
  assert.deepEqual(schemes, [
    ['vscode'],
    ['cursor'],
    ['devin'],
    ['antigravity-ide'],
  ])
})

// Value: protects=the chat that explains a file with a figure instead of a paragraph; fails_when=a file only a figure cites counts as unexplained; why_new=Cycle 0198; seam=none (the real renderer)
test('a file that only a figure cites counts as explained', async (context) => {
  // Act
  const withFigure = await renderedWiki(context, DOOR_FILES, [
    { source: 'src/bell.ts', records: [DOOR_CALLOUTS] },
  ])
  const without = await renderedWiki(context, DOOR_FILES, [
    { source: 'src/bell.ts' },
  ])

  // Assert
  assert.ok(typeof withFigure !== 'string')
  assert.match(
    String(without),
    /^The Wiki leaves 1 included code file unexplained: src\/door\.ts\./,
  )
})

// Value: protects=the chat that shortens a paragraph because a figure answers sooner; fails_when=the sentences of a figure do not count toward a page's explanation, so the figure has to be said again in prose, or the code it shows counts; why_new=Cycle 0198; seam=none (the real renderer)
test('the sentences of a figure count as explanation and its code does not', async (context) => {
  // Arrange: 1,200 lines put the depth rule in force; each page has 1,100 characters of prose of its own.
  const lines = Array.from({ length: 1_200 }, (_unused, at) => `step(${at})`)
  const files = { 'src/steps.ts': `${lines.join('\n')}\n` }
  const prose = (letter: string): string => `<p>${letter.repeat(1_099)}.</p>`
  const figure = (text: string, length: number): ExplainerRecord => ({
    id: 'steps',
    kind: 'numbered-callouts',
    title: 'Steps',
    point: `${text} is the answer.`,
    code: { path: 'src/steps.ts', line: 1, endLine: 40 },
    callouts: [1, 2, 3].map((line) => ({
      line,
      has: `step(${line - 1})`,
      text: `${text} ${line}: ${'abc'[line - 1]?.repeat(length)}.`,
    })),
  })
  const pagesWithReasonsOf = (length: number): TestPage[] =>
    ['The first way', 'Another way', 'One more way'].map((text, index) => ({
      path: index ? `page-${index}.html` : 'index.html',
      ...(index ? { parent: 'index.html' } : {}),
      contentHtml: prose('xyz'[index] ?? ''),
      records: [figure(text, length)],
    }))

  // Act
  const explained = await renderedWiki(context, files, pagesWithReasonsOf(40))
  const short = await renderedWiki(context, files, pagesWithReasonsOf(1))

  // Assert
  assert.ok(typeof explained !== 'string', String(explained))
  assert.match(
    String(short),
    /3 pages have fewer than 1200 characters of explanation/,
  )
})

// Value: protects=the published page of a Windows checkout, whose skill files have CRLF line ends; fails_when=the script is hashed with other line ends than a browser reads, so the figures cannot be operated; why_new=Cycle 0198; seam=a copy of the skill whose module has CRLF line ends
test('a module with CRLF line ends prints the same script', async (context) => {
  // Arrange
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-skill-crlf-')),
  )
  context.after(() => removeTestFolder(folder))
  await cp(SKILL_FOLDER, folder, { recursive: true })
  const modulePath = join(folder, 'explainer-patterns.mjs')
  const text = await readFile(modulePath, 'utf8')
  await writeFile(modulePath, text.replace(/\r?\n/g, '\r\n'))

  // Act
  const { explainerScript } = (await import(
    pathToFileURL(modulePath).href
  )) as Awaited<ReturnType<typeof loadExplainerModule>>

  // Assert
  assert.equal(
    explainerScript(),
    (await loadExplainerModule()).explainerScript(),
  )
})
