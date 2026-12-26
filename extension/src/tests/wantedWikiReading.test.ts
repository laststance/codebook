import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  mayWantReading,
  wantedReadingOf,
  wantedSourcesOf,
} from '../utils/wantedWikiReading'

/** Makes a source that may be quoted. @example candidateOf('a.ts', ['one']).selectedLines // => [0] */
function candidateOf(path: string, lines: string[]) {
  return { path, lines, selectedLines: [0] }
}

test('a reply that asks to read more names its files, places and words, and an answer names none', () => {
  // Act / Assert
  assert.deepEqual(
    wantedReadingOf('READ: src/a.ts:120-200, `saveRow`, docs/rows.md'),
    ['src/a.ts:120-200', 'saveRow', 'docs/rows.md'],
  )
  assert.deepEqual(wantedReadingOf('`READ: src/a.ts`\n'), ['src/a.ts'])
  assert.deepEqual(wantedReadingOf('READ: a.ts, b.ts, c.ts, d.ts, e.ts'), [
    'a.ts',
    'b.ts',
    'c.ts',
    'd.ts',
  ])
  assert.equal(wantedReadingOf('It saves the row [[S1:4]].'), undefined)
  assert.equal(wantedReadingOf('The page says READ: twice.'), undefined)
})

test('the start of a reply that may ask to read more is not taken for an answer, and an answer that begins alike is', () => {
  // Act / Assert
  assert.deepEqual(
    ['', 'R', '`READ', 'READ: src/a'].map((written) => mayWantReading(written)),
    [true, true, true, true],
  )
  assert.deepEqual(
    ['React keeps it', 'READY', 'It reads'].map((written) =>
      mayWantReading(written),
    ),
    [false, false, false],
  )
})

test('a wanted place of a thousand lines brings its first 200, so four of them fit into one request', () => {
  // Arrange
  const candidates = [
    candidateOf(
      'src/long.ts',
      Array.from({ length: 3_000 }, () => 'run()'),
    ),
  ]

  // Act
  const [source] = wantedSourcesOf(['src/long.ts:1001-2000'], candidates, [])

  // Assert
  assert.equal(source?.selectedLines.length, 200)
  assert.equal(source?.selectedLines[0], 1_000)
  assert.equal(source?.selectedLines[199], 1_199)
})

test('a wanted place brings its lines, a wanted name the file that declares it, and a wanted word the code that holds it before prose', () => {
  // Arrange
  const candidates = [
    candidateOf('docs/hydration.md', ['# hydrateRoot', 'Call hydrateRoot.']),
    candidateOf('src/rows.ts', ['a', 'b', 'c', 'd', 'e']),
    candidateOf('src/use.ts', ['saveRow()', 'saveRow()']),
    candidateOf('src/save.ts', ['', 'export function saveRow() {', '}']),
    candidateOf('test/ssr.spec.tsx', ['import x', 'hydrateRoot(root)']),
  ]

  // Act
  const places = wantedSourcesOf(
    ['src/rows.ts:2-3', 'rows.ts:5'],
    candidates,
    [],
  )
  const names = wantedSourcesOf(['saveRow'], candidates, [])
  const words = wantedSourcesOf(['hydrateRoot'], candidates, [])
  const nothing = wantedSourcesOf(['src/gone.ts', 'noSuchName'], candidates, [])

  // Assert
  assert.deepEqual(
    places.map(({ path, selectedLines }) => ({ path, selectedLines })),
    [{ path: 'src/rows.ts', selectedLines: [1, 2, 4] }],
  )
  assert.deepEqual(
    names.map(({ path }) => path),
    ['src/save.ts'],
  )
  assert.deepEqual(
    words.map(({ path }) => path),
    ['test/ssr.spec.tsx', 'docs/hydration.md'],
  )
  assert.deepEqual(nothing, [])
})

// protects=a question about a file whose path holds a space; fails_when=the end of such a path is taken for another file, or paths that a model wrote without commas are read as one; no_claim=a path that holds a comma
test('a wanted path that holds a space is that file, and paths without a comma between them are several', () => {
  // Arrange
  const candidates = [
    candidateOf('src/my file.ts', ['a', 'b', 'c']),
    candidateOf('file.ts', ['x', 'y', 'z']),
    candidateOf('src/rows.ts', ['1', '2', '3']),
  ]
  const readFor = (reply: string) =>
    wantedSourcesOf(wantedReadingOf(reply) ?? [], candidates, []).map(
      ({ path, selectedLines }) => ({ path, selectedLines }),
    )

  // Act
  const spaced = readFor('READ: `src/my file.ts:2`, src/rows.ts:3')
  const listed = readFor('READ: src/rows.ts:1 file.ts:2')

  // Assert
  assert.deepEqual(spaced, [
    { path: 'src/my file.ts', selectedLines: [1] },
    { path: 'src/rows.ts', selectedLines: [2] },
  ])
  assert.deepEqual(listed, [
    { path: 'src/rows.ts', selectedLines: [0] },
    { path: 'file.ts', selectedLines: [1] },
  ])
})
