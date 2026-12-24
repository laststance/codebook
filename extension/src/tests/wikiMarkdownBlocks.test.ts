import assert from 'node:assert/strict'
import { test } from 'node:test'

import { wikiMarkdownBlocks, type WikiBlock } from '../utils/wikiMarkdownBlocks'

import { textOfBlocks } from './utils/textOfBlocks'

const LINK = {
  label: 'rows.ts:21',
  title: 'src/rows.ts:21',
  uri: 'vscode://laststance.codebook/source?line=21',
}
const blocksOf = (text: string): WikiBlock[] =>
  wikiMarkdownBlocks(text, (mark) => (mark === 'S1:21' ? LINK : undefined))

// Bug: an answer showed its Markdown signs instead of what they mean.
test('the paragraphs, headings, lists, quotes, tables and code of an answer are read, with the citation beside its sentence', () => {
  // Arrange
  const answer = [
    '## Where it is decided',
    'It is **five** rows, `OUTPUT_ROWS` [[S1:21]], and *not* three.',
    'The next line.',
    '',
    '1. Read the file',
    '2. Cut it:',
    '   - by rows',
    '   - by **width**',
    '',
    '> A comment says `3`.',
    '',
    '| Name | Value |',
    '| --- | :-: |',
    '| ROWS | 5 [[S1:21]] |',
    '',
    '```ts',
    'const ROWS = 5 // **not bold**',
    '',
    'show(ROWS)',
    '```',
  ].join('\n')

  // Act
  const blocks = blocksOf(answer)

  // Assert
  assert.deepEqual(blocks, [
    {
      kind: 'heading',
      level: 2,
      spans: [{ text: 'Where it is decided' }],
    },
    {
      kind: 'paragraph',
      spans: [
        { text: 'It is ' },
        { text: 'five', isStrong: true },
        { text: ' rows, ' },
        { text: 'OUTPUT_ROWS', isCode: true },
        { text: ' ' },
        { citation: LINK },
        { text: ', and ' },
        { text: 'not', isEmphasis: true },
        { text: ' three.\nThe next line.' },
      ],
    },
    {
      kind: 'list',
      start: 1,
      items: [
        [{ kind: 'paragraph', spans: [{ text: 'Read the file' }] }],
        [
          { kind: 'paragraph', spans: [{ text: 'Cut it:' }] },
          {
            kind: 'list',
            items: [
              [{ kind: 'paragraph', spans: [{ text: 'by rows' }] }],
              [
                {
                  kind: 'paragraph',
                  spans: [{ text: 'by ' }, { text: 'width', isStrong: true }],
                },
              ],
            ],
          },
        ],
      ],
    },
    {
      kind: 'quote',
      blocks: [
        {
          kind: 'paragraph',
          spans: [
            { text: 'A comment says ' },
            { text: '3', isCode: true },
            { text: '.' },
          ],
        },
      ],
    },
    {
      kind: 'table',
      header: [[{ text: 'Name' }], [{ text: 'Value' }]],
      rows: [[[{ text: 'ROWS' }], [{ text: '5 ' }, { citation: LINK }]]],
    },
    {
      kind: 'code',
      text: 'const ROWS = 5 // **not bold**\n\nshow(ROWS)',
    },
  ])
})

// Bug: markup in an answer, which a source file can plant, must stay text: no element, no link and no image of its own.
test('HTML, links, images and marks without a citation stay the text they are', () => {
  // Arrange
  const answer = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[x](javascript:alert(1)) and ![y](https://evil.example/a.png)',
    'See [[S9:4]] and https://evil.example.',
  ]

  // Act
  const blocks = blocksOf(answer.join('\n\n'))

  // Assert
  assert.deepEqual(
    blocks,
    answer.map((text) => ({ kind: 'paragraph', spans: [{ text }] })),
  )
})

// Bug: names of code lost their underscores and asterisks, or turned the rest of a line bold.
test('signs inside names, sums and unfinished styles stay text', () => {
  // Arrange
  const lines = [
    'snake_case_name and __dirname',
    'a * b * c and 2*3*4',
    '**not closed',
    'an `unclosed name',
    '***',
    '5 \\* 3 and \\`x\\`',
    '日本語の**強調**です',
  ]

  // Act
  const texts = lines.map((line) => textOfBlocks(blocksOf(line)))
  const styled = lines.map((line) =>
    /isStrong|isEmphasis|isCode/.test(JSON.stringify(blocksOf(line))),
  )

  // Assert
  assert.deepEqual(texts, [
    'snake_case_name and __dirname',
    'a * b * c and 2*3*4',
    '**not closed',
    'an `unclosed name',
    '',
    '5 * 3 and `x`',
    '日本語の強調です',
  ])
  assert.deepEqual(styled, [false, false, false, false, false, false, true])
})

// Bug: a mark inside code was shown as code, although it is the answer's own sign.
test('a mark inside code goes, and code whose end did not come yet is shown as code', () => {
  // Act
  const blocks = blocksOf(
    'Use `ROWS [[S1:21]]`:\n\n```\nshow() [[S1:21]]\nnext(',
  )

  // Assert
  assert.deepEqual(blocks, [
    {
      kind: 'paragraph',
      spans: [{ text: 'Use ' }, { text: 'ROWS', isCode: true }, { text: ':' }],
    },
    { kind: 'code', text: 'show() \nnext(' },
  ])
})

// Bug: a text of nothing but signs took a parser that looks ahead for each of them minutes, on the thread every extension of the window shares.
test('twelve thousand characters of any sign are read at once', () => {
  // Arrange
  const parts = [
    '*',
    '**a',
    '_',
    '_a ',
    '`',
    '``a`',
    '[',
    '[[S1:',
    '>',
    '> ',
    '- ',
    '1. ',
    '|',
    '|-',
    '#',
    '# ',
    '\\',
    '\n',
    '\n- ',
    '\n> ',
    '\n|a|\n|-',
    '\n```\n',
    ' *a',
    '~~~\n',
    '- - ',
    '\n  - ',
  ]

  // Act
  const slowest = parts
    .map((part) => {
      const text = part.repeat(Math.ceil(12_000 / part.length))
      const startedAt = performance.now()
      blocksOf(text)
      return { part, elapsedMs: performance.now() - startedAt }
    })
    .toSorted((first, second) => second.elapsedMs - first.elapsedMs)[0]!

  // Assert
  assert.ok(
    slowest.elapsedMs < 500,
    `${JSON.stringify(slowest.part)} took ${Math.round(slowest.elapsedMs)} ms`,
  )
})
