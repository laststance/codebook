import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  citationOf,
  lineOfCitation,
  pageOf,
  withHeadingIds,
} from '../../skills/codebook/wiki-draft.mjs'

/** A file whose lines show everything they hold. */
const openFile = (...lines) => ({ raw: lines, shown: lines })
const QUEUE = openFile(
  'export function send(change) {',
  '  waiting.push(change)',
  '}',
  'export function flush() {',
  '  post(waiting)',
  '}',
)

// Value: protects=a link opens the line that it speaks of, though the chat miscounted or the file grew; fails_when=the number of the chat is taken where the words stand on another line
test('a citation opens the line that holds its words, whatever number stands beside them', () => {
  // Act / Assert
  const words = 'export function flush'
  assert.deepEqual(lineOfCitation({ path: 'q.ts', has: words }, QUEUE), {
    line: 4,
  })
  assert.deepEqual(
    lineOfCitation({ path: 'q.ts', line: 2, has: words }, QUEUE),
    { line: 4 },
  )
  // Spaces at the edge of the words say nothing.
  assert.deepEqual(
    lineOfCitation({ path: 'q.ts', has: '  waiting.push(change)  ' }, QUEUE),
    { line: 2 },
  )
})

// Value: protects=the chat can repair a citation from the answer alone; fails_when=one of several lines is taken silently, or the answer does not name them
test('words that stand on several lines need the number of one of them, and the answer names the lines', () => {
  // Act
  const without = lineOfCitation({ path: 'q.ts', has: 'waiting' }, QUEUE)
  const wrong = lineOfCitation({ path: 'q.ts', line: 3, has: 'waiting' }, QUEUE)
  const right = lineOfCitation({ path: 'q.ts', line: 5, has: 'waiting' }, QUEUE)

  // Assert
  assert.match(without.problem, /on the lines 2, 5\./)
  assert.match(wrong.problem, /on the lines 2, 5\./)
  assert.deepEqual(right, { line: 5 })
})

// Value: protects=a sentence whose proof does not exist is noticed; fails_when=a link opens a line without the words
test('words that stand nowhere are refused with the line that comes nearest', () => {
  assert.match(
    lineOfCitation({ path: 'q.ts', has: 'return post(waiting)' }, QUEUE)
      .problem,
    /no line with .*Line 5 comes nearest: “post\(waiting\)”/,
  )
  assert.match(
    lineOfCitation({ path: 'q.ts', line: 2 }, QUEUE).problem,
    /needs words that stand on the line.*Line 2 is “waiting\.push\(change\)”/,
  )
})

// Value: protects=no secret of the project reaches a chat's answer through a refusal; fails_when=the text of a hidden line, or that it holds the guessed words at a named line, stands in the answer
test('a hidden line is never cited, and the answer does not tell its text', () => {
  // Arrange
  const source = {
    raw: [
      'const url = "https://example.com"',
      'const key = "kept-apart-value"',
    ],
    shown: ['const url = "https://example.com"', 'const key = ••••••'],
  }

  // Act
  const answers = [
    lineOfCitation({ path: 'env.ts', has: 'kept-apart-value' }, source),
    lineOfCitation({ path: 'env.ts', line: 2, has: 'const key =' }, source),
    lineOfCitation({ path: 'env.ts', line: 2 }, source),
  ]

  // Assert
  assert.match(answers[0].problem, /hides the line that holds these words/)
  assert.deepEqual(answers[1], { line: 2 })
  assert.equal(JSON.stringify(answers).includes('kept-apart'), false)
})

// Value: protects=a page of the Wiki and a file of the same name in the repository stay apart; fails_when=a link between pages turns into a link to the source, or a name with a mark in it is cut
test('only an address with the prefix cites the source, and the longest file name that exists is taken', () => {
  // Arrange
  const files = new Set(['index.html', 'docs/c#.md', 'docs/c', 'a:7', 'ü b.ts'])
  const has = (path) => files.has(path)

  // Act / Assert
  assert.equal(citationOf('index.html', has), undefined)
  assert.equal(citationOf('guide.html#send', has), undefined)
  assert.deepEqual(citationOf('source:index.html#<main>', has), {
    path: 'index.html',
    has: '<main>',
  })
  assert.deepEqual(citationOf('source:docs/c#.md:3#Records', has), {
    path: 'docs/c#.md',
    line: 3,
    has: 'Records',
  })
  assert.deepEqual(citationOf('source:a:7#seven', has), {
    path: 'a:7',
    has: 'seven',
  })
  assert.deepEqual(citationOf('source:%C3%BC%20b.ts#x%20=%201', has), {
    path: 'ü b.ts',
    has: 'x = 1',
  })
  assert.match(citationOf('source:src/gone.ts#x', has).problem, /names no file/)
})

// Value: protects=the list "On this page" reaches every section, also in a language without Latin letters; fails_when=two headings share an id, an id the chat gave is replaced, or a heading in a comment is listed
test('each heading gets an id of its own and keeps one that it has', () => {
  // Act
  const { contentHtml, outline } = withHeadingIds(
    '<h2>Send a change</h2><!-- <h2>Old</h2> --><h3 id="own">Send a change</h3><h2>再送のしくみ</h2><h2>Send a change</h2>',
    (html) => html,
  )

  // Assert
  assert.deepEqual(outline, [
    { id: 'send-a-change', label: 'Send a change' },
    { id: 'own', label: 'Send a change' },
    { id: 'section-3', label: '再送のしくみ' },
    { id: 'send-a-change-2', label: 'Send a change' },
  ])
  assert.equal(
    contentHtml,
    '<h2 id="send-a-change">Send a change</h2><!-- <h2>Old</h2> --><h3 id="own">Send a change</h3><h2 id="section-3">再送のしくみ</h2><h2 id="send-a-change-2">Send a change</h2>',
  )
})

// Value: protects=no answer repeats a hidden value that the chat's own words hold; fails_when=words that stand on no line are quoted back although the file hides a part of them
test('words that hold a hidden value and stand nowhere are not repeated', () => {
  // Act
  const { problem } = lineOfCitation(
    { path: 'src/env.ts', has: 'KEY is zq81-hold-me-back-77' },
    {
      raw: ["const KEY = 'zq81-hold-me-back-77'"],
      shown: ['const KEY = [masked]'],
      repeatsHidden: (words) => words.includes('zq81-hold-me-back-77'),
    },
  )

  // Assert
  assert.equal(
    problem,
    'The words you look for in src/env.ts hold a part that Codebook hides, because it can be a secret. Cite other words.',
  )
})

// Value: protects=a link whose words the chat wrote as an address writes them, and a commented-out heading; fails_when=“%20” is looked for in the source, or a link inside a comment is checked
test('encoded words find their line, and what stands in a comment cites nothing', () => {
  // Arrange
  const problems = []
  const tools = {
    has: (path) => path === 'a.ts',
    sourceOf: () => ({ raw: ['send it now'], shown: ['send it now'] }),
    addressOf: (path, line) => `open:${path}:${line}`,
    textOf: (html) => html.replace(/<[^>]*>/g, ''),
    problems,
  }

  // Act
  const page = pageOf(
    {
      path: 'index.html',
      contentHtml:
        '<h2>One</h2><p><a href="source:a.ts#send%20it">x</a></p><!-- <h2>Old</h2><a href="source:gone.ts#y">y</a> -->',
    },
    tools,
  )

  // Assert
  assert.deepEqual(problems, [])
  assert.match(page.contentHtml, /href="open:a\.ts:1"/)
})

// Value: protects=a page whose attribute holds the text of a heading; fails_when=an id is written into that attribute, which breaks the page, or the list "On this page" names the attribute's words
test('a heading written inside an attribute is no heading of the page', () => {
  // Act
  const { contentHtml, outline } = withHeadingIds(
    '<p title="<h2>Send</h2>">How it is sent</p><h2>Send</h2>',
    (html) => html,
  )

  // Assert
  assert.deepEqual(outline, [{ id: 'send', label: 'Send' }])
  assert.equal(
    contentHtml,
    '<p title="<h2>Send</h2>">How it is sent</p><h2 id="send">Send</h2>',
  )
})
