import assert from 'node:assert/strict'
import { test } from 'node:test'

import { outcomeOf } from './utils/explainerOutcomeOf'
import {
  loadExplainerModule,
  type ExplainerRecord,
} from './utils/explainerRecords'

type Sources = Record<string, string[]>
type Row = Record<string, unknown> & { name: string }

/** The words of a figure as a reader sees them, a row, an area or a sentence on each line, or the sentences of a refusal. */
const shownIn = (outcome: string): string[] => {
  if (!outcome.startsWith('<')) return outcome.split('\n- ').slice(1)
  const figure = outcome.replace(/<p class="xp-still"[^]*$/, '')
  return figure
    .slice(figure.search(/<ul|<ol|<div class="(?:xp-sketch|xr-type)"/))
    .replace(/<span class="sr-only">.*?<\/span>/g, '')
    .replace(/<(?:li|p|div)\b[^>]*>/g, '\n')
    .replace(/<[^>]*>/g, '')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&#39;', "'")
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}
const drawn = async (
  record: ExplainerRecord,
  sources: Sources,
): Promise<string[]> =>
  shownIn(await outcomeOf([record], { version: 3, sources }))

/** A tree of two rows: what a piece of code is, and below it what is looked for in it. */
const pairOf = (
  kind: 'call-tree' | 'component-tree',
  [above, below]: readonly [Row, Row],
  props?: string[],
): ExplainerRecord => ({
  id: 'pair',
  kind,
  title: 'Two rows',
  point: 'The first one uses the second one.',
  [kind === 'call-tree' ? 'calls' : 'components']: [
    { id: 'above', ...above },
    { id: 'below', in: 'above', ...below },
  ],
  ...(props && { props }),
})
const REACT_PROJECT: Sources = {
  'package.json': ['{ "dependencies": { "react": "19", "router": "7" } }'],
  'src/b.ts': ['export function load() {}'],
}
const LOAD: Row = {
  name: 'load',
  path: 'src/b.ts',
  line: 1,
  has: 'function load',
}
/** The row for `load` below `open`, which `src/a.tsx` declares, or its refusal. */
const loadBelowOpen = async (
  source: string[],
  { below = LOAD, files = {} }: { below?: Row; files?: Sources } = {},
): Promise<string> => {
  const line = source.findIndex((text) => /\bopen\b/.test(text)) + 1
  const shown = await drawn(
    pairOf('call-tree', [
      { name: 'open', path: 'src/a.tsx', line, has: 'open' },
      below,
    ]),
    { ...REACT_PROJECT, ...files, 'src/a.tsx': source },
  )
  return (shown.at(-1) ?? '').replace('“pair” calls[1].in: ', '')
}
const TAKING_LOAD = "import { load } from './b'"

// ---- What makes two names the same thing ----

// Value: protects=the reader of a Call Tree who asks what `stop()` does after `const stop = subscribe(load)`; fails_when=the result of any call is taken for the function that was handed to it, so the cleanup of a subscription is said to load; why_new=Codex review of release 0.2.199; seam=invented files
test('a call tree does not take what a call gives back for the function it was handed', async () => {
  // Arrange
  const callOf = (made: string): string[] => [
    "import { useCallback } from 'react'",
    TAKING_LOAD,
    `const run = ${made}`,
    'export function open() {',
    '  run()',
    '}',
  ]
  const asks =
    'src/a.tsx:5 calls “run”, and the code does not show that this is “load” of src/b.ts. If it is, say in “inferred” how you know it.'

  // Act / Assert
  assert.equal(
    await loadBelowOpen(
      [
        'function load() {}',
        'const stop = subscribe(load)',
        'export function open() {',
        '  stop()',
        '}',
      ],
      { below: { ...LOAD, path: 'src/a.tsx' } },
    ),
    'src/a.tsx:4 calls “stop”, and the code does not show that this is “load” of src/a.tsx. If it is, say in “inferred” how you know it.',
  )
  assert.equal(await loadBelowOpen(callOf('subscribe(load)')), asks)
  assert.equal(
    await loadBelowOpen(callOf('subscribe(function load() {})')),
    'no line of “open” (src/a.tsx:4–6) calls “load”. Name the row whose code does, or say in “inferred” how it comes there.',
  )
  // The list behind a function names what it uses, and is not what comes back.
  assert.match(
    await loadBelowOpen(callOf('useCallback(() => {}, [load])')),
    /^no line of “open”/,
  )
  // A reason settles what the code leaves open.
  assert.equal(
    await loadBelowOpen(callOf('subscribe(load)'), {
      below: { ...LOAD, inferred: 'subscribe gives its listener back' },
    }),
    'load src/b.ts:1 called on line 5Reasoning subscribe gives its listener back',
  )
})

// Value: protects=the same reader of ordinary React code; fails_when=a function behind `useCallback`, `bind`, a wrapper of a package or one of the project itself needs a reason, or a wrapper that never calls its argument passes; why_new=the repair of the test above; seam=invented files
test('a call tree still finds a function behind a wrapper that gives it back', async () => {
  // Arrange
  const callOf = (head: string, made: string): string[] => [
    head,
    TAKING_LOAD,
    `const run = ${made}`,
    'export function open() {',
    '  run()',
    '}',
  ]
  const files = {
    'src/cached.ts': [
      'export function cached(work) {',
      '  const known = new Map()',
      '  return (key) => known.get(key) ?? work(key)',
      '}',
      'export const withCount = (work) => {',
      '  work()',
      '  return () => 1',
      '}',
    ],
  }

  // Act / Assert
  for (const [head, made] of [
    ["import { useCallback } from 'react'", 'useCallback(load, [])'],
    ["import * as React from 'react'", 'React.useCallback(load, [])'],
    ["import { useCallback as keep } from 'react'", 'keep(load)'],
    ["import { withRouter } from 'router'", 'withRouter(load)'],
    ["import { styled } from 'looks'", 'styled(load)'],
    ["import styled from '@/theme'", 'styled(load)({ color: 1 })'],
    ["import { cached } from './cached'", 'cached(load)'],
    ["import 'react'", 'load.bind(null, 1)'],
  ] as const)
    assert.equal(
      await loadBelowOpen(callOf(head, made), { files }),
      'load src/b.ts:1 called on line 5',
      made,
    )
  assert.match(
    await loadBelowOpen(
      callOf("import { withCount } from '@/cached'", 'withCount(load)'),
      { files },
    ),
    /calls “run”, and the code does not show that this is “load”/,
  )
})

// Value: protects=the reader of a function whose variable holds one thing first and another later; fails_when=a name still means its first value after it got another one; why_new=Codex review of release 0.2.199; seam=invented files
test('a call tree asks for a reason where a name was given another value', async () => {
  // Arrange
  const body = (...lines: string[]): string[] => [
    TAKING_LOAD,
    'export function open(list) {',
    ...lines,
    '}',
  ]
  const asked =
    /^src\/a\.tsx:5 calls “(?:cb|api\.load)”, and the code does not show that this is “load” of src\/b\.ts/

  // Act / Assert
  for (const lines of [
    ['  let cb = load', '  cb = () => 42', '  cb()'],
    ['  let cb = load', '  ;[cb] = list', '  cb()'],
    ['  let cb = load', '  for (cb of list)', '    cb()'],
    ['  const api = { load }', '  api.load = list.pop()', '  api.load()'],
    ['  // One of two.', '  const cb = list ? load : list', '  cb()'],
    [
      '  const api = { load, ...list }',
      '  // Its load can be another.',
      '  api.load()',
    ],
  ])
    assert.match(await loadBelowOpen(body(...lines)), asked, lines.join('\n'))
  assert.equal(
    await loadBelowOpen(
      body('  let cb = load', '  if (!list) cb = other', '  cb()'),
      { below: { ...LOAD, inferred: 'a list is always given' } },
    ),
    'load src/b.ts:1 called on line 5Reasoning a list is always given',
  )
  // Emptied, or given the same once more, it still means what it did.
  assert.equal(
    await loadBelowOpen(
      body('  let cb = load', '  cb ??= load', '  cb()', '  cb = null'),
    ),
    'load src/b.ts:1 called on line 5',
  )
  // So does one that gets its first value later, and two that get each other's.
  for (const lines of [
    ['  let cb', '  cb = load', '  cb()'],
    ['  let cb = load, other = cb', '  cb = other', '  cb(); other = cb'],
  ])
    assert.equal(
      await loadBelowOpen(body(...lines)),
      'load src/b.ts:1 called on line 5',
      lines.join('\n'),
    )
})

// Value: protects=the reader of a class that binds its methods or gets its helpers in its constructor, as most do; fails_when=the line that sets a member makes every call on it a question; why_new=the repair of the test above; seam=an invented class
test('a call tree follows a member that its class sets by itself', async () => {
  // Arrange
  const source = [
    "import { Store } from './store'",
    'export class Page {',
    '  store: Store',
    '  constructor(store: Store) {',
    '    this.store = store',
    '    this.show = this.show.bind(this)',
    '  }',
    '  open() {',
    '    this.store.load()',
    '    this.show()',
    '  }',
    '  show() {}',
    '}',
  ]
  const files = {
    'src/store.ts': ['export class Store {', '  load() {}', '}'],
  }

  // Act / Assert
  assert.equal(
    await loadBelowOpen(source, {
      files,
      below: { ...LOAD, path: 'src/store.ts', line: 2, has: 'load()' },
    }),
    'load src/store.ts:2 called on line 9',
  )
  assert.equal(
    await loadBelowOpen(source, {
      files,
      below: { name: 'show', path: 'src/a.tsx', line: 12, has: 'show()' },
    }),
    'show src/a.tsx:12 called on line 10',
  )
})

// Value: protects=the reader of a class with a static and an instance method of one name; fails_when=a call on an instance is said to reach the static one, and the true row is refused; why_new=Codex review of release 0.2.199; seam=an invented class
test('a call tree keeps a static method and the method of an instance apart', async () => {
  // Arrange
  const files = {
    'src/store.ts': [
      'export class Base {',
      '  static load() {}',
      '  load() {}',
      '}',
      'export class Store extends Base {',
      '  static make() {',
      '    this.load()',
      '  }',
      '  open() {',
      '    this.load()',
      '    super.load()',
      '  }',
      '}',
    ],
  }
  const ofClass = { ...LOAD, path: 'src/store.ts', line: 2, has: 'static load' }
  const ofInstance = { ...LOAD, path: 'src/store.ts', line: 3, has: 'load()' }
  const calling = (call: string): string[] => [
    "import { Store } from './store'",
    'export function open() {',
    '  const store = new Store()',
    `  ${call}`,
    '}',
  ]
  const inStore = async (name: string, line: number, below: Row) =>
    (
      await drawn(
        pairOf('call-tree', [
          { name, path: 'src/store.ts', line, has: name },
          below,
        ]),
        files,
      )
    ).at(-1)

  // Act / Assert
  assert.equal(
    await loadBelowOpen(calling('store.load()'), { below: ofInstance, files }),
    'load src/store.ts:3 called on line 4',
  )
  assert.equal(
    await loadBelowOpen(calling('store.load()'), { below: ofClass, files }),
    'no line of “open” (src/a.tsx:2–5) calls “load” of src/store.ts; line 4 calls the one of src/store.ts:3. Name the row whose code does, or say in “inferred” how it comes there.',
  )
  assert.equal(
    await loadBelowOpen(calling('Store.load()'), { below: ofClass, files }),
    'load src/store.ts:2 called on line 4',
  )
  assert.equal(
    await inStore('make', 6, ofClass),
    'load src/store.ts:2 called on line 7',
  )
  assert.equal(
    await inStore('open', 9, ofInstance),
    'load src/store.ts:3 called on line 10',
  )
})

// ---- Whose call it is ----

// Value: protects=the learner who reads “open calls load”; fails_when=a call in a function that `open` only makes or gives back is drawn as one that `open` makes; why_new=Codex review of release 0.2.199; seam=invented files
test('a call tree asks who runs a function that the row above only makes', async () => {
  // Arrange
  const below = { ...LOAD, inferred: 'the button of the page runs it' }

  // Act / Assert
  assert.equal(
    await loadBelowOpen([
      TAKING_LOAD,
      'export function open() {',
      '  return () => load()',
      '}',
    ]),
    'src/a.tsx:3 calls “load” of src/b.ts in a function without a name, which “open” makes and does not run or hand to anything there. Say in “inferred” who runs it.',
  )
  assert.equal(
    await loadBelowOpen([
      TAKING_LOAD,
      'export function open() {',
      '  const later = () => load()',
      '  return { later }',
      '}',
    ]),
    'src/a.tsx:3 calls “load” of src/b.ts in “later”, which “open” makes and does not run or hand to anything there. Make “later” a row between them, or say in “inferred” who runs it.',
  )
  // A function is told by the name it is kept under, also behind a wrapper.
  assert.match(
    await loadBelowOpen([
      TAKING_LOAD,
      'export function open() {',
      '  const later = useCallback(() => load(), [])',
      '  return { later }',
      '}',
    ]),
    /^src\/a\.tsx:3 calls “load” of src\/b\.ts in “later”, which “open” makes/,
  )
  // Names that are given each other's value come to an end.
  assert.match(
    await loadBelowOpen([
      TAKING_LOAD,
      'export function open() {',
      '  let next = () => load()',
      '  const last = next',
      '  next = last',
      '}',
    ]),
    /^src\/a\.tsx:3 calls “load” of src\/b\.ts in “next”, which “open” makes/,
  )
  assert.equal(
    await loadBelowOpen(
      [
        TAKING_LOAD,
        'export const open = () => ({',
        '  later() {',
        '    load()',
        '  },',
        '})',
      ],
      { below },
    ),
    'load src/b.ts:1 called on line 4 in a function inside itReasoning the button of the page runs it',
  )
})

// Value: protects=the learner of ordinary React and array code; fails_when=a call in a callback needs a reason although the row above hands that callback to something right there, or the figure does not say that it does; why_new=the repair of the test above; seam=invented files
test('a call tree says what a function is handed to that makes the call', async () => {
  // Arrange
  const body = (...lines: string[]): string[] => [
    TAKING_LOAD,
    'export function open(rows) {',
    ...lines,
    '}',
  ]
  const cases: [words: string, lines: string[]][] = [
    ['called on line 3', ['  ;(async () => { await load() })()']],
    [
      'called on line 3',
      ['  const later = () => load()', '  if (rows) later()'],
    ],
    [
      'called on line 4 through a function it hands to map',
      ['  return rows.map((row) =>', '    load(row))'],
    ],
    [
      'called on line 3 through a function it hands to useEffect',
      ['  useEffect(() => { const run = async () => load(); run() }, [])'],
    ],
    [
      'called on line 3 through a function it hands to useEffect',
      ['  useEffect(() => () => load())'],
    ],
    [
      'called on line 3 through a function it hands to useQuery',
      ["  return useQuery({ queryKey: ['a'], queryFn: () => load() })"],
    ],
    [
      'called on line 3 through a function it hands on as onClick',
      ['  return <button onClick={() => load()}>Load</button>'],
    ],
    [
      'called on line 3 through a function it hands on as onSubmit',
      [
        '  const save = useCallback(() => load(), [])',
        '  return <form onSubmit={save} />',
      ],
    ],
    [
      'called on line 3 through a function it hands to useEffect',
      [
        '  const later = useCallback(() => load(), [])',
        '  useEffect(() => { later() }, [later])',
      ],
    ],
    [
      'called on line 3 through a function it hands on as onopen',
      ['  rows.onopen = () => load()'],
    ],
  ]

  // Act / Assert
  for (const [words, lines] of cases)
    assert.equal(
      await loadBelowOpen(body(...lines)),
      `load src/b.ts:1 ${words}`,
      lines.join('\n'),
    )
})

// Value: protects=the reader of a class, of a store or of a wrapped component as a row of its own; fails_when=what a method calls is no longer told of its class, or the code of `memo(() => …)` counts as a function somebody else runs; why_new=the repair above; seam=invented files
test('a call tree takes the functions of a class, an object and a wrapper for the row itself', async () => {
  // Arrange
  const sources = [
    ['export class open {', '  start() {', '    load()', '  }', '}'],
    ['export const open = {', '  start: () =>', '    load(),', '}'],
    ['export const open = cache(async () => {', '  await 1', '  load()', '})'],
  ]

  // Act / Assert
  for (const source of sources)
    assert.equal(
      await loadBelowOpen([TAKING_LOAD, ...source]),
      'load src/b.ts:1 called on line 4',
      source.join('\n'),
    )
  assert.equal(
    await loadBelowOpen([
      TAKING_LOAD,
      'export const open = create((set) => ({',
      '  start: () => load(),',
      '}))',
    ]),
    'load src/b.ts:1 called on line 3 through a function it hands to create',
  )
})

// Value: protects=the learner of a wrapper of components; fails_when=`withLayout(Page)` is said to draw what only the component it gives back draws; why_new=the same fault in a Component Tree; seam=an invented file
test('a component tree tells a component from the function that makes it', async () => {
  // Arrange
  const sources = {
    'a.tsx': [
      'export function withLayout(Page) {',
      '  return function Framed(props) {',
      '    return <Layout><Page {...props} /></Layout>',
      '  }',
      '}',
    ],
  }
  const treeOf = (name: string, line: number): Promise<string[]> =>
    drawn(
      pairOf('component-tree', [
        { name, path: 'a.tsx', line, has: name },
        { name: 'Layout' },
      ]),
      sources,
    )

  // Act / Assert
  assert.deepEqual(await treeOf('withLayout', 1), [
    '“pair” components[1].in: a.tsx:3 draws “Layout” in “Framed”, which “withLayout” makes and does not run or hand to anything there. Make “Framed” a row between them, or say in “inferred” who runs it.',
  ])
  assert.deepEqual(await treeOf('Framed', 2), [
    'Framed a.tsx:2',
    'Layout drawn on line 3',
  ])
})

// Value: protects=the learner whose project is written with Python or Go; fails_when=what the function a decorator gives back calls is said to be called by the decorator, or a function that is registered or run there needs a reason; why_new=the same fault where no parser reads; seam=invented files
test('a call tree asks who runs a function inside another one in Python and Go', async () => {
  // Arrange
  const sources = {
    'app.py': [
      'def load():',
      '    return 1',
      'def timed(run):',
      '    @wraps(run)',
      '    def wrapper():',
      '        load()',
      '    return wrapper',
      'def start():',
      '    def helper():',
      '        load()',
      '    helper()',
      'def create_app():',
      '    @app.route("/")',
      '    def index():',
      '        load()',
      '    return app',
    ],
    'app.go': [
      'func load() {}',
      'func handler() func() {',
      '\treturn func() {',
      '\t\tload()',
      '\t}',
      '}',
    ],
  }
  const rowOf = async (name: string, path: string, line: number) =>
    (
      await drawn(
        pairOf('call-tree', [
          { name, path, line, has: name },
          { name: 'load', path, line: 1, has: 'load' },
        ]),
        sources,
      )
    ).at(-1)

  // Act / Assert
  assert.equal(
    await rowOf('timed', 'app.py', 3),
    '“pair” calls[1].in: app.py:6 calls “load” of app.py in “wrapper”, which “timed” makes and does not run or hand to anything there. Make “wrapper” a row between them, or say in “inferred” who runs it.',
  )
  assert.equal(
    await rowOf('start', 'app.py', 8),
    'load app.py:1 called on line 10',
  )
  assert.equal(
    await rowOf('create_app', 'app.py', 12),
    'load app.py:1 called on line 15',
  )
  assert.match(
    (await rowOf('handler', 'app.go', 2)) ?? '',
    /app\.go:4 calls “load” of app\.go in a function without a name/,
  )
})

// ---- What a pattern takes ----

// Value: protects=the reader of a Call Tree and of a Dependency Structure Matrix; fails_when=a call or a module in the calculated name of a pattern is not seen, or a name taken from a part of an object is taken from the whole; why_new=Codex review of release 0.2.199; seam=invented files
test('a call and a module in the calculated name of a pattern are seen', async () => {
  // Arrange
  const nested = [
    "import { api } from './api'",
    'export function open() {',
    '  const { films: { load } } = api',
    '  load()',
    '}',
  ]
  const files = {
    'src/api.ts': [
      'export const api = {',
      '  load() {},',
      '  films: {',
      '    load() {},',
      '  },',
      '}',
    ],
  }

  // Act
  const called = await loadBelowOpen([
    TAKING_LOAD,
    'export function open(dict) {',
    '  const { [load()]: data } = dict',
    '  return data',
    '}',
  ])
  const matrix = await outcomeOf(
    [
      {
        id: 'who',
        kind: 'dependency-structure-matrix',
        title: 'Who imports whom',
        point: 'The page takes the keys.',
        modules: [
          { label: 'page', paths: ['page/'] },
          { label: 'keys', paths: ['keys/'] },
        ],
      },
    ],
    {
      version: 3,
      sources: {
        'page/a.js': [
          "const { [require('../keys/names').first]: data } = dict",
        ],
        'keys/names.js': ["exports.first = 'a'"],
      },
    },
  )

  // Assert
  assert.equal(called, 'load src/b.ts:1 called on line 3')
  assert.match(matrix, /page\/a\.js:1/)
  assert.equal(
    await loadBelowOpen(nested, {
      files,
      below: { ...LOAD, path: 'src/api.ts', line: 4, has: 'load()' },
    }),
    'load src/api.ts:4 called on line 4',
  )
  assert.match(
    await loadBelowOpen(nested, {
      files,
      below: { ...LOAD, path: 'src/api.ts', line: 2, has: 'load()' },
    }),
    /line 4 calls the one of src\/api\.ts:4/,
  )
})

// ---- Component Tree: names of props and tags ----

// Value: protects=the learner who follows a prop; fails_when=`userID` counts as `userId` in a language that tells them apart, or Vue's `page-size` no longer counts as `pageSize`; why_new=Codex review of release 0.2.199; seam=invented components
test('a component tree follows a prop only by the name its language takes for it', async () => {
  // Arrange
  const treeOf = async (
    path: string,
    source: string[],
    prop: string,
  ): Promise<string> =>
    (
      await drawn(
        pairOf(
          'component-tree',
          [
            { name: 'Page', path, line: 1, has: source[0]!.slice(0, 8) },
            { name: 'List' },
          ],
          [prop],
        ),
        { [path]: source },
      )
    ).at(-1) ?? ''
  const page = ['export const Page = () => <List userID={2} page-size={3} />']

  // Act / Assert
  assert.equal(
    await treeOf('Page.tsx', page, 'userId'),
    '“pair” props[0]: no row is given “userId” by its name; the rows are given userID, page-size.',
  )
  assert.match(await treeOf('Page.tsx', page, 'pageSize'), /no row is given/)
  assert.equal(
    await treeOf('Page.tsx', page, 'userID'),
    'userID: Page gives it to List on line 1.',
  )
  assert.match(
    await treeOf('Page.svelte', ['<List userID={2} />'], 'userId'),
    /no row is given/,
  )
  const template = ['<template><List :page-size="2" userID="3" /></template>']
  assert.equal(
    await treeOf('Page.vue', template, 'pageSize'),
    'pageSize: Page gives it to List on line 1.',
  )
  assert.match(await treeOf('Page.vue', template, 'userId'), /no row is given/)
})

// Value: protects=the learner whose project is written with Svelte or Astro; fails_when=`<book-cover>`, an element of the browser there, is said to draw the component BookCover as it does in Vue; why_new=the same fault for tags; seam=invented components
test('a component tree takes a tag with a dash for a component in Vue alone', async () => {
  // Arrange
  const treeOf = async (extension: string): Promise<string> =>
    (
      await drawn(
        pairOf('component-tree', [
          {
            name: 'Shelf',
            path: `Shelf.${extension}`,
            line: 1,
            has: '<script',
          },
          {
            name: 'BookCover',
            path: `BookCover.${extension}`,
            line: 1,
            has: 'One',
          },
        ]),
        {
          [`Shelf.${extension}`]: [
            '<script setup>',
            `import BookCover from './BookCover.${extension}'`,
            '</script>',
            '<template><book-cover /></template>',
          ],
          [`BookCover.${extension}`]: ['<template><b>One</b></template>'],
        },
      )
    ).at(-1) ?? ''

  // Act / Assert
  assert.match(await treeOf('vue'), /drawn on Shelf\.vue:4|drawn on line 4/)
  assert.match(
    await treeOf('svelte'),
    /no line of “Shelf” .* draws “BookCover”/,
  )
})

// ---- UI → Code Map ----

// Value: protects=the learner who wants to change one spot of a screen; fails_when=a comment, a rule of a style or a block of notes in a component is said to draw it; why_new=Codex review of release 0.2.199 (every line outside a script counted); seam=invented components
test('a code map takes only what a template or an element holds for a line that draws', async () => {
  // Arrange
  const vue = [
    '<script setup>',
    'const size = 1',
    '</script>',
    '<template>',
    '  <!-- the board -->',
    '  <ul>',
    '    <li>One</li>',
    '  </ul>',
    '</template>',
    '<style>',
    '.board { color: red }',
    '</style>',
    '<docs>',
    '<Board />',
    '</docs>',
  ]
  const tsx = [
    'export const Board = () => (',
    '  <ul>',
    '    {/* the board */}',
    '    <li>One</li>',
    '  </ul>',
    ')',
  ]
  const svelte = ['{#if open}', '  {title}', '{/if}', '<style>b {}</style>']
  const astro = ['---', 'const a = 1', '---', '{/* the board */}', '<b>One</b>']
  const sources = {
    'Board.vue': vue,
    'board.tsx': tsx,
    'Board.svelte': svelte,
    'Board.astro': astro,
  }
  const isTaken = async (
    path: keyof typeof sources,
    line: number,
  ): Promise<boolean> => {
    const has = sources[path][line - 1]!.trim()
    const shown = await drawn(
      {
        id: 'screen',
        kind: 'ui-to-code-map',
        title: 'The board',
        point: 'One list.',
        areas: [
          { id: 'spot', label: 'Spot', path, line, has },
          { id: 'item', label: 'Item', path: 'board.tsx', line: 4, has: 'One' },
        ],
      },
      sources,
    )
    if (shown[0]?.includes('no element of the page stands on')) return false
    assert.deepEqual(shown.slice(0, 2), ['Spot', 'Item'], shown[0])
    return true
  }

  // Act / Assert
  for (const [path, line, isDrawn] of [
    ['Board.vue', 2, false],
    ['Board.vue', 5, false],
    ['Board.vue', 7, true],
    ['Board.vue', 11, false],
    ['Board.vue', 14, false],
    ['board.tsx', 3, false],
    ['board.tsx', 4, true],
    ['Board.svelte', 1, true],
    ['Board.svelte', 2, true],
    ['Board.svelte', 4, false],
    ['Board.astro', 2, false],
    ['Board.astro', 4, false],
    ['Board.astro', 5, true],
  ] as const)
    assert.equal(await isTaken(path, line), isDrawn, `${path}:${line}`)
})

// ---- Type Expansion ----

const typesOf = (
  declarations: readonly (readonly [path: string, line: number, has: string])[],
): ExplainerRecord => ({
  id: 'type',
  kind: 'type-expansion',
  title: 'One type',
  point: 'It has these fields.',
  declarations: declarations.map(([path, line, has]) => ({ path, line, has })),
})

// Value: protects=the reader of a type that names one of a package; fails_when=the type opens into one of the project whose file has a similar path; why_new=Codex review of release 0.2.199; seam=an invented project with a folder called prisma
test('Type Expansion opens no type of a package into a file with a similar path', async () => {
  // Arrange
  const sources = {
    'src/a.ts': [
      "import { User as Person } from '@prisma/client'",
      'export type Row = { by: Person; at: Date }',
    ],
    'src/prisma/client.ts': ['export interface User { id: string }'],
  }
  const record = typesOf([
    ['src/a.ts', 2, 'type Row'],
    ['src/prisma/client.ts', 1, 'interface User'],
  ])

  // Act
  const ofPackage = await drawn(record, {
    ...sources,
    'package.json': ['{ "dependencies": { "@prisma/client": "6" } }'],
  })
  const ofProject = await drawn(record, {
    ...sources,
    'package.json': ['{ "dependencies": { "react": "19" } }'],
  })

  // Assert
  assert.deepEqual(ofPackage, [
    '“type” declarations[1]: no field on the way from “Row” leads to this “User”, so nobody can open it; take it out.',
  ])
  assert.ok(ofProject.includes('User src/prisma/client.ts:1'), ofProject[0])
})

// Value: protects=the chat that shows a class with a base class; fails_when=the base is asked for when it is left out and refused when it is cited, because it gives functions alone, nothing, or what nobody can read; why_new=Codex review of release 0.2.199; seam=invented classes
test('Type Expansion takes the base of a class that gives it no field', async () => {
  // Arrange
  const drawnWith = (base: string): Promise<string[]> =>
    drawn(
      typesOf([
        ['src/a.ts', 2, 'class A'],
        ['src/h.ts', 1, 'Handler'],
      ]),
      {
        'src/a.ts': [
          "import { Handler } from './h'",
          'export class A extends Handler { id = 1; at = 2; open(): void {} }',
        ],
        'src/h.ts': [base],
      },
    )
  const own = ['A src/a.ts:2', 'id line 2', 'at line 2', 'and a function: open']

  // Act / Assert
  assert.deepEqual(await drawnWith('export class Handler { run(): void {} }'), [
    ...own,
    'and a function from Handler: run',
  ])
  assert.deepEqual(await drawnWith('export class Handler {}'), own)
  assert.deepEqual(
    await drawnWith('export type Handler = Awaited<typeof load>'),
    [...own, 'and what Handler has, which this figure does not read'],
  )
})

// Value: protects=the reader of a crate in which two modules have a type of one name; fails_when=a name opens into the type of another module than its `use` names, or a `use` in a comment opens one; why_new=Codex review of release 0.2.199 (every cited file with that name counted); seam=an invented crate
test('Type Expansion follows the module path of a Rust use', async () => {
  // Arrange
  const crate = (head: string[]): Sources => ({
    'src/lib.rs': ['mod user;', 'mod group;', 'pub use user::Row;'],
    'src/user.rs': ['pub struct Row { name: String }'],
    'src/group.rs': ['pub struct Row { id: u8 }'],
    'src/models/mod.rs': ['mod user;', 'pub use user::*;'],
    'src/models/user.rs': ['pub struct Row { from: String }'],
    'src/a.rs': [...head, 'pub struct Page { rows: Vec<Row>, size: u8 }'],
  })
  const opened = async (head: string, path: string): Promise<boolean> => {
    const shown = await drawn(
      typesOf([
        ['src/a.rs', 2, 'struct Page'],
        [path, 1, 'struct Row'],
      ]),
      crate([head]),
    )
    const isOpen = shown.includes(`Row ${path}:1`)
    assert.ok(isOpen || shown[0]?.includes('no field on the way'), shown[0])
    return isOpen
  }

  // Act / Assert
  for (const [head, path] of [
    ['use crate::user::Row;', 'src/user.rs'],
    ['use crate::{group::{self, Row}};', 'src/group.rs'],
    ['use super::group::*;', 'src/group.rs'],
    // `lib.rs` and `models/mod.rs` hand on what their own modules declare.
    ['use crate::Row;', 'src/user.rs'],
    ['use crate::models::Row;', 'src/models/user.rs'],
  ] as const)
    for (const file of ['src/user.rs', 'src/group.rs', 'src/models/user.rs'])
      assert.equal(await opened(head, file), file === path, `${head} ${file}`)
  for (const head of ['// use crate::group::Row;', 'use other::group::Row;'])
    assert.equal(await opened(head, 'src/group.rs'), false, head)
})

// Value: protects=the same reader; fails_when=a type of `mod tests` stands for one of the file, or the tests of a file cannot open its own types; why_new=the repair above; seam=an invented source
test('Type Expansion tells the types of a module inside a Rust file from those around it', async () => {
  // Arrange
  const lines = [
    'use crate::user::Row;',
    'pub struct Page { rows: Vec<Row>, size: u8 }',
    'pub struct Door { width: u8 }',
    'mod tests {',
    '    use super::*;',
    '    struct Row { fake: u8 }',
    '    struct Case { door: Door, row: Row }',
    '}',
  ]
  const sources = {
    'src/lib.rs': ['mod a;', 'mod user;'],
    'src/user.rs': ['pub struct Row { name: String }'],
    'src/a.rs': lines,
  }

  // Act
  const page = await drawn(
    typesOf([
      ['src/a.rs', 2, 'struct Page'],
      ['src/user.rs', 1, 'struct Row'],
    ]),
    sources,
  )
  const ofTests = await drawn(
    typesOf([['src/a.rs', 7, 'struct Case']]),
    sources,
  )

  // Assert
  assert.ok(page.includes('Row src/user.rs:1'), page[0])
  assert.ok(ofTests.includes('Door src/a.rs:3'), ofTests[0])
  assert.ok(ofTests.includes('Row src/a.rs:6'))
})

// Value: protects=the reader of a published page of a Rust project, where Codebook reads only the files a figure asks for; fails_when=the file that hands a type on is not asked for, so a true record is refused there alone; why_new=the repair above; seam=what the publisher asks before it draws
test('Type Expansion asks for the files a Rust type can be handed on by', async () => {
  // Arrange
  const { explainerPathsOf } = (await loadExplainerModule()) as unknown as {
    explainerPathsOf: (
      page: { explainers: unknown },
      paths: readonly string[],
    ) => string[]
  }
  const record = typesOf([['src/a.rs', 2, 'struct Page']])

  // Act
  const asked = explainerPathsOf(
    { explainers: { version: 3, records: [record] } },
    ['src/a.rs', 'src/lib.rs', 'src/user.rs', 'src/a.ts', 'README.md'],
  )

  // Assert
  assert.deepEqual(asked.toSorted(), ['src/a.rs', 'src/lib.rs', 'src/user.rs'])
})
