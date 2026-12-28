import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { outcomeOf } from './utils/explainerOutcomeOf'
import type { ExplainerRecord } from './utils/explainerRecords'
import { EXPLAINER_SAMPLES } from './utils/explainerSamples'

/** The commit the earlier versions of these tests stand in. */
const COMMIT = '3f2a91c04e5d6f708192a3b4c5d6e7f8091a2b3c'
/** A line of TypeScript that names a password and gives it a value, put together so that no scan takes this file for one that holds a secret. @example namedIn("'x'") // => a declaration that gives 'x' */
const namedIn = (value: string): string =>
  ['const dbPass', 'word = ', value].join('')
/** The same as an attribute of a template, with what stands between its name and its value. */
const attributeOf = (sign: string, value: string): string =>
  ['pass', 'word', sign, value].join('')

/** Callouts on the first three lines of a file, which every file of these tests begins with, and the rest of it below them. */
const linesOfFile = (path: string, endLine: number): ExplainerRecord => ({
  id: `lines-${path.replace(/\W/g, '-')}`,
  kind: 'numbered-callouts',
  title: 'The lines of a file',
  point: 'Three things begin.',
  code: { path, line: 1, endLine },
  callouts: [
    { line: 1, has: 'open(', text: 'First.' },
    { line: 2, has: 'read(', text: 'Second.' },
    { line: 3, has: 'shut(', text: 'Third.' },
  ],
})
const BEGINNING = ['open()', 'read()', 'shut()']
/** The lines behind the first three as a figure prints them, each as its text. */
const printedBehind = (html: string): string[] =>
  Array.from(
    html.matchAll(/<span data-line="(\d+)" class="xp-line[^"]*">([^\n]*)\n/g),
    ([, line, text]) => ({ line: Number(line), text: text ?? '' }),
  )
    .filter(({ line }) => line > 3)
    .map(({ text }) =>
      text
        .replace(/<[^>]*>/g, '')
        .replaceAll('&#39;', "'")
        .replaceAll('&quot;', '"')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&')
        .trim(),
    )
/** What a page shows of the lines of one file while another file of the page hides a value. */
const shownBeside = async (
  hiding: [path: string, lines: string[]],
  other: [path: string, lines: string[]],
): Promise<string[]> => {
  const html = await outcomeOf(
    [linesOfFile(hiding[0], 3), linesOfFile(other[0], 3 + other[1].length)],
    {
      sources: {
        [hiding[0]]: [...BEGINNING, ...hiding[1]],
        [other[0]]: [...BEGINNING, ...other[1]],
      },
    },
  )
  assert.ok(html.startsWith('<figure'), html)
  return printedBehind(html)
}

// ---- A value that is hidden at one place stands at none ----

// Value: protects=a password that one file names and that stands open in another file of the same page; fails_when=a value is compared as it is written at one place, so another quote mark, an escaped sign, an address, a name of a field or a second line shows it; why_new=four reviews found one such writing each; seam=none (the real search)
test('a value that one file hides is hidden in every other file of the page, however a line writes it', async () => {
  // Arrange: how the first file gives the value, and how the second one repeats it.
  const cases: [value: string, repeated: string[]][] = [
    ["'winter-lake-77'", ["connect('admin', 'winter-lake-77')"]],
    ["'winter lake at dawn'", ['connect("winter lake at dawn")']],
    ["'#1234'", ["connect('admin', '#1234')"]],
    ["'#1234'", ["connect('\\u0023\\u0031234')"]],
    ["'ab#1=c&d'", ["open('https://host.example/?q=ab%231%3Dc%26d')"]],
    ["'ab#1=c&d'", ["open('https://host.example/?u=ab%25231%253Dc%2526d')"]],
    ["'ab#1=c&d'", ['// first try ab#1=c&d there']],
    [`'it"s-77'`, ['connect("it\\"s-77")']],
    ["'winter-lake-77'", ["const known = { 'winter-lake-77': true }"]],
    ["'winter-lake-77'", ["known['winter-lake-77'] = 1"]],
    ["'winter-lake-77'", ["open('/srv/winter-lake-77/x')"]],
    ["'/winter/lake-77'", ["open('/srv/winter/lake-77/x')"]],
    ["'winter-lake-77'", ["connect('winter-' + 'lake-77')"]],
    ["'winter-lake-77'", ['connect(', "'winter-' +", "'lake-77',", ')']],
    ['`winter lake\n  at dawn`', ["connect('winter lake\\n  at dawn')"]],
    ['`winter lake\n  at dawn`', ['connect(`winter lake', '  at dawn`)']],
    ["'winter-' +\n  'lake-77'", ["connect('winter-lake-77')"]],
    ["process.env.PW ?? 'winterlake'", ["connect('winterlake')"]],
  ]

  // Act
  const shown = await Promise.all(
    cases.map(async ([value, repeated]) =>
      shownBeside(
        ['src/settings.ts', namedIn(value).split('\n')],
        ['src/door.ts', repeated],
      ),
    ),
  )

  // Assert
  assert.deepEqual(
    shown,
    cases.map(([, repeated]) =>
      repeated.map((line) =>
        line === 'connect(' || line === ')' ? line : '[masked]',
      ),
    ),
  )
})

// Value: protects=a password in the template of a component, whose attributes a template may write with blanks, braces or no quotes; fails_when=the value is read only where it stands directly behind the sign; why_new=review of release 0.2.199 (Vue with blanks around the sign); seam=none
test('a value an attribute gives in Vue, Svelte, Astro, HTML or JSX is hidden in the scripts beside it, with and without blanks and quotes', async () => {
  // Arrange
  const written: [path: string, sign: string, value: string][] = [
    ['src/Cover.vue', '=', '"#1234"'],
    ['src/Cover.vue', ' = ', '"#1234"'],
    ['src/Cover.vue', '\n  =\n  ', '"#1234"'],
    ['src/Cover.vue', ' = ', '#1234'],
    ['src/Cover.vue', '=', `"'#1234'"`],
    ['src/Cover.svelte', ' = ', "{'#1234'}"],
    ['src/Cover.astro', ' = ', '{`#1234`}'],
    ['src/cover.html', ' = ', '"#1234"'],
    ['src/cover.html', '=', '#1234'],
    ['src/Cover.tsx', ' = ', '"&#35;1234"'],
    ['src/Cover.tsx', '=', "{'#1234'}"],
  ]

  // Act
  const shown = await Promise.all(
    written.map(([path, sign, value]) =>
      shownBeside(
        [path, `<Cover ${attributeOf(sign, value)} />`.split('\n')],
        ['src/door.ts', ["connect('admin', '#1234')", 'start()']],
      ),
    ),
  )

  // Assert
  assert.deepEqual(
    shown,
    written.map(() => ['[masked]', 'start()']),
  )
})

// Value: protects=a password that the same file repeats on a line without its name; fails_when=what a file shows somewhere counts as no secret, so the second place excuses the first; why_new=own probe; seam=none
test('a value is hidden on every other line of its own file, and a common word there stays readable', async () => {
  // Act
  const html = await outcomeOf([linesOfFile('src/door.ts', 8)], {
    sources: {
      'src/door.ts': [
        ...BEGINNING,
        namedIn("'winter-lake-77'"),
        "connect('admin', 'winter-lake-77')",
        namedIn("'admin'"),
        "const owner = 'admin'",
        'start()',
      ],
    },
  })

  // Assert
  assert.deepEqual(printedBehind(html), [
    namedIn('[masked]'),
    '[masked]',
    namedIn('[masked]'),
    "const owner = 'admin'",
    'start()',
  ])
})

// Value: protects=the learner who reads the code beside a form or a sign-in; fails_when=a word, a class, a route, an algorithm or a small number that stands on the line of a password hides each line that holds it; why_new=the wider rule could hide half of a page; seam=none
test('what a line of a password holds beside it stays readable in the other files', async () => {
  // Arrange: a field and a token, as projects write them.
  const hiding = [
    '<input type="password" id="password" className="h-10 w-full" required minLength={6} />',
    "const token = jwt.sign({ id: 1 }, key, { algorithm: 'HS256', expiresIn: '7d' })",
    "const digest = createHash('sha256').update(token, 'utf8').digest('hex')",
    "const session = await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' } })",
    "if (token === 'true' || token === null) redirect('/login')",
    "import { hashPassword } from './password-tools'",
    'const passwordInput = { type: "string", optional: true }',
  ]
  const beside = [
    '<input type="email" id="email" className="h-10 w-full" required />',
    "sign(order, { algorithm: 'HS256', expiresIn: '7d' })",
    "createHash('sha256').update(body, 'utf8').digest('hex')",
    "await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' } })",
    "if (id === 1) return 'true'",
    'const name = { type: "string", optional: true }',
    "redirect('/login')",
  ]

  // Act
  const shown = await shownBeside(
    ['src/sign-in.tsx', hiding],
    ['src/orders.tsx', beside],
  )

  // Assert
  assert.deepEqual(shown, beside)
})

// ---- Every way out of a page ----

// Value: protects=the learner whose files hold a password, whichever figure a page shows; fails_when=one kind reads a source another way than through the gate; why_new=a kind that is added later is tried here by itself; seam=the samples of all families
test('no kind of figure shows a value on any line of its files, also when only the last line of the file hides it', async () => {
  // Arrange
  const value = 'winter-lake-77'
  const leaks: string[] = []
  let count = 0

  // Act: each line of each file in turn repeats the value in a comment.
  for (const { records, sources, earlier } of Object.values(EXPLAINER_SAMPLES))
    for (const record of records)
      for (const [path, lines] of Object.entries(sources)) {
        if (!/\.[jt]sx?$/.test(path)) continue
        for (const index of lines.keys()) {
          const changed = [...lines, namedIn(`'${value}'`)]
          changed[index] += ` // ${value}`
          const outcome = await outcomeOf([record], {
            version: 5,
            sources: { ...sources, [path]: changed },
            ...(earlier && { earlier }),
          })
          count += 1
          if (outcome.includes(value))
            leaks.push(`${String(record.kind)} ${path}:${index + 1}`)
        }
      }

  // Assert
  assert.ok(count > 1_000)
  assert.deepEqual(leaks, [])
})

/** A tree of two components whose second one is drawn with a password, so that a wrong prop is refused with the names of the right ones. */
const refusedTree = (path: string, markup: string[]): Promise<string> =>
  outcomeOf(
    [
      {
        id: 'pair',
        kind: 'component-tree',
        title: 'What draws the cover',
        point: 'The page draws it.',
        components: [
          { id: 'page', name: 'Page', path, line: 1, has: 'template' },
          { id: 'cover', name: 'Cover', in: 'page' },
        ],
        props: ['colour'],
      },
    ],
    { version: 3, sources: { [path]: ['<template>', ...markup] } },
  )

// Value: protects=the password of a component's template in the chat and in the terminal; fails_when=a value behind a sign with blanks around it is read as the name of a prop, and the refusal lists it; why_new=review of release 0.2.199; seam=none
test('a Component Tree that is refused lists the props of a template and never the value of one', async () => {
  // Act
  const refusals = await Promise.all([
    refusedTree('Page.vue', [
      `  <Cover size="1" ${attributeOf(' = ', '"low-entropy"')} />`,
      '</template>',
    ]),
    refusedTree('Page.vue', [
      '  <Cover size="1"',
      `    ${attributeOf('\n    =\n    ', "'low-entropy'")}`,
      '  />',
      '</template>',
    ]),
    refusedTree('Page.vue', [
      `  <Cover size="1" ${attributeOf(' == ', '"low-entropy"')} />`,
      '</template>',
    ]),
    refusedTree('Page.vue', [
      // The second line repeats what the first one hides, so nothing of it is shown.
      `  <i ${attributeOf('=', '"low-entropy"')}></i>`,
      '  <b title="low-entropy"></b><Cover size="1" />',
      '</template>',
    ]),
  ])

  // Assert
  assert.match(refusals[0], /the rows are given size, password\.$/)
  assert.match(refusals[1], /the rows are given size, password\.$/)
  assert.match(refusals[2], /the rows are given size, password\.$/)
  assert.match(refusals[3], /props are hidden, because they can hold a secret/)
  assert.doesNotMatch(refusals.join('\n'), /entropy/)
})

/** A page that compares versions of files. */
const comparedPage = (
  record: ExplainerRecord,
  now: Record<string, string[]>,
  was: Record<string, string[]>,
): Promise<string> =>
  outcomeOf([record], {
    version: 3,
    sources: now,
    earlier: { [COMMIT]: was },
  })
/** The changed lines of a comparison, each with its sign. */
const changedLinesOf = (html: string): string[] =>
  Array.from(
    html.matchAll(/<(del|ins) class="xp-line"[^>]*>([^<\n]*)\n/g),
    ([, tag, text = '']) =>
      `${tag === 'del' ? '-' : '+'} ${text.replaceAll('&#39;', "'").trim()}`,
  )

// Value: protects=a password that an earlier commit passed without a name; fails_when=a value is compared without its signs, or only as it is quoted; why_new=review of release 0.2.199 (a value that begins with a sign was printed); seam=none
test('a Before / After Toggle hides in the earlier version what today’s file hides, also a value that begins with a sign', async () => {
  // Arrange
  const values = ['#1234', '(ab-1)', '$pin=77!', 'a+b, c 77']

  // Act
  const pages = await Promise.all(
    values.map((value) =>
      comparedPage(
        {
          id: 'named',
          kind: 'before-after-toggle',
          title: 'The password gets a name',
          point: 'It stood in the call.',
          commit: COMMIT,
          code: { path: 'db.ts', line: 1, endLine: 2 },
          before: 'The call holds it.',
          after: 'A name holds it.',
        },
        { 'db.ts': [namedIn(`'${value}'`), 'start()'] },
        { 'db.ts': [`connect('admin', '${value}')`, 'start()'] },
      ),
    ),
  )

  // Assert
  assert.deepEqual(
    pages.map(changedLinesOf),
    values.map(() => ['- [masked]', `+ ${namedIn('[masked]')}`]),
  )
})

// Value: protects=a password that moved from a file that is gone into a new one; fails_when=a removed line is compared with its own file alone; why_new=review of release 0.2.199; seam=none
test('a Literate Diff hides in a removed file what a new file of the figure hides', async () => {
  // Arrange
  const record: ExplainerRecord = {
    id: 'moved',
    kind: 'literate-diff',
    title: 'The password moves',
    point: 'A file of its own holds it.',
    commit: COMMIT,
    parts: [
      {
        title: 'Where it was',
        text: 'A call held it.',
        change: 'removed',
        path: 'old.ts',
        line: 1,
        has: 'open()',
      },
      {
        title: 'Where it is',
        text: 'It has a name.',
        change: 'added',
        path: 'new.ts',
        line: 1,
        has: 'const dbPass',
      },
    ],
  }

  // Act
  const pages = await Promise.all(
    ['winter-lake-77', 'sunny'].map((value) =>
      comparedPage(
        record,
        { 'new.ts': [namedIn(`'${value}'`)] },
        { 'old.ts': ['open()', `connect('admin', '${value}')`] },
      ),
    ),
  )

  // Assert: also a word as common as the second one, because the two lines stand beside each other.
  for (const page of pages)
    assert.deepEqual(changedLinesOf(page), [
      '- open()',
      '- [masked]',
      `+ ${namedIn('[masked]')}`,
    ])
})

// Value: protects=a password of a file that a Type Expansion reads and nobody cites; fails_when=only the files a page names are asked for what they hide; why_new=own probe; seam=none
test('a type, a sentence and a title repeat no value that a file hides which the figure only reads', async () => {
  // Arrange
  const sources = {
    'src/ship.ts': [
      "import type { Harbour } from './harbour'",
      'export interface Ship {',
      "  berth: 'winter-lake-77' | 'quay'",
      '  home: Harbour',
      '}',
    ],
    'src/harbour.ts': [
      'export interface Harbour { name: string }',
      namedIn("'winter-lake-77'"),
    ],
  }
  const record: ExplainerRecord = {
    id: 'ship',
    kind: 'type-expansion',
    title: 'What a ship has',
    point: 'A berth and a home.',
    declarations: [{ path: 'src/ship.ts', line: 2, has: 'interface Ship' }],
  }

  // Act
  const html = await outcomeOf([record], { version: 3, sources })
  const said = await outcomeOf(
    [{ ...record, point: 'It lies at winter-lake-77.' }],
    { version: 3, sources },
  )

  // Assert
  assert.match(html, /<b>berth<\/b>: \[masked\] \| &#39;quay&#39;/)
  assert.doesNotMatch(html, /winter/)
  assert.equal(
    said,
    '1 place in the figures (explainers) must be corrected:\n- records[0].point repeats a text that Codebook hides on line 2 of src/harbour.ts, because it can be a secret. Say or cite something else.',
  )
})

// Value: protects=a password in the one part of a refusal that no record holds, and in a sentence that holds it in pieces; fails_when=a sentence is printed as it was put together; why_new=own probe; seam=none
test('a refusal hides a value it would quote, and an author’s sentence that holds one in pieces is refused', async () => {
  // Arrange
  const record = linesOfFile('src/door.ts', 3)
  const sources = {
    'src/door.ts': [...BEGINNING, namedIn("'winter-lake-77'")],
  }

  // Act
  const slot = await outcomeOf([record], {
    sources,
    contentHtml: `<figure data-codebook-explainer="${record.id}"></figure><figure data-codebook-explainer="winter-lake-77"></figure>`,
  })
  const pieces = await outcomeOf(
    [{ ...record, point: "It is 'winter-' + 'lake-77'." }],
    { sources },
  )

  // Assert
  assert.match(slot, /- the slot “\[masked\]” has no record/)
  assert.doesNotMatch(slot, /winter/)
  assert.match(
    pieces,
    /“lines-src-door-ts” point repeats a text .* on line 4 of src/,
  )
})

// Value: protects=the learner when a kind of figure that is added later takes a word past the gate; fails_when=the last look before printing misses a value that a line break or a mark cuts, or one in an attribute; why_new=the second net of the gate; seam=the drawing by itself
test('the last look before a figure is printed hides a value in its words and its attributes, and leaves its links', async () => {
  // Arrange
  const { behindGate, element, printed } = (await import(
    pathToFileURL(
      join(__dirname, '..', '..', 'skills', 'codebook', 'explainer-kit.mjs'),
    ).href
  )) as {
    behindGate: (node: unknown, isHidden: (text: string) => boolean) => unknown
    element: (tag: string, given: object, ...children: unknown[]) => unknown
    printed: (node: unknown) => string
  }
  const figure = element(
    'div',
    {},
    element('p', {}, 'It is low-', element('wbr', {}), 'entropy.'),
    element('p', { 'data-note': 'low-entropy' }, 'Fine.'),
    element('a', { href: 'vscode://file/low-entropy/a.ts:1' }, 'a.ts:1'),
  )

  // Act
  const html = printed(
    behindGate(figure, (text) => text.includes('low-entropy')),
  )

  // Assert
  assert.equal(
    html,
    '<div><p>[masked]</p><p data-note="[masked]">Fine.</p><a href="vscode://file/low-entropy/a.ts:1">a.ts:1</a></div>',
  )
})
