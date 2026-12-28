import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readFigureSource, type FigureSource } from '../wikiFigureSource'

import { outcomeOf, withValueAt } from './utils/explainerOutcomeOf'
import {
  loadExplainerModule,
  type ExplainerRecord,
} from './utils/explainerRecords'
import { loadExplainerFamily } from './utils/loadExplainerFamily'
import {
  CALL_TREE,
  CODE_MAP,
  COMPONENT_TREE,
  FILE_TREE,
  MATRIX,
  READING_ROOM,
  STACK,
  ZOOM,
} from './utils/structureRecords'

/** Draws one record from the invented reading room, or answers the refusal. */
const drawn = (
  record: ExplainerRecord,
  sources: Record<string, string[]> = READING_ROOM,
): Promise<string> => outcomeOf([record], { version: 3, sources })

/** The sentences of a refusal, each without its bullet, or the start of a page that was drawn after all. */
const refusalsOf = (outcome: string): string[] =>
  outcome.startsWith('<') ? ['drawn'] : outcome.split('\n- ').slice(1)

/** The words of a piece of markup, as a reader sees them; each element of a list, a table or code on a line of its own. */
const linesOf = (html: string): string[] =>
  html
    // A part that was cut out can end within the next tag.
    .replace(/<[^>]*$/, '')
    .replace(/<(?:li|p|tr|div|pre)\b[^>]*>/g, '\n')
    .replace(/<span class="sr-only">.*?<\/span>/g, '')
    .replace(/<\/t[dh]>/g, ' | ')
    .replace(/<[^>]*>/g, '')
    .replaceAll('&#39;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

/** The part of a figure between two pieces of its markup. */
const partOf = (html: string, from: string, to: string): string =>
  html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)))

/** The addresses a figure links to, each once. */
const placesIn = (html: string): string[] => [
  ...new Set(
    [...html.matchAll(/href="vscode:\/\/sample\/([^"]*)"/g)].map(
      ([, place]) => place ?? '',
    ),
  ),
]

// ---- Annotated File Tree ----

// Value: protects=the newcomer who asks where to begin to read; fails_when=a file stands in the wrong folder, a role is lost, or the figure hides that a folder holds more than it names; why_new=Cycle 0211; seam=an invented project
test('a file tree puts each file into its folder with its role, and says how many files a folder holds that are not named', async () => {
  // Act
  const html = await drawn(FILE_TREE)

  // Assert
  assert.deepEqual(linesOf(partOf(html, '<ul', '<p class="xp-hint"')), [
    'app/ 1 more file',
    'shelf/',
    'page.tsx Reads the topic from the address and puts the page together',
    'ui/ 1 more file What a visitor seesReasoning every file here returns elements',
    'filter.tsx The list a topic is chosen from; runs in the browser',
    'shelf.tsx Asks for the books and lists them',
    'lib/ 2 more files',
    'books.ts Turns a topic into a question to the database',
  ])
  assert.deepEqual(placesIn(html), [
    'app/shelf/page.tsx:5',
    'ui/filter.tsx:1',
    'ui/shelf.tsx:5',
    'lib/books.ts:7',
  ])
})

// Value: protects=the reader who counts the files of a folder and finds more than the figure says, because the Wiki reads no pictures; fails_when=a number stands there without a word about what it counts, or the words stand there without a number; seam=an invented project
test('a file tree says what its numbers count, and only where it has numbers', async () => {
  // Arrange
  const whole: ExplainerRecord = {
    ...FILE_TREE,
    files: [{ path: 'lib/books.ts', role: 'Asks', line: 7 }],
  }

  // Act
  const counted = await drawn(FILE_TREE)
  const alone = await drawn(whole, {
    'lib/books.ts': READING_ROOM['lib/books.ts']!,
  })

  // Assert
  const words =
    'The numbers count the files this Wiki has read, so a folder can hold more, such as pictures.'
  assert.ok(counted.includes(words))
  assert.ok(!alone.includes(words))
})

// Value: protects=the reader who wants to check a role: a line of a README is as good as one of the code, and a role nobody can check is named as one; fails_when=a folder cannot cite the file that describes it, or a role without any line looks like a cited one; why_new=every row without a line demanded a sentence; seam=an invented project
test('a file tree links a folder to the line of another file that tells its role, and says once which roles have no line', async () => {
  // Arrange
  const sources = {
    ...READING_ROOM,
    'README.md': ['# Reading room', '`lib/` asks the database, `ui/` never.'],
  }
  const folder = {
    path: 'lib/',
    role: 'All that knows the database',
    source: { path: 'README.md', line: 2, has: 'asks the database' },
  }
  const treeOf = (...files: unknown[]): ExplainerRecord => ({
    ...FILE_TREE,
    files,
  })
  const drawnAt = (record: ExplainerRecord, version: number) =>
    outcomeOf([record], { version, sources })

  // Act
  const mixed = await drawnAt(
    treeOf(folder, { path: 'ui/', role: 'What a visitor sees' }),
    4,
  )
  const cited = await drawnAt(treeOf(folder), 4)
  const bare = await drawnAt(treeOf({ path: 'ui/', role: 'The screen' }), 3)
  const bareOnes = await drawnAt(
    treeOf(
      { path: 'ui/', role: 'The screen' },
      { path: 'ui/cover.tsx', role: 'One book' },
    ),
    3,
  )
  const someBare = await drawnAt(
    treeOf(
      folder,
      { path: 'ui/', role: 'The screen' },
      { path: 'ui/cover.tsx', role: 'One book' },
    ),
    4,
  )
  const wrong = await drawnAt(
    withValueAt(treeOf(folder), 'files.0.source.line', 1),
    4,
  )
  const early = await drawnAt(treeOf(folder), 3)

  // Assert
  assert.match(mixed, /<a href="vscode:\/\/sample\/README\.md:2">/)
  assert.match(
    mixed,
    /<b>Reasoning<\/b> The role of ui\/ is told without a line that shows it\./,
  )
  assert.doesNotMatch(cited, /without a line/)
  assert.match(
    bare,
    /<b>Reasoning<\/b> The role of ui\/ is told without a line that shows it\./,
  )
  assert.match(
    bareOnes,
    /<b>Reasoning<\/b> These roles are told without a line that shows them\./,
  )
  assert.match(
    someBare,
    /<b>Reasoning<\/b> The roles of ui\/ and ui\/cover\.tsx are told without a line that shows them\./,
  )
  assert.deepEqual(refusalsOf(wrong), [
    '“where-to-read” files[0].source.line: README.md:1 does not hold the piece in “has”. It stands on line 2.',
  ])
  assert.deepEqual(refusalsOf(early), [
    '“where-to-read” files[0].source: needs "version": 4 in explainers.',
  ])
})

// Value: protects=the same reader; fails_when=a file nobody indexed, a folder with a line of its own, or a file named twice is drawn; seam=an invented project
test('a file tree refuses a file that is not there, a line of a folder, and a file named twice', async () => {
  // Arrange
  const record: ExplainerRecord = {
    ...FILE_TREE,
    files: [
      { path: 'ui/missing.tsx', role: 'Nothing', inferred: 'its name' },
      { path: 'ui/cover.tsx', role: 'One book' },
      { path: 'ui/', role: 'The interface', line: 1, has: 'use client' },
      { path: 'docs/', role: 'Words', inferred: 'its name' },
      {
        path: 'ui/cover.tsx',
        role: 'One book',
        line: 3,
        has: 'function Kover',
      },
    ],
  }

  // Act / Assert
  assert.deepEqual(refusalsOf(await drawn(record)), [
    '“where-to-read” files[0].path: “ui/missing.tsx” is no file of the source index (includedSources); a folder ends with “/”.',
    '“where-to-read” files[2]: is a folder, which has no lines; cite the line of a file that tells its role in “source”, and leave “line” and “has” out.',
    '“where-to-read” files[3].path: no file of the source index stands in “docs/”.',
    '“where-to-read” files[4].path: “ui/cover.tsx” stands twice.',
    '“where-to-read” files[4].line: ui/cover.tsx:3 does not hold the piece in “has”, and no other line does. Line 3 is “export function Cover({ book }: { book: Book }) {”.',
  ])
})

// ---- Component Tree ----

// Value: protects=the reader who asks which component draws which; fails_when=Codebook misses the tag of a component, one that is imported under another name included, or does not say which line, which library or which side it is; why_new=Cycle 0211; seam=an invented project
test('a component tree finds the tag that draws each component, also under the name another file imports it by', async () => {
  // Act
  const html = await drawn(COMPONENT_TREE)

  // Assert: Page imports the default export of ui/shelf.tsx as Books.
  assert.deepEqual(linesOf(partOf(html, '<ul', '<div class="xp-below"')), [
    'Layout app/layout.tsx:1',
    'Page app/shelf/page.tsx:5Reasoning Next.js puts a page into the layout above it',
    'Filter use client ui/filter.tsx:4 drawn on line 9',
    'Suspense from react drawn on line 10Shows the skeleton until the books are there',
    'Shelf ui/shelf.tsx:4 drawn on app/shelf/page.tsx:11',
    'Cover ui/cover.tsx:3 drawn on line 9',
  ])
})

// Value: protects=the reader who asks where a value comes from; fails_when=a prop is said to go to a component that does not get it, or the one that gives it is wrong; why_new=Cycle 0211; seam=an invented project
test('a component tree says for each prop who gives it to whom, with the line, and lights these rows', async () => {
  // Act
  const html = await drawn(COMPONENT_TREE)

  // Assert
  assert.deepEqual(
    linesOf(partOf(html, '<div class="xp-below"', '<p class="xp-still"')),
    [
      'topic: Page gives it to Filter on line 9, to Shelf on line 11.',
      'book: Shelf gives it to Cover on line 9.',
    ],
  )
  // Page, Filter, Shelf and Cover carry the choices that light them; Layout and Suspense none.
  assert.deepEqual(
    [...html.matchAll(/class="xp-branch[^"]*"(?: data-lit="([^"]*)")?/g)].map(
      ([, lit]) => lit,
    ),
    [undefined, '0', '0', undefined, '0 1', '1'],
  )
})

// Value: protects=the same reader; fails_when=a component is drawn below one whose code does not draw it, or a prop nobody gives is followed; why_new=Cycle 0211; seam=an invented project
test('a component tree refuses a row its parent does not draw, a line that declares another thing, and a prop nobody gives', async () => {
  // Arrange
  const components = COMPONENT_TREE.components as Record<string, unknown>[]
  const wrongParent = withValueAt(COMPONENT_TREE, 'components.5.in', 'filter')
  const wrongLine = {
    ...COMPONENT_TREE,
    components: components.map((row) =>
      row.id === 'cover'
        ? { ...row, path: 'ui/shelf.tsx', line: 9, has: '<Cover' }
        : row,
    ),
  }
  const wrongProp = withValueAt(COMPONENT_TREE, 'props.1', 'colour')

  // Act / Assert
  assert.deepEqual(refusalsOf(await drawn(wrongParent)), [
    '“shelf-parts” components[5].in: no line of “Filter” (ui/filter.tsx:4–7) draws “Cover”. Name the row whose code does, or say in “inferred” how it comes there.',
  ])
  assert.deepEqual(refusalsOf(await drawn(wrongLine)), [
    '“shelf-parts” components[5].line: ui/shelf.tsx:9 does not declare “Cover”. Cite the line that does.',
  ])
  assert.deepEqual(refusalsOf(await drawn(wrongProp)), [
    '“shelf-parts” props[1]: no row is given “colour” by its name; the rows are given topic, fallback, floor, key, book.',
  ])
})

// Value: protects=the learner whose project is written with Vue or Svelte; fails_when=a component that is a whole file cannot be named; why_new=Cycle 0211; seam=an invented project
test('a component tree takes a Vue or Svelte file for one component', async () => {
  // Arrange
  const sources = {
    'src/Shelf.svelte': [
      '<script>',
      "  import Cover from './Cover.svelte'",
      '</script>',
      '{#each books as book}',
      '  <Cover {book} size={2} />',
      '{/each}',
    ],
    'src/Cover.svelte': ['<b>{book.title}</b>'],
  }

  // Act
  const html = await drawn(
    {
      id: 'shelf',
      kind: 'component-tree',
      title: 'The shelf',
      point: 'It draws one Cover for each book.',
      components: [
        {
          id: 'shelf',
          name: 'Shelf',
          path: 'src/Shelf.svelte',
          line: 4,
          has: '#each books',
        },
        {
          id: 'cover',
          name: 'Cover',
          in: 'shelf',
          path: 'src/Cover.svelte',
          line: 1,
          has: 'book.title',
        },
      ],
      props: ['size'],
    },
    sources,
  )

  // Assert
  assert.deepEqual(linesOf(partOf(html, '<ul', '<div class="xp-below"')), [
    'Shelf src/Shelf.svelte:4',
    'Cover src/Cover.svelte:1 drawn on line 5',
  ])
})

// ---- Call Tree ----

// Value: protects=the reader who asks what one call does; fails_when=a call gets the wrong line, calls stand in another order than in the code, or a function that is handed on is said to be called; why_new=Cycle 0211; seam=an invented project
test('a call tree finds the line of each call, orders the calls by their lines, and tells a function that is handed on', async () => {
  // Arrange: the record names toBook before query, which the code calls first.
  const [shelf, find, query, pool, toBook] = CALL_TREE.calls as object[]
  const record = { ...CALL_TREE, calls: [shelf, find, toBook, query, pool] }

  // Act
  const html = await drawn(record)

  // Assert
  assert.deepEqual(linesOf(partOf(html, '<ul', '<p class="xp-still"')), [
    'Shelf ui/shelf.tsx:4',
    'findBooks lib/books.ts:6 called on line 5Gives at most 20 books',
    'query lib/db.ts:5 called on line 7',
    'pool.query called on line 6',
    'toBook lib/books.ts:14 handed on at line 11',
  ])
})

// Value: protects=the same reader; fails_when=the line named for a call stands in a function that is only defined there and runs later; seam=an invented file
test('a call tree names the call a function makes itself before one of a function inside it', async () => {
  // Arrange
  const sources = {
    'src/store.ts': [
      'export function open() {',
      '  function later() {',
      '    send(2)',
      '  }',
      '  send(1)',
      '  return later',
      '}',
      'function send(count) {}',
    ],
  }

  // Act
  const html = await drawn(
    {
      id: 'open',
      kind: 'call-tree',
      title: 'What open does',
      point: 'It sends once by itself.',
      calls: [
        {
          id: 'open',
          name: 'open',
          path: 'src/store.ts',
          line: 1,
          has: 'function open',
        },
        {
          id: 'send',
          name: 'send',
          in: 'open',
          path: 'src/store.ts',
          line: 8,
          has: 'function send',
        },
      ],
    },
    sources,
  )

  // Assert
  assert.deepEqual(linesOf(partOf(html, '<ul', '<p class="xp-still"')), [
    'open src/store.ts:1',
    'send src/store.ts:8 called on line 5',
  ])
})

// Value: protects=the same reader; fails_when=a call nobody makes is drawn, or a call only a framework makes cannot be; why_new=Cycle 0211; seam=an invented project
test('a call tree refuses a call the code does not make, unless a reason says how it comes', async () => {
  // Arrange
  const wrong = withValueAt(CALL_TREE, 'calls.4.in', 'query')
  const reasoned = withValueAt(
    wrong,
    'calls.4.inferred',
    'the driver maps rows',
  )

  // Act / Assert
  assert.deepEqual(refusalsOf(await drawn(wrong)), [
    '“books-calls” calls[4].in: no line of “query” (lib/db.ts:5–8) calls “toBook”. Name the row whose code does, or say in “inferred” how it comes there.',
  ])
  assert.match(await drawn(reasoned), /<b>Reasoning<\/b> the driver maps rows/)
})

// Value: protects=the reader of a project in which several files declare a function of one name; fails_when=a call is said to reach the function of a file the caller does not import; why_new=Cycle 0211; seam=an invented project with three functions called load
test('a call tree refuses the function of another file than the one the caller imports, and follows an index file', async () => {
  // Arrange
  const sources = {
    'src/page.ts': [
      "import { load } from './books'",
      "import { save } from './store'",
      'export function open() {',
      '  load()',
      '  save()',
      '}',
    ],
    'src/books.ts': ['export function load() {}'],
    'src/films.ts': ['export function load() {}'],
    'src/store/index.ts': ["export * from './save'"],
    'src/store/save.ts': ['export function save() {}'],
  }
  const treeWith = (path: string): ExplainerRecord => ({
    id: 'open',
    kind: 'call-tree',
    title: 'What open does',
    point: 'It loads and saves.',
    calls: [
      {
        id: 'open',
        name: 'open',
        path: 'src/page.ts',
        line: 3,
        has: 'function open',
      },
      {
        id: 'load',
        name: 'load',
        in: 'open',
        path,
        line: 1,
        has: 'function load',
      },
      {
        id: 'save',
        name: 'save',
        in: 'open',
        path: 'src/store/save.ts',
        line: 1,
        has: 'function save',
      },
    ],
  })

  // Act / Assert
  assert.match(await drawn(treeWith('src/books.ts'), sources), /^<figure/)
  assert.deepEqual(refusalsOf(await drawn(treeWith('src/films.ts'), sources)), [
    '“open” calls[1].in: no line of “open” (src/page.ts:3–6) calls “load” of src/films.ts; line 4 calls the one of src/books.ts. Name the row whose code does, or say in “inferred” how it comes there.',
  ])
})

// Value: protects=the reader of a page whose file exports a component without a name; fails_when=the tag that draws it is not found; why_new=Cycle 0211; seam=an invented project
test('a component tree finds a component its file exports without a name', async () => {
  // Arrange
  const sources = {
    'app/page.tsx': [
      "import Hero from './hero'",
      'export default function Page() {',
      '  return <Hero size={2} />',
      '}',
    ],
    'app/hero.tsx': [
      'export default ({ size }) => {',
      '  return <h1>{size}</h1>',
      '}',
    ],
  }

  // Act
  const html = await drawn(
    {
      id: 'home',
      kind: 'component-tree',
      title: 'The first page',
      point: 'It is one Hero.',
      components: [
        {
          id: 'page',
          name: 'Page',
          path: 'app/page.tsx',
          line: 2,
          has: 'function Page',
        },
        {
          id: 'hero',
          name: 'Hero',
          in: 'page',
          path: 'app/hero.tsx',
          line: 1,
          has: 'export default',
        },
      ],
    },
    sources,
  )

  // Assert
  assert.deepEqual(linesOf(partOf(html, '<ul', '<p class="xp-still"')), [
    'Page app/page.tsx:2',
    'Hero app/hero.tsx:1 drawn on line 3',
  ])
})

// Value: protects=the chat that corrects its record in one more try; fails_when=a tree that hangs together badly is drawn, or the refusal does not name the row; why_new=Cycle 0211; seam=an invented project
test('a tree of code refuses two rows on top, a row below one that comes later, and half a place', async () => {
  // Arrange
  const [shelf, find, query, pool] = CALL_TREE.calls as Record<
    string,
    unknown
  >[]
  const record = {
    ...CALL_TREE,
    calls: [
      { ...shelf, in: 'find' },
      { ...find, in: undefined },
      { ...query, in: 'pool' },
      { ...pool, id: 'shelf', line: 3 },
    ],
  }

  // Act / Assert
  assert.deepEqual(
    refusalsOf(
      await drawn(JSON.parse(JSON.stringify(record)) as ExplainerRecord),
    ),
    [
      '“books-calls” calls[3].id: “shelf” stands twice.',
      '“books-calls” calls[0].in: must be left out: the first row stands on top.',
      '“books-calls” calls[1].in: is missing; only the first row stands on top.',
      '“books-calls” calls[2].in: “pool” is no id of a row before it.',
      '“books-calls” calls[3]: needs path, line and has together, or none of them.',
    ],
  )
})

/** A tree of two rows: what a line of `a` declares, and below it what is looked for in it. */
const pairOf = (
  kind: 'call-tree' | 'component-tree',
  [above, below]: readonly [Record<string, unknown>, Record<string, unknown>],
  more: Record<string, unknown> = {},
): ExplainerRecord => ({
  id: 'pair',
  kind,
  title: 'Two rows',
  point: 'The first one uses the second one.',
  [kind === 'call-tree' ? 'calls' : 'components']: [
    { id: 'above', ...above },
    { id: 'below', in: 'above', ...below },
  ],
  ...more,
})
/** The rows of a tree as a reader sees them, or its refusals. */
const rowsShown = (outcome: string): string[] =>
  outcome.startsWith('<')
    ? linesOf(partOf(outcome, '<ul', '<p class="xp-still"'))
    : refusalsOf(outcome)

/** Draws `open` of `src/a.ts` with `load` of another file below it. */
const loadBelowOpen = async (
  source: string[],
  files: Record<string, string[]>,
  below: Record<string, unknown> = {
    path: 'src/b.ts',
    line: 1,
    has: 'function load',
  },
): Promise<string[]> => {
  const line = source.findIndex((text) => /\bopen\b/.test(text)) + 1
  return rowsShown(
    await drawn(
      pairOf('call-tree', [
        { name: 'open', path: 'src/a.ts', line, has: 'open' },
        { name: 'load', ...below },
      ]),
      {
        'package.json': ['{ "dependencies": { "yaml": "2.9.1" } }'],
        'src/b.ts': ['export function load() {}'],
        ...files,
        'src/a.ts': source,
      },
    ),
  )
}

// Value: protects=the reader of a project in which a package, a parameter or the file itself has a function of the same name; fails_when=a line is said to call the function of another file; why_new=Cycle 0211 (all four were drawn as calls); seam=invented files
test('a call tree draws no call of a function that only has the same name', async () => {
  // Act
  const ofPackage = await loadBelowOpen(
    [
      "import { load } from 'yaml'",
      'export function open() {',
      '  load()',
      '}',
    ],
    {},
  )
  const ofTheFile = await loadBelowOpen(
    ['export function open() {', '  load()', '}', 'function load() {}'],
    {},
  )
  const ofAnotherModule = await loadBelowOpen(
    [
      "import * as films from './films'",
      'export function open() {',
      '  films.load()',
      '}',
    ],
    { 'src/films.ts': ['export function load() {}'] },
  )
  const ofAParameter = await loadBelowOpen(
    ['export function open(load) {', '  load()', '}'],
    {},
  )

  // Assert
  const way =
    'Name the row whose code does, or say in “inferred” how it comes there.'
  assert.deepEqual(ofPackage, [
    `“pair” calls[1].in: no line of “open” (src/a.ts:2–4) calls “load” of src/b.ts; line 3 calls the one of the package “yaml”. ${way}`,
  ])
  assert.deepEqual(ofTheFile, [
    `“pair” calls[1].in: no line of “open” (src/a.ts:1–3) calls “load” of src/b.ts; line 2 calls the one of src/a.ts. ${way}`,
  ])
  assert.deepEqual(ofAnotherModule, [
    `“pair” calls[1].in: no line of “open” (src/a.ts:2–4) calls “load” of src/b.ts; line 3 calls the one of src/films.ts. ${way}`,
  ])
  assert.deepEqual(ofAParameter, [
    '“pair” calls[1].in: src/a.ts:2 calls “load”, and the code does not show that this is “load” of src/b.ts. If it is, say in “inferred” how you know it.',
  ])
})

// Value: protects=the same reader and the chat that knows more than the code shows; fails_when=a reason is not enough to draw a call the code leaves open, or lets a figure name the line of a call that leads elsewhere; why_new=Cycle 0211; seam=invented files
test('with a reason a call tree names the line of a call the code leaves open, and never that of another function', async () => {
  // Arrange
  const below = {
    path: 'src/b.ts',
    line: 1,
    has: 'function load',
    inferred: 'page.ts hands it in',
  }

  // Act / Assert
  assert.deepEqual(
    await loadBelowOpen(
      ['export function open(load) {', '  load()', '}'],
      {},
      below,
    ),
    [
      'open src/a.ts:1',
      'load src/b.ts:1 called on line 2Reasoning page.ts hands it in',
    ],
  )
  assert.deepEqual(
    await loadBelowOpen(
      [
        "import { load } from 'yaml'",
        'export function open() {',
        '  load()',
        '}',
      ],
      {},
      below,
    ),
    ['open src/a.ts:2', 'load src/b.ts:1Reasoning page.ts hands it in'],
  )
})

// Value: protects=the same reader; fails_when=a call that leads to the cited function through other files, other names, a class or an object is refused; why_new=Cycle 0211 (only a file called index was followed, and any file passed behind it); seam=invented files
test('a call tree follows a name through files that hand it on, through other names, classes and objects', async () => {
  // Arrange
  const store = ['export class Store {', '  load() {}', '}']
  const ofStore = { path: 'src/store.ts', line: 2, has: 'load()' }
  const cases: [
    source: string[],
    files: Record<string, string[]>,
    below?: Record<string, unknown>,
  ][] = [
    [
      ["import { load } from './api'", 'const open = () => {', '  load()', '}'],
      { 'src/api.ts': ["export { load } from './b'"] },
    ],
    [
      ["import { get } from './api'", 'const open = () => {', '  get()', '}'],
      {
        'src/api.ts': ["import { load } from './b'", 'export { load as get }'],
      },
    ],
    [
      [
        "import { api } from './api'",
        'const open = () => {',
        '  api.load()',
        '}',
      ],
      {
        'src/api.ts': [
          "import { load } from './b'",
          'export const api = { load }',
        ],
      },
    ],
    [
      [
        "import type { Store } from './store'",
        'export function open(store: Store | null) {',
        '  store?.load()',
        '}',
      ],
      { 'src/store.ts': store },
      ofStore,
    ],
    [
      [
        "import { Store } from './store'",
        'export function open() {',
        '  new Store(); const store = new Store(); store.load()',
        '}',
      ],
      { 'src/store.ts': store },
      ofStore,
    ],
  ]

  // Act / Assert
  for (const [source, files, below] of cases) {
    const [, row] = await loadBelowOpen(source, files, below)
    assert.match(row ?? '', /^load \S+ called on line 3$/, source.join('\n'))
  }
  // An index file that hands on another function lets this one not pass.
  assert.match(
    (
      await loadBelowOpen(
        [
          "import { load } from './lib'",
          'const open = () => {',
          '  load()',
          '}',
        ],
        {
          'src/lib/index.ts': ["export * from '../films'"],
          'src/films.ts': ['export function load() {}'],
        },
      )
    )[0] ?? '',
    /line 3 calls the one of src\/films\.ts/,
  )
})

// Value: protects=the learner whose project is written with Vue, Svelte or Astro; fails_when=one function is said to make the calls of another one of its file, or a name the line does not declare is drawn; why_new=Cycle 0211 (every row reached over the whole file); seam=an invented component
test('a call tree reads each function of a Vue file by itself, and refuses a name its line does not declare', async () => {
  // Arrange
  const sources = {
    'src/Shelf.vue': [
      '<script setup>',
      "import { findBooks } from './books'",
      'function save() {',
      '  console.log(1)',
      '}',
      'function load() {',
      '  findBooks()',
      '}',
      '</script>',
      '<template><p>Books</p></template>',
    ],
    'src/books.ts': ['export function findBooks() {}'],
  }
  const treeOf = async (name: string, line: number, has: string) =>
    rowsShown(
      await drawn(
        pairOf('call-tree', [
          { name, path: 'src/Shelf.vue', line, has },
          {
            name: 'findBooks',
            path: 'src/books.ts',
            line: 1,
            has: 'function findBooks',
          },
        ]),
        sources,
      ),
    )

  // Act / Assert
  assert.deepEqual(await treeOf('load', 6, 'function load'), [
    'load src/Shelf.vue:6',
    'findBooks src/books.ts:1 called on line 7',
  ])
  assert.deepEqual(await treeOf('save', 3, 'function save'), [
    '“pair” calls[1].in: no line of “save” (src/Shelf.vue:3–5) calls “findBooks”. Name the row whose code does, or say in “inferred” how it comes there.',
  ])
  assert.deepEqual(await treeOf('zebra', 3, 'function save'), [
    '“pair” calls[0].line: src/Shelf.vue:3 declares no “zebra”. The whole file is one component; name it as the file is named.',
  ])
})

// Value: protects=the reader of a Component Tree or a Call Tree; fails_when=a word of a page, a comparison or a type is said to use a function; why_new=Cycle 0211 (“Cover letters” was drawn as the component Cover, handed on); seam=invented files
test('a tree of code takes no word of a page, no comparison and no type for a use', async () => {
  // Arrange
  const cover = {
    name: 'Cover',
    path: 'src/cover.tsx',
    line: 1,
    has: 'function Cover',
  }
  const files = { 'src/cover.tsx': ['export function Cover() {}'] }
  const page = (body: string): Promise<string> =>
    drawn(
      pairOf('component-tree', [
        { name: 'Page', path: 'src/page.tsx', line: 2, has: 'function Page' },
        cover,
      ]),
      {
        ...files,
        'src/page.tsx': [
          "import { Cover } from './cover'",
          'export function Page(n) {',
          body,
          '}',
        ],
      },
    )

  // Act / Assert
  for (const body of [
    '  return <h1>Cover letters, Cover (new)</h1>',
    '  return n < Cover && n.Cover > 2',
    '  return n as Cover',
    '  // <Cover />',
  ])
    assert.match(await page(body), /draws “Cover”\. Name the row/, body)
  assert.match(await page('  return <Box as={Cover} />'), /handed on at/)
})

// Value: protects=the reader of a page with an apostrophe in its words, as "I'm{' '}" on the first page of laststance.io; fails_when=the component ends at the apostrophe, so everything it draws below is refused; why_new=Cycle 0211; seam=an invented page in the same form
test('a component tree reads a page whole, whatever its words hold', async () => {
  // Act
  const html = await drawn(
    pairOf(
      'component-tree',
      [
        { name: 'Home', path: 'app/page.tsx', line: 2, has: 'function Home' },
        { name: 'Photos' },
      ],
      { props: ['size'] },
    ),
    {
      'app/page.tsx': [
        "import { Photos } from './photos'",
        'export default function Home() {',
        "  return <main><p>I'm{' '}",
        "    <a href='/x'>here</a>, 5\" wide, http://a.b</p>",
        '    <Photos size={2} />',
        '  </main>',
        '}',
      ],
    },
  )

  // Assert
  assert.deepEqual(linesOf(partOf(html, '<ul', '<div class="xp-below"')), [
    'Home app/page.tsx:2',
    'Photos from ./photos drawn on line 5',
  ])
})

// Value: protects=the reader of a page with a context provider or the parts of a dialog; fails_when=a component with a dot in its name is not found, or what stands inside it is refused; why_new=Cycle 0211; seam=an invented page
test('a component tree finds a component by its whole name, and what stands inside it', async () => {
  // Act
  const html = await drawn(
    {
      ...COMPONENT_TREE,
      components: [
        { id: 'page', name: 'Page', path: 'p.tsx', line: 3, has: 'Page' },
        { id: 'theme', name: 'Theme.Provider', in: 'page' },
        { id: 'root', name: 'Dialog.Root', in: 'theme' },
        { id: 'title', name: 'Dialog.Title', in: 'root' },
      ],
      props: ['value', 'size'],
    },
    {
      'p.tsx': [
        "import * as Dialog from '@radix-ui/react-dialog'",
        "import { Theme } from './theme'",
        'export function Page() {',
        '  return <Theme.Provider value={1}><Dialog.Root>',
        '    <Dialog.Title size={2}>A</Dialog.Title>',
        '  </Dialog.Root></Theme.Provider>',
        '}',
      ],
    },
  )

  // Assert
  assert.deepEqual(linesOf(partOf(html, '<ul', '<p class="xp-still"')), [
    'Page p.tsx:3',
    'Theme.Provider from ./theme drawn on line 4',
    'Dialog.Root from @radix-ui/react-dialog drawn on p.tsx:4',
    'Dialog.Title from @radix-ui/react-dialog drawn on p.tsx:5',
    'value: Page gives it to Theme.Provider on line 4.',
    'size: Page gives it to Dialog.Title on line 5.',
  ])
})

// Value: protects=the reader of a project with a folder of its own dialogs and menus made of a library's; fails_when=a component that is only another name for one of a library is refused, or another one of that name passes; seam=invented files
test('a component tree finds a component that only gives one of a library another name', async () => {
  // Arrange
  const sources = {
    'package.json': ['{ "dependencies": { "@radix-ui/react-dialog": "1" } }'],
    'page.tsx': [
      "import { Dialog } from './ui/dialog'",
      'export const Page = () => <Dialog open />',
    ],
    'ui/dialog.tsx': [
      "import * as Primitive from '@radix-ui/react-dialog'",
      'const Dialog = Primitive.Root',
      'export { Dialog }',
    ],
    'ui/other.tsx': ['export const Dialog = () => null'],
  }
  const treeOf = async (
    path: string,
    line: number,
    has: string,
  ): Promise<string[]> =>
    rowsShown(
      await drawn(
        pairOf('component-tree', [
          { name: 'Page', path: 'page.tsx', line: 2, has: 'const Page' },
          { name: 'Dialog', path, line, has },
        ]),
        sources,
      ),
    )

  // Act / Assert
  assert.deepEqual(await treeOf('ui/dialog.tsx', 2, 'const Dialog'), [
    'Page page.tsx:2',
    'Dialog ui/dialog.tsx:2 drawn on line 2',
  ])
  assert.match(
    (await treeOf('ui/other.tsx', 1, 'const Dialog'))[0] ?? '',
    /line 2 draws the one of ui\/dialog\.tsx/,
  )
})

// Value: protects=the reader of a page whose components are loaded late or wrapped; fails_when=a component behind `lazy`, `dynamic` or `memo` is refused; why_new=Cycle 0211; seam=invented files
test('a component tree finds a component that is loaded late or wrapped by another function', async () => {
  // Arrange
  const cover = [
    'export function Cover() { return null }',
    'export default memo(Cover)',
  ]
  const heads = [
    "const Late = lazy(() => import('./cover'))",
    "const Late = dynamic(() => import('./cover').then((all) => all.Cover))",
    "import Late from './cover'",
  ]

  // Act / Assert
  for (const head of heads)
    assert.deepEqual(
      rowsShown(
        await drawn(
          pairOf('component-tree', [
            { name: 'Page', path: 'page.tsx', line: 2, has: 'const Page' },
            { name: 'Cover', path: 'cover.tsx', line: 1, has: 'Cover()' },
          ]),
          {
            'page.tsx': [head, 'const Page = () => <Late />'],
            'cover.tsx': cover,
          },
        ),
      ),
      ['Page page.tsx:2', 'Cover cover.tsx:1 drawn on line 2'],
      head,
    )
})

// Value: protects=the reader who follows a prop; fails_when=a prop of the second place that draws a component, one in braces or one of a template is said not to be given; why_new=Cycle 0211; seam=invented files
test('a component tree follows a prop to every place that draws a component, and says what a spread hides', async () => {
  // Arrange
  const page = (body: string[], props: string[]): Promise<string> =>
    drawn(
      pairOf(
        'component-tree',
        [
          { name: 'Page', path: 'p.tsx', line: 1, has: 'Page' },
          { name: 'Cover' },
        ],
        { props },
      ),
      { 'p.tsx': ['export function Page(props) {', ...body, '}'] },
    )

  // Act
  const second = await page(
    ['  if (props.a) return <Cover small />', '  return <Cover book={1} />'],
    ['book'],
  )
  const spread = await page(['  return <Cover {...props} />'], ['book'])

  // Assert
  assert.match(second, /Page gives it to Cover on .*line 3/)
  assert.deepEqual(refusalsOf(spread), [
    '“pair” props[0]: no row is given “book” by its name; no row is given a prop by its name, so leave “props” out. p.tsx:2 may give more in “{...}”, which no figure can follow.',
  ])
})

// Value: protects=the learner whose project is written with Vue; fails_when=a component is not found under the name its file is imported by or written with a dash, or its import alone counts as drawing it; why_new=Cycle 0211; seam=invented components
test('a component tree finds a Vue component by any name its template gives it, and not by its import', async () => {
  // Arrange
  const treeOf = (tag: string, local: string): Promise<string> =>
    drawn(
      pairOf('component-tree', [
        { name: 'Shelf', path: 'Shelf.vue', line: 1, has: '<script setup>' },
        { name: 'BookCover', path: 'book-cover.vue', line: 1, has: '<b>' },
      ]),
      {
        'Shelf.vue': [
          '<script setup>',
          `import ${local} from './book-cover.vue'`,
          '</script>',
          `<template><!-- <${local} /> -->`,
          `  ${tag}`,
          '</template>',
        ],
        'book-cover.vue': ['<b>One book</b>'],
      },
    )

  // Act / Assert
  assert.match(
    await treeOf('<book-cover :size="2" />', 'BookCover'),
    /drawn on .*line 5/,
  )
  assert.match(await treeOf('<Cover />', 'Cover'), /drawn on .*line 5/)
  // `<cover>` is an element of the page, whatever the file imports.
  assert.match(await treeOf('<cover />', 'Cover'), /draws “BookCover”\. Name/)
  assert.deepEqual(refusalsOf(await treeOf('<p>BookCover</p>', 'BookCover')), [
    '“pair” components[1].in: no line of “Shelf” (Shelf.vue:1–6) draws “BookCover”. Name the row whose code does, or say in “inferred” how it comes there.',
  ])
})

// Value: protects=the reader who asks what a function calls; fails_when=a query written as a template, an optional call or a call inside a text is said to be handed on or is not found; seam=an invented file
test('a call tree tells a tagged template, an optional call and a call inside a text as calls', async () => {
  // Act
  const html = await drawn(
    {
      ...CALL_TREE,
      calls: [
        { id: 'open', name: 'open', path: 'a.ts', line: 2, has: 'open' },
        { id: 'sql', name: 'sql', in: 'open' },
        { id: 'done', name: 'done', in: 'open' },
        { id: 'encode', name: 'encode', in: 'open' },
      ],
    },
    {
      'a.ts': [
        "import { sql } from 'query-kit'",
        'export async function open(done) {',
        '  await sql`select 1`',
        '  done?.()',
        '  return `/api/${encode(1)}`',
        '}',
      ],
    },
  )

  // Assert
  assert.deepEqual(rowsShown(html), [
    'open a.ts:2',
    'sql from query-kit called on line 3',
    'done called on line 4',
    'encode called on line 5',
  ])
})

// Value: protects=the same reader; fails_when=a library's function is drawn under a name the code does not write; why_new=Cycle 0211 (“stripe.query” was drawn for `db.query()`); seam=an invented file
test('a call tree takes a function of a library only by the name the code calls it', async () => {
  // Arrange
  const treeOf = async (name: string): Promise<string[]> =>
    rowsShown(
      await drawn(
        pairOf('call-tree', [
          { name: 'open', path: 'a.ts', line: 1, has: 'open' },
          { name },
        ]),
        { 'a.ts': ['export function open(db) {', '  db.query(1)', '}'] },
      ),
    )

  // Act / Assert
  assert.deepEqual(await treeOf('db.query'), [
    'open a.ts:1',
    'db.query called on line 2',
  ])
  assert.deepEqual(await treeOf('query'), [
    'open a.ts:1',
    'query called on line 2',
  ])
  assert.deepEqual(await treeOf('stripe.query'), [
    '“pair” calls[1].in: no line of “open” (a.ts:1–3) calls “stripe.query”. Name the row whose code does, or say in “inferred” how it comes there.',
  ])
})

// Value: protects=the learner whose project imports from an address with a password in it; fails_when=the figure prints as the name of a module what every other figure hides; why_new=Cycle 0211; seam=an invented file
test('a call tree names no module whose address holds a secret', async () => {
  // Arrange
  const sources = {
    'a.ts': [
      "import { parse } from 'https://build:s3cr3tT0k3nAbc9@registry.example.com/z.js'",
      'export function open(x) {',
      '  return parse(x)',
      '}',
      'export function load() {}',
      'export function shut(load) {',
      '  parse(1)',
      '}',
    ],
  }
  const open = { name: 'open', path: 'a.ts', line: 2, has: 'function open' }

  // Act
  const ofLibrary = await drawn(
    pairOf('call-tree', [open, { name: 'parse' }]),
    sources,
  )
  const refused = await drawn(
    pairOf('call-tree', [
      open,
      { name: 'parse', path: 'b.ts', line: 1, has: 'function parse' },
    ]),
    { ...sources, 'b.ts': ['export function parse() {}'] },
  )

  // Assert
  assert.deepEqual(rowsShown(ofLibrary), [
    'open a.ts:2',
    'parse called on line 3',
  ])
  assert.match(refused, /line 3 calls the one of a package\./)
  assert.doesNotMatch(ofLibrary + refused, /s3cr3t/)
})

// Value: protects=the learner whose project is written with Python, shell code or PHP; fails_when=a call behind a head over several lines or of a name with a dash is refused, or the function of another module is said to be called; why_new=Cycle 0211; seam=invented files
test('a call tree reads the calls of other languages by what they belong to', async () => {
  // Arrange
  const treeOf = async (
    first: [name: string, path: string, line: number, has: string],
    second: [name: string, path: string, line: number, has: string],
    sources: Record<string, string[]>,
  ): Promise<string> => {
    const [above, below] = [first, second].map(([name, path, line, has]) => ({
      name,
      path,
      line,
      has,
    }))
    const shown = rowsShown(
      await drawn(pairOf('call-tree', [above!, below!]), sources),
    )
    return shown.at(-1) ?? ''
  }
  const python = {
    'app.py': [
      'import json',
      'from books import load',
      'def open_all(',
      '    path,',
      ') -> None:',
      '    load(path)',
      'def read(path):',
      '    json.load(path)',
    ],
    'other.py': ['from json import load', 'def read(path):', '    load(path)'],
    'plain.py': ['def read(path):', '    load(path)'],
    'own.py': ['def load(path):', '    pass', 'def read(path):', '    load(1)'],
    'books.py': ['def load(path):', '    return 1'],
  }
  const load = ['load', 'books.py', 1, 'def load'] as const

  // Act / Assert
  assert.equal(
    await treeOf(['open_all', 'app.py', 3, 'def open_all'], [...load], python),
    'load books.py:1 called on line 6',
  )
  assert.match(
    await treeOf(['read', 'app.py', 7, 'def read'], [...load], python),
    /app\.py:8 calls “json\.load”, and the code does not show that this is “load” of books\.py/,
  )
  // A line that takes the name from elsewhere, one that nothing explains, and a function of the file itself.
  for (const [path, line, words] of [
    ['other.py', 2, /line 3 calls one its file takes from another place/],
    ['plain.py', 1, /plain\.py:2 calls “load”, and the code does not show/],
    ['own.py', 3, /line 4 calls the one of own\.py/],
  ] as const)
    assert.match(
      await treeOf(['read', path, line, 'def read'], [...load], python),
      words,
    )
  assert.equal(
    await treeOf(
      ['run-all', 'run.sh', 1, 'run-all()'],
      ['load-it', 'lib.sh', 1, 'load-it()'],
      {
        'run.sh': ['run-all() {', '  echo load-it', '  load-it "$1"', '}'],
        'lib.sh': ['load-it() {', '  echo 1', '}'],
      },
    ),
    'load-it lib.sh:1 called on line 3',
  )
  assert.match(
    await treeOf(
      ['open', 'a.php', 3, 'function open'],
      ['load', 'b.php', 2, 'function load'],
      {
        'a.php': [
          '<?php',
          'class A {',
          '  function open() {',
          '    $this->load();',
          '  }',
          '}',
        ],
        'b.php': ['<?php', 'function load() {}'],
      },
    ),
    /a\.php:4 calls “\$this->load”/,
  )
})

// Value: protects=the chat that corrects a record in one more try; fails_when=one wrong line gives a second sentence about a row that is right, or a file nobody can read is guessed at; why_new=Cycle 0211; seam=invented files
test('a tree of code names a wrong row once, and says when a file cannot be read', async () => {
  // Act / Assert
  assert.deepEqual(
    rowsShown(
      await drawn(
        pairOf('call-tree', [
          { name: 'open', path: 'a.ts', line: 2, has: 'load()' },
          { name: 'load', path: 'a.ts', line: 4, has: 'function load' },
        ]),
        {
          'a.ts': [
            'export function open() {',
            '  return load()',
            '}',
            'function load() {}',
          ],
        },
      ),
    ),
    [
      '“pair” calls[0].line: a.ts:2 does not declare “open”. Cite the line that does.',
    ],
  )
  assert.deepEqual(
    rowsShown(
      await drawn(
        pairOf('call-tree', [
          { name: 'open', path: 'a.ts', line: 1, has: 'function open' },
          { name: 'load' },
        ]),
        { 'a.ts': ['export function open() {', '  load(', '}'] },
      ),
    ),
    [
      '“pair” calls[0].line: a.ts cannot be read as a script, so Codebook cannot tell what it declares. Say in “inferred” how you know it.',
    ],
  )
})

// Value: protects=the reader of a published page, where Codebook reads only the files a figure asks for; fails_when=a file that hands a name on is not read, so a true call is refused there although it is drawn in a test that reads everything; why_new=Cycle 0211; seam=what the publisher asks before it draws
test('a call tree asks for each file a name is followed through, one after the other', async () => {
  // Arrange
  const { explainerPathsOf } = (await loadExplainerModule()) as unknown as {
    explainerPathsOf: (
      page: { explainers: unknown },
      paths: readonly string[],
      sourceOf?: (path: string) => FigureSource | undefined,
    ) => string[]
  }
  const files: Record<string, string[]> = {
    'src/a.ts': [
      "import { load } from './api'",
      'export function open() {',
      '  load()',
      '}',
    ],
    'src/api.ts': ["export * from './more'"],
    'src/more.ts': ["export { load } from './b'"],
    'src/b.ts': ['export function load() {}'],
    'src/unasked.ts': ['export function load() {}'],
  }
  const explainers = {
    version: 3,
    records: [
      pairOf('call-tree', [
        { name: 'open', path: 'src/a.ts', line: 2, has: 'function open' },
        { name: 'load', path: 'src/b.ts', line: 1, has: 'function load' },
      ]),
    ],
  }
  const read = new Map<string, FigureSource>()
  const asked: string[][] = []

  // Act
  for (;;) {
    const next = explainerPathsOf({ explainers }, Object.keys(files), (path) =>
      read.get(path),
    ).filter((path) => !read.has(path))
    if (!next.length) break
    asked.push(next)
    for (const path of next)
      read.set(path, readFigureSource(files[path]!, path))
  }

  // Assert
  assert.deepEqual(asked, [
    ['src/a.ts', 'src/b.ts'],
    ['src/api.ts'],
    ['src/more.ts'],
  ])
})

// ---- Stack Diagram ----

// Value: protects=the newcomer who asks what a project is made with; fails_when=a version is not the one the file names, a tool of development stands as one of the running app, or a framework that a bundler takes from the development list is called unused in what runs, or a part lights arrows that are not its own; why_new=Cycle 0211; seam=an invented project
test('a stack diagram reads each version from its line, marks what is listed for development, and lights a part’s own arrows', async () => {
  // Arrange
  const record = {
    ...STACK,
    parts: [
      ...(STACK.parts as object[]),
      {
        id: 'vitest',
        name: 'Vitest',
        in: 'server',
        path: 'package.json',
        line: 9,
        has: '"vitest"',
      },
    ],
  }

  // Act
  const html = await drawn(record)

  // Assert
  assert.deepEqual(
    linesOf(partOf(html, '<div class="xp-places"', '<div class="xp-below"')),
    [
      'Browser',
      'React 19.2.0',
      'Server',
      'Next.js 16.1.0Pages and their data',
      'Vitest 4.1.0listed for development',
      'Container',
      'PostgreSQL 17',
      'React → Next.js: HTTP ui/filter.tsx:6',
      'Next.js → PostgreSQL: SQL lib/db.ts:6',
    ],
  )
  assert.deepEqual(
    [...html.matchAll(/class="xp-part[^"]*" data-lit="([^"]*)"/g)].map(
      ([, lit]) => lit,
    ),
    ['0 1', '1 0 2', '3', '2 1'],
  )
})

// Value: protects=the same reader; fails_when=a number of a name is read as the version, a cited piece that ends inside a version cuts it, or a line behind the list of development counts to it; why_new=Cycle 0211; seam=invented manifests
test('a stack diagram reads versions and what is for development in every kind of manifest', async () => {
  // Arrange
  const sources = {
    'package.json': [
      '{',
      '  "dependencies": {',
      '    "tailwind4-kit": "npm:kit@2.1.0",',
      '    "next": "16.1.0"',
      '  },',
      '  "devDependencies": {',
      '    "vitest": "^4.1.0"',
      '  },',
      '  "packageManager": "pnpm@10.2.0"',
      '}',
    ],
    'Cargo.toml': [
      '[dependencies]',
      'tokio = { version = "1.48", features = ["rt"] }',
      '[dev-dependencies]',
      'insta = "1.43"',
    ],
    Dockerfile: ['FROM node:24-alpine'],
    'go.mod': ['go 1.25'],
  }
  const parts: [id: string, path: string, line: number, has: string][] = [
    ['kit', 'package.json', 3, 'tailwind4-kit'],
    ['next', 'package.json', 4, '"next": "16'],
    ['vitest', 'package.json', 7, '"vitest"'],
    ['pnpm', 'package.json', 9, 'packageManager'],
    ['tokio', 'Cargo.toml', 2, 'tokio'],
    ['insta', 'Cargo.toml', 4, 'insta'],
    ['node', 'Dockerfile', 1, 'node:24'],
    ['go', 'go.mod', 1, 'go 1.25'],
  ]

  // Act
  const html = await drawn(
    {
      ...STACK,
      places: [{ id: 'all', label: 'All' }],
      parts: parts.map(([id, path, line, has]) => ({
        id,
        name: id,
        in: 'all',
        path,
        line,
        has,
      })),
      links: [{ from: 'next', to: 'node', inferred: 'it runs there' }],
    },
    sources,
  )

  // Assert
  assert.deepEqual(
    linesOf(partOf(html, '<div class="xp-places"', '<ul class="xp-links"')),
    [
      'All',
      'kit 2.1.0',
      'next 16.1.0',
      'vitest ^4.1.0listed for development',
      'pnpm 10.2.0',
      'tokio 1.48',
      'insta 1.43listed for development',
      'node 24-alpine',
      'go 1.25',
    ],
  )
})

// Value: protects=the same reader; fails_when=an arrow or a box that says nothing true is drawn; why_new=Cycle 0211; seam=an invented project
test('a stack diagram refuses an empty box, a part in no box, and an arrow without a line or a reason', async () => {
  // Arrange
  const record = {
    ...STACK,
    places: [...(STACK.places as object[]), { id: 'queue', label: 'Queue' }],
    links: [
      { from: 'react', to: 'nowhere', label: 'HTTP', inferred: 'its name' },
      { from: 'next', to: 'next', label: 'SQL' },
    ],
  }

  // Act / Assert
  assert.deepEqual(
    refusalsOf(await drawn(withValueAt(record, 'parts.0.in', 'phone'))),
    [
      '“made-with” parts[0].in: “phone” is no id of places.',
      '“made-with” places[0]: holds no part; leave it out.',
      '“made-with” places[3]: holds no part; leave it out.',
      '“made-with” links[0].to: “nowhere” is no id here; there are react, next, db.',
      '“made-with” links[1].to: is where it begins; an arrow joins two things.',
      '“made-with” links[1]: needs a cited line (path, line, has), or “inferred” with how you know it.',
    ],
  )
})

// Value: protects=the newcomer who asks what a project is made with; fails_when=a part gets the version of another package of its line, or a wrong name of a part passes with a right version; why_new=Cycle 0211; seam=an invented manifest on one line
test('a stack diagram gives each part of one line its own version, and shows the name in the file where the author’s is another', async () => {
  // Arrange
  const partOfLine = (name: string, has: string): object => ({
    id: name.replace(/\W/g, ''),
    name,
    in: 'all',
    path: 'package.json',
    line: 1,
    has,
  })

  // Act
  const html = await drawn(
    {
      ...STACK,
      places: [{ id: 'all', label: 'All' }],
      parts: [
        partOfLine('Next.js', '"next"'),
        partOfLine('React', '"react"'),
        partOfLine('Vue', '"react"'),
        partOfLine('Dev server', 'next dev'),
      ],
      links: [{ from: 'Nextjs', to: 'React', inferred: 'it draws with it' }],
    },
    {
      'package.json': [
        '{ "scripts": { "dev": "next dev -p 3000" }, "dependencies": { "next": "16.1.0", "react": "19.2.0" } }',
      ],
    },
  )

  // Assert
  assert.deepEqual(
    linesOf(partOf(html, '<div class="xp-places"', '<ul class="xp-links"')),
    ['All', 'Next.js 16.1.0', 'React 19.2.0', 'Vue react 19.2.0', 'Dev server'],
  )
})

// ---- Dependency Structure Matrix ----

/** The table of a matrix as lines. */
const tableOf = (html: string): string[] =>
  linesOf(partOf(html, '<table', '</table>'))

// Value: protects=the reader who asks which part may import which; fails_when=an import is not counted, a test is, or the order hides that nothing leads back; why_new=Cycle 0211; seam=an invented project
test('a matrix counts the imports of the code, without tests, in the order in which nothing leads back', async () => {
  // Arrange: the record names the data first, which everything else imports.
  const [pages, ui, data] = MATRIX.modules as object[]

  // Act
  const html = await drawn({ ...MATRIX, modules: [data, ui, pages] })

  // Assert
  assert.deepEqual(tableOf(html), [
    'from ↓ to → | 1 | 2 | 3 |',
    '1 pages | | 2 | |',
    '2 interface | | 1 | 2 |',
    '3 data | | | 1 |',
  ])
  assert.deepEqual(
    linesOf(partOf(html, '<p class="xp-verdict"', '<div class="xp-scroll"')),
    [
      'Nothing leads back: every import goes from a part to one further down, so these parts form no circle.',
    ],
  )
  assert.deepEqual(
    linesOf(partOf(html, 'data-panel="1"', '<p class="xp-still"')).slice(1),
    [
      'interface → data: 2 imports',
      'ui/cover.tsx:1 imports lib/books.ts',
      'ui/shelf.tsx:1 imports lib/books.ts',
    ],
  )
  assert.match(html, /in 7 files, those of types included and tests left out/)
})

// Value: protects=the same reader, for whom a circle is the finding; fails_when=an import that leads back is not marked, not said, or not the first thing shown; why_new=Cycle 0211; seam=an invented project with one import more
test('a matrix marks an import that closes a circle, says it in a sentence and shows its line first', async () => {
  // Arrange
  const sources = {
    ...READING_ROOM,
    'lib/labels.ts': [
      "import { Cover } from '../ui/cover'",
      "import './missing'",
    ],
  }

  // Act
  const html = await drawn(MATRIX, sources)

  // Assert
  assert.deepEqual(tableOf(html), [
    'from ↓ to → | 1 | 2 | 3 |',
    '1 pages | | 2 | |',
    '2 interface | | 1 | 2 |',
    '3 data | | 1 | 1 |',
  ])
  assert.match(
    html,
    /1 import leads back and closes a circle: data → interface \(1\)\./,
  )
  assert.deepEqual(
    linesOf(partOf(html, 'data-panel="0"', 'data-panel="1"')).slice(1),
    ['data → interface: 1 import', 'lib/labels.ts:1 imports ui/cover.tsx'],
  )
  assert.match(
    html,
    /1 import could not be followed to a file \(lib\/labels\.ts:2\)\./,
  )
})

// Value: protects=the reader of a workspace, where a package is imported by its name; fails_when=an import by the name of a package of the project is taken for one from outside; why_new=Cycle 0211; seam=an invented workspace
test('a matrix follows an import by the name of a package of the same workspace', async () => {
  // Arrange
  const sources = {
    'apps/desk/package.json': ['{ "name": "desk" }'],
    'apps/desk/src/main.ts': [
      "import { dayOf } from '@room/time'",
      "import { ink } from '@/ink'",
      "import React from 'react'",
    ],
    'apps/desk/src/ink.ts': ['export const ink = 1'],
    'packages/time/package.json': ['{ "name": "@room/time" }'],
    'packages/time/src/index.ts': ["export * from './day'"],
    'packages/time/src/day.ts': ['export const dayOf = 1'],
  }

  // Act
  const html = await drawn(
    {
      id: 'rooms',
      kind: 'dependency-structure-matrix',
      title: 'Desk and time',
      point: 'The desk uses the package.',
      modules: [
        { label: 'desk', paths: ['apps/desk/'] },
        { label: 'time', paths: ['packages/time/'] },
      ],
    },
    sources,
  )

  // Assert
  assert.deepEqual(tableOf(html), [
    'from ↓ to → | 1 | 2 |',
    '1 desk | 1 | 1 |',
    '2 time | | 1 |',
  ])
})

/** A project of as many folders as wanted, each of which imports the next one; the last one imports the first where it closes a circle. */
const ringOf = (count: number, isClosed: boolean): Record<string, string[]> =>
  Object.fromEntries(
    Array.from({ length: count }, (_nothing, index) => [
      `m${index}/index.ts`,
      index + 1 < count || isClosed
        ? [`import '../m${(index + 1) % count}/index'`]
        : ['export {}'],
    ]),
  )

// Value: protects=the reader of a project with many parts; fails_when=a matrix of more than ten parts is refused, an order without a way back is not found among them, or one that nobody proved is shown as the best; why_new=ten parts were the most; seam=invented projects of 24 folders
test('a matrix of many parts finds the order in which nothing leads back, and says when a circle is too large to try every order', async () => {
  // Arrange: the record names the parts from the last to the first.
  const modules = Array.from({ length: 24 }, (_nothing, index) => ({
    label: `m${23 - index}`,
    paths: [`m${23 - index}/`],
  }))

  // Act
  const line = await drawn({ ...MATRIX, modules }, ringOf(24, false))
  const circle = await drawn({ ...MATRIX, modules }, ringOf(24, true))

  // Assert
  assert.match(tableOf(line)[1] ?? '', /^1 m0 /)
  assert.match(tableOf(line)[24] ?? '', /^24 m23 /)
  assert.match(line, /Nothing leads back/)
  assert.doesNotMatch(line, /too many to try every order/)
  assert.match(circle, /1 import leads back and closes a circle/)
  assert.match(
    circle,
    /These parts are too many to try every order: in another one, fewer imports may lead back\./,
  )
})

// Value: protects=the chat that names a folder without code, and the reader of an empty table; fails_when=a matrix with nothing to count is drawn; why_new=Cycle 0211; seam=an invented project
test('a matrix refuses a path without code it can count, a path named twice, and parts that import nothing from each other', async () => {
  // Act / Assert
  assert.deepEqual(
    refusalsOf(
      await drawn({
        ...MATRIX,
        modules: [
          { label: 'papers', paths: ['docs/', 'compose.yaml'] },
          { label: 'ui', paths: ['ui/', 'ui/'] },
        ],
      }),
    ),
    [
      '“who-imports” modules[0].paths[0]: “docs/” holds no JavaScript or TypeScript code of the source index but tests; this figure counts the imports of such code. A folder ends with “/”.',
      '“who-imports” modules[0].paths[1]: “compose.yaml” holds no JavaScript or TypeScript code of the source index but tests; this figure counts the imports of such code. A folder ends with “/”.',
      '“who-imports” modules[1].paths[1]: “ui/” stands twice.',
    ],
  )
  assert.deepEqual(
    refusalsOf(
      await drawn({
        ...MATRIX,
        modules: [
          { label: 'layout', paths: ['app/layout.tsx'] },
          { label: 'data', paths: ['lib/'] },
        ],
      }),
    ),
    [
      '“who-imports” modules: import nothing from each other; say that in a sentence.',
    ],
  )
})

// Value: protects=the reader who trusts “nothing leads back”; fails_when=imports Codebook could not follow are passed over in silence, or a chat is told to write that parts import nothing from each other; why_new=Cycle 0211; seam=an invented project that imports by a folder of its own configuration
test('a matrix follows an import from the folder of a configuration, and says no more than it could follow', async () => {
  // Arrange
  const manifest = { 'package.json': ['{ "dependencies": { "react": "19" } }'] }
  const record: ExplainerRecord = {
    ...MATRIX,
    modules: [
      { label: 'screens', paths: ['src/screens/'] },
      { label: 'parts', paths: ['src/parts/'] },
    ],
  }
  const drawnWith = (back: string, there = "import '../parts/button'") =>
    drawn(record, {
      ...manifest,
      'src/screens/home.tsx': ["import 'react'", there],
      'src/parts/button.tsx': [back],
    })

  // Act
  const byFolder = await drawnWith("import 'screens/home'")
  const lost = await drawnWith("import '@ui/home'")
  const nothing = await drawnWith("import '@ui/home'", "import '#parts'")

  // Assert
  assert.match(
    byFolder,
    /1 import leads back and closes a circle: parts → screens/,
  )
  assert.match(
    lost,
    /None of the imports Codebook could follow leads back; those it could not may\./,
  )
  assert.match(
    lost,
    /1 import could not be followed to a file \(src\/parts\/button\.tsx:1\)/,
  )
  assert.deepEqual(refusalsOf(nothing), [
    '“who-imports” modules: hold no import of each other that Codebook could follow, and 2 imports could not be followed to a file (src/parts/button.tsx:1, src/screens/home.tsx:2). So nothing is known of how they depend on each other; take another figure.',
  ])
})

// Value: protects=the same reader; fails_when=a package is counted as a file with a similar name, an import behind the mark of Windows is lost, or a file nobody can read is passed over in silence; why_new=Cycle 0211; seam=invented files
test('a matrix counts no package, misses no first line, and names a file it cannot read', async () => {
  // Act
  const html = await drawn(
    {
      ...MATRIX,
      modules: [
        { label: 'data', paths: ['prisma/'] },
        { label: 'code', paths: ['lib/'] },
      ],
    },
    {
      'package.json': ['{ "dependencies": { "@prisma/client": "7" } }'],
      'prisma/client.ts': ["import { PrismaClient } from '@prisma/client'"],
      'lib/a.ts': ["\uFEFFimport { db } from '../prisma/client'"],
      'lib/b.ts': ['function ('],
    },
  )

  // Assert
  assert.deepEqual(tableOf(html), [
    'from ↓ to → | 1 | 2 |',
    '1 code | | 1 |',
    '2 data | | |',
  ])
  assert.match(html, /1 file could not be read \(lib\/b\.ts\)\./)
})

// Value: protects=the same reader; fails_when=two parts of one name stand in the table; why_new=Cycle 0211 (“a → a” was said to close a circle); seam=an invented project
test('a matrix refuses two parts of one name', async () => {
  // Act / Assert
  assert.deepEqual(
    refusalsOf(await drawn(withValueAt(MATRIX, 'modules.1.label', 'pages'))),
    [
      '“who-imports” modules[1].label: “pages” stands twice; a reader could not tell the two apart.',
    ],
  )
})

// ---- UI → Code Map ----

// Value: protects=the learner who wants to change one spot of a screen; fails_when=an area shows the lines of another, or names no component; why_new=Cycle 0211; seam=an invented project
test('a code map draws areas inside areas and shows for each its component, its line and its code, as a sketch', async () => {
  // Act
  const html = await drawn(CODE_MAP)

  // Assert
  assert.deepEqual(
    linesOf(partOf(html, '<div class="xp-sketch"', '<div class="xp-below"')),
    [
      'List of topics',
      'List of books',
      'Title',
      'Lent or not',
      'A sketch made from the source, not a picture of the running app.',
    ],
  )
  assert.deepEqual(
    linesOf(partOf(html, 'data-panel="3"', '<p class="xp-still"')).slice(1),
    [
      'Lent or not is drawn by Cover: ui/cover.tsx:7',
      '<li>',
      '<b>{book.title}</b>',
      "<span>{book.isLent ? 'Lent' : 'On the shelf'}</span>",
      '</li>',
      ')',
      'Change both words here.',
    ],
  )
})

// Value: protects=the same learner; fails_when=an area stands in one that is not there, or ends where its file has no line; seam=an invented project
test('a code map refuses an area in one that comes later, and an end behind the last line of its file', async () => {
  // Arrange
  const wrong = withValueAt(
    withValueAt(CODE_MAP, 'areas.0.in', 'list'),
    'areas.1.endLine',
    16,
  )

  // Act / Assert
  assert.deepEqual(refusalsOf(await drawn(wrong)), [
    '“shelf-screen” areas[0].in: “list” is no id of an area before it.',
    '“shelf-screen” areas[1].endLine: must be a line from 7 to 15.',
  ])
})

// Value: protects=the learner who wants to change one spot of a screen; fails_when=a query or a handler is said to draw a spot, or the method render is named in place of its component; why_new=Cycle 0211; seam=invented files
test('a code map names the component that draws an area, and refuses a line that draws nothing without a reason', async () => {
  // Arrange
  const sources = {
    'board.tsx': [
      'export class Board extends Component {',
      '  render() {',
      '    return <ul>',
      '      <li>One</li>',
      '    </ul>',
      '  }',
      '  open() {',
      '    this.props.go()',
      '  }',
      '}',
    ],
    'db.ts': ['export const query = (text) => pool.query(text)'],
  }
  const mapOf = (inferred?: string): Promise<string> =>
    drawn(
      {
        ...CODE_MAP,
        areas: [
          {
            id: 'list',
            label: 'List',
            path: 'board.tsx',
            line: 3,
            has: '<ul>',
          },
          {
            id: 'field',
            label: 'List of topics',
            path: 'db.ts',
            line: 1,
            has: 'pool.query',
            ...(inferred && { inferred }),
          },
        ],
      },
      sources,
    )

  // Act
  const html = await mapOf('the query names the fields')

  // Assert
  assert.match(html, /<b>List<\/b> is drawn by <code>Board<\/code>/)
  assert.doesNotMatch(html, /List of topics<\/b> is drawn by/)
  assert.deepEqual(refusalsOf(await mapOf()), [
    '“shelf-screen” areas[1].line: no element of the page stands on db.ts:1. Cite the line that draws “List of topics”, or say in “inferred” how this one does.',
  ])
})

// ---- Semantic Zoom ----

// Value: protects=the reader who goes from the whole to the code; fails_when=a level does not say what it is inside of, an arrow is lost, or the way in leads to another level; why_new=Cycle 0211; seam=an invented project
test('a semantic zoom draws each level with its arrows and leads from the box that opens to the next one', async () => {
  // Act
  const html = await drawn(ZOOM)

  // Assert
  assert.deepEqual(
    linesOf(partOf(html, '<p class="xp-tabs"', 'data-panel="1"')),
    [
      '1 Use2 Running parts3 Code',
      'Use',
      'VisitorReasoning the page asks for no account',
      'chooses a topic',
      'Reading room look insidepackage.json:2',
    ],
  )
  assert.deepEqual(
    linesOf(partOf(html, 'data-panel="2"', '<p class="xp-still"')).slice(1, 4),
    [
      'Code: inside Next.js server',
      'lib/books.ts:6–12',
      'const MOST_BOOKS = 20',
    ],
  )
  assert.match(html, /data-go="2"><b>Next\.js server<\/b>/)
})

// Value: protects=the same reader; fails_when=an arrow that is reasoning, or one between two boxes that are no neighbours, is not told; why_new=Cycle 0211; seam=an invented project
test('a semantic zoom tells an arrow in words when its label cannot: past a box, or with a reason', async () => {
  // Arrange
  const [use, ...further] = ZOOM.levels as { boxes: object[] }[]
  const record = {
    ...ZOOM,
    levels: [
      {
        ...use,
        boxes: [
          ...(use?.boxes ?? []),
          { id: 'desk', label: 'Desk', inferred: 'somebody lends the books' },
        ],
        arrows: [
          { from: 'visitor', to: 'room', label: 'asks', inferred: 'its name' },
          { from: 'visitor', to: 'desk', label: 'lends', inferred: 'its name' },
        ],
      },
      ...further,
    ],
  }

  // Act
  const html = await drawn(record)

  // Assert
  assert.deepEqual(
    linesOf(partOf(html, '<ul class="xp-links"', 'data-panel="1"')),
    [
      'Visitor → Reading room: asksReasoning its name',
      'Visitor → Desk: lendsReasoning its name',
    ],
  )
})

// Value: protects=the same reader; fails_when=a level has no way further in, or the code at the end is of another file than the box it is said to be in; why_new=Cycle 0211; seam=an invented project
test('a semantic zoom refuses a level without a way in, and code of another file than the box it stands in', async () => {
  // Arrange
  const closed = JSON.parse(
    JSON.stringify(ZOOM).replace(
      '"label":"Reading room","opens":true',
      '"label":"Reading room"',
    ),
  ) as ExplainerRecord
  const elsewhere = withValueAt(ZOOM, 'levels.2.code.path', 'lib/db.ts')

  // Act / Assert
  assert.deepEqual(refusalsOf(await drawn(closed)), [
    '“from-far” levels[0].boxes: need one box with “opens”: the one the next level shows from inside.',
  ])
  assert.deepEqual(refusalsOf(await drawn(elsewhere)), [
    '“from-far” levels[2].code.endLine: must be a line from 6 to 8.',
    '“from-far” levels[2].code.path: is not the file of “Next.js server”, the box this level shows from inside: lib/books.ts.',
  ])
})

// Value: protects=the chat that corrects its record; fails_when=arrows in a level of code are refused with a sentence that ends in nothing; why_new=Cycle 0211; seam=an invented project
test('a semantic zoom refuses arrows in a level of code in words that help', async () => {
  // Act / Assert
  assert.deepEqual(
    refusalsOf(
      await drawn(
        withValueAt(ZOOM, 'levels.2.arrows', [
          { from: 'server', to: 'db', inferred: 'it asks' },
        ]),
      ),
    ),
    [
      '“from-far” levels[2].arrows: join boxes, and this level has none; leave them out.',
    ],
  )
})

// ---- What holds for the family ----

// Value: protects=the learner whose files hold secrets; fails_when=a figure shows a hidden value in its code or as a version, or repeats one in its words; why_new=Cycle 0211; seam=an invented project whose file of containers holds a password
test('a figure of the structure shows no hidden value of the files it reads', async () => {
  // Arrange
  const sources = {
    ...READING_ROOM,
    'compose.yaml': [
      'services:',
      '  books-db:',
      '    image: postgres:17',
      '    environment:',
      '      POSTGRES_PASSWORD: shelf-9-under-4',
    ],
  }

  // Act
  const html = await drawn(STACK, sources)
  const repeated = await drawn(
    withValueAt(STACK, 'parts.2.role', 'Opens with shelf-9-under-4'),
    sources,
  )

  // Assert
  assert.match(html, /POSTGRES_PASSWORD: \[masked\]/)
  assert.doesNotMatch(html, /shelf-9-under-4/)
  assert.match(
    repeated,
    /parts\[2\]\.role repeats a text that Codebook hides on line 5 of compose\.yaml/,
  )
})

// Value: protects=the learner whose older Codebook opens a Wiki with these figures; fails_when=the figures are drawn in a field an older version would read as its own; why_new=Cycle 0211; seam=none
test('a figure of the structure needs version 3 of the page’s field', async () => {
  // Act
  const outcome = await outcomeOf([MATRIX], {
    version: 2,
    sources: READING_ROOM,
  })

  // Assert
  assert.deepEqual(refusalsOf(outcome), [
    '“who-imports” kind: “dependency-structure-matrix” needs "version": 3 in explainers.',
  ])
})

// Value: protects=the learner on whose reader's origin the script runs; fails_when=the script builds anything but the buttons that stand in place of a printed text, or starts something by itself; why_new=Cycle 0211; seam=the script's text; surviving=what it does in a page (Reader DOM check)
test('the script of the structure figures builds nothing but buttons', async () => {
  // Arrange
  const { script } = await loadExplainerFamily('explainer-structure.mjs')

  // Act
  const text = script()

  // Assert
  assert.deepEqual(text.match(/createElement\([^)]*\)/g), [
    "createElement('button')",
  ])
  assert.doesNotMatch(text, /setInterval/)
})

// Value: protects=the reader who prints a page; fails_when=paper shows only the area, part or level that was chosen last; why_new=Cycle 0211; seam=the family's styles; surviving=how it looks on paper
test('on paper a figure of the structure shows every area, part and level', async () => {
  // Act
  const { styles } = await loadExplainerFamily('explainer-structure.mjs')

  // Assert
  assert.match(
    styles,
    /@media print\{\.codebook-explainer \.xp-below \.xp-panel\[hidden\]\{display:block!important\}/,
  )
})
