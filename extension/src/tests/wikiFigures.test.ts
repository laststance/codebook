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
import { WIKI_FIGURE_MODULES } from '../explainerFamilies'
import { servedWikiPageHtml } from '../utils/servedWikiPageHtml'

import {
  DOOR_CALLOUTS,
  DOOR_SOURCES,
  DOOR_TABLE,
  type ExplainerRecord,
} from './utils/explainerRecords'
import {
  type ExplainerFamily,
  loadExplainerFamilies,
  loadExplainerFamily,
} from './utils/loadExplainerFamily'
import { BELL_MODEL, MODEL_SOURCES } from './utils/modelRecords'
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
  /** `false` for content that holds its slots itself. */
  slots?: false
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
            (page.slots === false ? [] : (page.records ?? []))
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

/** The files the small models cite, as text. */
const MODEL_FILES = Object.fromEntries(
  Object.entries(MODEL_SOURCES).map(([path, lines]) => [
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
  const { script } = await loadExplainerFamily('explainer-lines.mjs')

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
    createHash('sha256').update(script()).digest('base64'),
  )
  assert.ok(WIKI_FIGURE_SCRIPT_HASHES.includes(figureHash ?? ''))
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

// Value: protects=the learner who operates a small model in the reader or from disk; fails_when=the models' script changed and its hash is not on the reader's list, or the page's own policy does not name it beside the other scripts, so the model cannot be operated; why_new=Cycle 0208; seam=none (the real renderer); surviving=the browser's own check (Reader DOM check)
test('a page with a small model carries the models’ script after the figures’ own, and the reader and the page’s policy let both run', async (context) => {
  // Arrange
  const { script } = await loadExplainerFamily('explainer-models.mjs')

  // Act
  const page = entryOf(
    await renderedWiki(
      context,
      { 'src/bell.ts': MODEL_FILES['src/bell.ts']! },
      [{ records: [BELL_MODEL], version: 2 }],
    ),
  )
  const [shellHash, figureHash, modelHash] = scriptHashesOf(page)

  // Assert
  assert.equal(
    modelHash,
    createHash('sha256').update(script()).digest('base64'),
  )
  assert.ok(WIKI_FIGURE_SCRIPT_HASHES.includes(figureHash ?? ''))
  assert.ok(
    WIKI_FIGURE_SCRIPT_HASHES.includes(modelHash ?? ''),
    `add '${modelHash}' to WIKI_FIGURE_SCRIPT_HASHES; keep the older ones`,
  )
  assert.ok(
    page.includes(
      `script-src 'self' 'sha256-${shellHash}' 'sha256-${figureHash}' 'sha256-${modelHash}';`,
    ),
  )
  // The hash of the script before the small models stays, so Wikis published with it stay operable.
  assert.ok(
    WIKI_FIGURE_SCRIPT_HASHES.includes(
      'GGDgTJ/JBLbBX0GV8Cg8pUlsxnB7ebrcy2xa+L96gzw=',
    ),
  )
})

// Value: protects=every page with figures but no small model, in committed Wikis too: it stays as it was before there were models; fails_when=such a page gets the models' script or style, because it has figures or because another page has a model; why_new=Cycle 0208; seam=none (the real renderer)
test('a page whose figures are all drawn from source carries nothing of the small models, also beside a page that has one', async (context) => {
  // Arrange
  const files = {
    'src/bell.ts': MODEL_FILES['src/bell.ts']!,
    'src/door.ts': DOOR_FILES['src/door.ts']!,
  }
  const doorPage: TestPage = { source: 'src/door.ts', records: [DOOR_CALLOUTS] }

  // Act
  const alone = entryOf(
    await renderedWiki(context, files, [
      doorPage,
      { path: 'bell.html', source: 'src/bell.ts' },
    ]),
  )
  const besideAModel = entryOf(
    await renderedWiki(context, files, [
      doorPage,
      {
        path: 'bell.html',
        source: 'src/bell.ts',
        records: [BELL_MODEL],
        version: 2,
      },
    ]),
  )

  // Assert
  assert.equal(besideAModel, alone)
  assert.equal(scriptHashesOf(alone).length, 2)
  assert.doesNotMatch(alone, /xp-model|xp-field|data-model/)
})

// Value: protects=the chat that explains a file with a small model, and the learner who trusts that every file is explained; fails_when=the source of a model does not count as cited, or a name the author gave a constant does; why_new=Cycle 0208; seam=none (the real renderer)
test('a file that only a small model cites counts as explained, and a constant named path cites nothing', async (context) => {
  // Arrange
  const files = {
    'src/bell.ts': MODEL_FILES['src/bell.ts']!,
    'src/door.ts': DOOR_FILES['src/door.ts']!,
  }
  const pageWith = (lists: Record<string, unknown>): TestPage => ({
    source: 'src/door.ts',
    records: [{ ...BELL_MODEL, lists: { ...BELL_MODEL.lists, ...lists } }],
    version: 2,
  })

  // Act
  const cited = await renderedWiki(context, files, [pageWith({})])
  const named = await renderedWiki(
    context,
    { ...files, 'src/hall.ts': MODEL_FILES['src/hall.ts']! },
    [pageWith({ path: 'src/hall.ts' })],
  )

  // Assert
  assert.ok(typeof cited !== 'string', String(cited))
  assert.match(
    String(named),
    /^The Wiki leaves 1 included code file unexplained: src\/hall\.ts\./,
  )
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
    'Wiki page index.html: 1 place in the figures (explainers) must be corrected:\n- records[0].callouts[0].has repeats a text that Codebook hides on line 2 of src/door.ts, because it can be a secret. Say or cite something else.',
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

// Value: protects=the published page of a Windows checkout, whose skill files have CRLF line ends; fails_when=the script is hashed with other line ends than a browser reads, so the figures cannot be operated; why_new=Cycle 0198; seam=a copy of the skill whose modules have CRLF line ends
test('modules with CRLF line ends print the same scripts', async (context) => {
  // Arrange
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-skill-crlf-')),
  )
  context.after(() => removeTestFolder(folder))
  await cp(SKILL_FOLDER, folder, { recursive: true })
  for (const name of WIKI_FIGURE_MODULES) {
    const modulePath = join(folder, name)
    const text = await readFile(modulePath, 'utf8')
    await writeFile(modulePath, text.replace(/\r?\n/g, '\r\n'))
  }
  const scriptsOf = (families: readonly ExplainerFamily[]) =>
    families.map(({ script }) => script())

  // Act
  const withCrlf = scriptsOf(await loadExplainerFamilies(folder))

  // Assert
  assert.deepEqual(withCrlf, scriptsOf(await loadExplainerFamilies()))
})

/** A project with one file that holds a value Codebook hides: its name stands on the line, the value behind it. */
const SECRET_FILES = {
  'src/motor.ts': [
    "export const motorToken = 'low-entropy-sample'",
    'export const angle = 90',
    'export const speed = 2',
    'export const label = "Door"',
    '',
  ].join('\n'),
}
/** Numbered Callouts of that file which cite only what may be shown. */
const MOTOR_CALLOUTS = {
  id: 'motor',
  kind: 'numbered-callouts',
  title: 'The motor',
  point: 'It turns by ninety degrees.',
  code: { path: 'src/motor.ts', line: 1, endLine: 4 },
  callouts: [
    { line: 2, has: 'angle = 90', text: 'A whole opening.' },
    { line: 3, has: 'speed = 2', text: 'Slow.' },
    { line: 4, has: 'label =', text: 'Shown on the bell.' },
  ],
}

// Value: protects=a learner's secret that a chat copied out of the source into the words of a figure; fails_when=a text, a field's name or an id of a record repeats a hidden value and is printed, kept in the manifest or named by the refusal, in a figure of this version or behind the notice of a newer one; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:463 and :500); seam=none (the real search and renderer)
test('a record that repeats a hidden value anywhere is refused with the place alone, also behind the notice of a newer version', async (context) => {
  // Arrange: the same value in a sentence, as a field's name, as an id, in a field only a newer version knows and in a cited piece.
  const secret = 'low-entropy-sample'
  const [first, ...others] = MOTOR_CALLOUTS.callouts
  const cases: [number, ExplainerRecord][] = [
    [1, { ...MOTOR_CALLOUTS, point: `The motor signs in with ${secret}.` }],
    [1, { ...MOTOR_CALLOUTS, [secret]: 1 }],
    [1, { ...MOTOR_CALLOUTS, id: secret }],
    [
      3,
      {
        ...MOTOR_CALLOUTS,
        callouts: [
          { line: 1, has: `'${secret}'`, text: 'The key.', glow: true },
          first,
          ...others,
        ],
      },
    ],
    [
      3,
      {
        id: 'later',
        kind: 'value-map',
        title: 'Values',
        point: 'One value.',
        from: { file: 'src/motor.ts' },
        values: [{ name: 'token', shown: [secret] }],
      },
    ],
  ]

  // Act
  const refusals: string[] = []
  for (const [version, record] of cases)
    refusals.push(
      String(
        await renderedWiki(context, SECRET_FILES, [
          { records: [record], version },
        ]),
      ),
    )

  // Assert
  assert.deepEqual(
    refusals.map((refusal) => refusal.includes(secret)),
    [false, false, false, false, false],
  )
  assert.deepEqual(
    refusals.map((refusal) => refusal.split('\n')[1]),
    [
      '- records[0].point repeats a text that Codebook hides on line 1 of src/motor.ts, because it can be a secret. Say or cite something else.',
      '- the name of a field in records[0] repeats a text that Codebook hides on line 1 of src/motor.ts, because it can be a secret. Say or cite something else.',
      '- records[0].id repeats a text that Codebook hides on line 1 of src/motor.ts, because it can be a secret. Say or cite something else.',
      '- records[0].callouts[0].has repeats a text that Codebook hides on line 1 of src/motor.ts, because it can be a secret. Say or cite something else.',
      '- records[0].values[0].shown[0] repeats a text that Codebook hides on line 1 of src/motor.ts, because it can be a secret. Say or cite something else.',
    ],
  )
})

// Value: protects=the learner who asks how the sign-in answers: a figure may say its error message, as the article beside it does, and its code lines still hide it; fails_when=a hidden text of several words is refused in a sentence, or a drawn line shows it; why_new=coordinator's rule for Cycle 0198; seam=none (the real search and renderer)
test('a figure may say an error message that stands on a line that names a password, and draws that line with it hidden', async (context) => {
  // Arrange
  const files = {
    'src/sign-in.ts': [
      'export function signIn(isKnown, passwordsMatch) {',
      "  if (!isKnown) return 'Nobody'",
      "  if (!passwordsMatch) return 'Invalid credentials'",
      "  return 'Welcome'",
      '}',
      '',
    ].join('\n'),
  }
  const callouts: ExplainerRecord = {
    id: 'sign-in',
    kind: 'numbered-callouts',
    title: 'What the form answers',
    point: 'A wrong password is answered with “Invalid credentials”.',
    code: { path: 'src/sign-in.ts', line: 1, endLine: 5 },
    callouts: [
      { line: 2, has: 'if (!isKnown)', text: 'Nobody has this name.' },
      {
        line: 3,
        has: 'if (!passwordsMatch) return',
        text: 'The form says “Invalid credentials”.',
      },
      { line: 4, has: 'return', text: 'The password fits.' },
    ],
  }

  // Act
  const outcome = await renderedWiki(context, files, [
    { source: 'src/sign-in.ts', records: [callouts] },
  ])
  const page = outcome instanceof Map ? outcome.get('index.html') : undefined

  // Assert
  assert.equal(page?.split('“Invalid credentials”').length, 3, String(outcome))
  assert.match(page ?? '', /if \(!passwordsMatch\) return \[masked\]/)
  assert.doesNotMatch(page ?? '', /'Invalid credentials|&#39;Invalid/)
})

// Value: protects=a hidden number that a figure passes off as the number of a line; fails_when=`line` or `endLine` is never compared with what the search hides, although no cited file has such a line; why_new=self review of Cycle 0198's fixes; seam=none (the real search and renderer)
test('a hidden number is refused as the number of a line the file does not have, and a real line number never is', async (context) => {
  // Arrange: the value of line 1 is also the number of no line; line 2 has a value of its own number.
  const files = {
    'src/pin.ts': 'const authToken = 987654\nconst otherToken = 2\n',
  }
  const later = (line: number): ExplainerRecord => ({
    id: 'later',
    kind: 'value-map',
    title: 'Values',
    point: 'One value.',
    from: { path: 'src/pin.ts', line },
  })

  // Act
  const [hidden, real] = [
    String(
      await renderedWiki(context, files, [
        { source: 'src/pin.ts', records: [later(987_654)], version: 99 },
      ]),
    ),
    await renderedWiki(context, files, [
      { source: 'src/pin.ts', records: [later(2)], version: 99 },
    ]),
  ]

  // Assert
  assert.equal(
    hidden.split('\n')[1],
    '- records[0].from.line repeats a text that Codebook hides on line 1 of src/pin.ts, because it can be a secret. Say or cite something else.',
  )
  assert.equal(real instanceof Map, true)
})

// Value: protects=the learner who trusts that every code file is explained; fails_when=a figure of a newer Codebook, of which this one shows only a notice, counts as a citation of a file or as explanation; why_new=outside review of Cycle 0198 (P1, render-wiki.mjs:430); seam=none (the real renderer)
test('a figure that only a newer Codebook knows explains no file', async (context) => {
  // Act
  const outcome = await renderedWiki(context, DOOR_FILES, [
    {
      source: 'src/bell.ts',
      version: 99,
      records: [
        {
          id: 'later',
          kind: 'value-map',
          title: 'Values',
          point: 'One value.',
          parts: [{ path: 'src/door.ts', line: 999 }],
        },
      ],
    },
  ])

  // Assert
  assert.match(
    String(outcome),
    /^The Wiki leaves 1 included code file unexplained: src\/door\.ts\./,
  )
})

/** A file of 1,200 lines, which puts the depth rule in force. */
const LONG_FILE = {
  'src/steps.ts': `${Array.from({ length: 1_200 }, (_unused, at) => `step(${at})`).join('\n')}\n`,
}
/** Three pages, two of them below the first, each with a sentence of its own of the given length and the given figure. */
const deepPages = (
  length: number,
  figure: (page: number) => Pick<TestPage, 'records' | 'version'>,
): TestPage[] =>
  ['x', 'y', 'z'].map((letter, index) => ({
    path: index ? `page-${index}.html` : 'index.html',
    ...(index ? { parent: 'index.html' } : {}),
    contentHtml: `<p>${letter.repeat(length - 1)}.</p>`,
    ...figure(index),
  }))

// Value: protects=the update of a Wiki with a figure of a newer Codebook in a repository the depth rule covers; fails_when=the count of its sentences reads fields the record does not have and the update ends in a TypeError; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:566); seam=none (the real renderer)
test('a Wiki the depth rule covers is rendered with a newer figure of a known kind, whose words do not count', async (context) => {
  // Arrange
  const newer = (): Pick<TestPage, 'records' | 'version'> => ({
    version: 99,
    records: [
      {
        id: 'later',
        kind: 'numbered-callouts',
        title: 'Steps',
        point: 'The first step is the one that counts for all the others here.',
        newFormat: [],
      },
    ],
  })

  // Act
  const deep = await renderedWiki(context, LONG_FILE, deepPages(1_200, newer))
  const thin = await renderedWiki(context, LONG_FILE, deepPages(1_190, newer))

  // Assert
  assert.ok(typeof deep !== 'string', String(deep))
  assert.match(
    String(thin),
    /3 pages have fewer than 1200 characters of explanation/,
  )
})

// Value: protects=the learner whose pages answer with figures they operate instead of diagrams; fails_when=a page whose only figure is an Explainer Pattern is refused as bare, or a second figure is asked for; why_new=goal version 20 (count is never the target), Cycle 0198; seam=none (the real renderer); no_claim=that the figure reads well
test('one figure of an Explainer Pattern is enough for each page of a larger Wiki, and a page without any is refused', async (context) => {
  // Arrange
  // Each page has words of its own: the publisher refuses the same words, or the same but for a number, beside lines of three pages.
  const subjects = ['basket', 'invoice', 'parcel']
  const calloutsOf = (page: number) => ({
    id: 'steps',
    kind: 'numbered-callouts',
    title: 'The first steps',
    point: 'They run in this order.',
    code: { path: 'src/steps.ts', line: 1, endLine: 3 },
    callouts: [
      { line: 1, has: 'step(0)', text: `Opens the ${subjects[page]}.` },
      { line: 2, has: 'step(1)', text: `Checks the ${subjects[page]}.` },
      { line: 3, has: 'step(2)', text: `Hands the ${subjects[page]} on.` },
    ],
  })

  // Act
  const drawn = await renderedWiki(
    context,
    LONG_FILE,
    deepPages(1_500, (page) => ({ records: [calloutsOf(page)] })),
  )
  const bare = await renderedWiki(
    context,
    LONG_FILE,
    deepPages(1_500, (page) =>
      page === 2 ? {} : { records: [calloutsOf(page)] },
    ),
  )

  // Assert
  assert.ok(typeof drawn !== 'string', String(drawn))
  assert.match(
    String(bare),
    /^1 page has no figure but every page needs at least one: .* on page-2\.html\.$/,
  )
})

// Value: protects=the learner who gets a page of a few words where the rule asks for an explanation; fails_when=the spaces a record's texts are padded with count as explanation; why_new=outside review of Cycle 0198 (P2, render-wiki.mjs:503); seam=none (the real renderer)
test('white space in the texts of a figure does not count as explanation', async (context) => {
  // Arrange: four short texts, each padded to 200 characters.
  const padded = (text: string): string =>
    `${text.slice(0, 1)}${' '.repeat(200 - text.length)}${text.slice(1)}`
  const figure = (page: number): Pick<TestPage, 'records'> => ({
    records: [
      {
        id: 'steps',
        kind: 'numbered-callouts',
        title: 'Steps',
        point: padded(`p${page}.`),
        code: { path: 'src/steps.ts', line: 1, endLine: 40 },
        callouts: [1, 2, 3].map((line) => ({
          line,
          has: `step(${line - 1})`,
          text: padded(`t${page}${line}.`),
        })),
      },
    ],
  })

  // Act
  const outcome = await renderedWiki(
    context,
    LONG_FILE,
    deepPages(1_100, figure),
  )

  // Assert
  assert.match(
    String(outcome),
    /3 pages have fewer than 1200 characters of explanation/,
  )
})

// Value: protects=the learner who presses a figure and expects it to answer, not to leave the page or fold it; fails_when=a slot inside a link, a button, a summary or a label is filled; why_new=outside review of Cycle 0198 (P2, explainer-patterns.mjs:517); seam=none (the real renderer)
test('a figure is refused inside a link, a button, a summary or a label, and drawn inside a section or a table cell', async (context) => {
  // Arrange
  const slot = '<figure data-codebook-explainer="open-lines"></figure>'
  const contents = [
    `<a href="https://example.org">${slot}</a>`,
    `<button><div>${slot}</div></button>`,
    `<details><summary>${slot}</summary><p>More.</p></details>`,
    `<label>${slot}</label>`,
    `<section><p>Text.${slot}<table><tr><td>${slot.replace('open-lines', 'may-open')}</td></tr></table></section>`,
  ]

  // Act
  const outcomes: string[] = []
  for (const [index, contentHtml] of contents.entries()) {
    const outcome = await renderedWiki(context, DOOR_FILES, [
      {
        source: 'src/bell.ts',
        contentHtml,
        slots: false,
        records: index === 4 ? [DOOR_CALLOUTS, DOOR_TABLE] : [DOOR_CALLOUTS],
      },
    ])
    outcomes.push(
      typeof outcome === 'string' ? (outcome.split('\n')[1] ?? '') : 'rendered',
    )
  }

  // Assert
  assert.deepEqual(outcomes, [
    '- “open-lines” stands inside <a>, whose press would be taken for the figure’s; put its slot outside.',
    '- “open-lines” stands inside <button>, whose press would be taken for the figure’s; put its slot outside.',
    '- “open-lines” stands inside <summary>, whose press would be taken for the figure’s; put its slot outside.',
    '- “open-lines” stands inside <label>, whose press would be taken for the figure’s; put its slot outside.',
    'rendered',
  ])
})

// Value: protects=the learner whose older Codebook keeps the figures of a newer one: the Wiki stays small enough to be read; fails_when=records nobody can check here may hold as much as a page's own figures; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:532); seam=none (the real renderer)
test('the figures of a page that only a newer Codebook knows hold a small number of characters', async (context) => {
  // Arrange
  const newer = (length: number): TestPage => ({
    source: 'src/door.ts',
    version: 99,
    records: [
      {
        id: 'later',
        kind: 'value-map',
        title: 'Values',
        data: '図'.repeat(length),
      },
    ],
  })
  const files = { 'src/door.ts': DOOR_FILES['src/door.ts'] ?? '' }

  // Act
  const kept = await renderedWiki(context, files, [newer(15_000)])
  const refused = await renderedWiki(context, files, [newer(16_000)])

  // Assert
  assert.ok(typeof kept !== 'string', String(kept))
  assert.equal(
    refused,
    'Wiki page index.html: 1 place in the figures (explainers) must be corrected:\n- what only a newer Codebook knows of this page’s figures holds 16060 characters; this version keeps at most 16000. Update Codebook before you update this Wiki.',
  )
})

// Value: protects=the reader of a project whose files hand on what others declare; fails_when=the publisher reads only the files a figure cites, so a true call is refused in a real Wiki; why_new=Cycle 0211; seam=none (the real renderer and the real reader of sources, from files with the line ends and the mark of Windows)
test('a published call tree follows a name through a file that no figure cites', async (context) => {
  // Arrange
  const files = {
    'src/page.ts':
      "\uFEFFimport { load } from './api'\r\nexport function open() {\r\n  load()\r\n}\r\n",
    'src/api.ts': "export * from './books'\n",
    'src/books.ts': 'export function load() {}\n',
  }
  const tree: ExplainerRecord = {
    id: 'open',
    kind: 'call-tree',
    title: 'What open does',
    point: 'It loads the books.',
    calls: [
      {
        id: 'open',
        name: 'open',
        path: 'src/page.ts',
        line: 2,
        has: 'function open',
      },
      {
        id: 'load',
        name: 'load',
        in: 'open',
        path: 'src/books.ts',
        line: 1,
        has: 'function load',
      },
    ],
  }

  // Act
  const page = entryOf(
    await renderedWiki(context, files, [
      { records: [tree], version: 3 },
      { path: 'pages/api.html', source: 'src/api.ts' },
    ]),
  )

  // Assert
  assert.match(
    page,
    /called on <a href="[^"]*path=src%2Fpage\.ts&amp;line=3&[^"]*">line 3<\/a>/,
  )
})

// Value: protects=a reader of a figure, whose callouts say what their lines do here; fails_when=words that a script gives any line of a shape are rendered on three pages, or two pages with the same words, a table's results and texts that differ only by their own words are refused; why_new=Cycle 0214: 64 of the 67 callouts of a measured Wiki were such words, “This line marks a concrete step” on 15 pages among them; it stands in this suite because a figure needs the built extension, which the package tests replace while they run; seam=none; no_claim=whether words that stand once are true
test('words beside the lines of figures that stand on three pages are refused with the pages, and words of their own are not', async (context) => {
  // Arrange
  const files = {
    'cache.ts':
      'export const limit = 3\nlet tries = 0\nconst wait = 200\n\nexport default wait\n',
  }
  const pageOf = (name: string, text: string): TestPage => ({
    path: `${name}.html`,
    contentHtml: `<p>The entry of ${name} expires on its own.</p>`,
    records: [
      {
        id: 'limit',
        kind: 'numbered-callouts',
        title: 'The limit',
        point: 'Three tries are the most.',
        code: { path: 'cache.ts', line: 1, endLine: 5 },
        callouts: [
          { line: 1, has: 'limit = 3', text },
          { line: 2, has: 'tries', text: `Counts the tries of ${name}.` },
          {
            line: 3,
            has: 'wait',
            text: `Waits before ${name} is asked again.`,
          },
        ],
      },
    ],
  })
  const template = 'This line marks a step of the behavior above.'

  // Act
  const onThree = await renderedWiki(
    context,
    files,
    ['index', 'cache', 'queue'].map((name) => pageOf(name, template)),
  )
  const onTwo = await renderedWiki(context, files, [
    pageOf('index', template),
    pageOf('cache', template),
    pageOf('queue', 'The queue gives up after the third try.'),
  ])

  // Assert
  assert.equal(
    onThree,
    '1 text stands beside lines of figures on 3 or more of the pages this candidate writes or changes: “This line marks a step of the behavior above.” (3 pages: index.html, cache.html, queue.html). Words that fit any line tell nothing of this one: read the line in its function and say what it does here, such as “The third failure is the last one”, or take a figure that needs no such words.',
  )
  assert.notEqual(typeof onTwo, 'string', String(onTwo))
})
