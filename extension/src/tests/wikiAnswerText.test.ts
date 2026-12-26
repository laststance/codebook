import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readWikiAnswer, type WikiAnswerText } from '../utils/wikiAnswerText'

const SHA256 = 'a'.repeat(64)
/** What the model was sent: lines 20 to 24 of one file and line 3 of another. */
const QUOTED = [
  {
    path: 'src/BashResult.tsx',
    sha256: SHA256,
    selectedLines: [19, 20, 21, 22, 23],
  },
  { path: 'src/blocks.tsx', sha256: SHA256, selectedLines: [2] },
]
const nameFiles = (prose: string): string =>
  prose.replaceAll(/\bS1\b/g, 'src/BashResult.tsx')

const read = (reply: string, isComplete = true): WikiAnswerText =>
  readWikiAnswer(reply, QUOTED, nameFiles, isComplete)

// Bug: one wrong line number refused an answer the learner could have read, and a link to a line nobody checked would mislead.
test('a mark counts only when it names lines the model was sent; a wrong one goes and the rest of the answer stays', () => {
  // Act
  const { text, citations, droppedMarks } = read(
    'Five rows [[S1:21]]. The comment is old [[S2:3, S1:20-24]]; see S1 [[S1:99]] and [[S7:1]][[S2:3-4]].',
  )

  // Assert
  assert.equal(
    text,
    'Five rows [[S1:21]]. The comment is old [[S2:3]] [[S1:20-24]]; see src/BashResult.tsx and.',
  )
  assert.deepEqual(citations, {
    'S1:21': { path: 'src/BashResult.tsx', line: 21, sha256: SHA256 },
    'S2:3': { path: 'src/blocks.tsx', line: 3, sha256: SHA256 },
    'S1:20-24': {
      path: 'src/BashResult.tsx',
      line: 20,
      endLine: 24,
      sha256: SHA256,
    },
  })
  assert.equal(droppedMarks, 3)
})

// Bug: some answers of the editor's model held a list of marks with the inner brackets of each kept, with or without a comma between them, or a mark closed by one bracket: the page showed `[[server/index.ts:27-28],[…` as text and had no link for the sentence.
test('marks that keep their inner brackets in a list, and a mark closed by one bracket, are links like any other', () => {
  // Act
  const { text, citations, droppedMarks } = read(
    'It listens [[S1:20-21],[S1:23], [S2:3]]. It redirects [[S1:24] and ends. It waits [[S1:22][S1:21]] and stops [[S1:20] [[S2:3]].',
  )
  const whileWritten = [
    'It listens [[S1:20-21],[S1',
    'It listens [[S1:20-21]',
  ].map((written) => read(written, false).text)

  // Assert
  assert.equal(
    text,
    'It listens [[S1:20-21]] [[S1:23]] [[S2:3]]. It redirects [[S1:24]] and ends. It waits [[S1:22]] [[S1:21]] and stops [[S1:20]] [[S2:3]].',
  )
  assert.deepEqual(Object.keys(citations), [
    'S1:20-21',
    'S1:23',
    'S2:3',
    'S1:24',
    'S1:22',
    'S1:21',
    'S1:20',
  ])
  assert.equal(droppedMarks, 0)
  assert.deepEqual(whileWritten, ['It listens', 'It listens'])
})

// Bug: a link said "lines 1-31" though the model had seen the first and the last of them only.
test('a range counts only when the model was sent every line of it', () => {
  // Arrange: lines 1, 2 and 31 were sent, and nothing between.
  const quoted = [
    { path: 'src/a.ts', sha256: SHA256, selectedLines: [0, 1, 30] },
  ]

  // Act
  const { text, citations, droppedMarks } = readWikiAnswer(
    'All [[S1:1-31]]. Both [[S1:1-2]]. None [[S1:2-1]] [[S1:1-99999999999999999999]].',
    quoted,
    nameFiles,
    true,
  )

  // Assert
  assert.equal(text, 'All. Both [[S1:1-2]]. None.')
  assert.deepEqual(Object.keys(citations), ['S1:1-2'])
  assert.equal(droppedMarks, 3)
})

// Bug: a shell test in an answer about a script was taken for a citation and disappeared.
test('double brackets that name no lines stay in the answer', () => {
  // Arrange
  const reply = 'It runs `if [[ -n "$x" ]]; then` and [[toc]] and a[b[0]].'

  // Act / Assert
  assert.equal(read(reply).text, reply)
  assert.equal(read(reply).droppedMarks, 0)
})

// Bug: while an answer was written the learner saw "[[S1:2" turn into a link.
test('a mark that is still being written is held back until it is whole', () => {
  // Arrange
  const reply = 'Five rows [[S1:21]].'

  // Act: the text after each of its characters.
  const seen = Array.from(
    { length: reply.length },
    (_, index) => read(reply.slice(0, index + 1), false).text,
  )

  // Assert
  assert.deepEqual(
    [...new Set(seen.slice(8))],
    ['Five rows', 'Five rows [[S1:21]]', 'Five rows [[S1:21]].'],
  )
})

// Bug: a model that still writes the earlier JSON form filled the page with braces.
test('a reply in the JSON form is held back while it is written and read as an answer once it is whole', () => {
  // Arrange
  const reply =
    '{"answer":"Five rows, see S1.","citations":[{"id":"S1","line":21},{"id":"S1","line":7}]}'

  // Act
  const written = read(reply.slice(0, 40), false)
  const whole = read(reply)

  // Assert
  assert.equal(written.text, '')
  assert.deepEqual(whole, {
    text: 'Five rows, see src/BashResult.tsx.',
    citations: {
      'S1:21': { path: 'src/BashResult.tsx', line: 21, sha256: SHA256 },
    },
    droppedMarks: 1,
  })
  assert.throws(
    () => read('{"answer":"Five ro'),
    /did not return a complete Wiki answer/,
  )
})

// Bug: an answer that showed what a function returns, {"answer":"yes"}, became the word "yes" without its explanation and its links.
test('an object an answer shows as an example stays in it, alone in its fence or beside a sentence', () => {
  // Arrange
  const replies = [
    'It returns `{"answer":"yes","citations":[]}` [[S1:21]].',
    'It returns\n\n```json\n{"answer":"yes","citations":[]}\n```\n\nto the page [[S1:21]].',
    '{"answer":"yes","citations":[]} is what it returns [[S1:21]].',
    '```json\n{"answer":"yes"}\n```',
  ]

  // Act / Assert: whole, and just before the last sign came.
  for (const reply of replies) {
    assert.equal(read(reply).text, reply)
    assert.ok(read(reply.slice(0, -1), false).text.includes('"yes"'), reply)
  }
})

// Bug: a line number written as text was kept as text, and the stored turn could not be read after a restart.
test('a citation of the JSON form whose line is no number costs only itself', () => {
  // Act
  const { text, citations, droppedMarks } = read(
    '```json\n{"answer":"Five.","citations":[{"id":"S1","line":"21"},{"id":"S1","line":21.5},{"id":"S1","line":22}]}\n```',
  )

  // Assert
  assert.equal(text, 'Five.')
  assert.deepEqual(citations, {
    'S1:22': { path: 'src/BashResult.tsx', line: 22, sha256: SHA256 },
  })
  assert.equal(droppedMarks, 2)
})

// Bug: a reply built to be slow would stop the editor's extension host at every chunk.
test('twelve thousand brackets, blanks or half marks are read at once', () => {
  // Arrange
  const replies = ['[', ' ', '[[S1:', '[[S1:21,', '{', 'S1 '].map((part) =>
    part.repeat(Math.ceil(12_000 / part.length)),
  )

  // Act
  const startedAt = performance.now()
  for (const reply of replies) {
    read(reply)
    read(reply, false)
  }
  const elapsedMs = performance.now() - startedAt

  // Assert
  // gstack-timing-ok: the bound is the contract; time that grows with the square of the reply stops the editor for seconds, and this takes a few milliseconds
  assert.ok(elapsedMs < 1_000, `reading took ${Math.round(elapsedMs)} ms`)
})
