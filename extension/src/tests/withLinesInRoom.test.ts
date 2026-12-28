import assert from 'node:assert/strict'
import { test } from 'node:test'

import { withLinesInRoom } from '../utils/withLinesInRoom'

/** The lines that must be sent of a source nobody cited or asked for. */
const NO_LINES: number[] = []

/** Makes a source of numbered lines of 100 characters, of which some must be sent. @example sourceOf(3, [0]).lines.length // => 3 */
function sourceOf(count: number, selectedLines: number[]) {
  return {
    path: 'src/long.ts',
    lines: Array.from({ length: count }, (_, index) =>
      `line ${index + 1} `.padEnd(100, '.'),
    ),
    selectedLines,
  }
}

// Bug: of a build file of 117 lines the model got 80, and the answer said that omitted lines kept it from the point.
test('a chosen file that fits is brought whole', () => {
  // Arrange
  const buildFile = sourceOf(117, [0, 40, 41])

  // Act
  const [whole] = withLinesInRoom([buildFile], [], 65_536)

  // Assert
  assert.equal(whole!.selectedLines.length, 117)
  assert.equal(whole!.selectedLines[116], 116)
})

test('a file too long to fit gets lines as far as there is room, and a file that fits stays whole beside it', () => {
  // Arrange
  const testFile = sourceOf(3_000, [1_000, 2_000])
  const helper = sourceOf(120, [5])

  // Act
  const [longFile, shortFile] = withLinesInRoom([testFile, helper], [], 65_536)

  // Assert
  assert.equal(shortFile!.selectedLines.length, 120)
  // 120 lines of 111 bytes are the other file's.
  assert.equal(longFile!.selectedLines.length, 470)
  assert.ok(longFile!.selectedLines.includes(900))
  assert.ok(longFile!.selectedLines.includes(2_100))
  assert.equal(longFile!.selectedLines.includes(1_500), false)
})

// Bug: a file that a question named, a little too long to be sent whole, got no line at all because the files after it took the whole room.
test('a file too long to fit keeps room for its lines when the files after it would fill all of it', () => {
  // Arrange: whole, the first takes more than three quarters of the room, and the two others all of it.
  const named = sourceOf(500, [])
  const second = sourceOf(290, [])
  const third = sourceOf(290, [])

  // Act
  const sent = withLinesInRoom([named, second, third], ['absent'], 65_536)

  // Assert
  assert.equal(sent.length, 3)
  assert.ok(sent[0]!.selectedLines.length >= 70)
  assert.equal(sent[1]!.selectedLines.length, 290)
})

// Bug: two files that a question named filled the room to its last byte, and the third one was not sent at all.
test('a small file behind two that fill the room is sent, and the second one is cut for it', () => {
  // Arrange: 295 lines of 111 bytes twice are 65,490 of the 65,536 bytes.
  const first = sourceOf(295, [])
  const second = sourceOf(295, [])
  const third = sourceOf(3, [])

  // Act
  const sent = withLinesInRoom([first, second, third], ['absent'], 65_536)

  // Assert
  assert.equal(sent.length, 3)
  assert.equal(sent[0]!.selectedLines.length, 295)
  assert.ok(sent[1]!.selectedLines.length > 100)
  assert.equal(sent[2]!.selectedLines.length, 3)
})

test('a long file in which nothing matches is shown from its beginning', () => {
  // Act
  const [source] = withLinesInRoom([sourceOf(3_000, [])], ['absent'], 1_110)

  // Assert
  assert.deepEqual(source!.selectedLines, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
})

test('the files a question asks about get their lines before those that only fill up', () => {
  // Arrange: there is room for one of the first two, and for a part of the third.
  const context = { ...sourceOf(200, [0]), role: 'context' as const }
  const asked = { ...sourceOf(200, [0]), role: 'asked' as const }
  const longAsked = { ...sourceOf(3_000, [0]), role: 'asked' as const }

  // Act
  const [filling, askedAbout] = withLinesInRoom([context, asked], [], 31_000)
  const [cited, cutAsked] = withLinesInRoom([context, longAsked], [], 31_000)

  // Assert
  assert.equal(askedAbout!.selectedLines.length, 200)
  assert.ok(filling!.selectedLines.length < 100)
  assert.deepEqual(cited!.selectedLines, [0])
  assert.ok(cutAsked!.selectedLines.length > 250)
})

test('a request without room keeps the lines that must be sent, and leaves out a file that has none', () => {
  // Arrange
  const source = sourceOf(500, [10, 20])
  const other = sourceOf(500, [])

  // Act
  const kept = withLinesInRoom([source, other], ['line'], 100)

  // Assert
  assert.deepEqual(
    kept.map(({ selectedLines }) => selectedLines),
    [[10, 20]],
  )
})

// protects=a question on a repository with a source of the largest size the reader takes; fails_when=every match counts the bytes of the whole file again; no_claim=the time on another machine
test('a file of a megabyte in which every line matches is read at once', () => {
  // Arrange
  const lines = [
    'class Table {',
    ...Array.from(
      { length: 30_000 },
      (_, index) => `  row(${index}) { run() }`,
    ),
    '}',
  ]
  const source = { path: 'src/table.ts', lines, selectedLines: NO_LINES }
  const started = performance.now()

  // Act
  const [cut] = withLinesInRoom([source], ['row', 'run'], 65_536)

  // Assert
  assert.ok(cut!.selectedLines.length > 1_000)
  // gstack-timing-ok: a cut that is not linear takes minutes, this one far under a second
  assert.ok(performance.now() - started < 5_000)
})

/** One function `load_rows` under its comment, as each language writes it, with the number of its lines. */
const FUNCTIONS: Record<string, string[]> = {
  'rows.ts': [
    '/** Reads them. */',
    'export async function load_rows(',
    '  id: string,',
    '): Promise<Row[]> {',
    '  if (!id) {',
    '    return []',
    '  } else {',
    '    return read(id)',
    '  }',
    '}',
  ],
  'rows.py': [
    '# Reads them.',
    '@cached(5)',
    'def load_rows(id):',
    '    """Of one table."""',
    '    if not id:',
    '        return []',
    '',
    '    return read(id)',
  ],
  'rows.go': [
    '// Reads them.',
    'func (s *Store) load_rows(id string) []Row {',
    '\tif id == "" {',
    '\t\treturn nil',
    '\t}',
    '\treturn s.read(id)',
    '}',
  ],
  'Rows.cs': [
    '    /// Reads them.',
    '    [HttpGet]',
    '    public Row[] load_rows(string id)',
    '    {',
    '        if (id == null)',
    '        {',
    '            return none;',
    '        }',
    '        return Read(id);',
    '    }',
  ],
  'rows.rb': [
    '  # Reads them.',
    '  def load_rows(id)',
    '    read(id)',
    '  rescue Missing',
    '    []',
    '  end',
  ],
  'rows.c': [
    '/* Reads them. */',
    'static struct row *load_rows(int id)',
    '{',
    '\tif (!id)',
    '\t\tgoto out;',
    '#ifdef CACHE',
    '\treturn cached(id);',
    '#endif',
    'out:',
    '\treturn NULL;',
    '}',
  ],
  'rows.kt': [
    '    // Reads them.',
    '    @Cached',
    '    suspend fun load_rows(id: String): List<Row> =',
    '        read(id)',
  ],
  'tool.sh': [
    '# Reads them.',
    'load_rows() {',
    '  if [ -z "$1" ]; then',
    '    return',
    '  fi',
    '  read_table "$1"',
    '}',
  ],
}

// Value: protects=the model gets the whole function a question is about from a file too long to send, in any language alike; fails_when=a language's declaration is not found or its block ends early, so the excerpt holds the lines that only mention the name; no_claim=code that is not formatted
for (const [path, lines] of Object.entries(FUNCTIONS))
  test(`a file too long to send brings the whole function that is asked about: ${path}`, () => {
    // Arrange: 2,000 lines before and behind it call the function.
    const calls = Array.from(
      { length: 2_000 },
      (_, index) => `call_${index}(load_rows)`,
    )
    const source = {
      path,
      lines: [...calls, '', ...lines, '', ...calls],
      selectedLines: NO_LINES,
      identifiers: ['load_rows'],
    }

    // Act
    const [found] = withLinesInRoom([source], ['rows'], 8_192)

    // Assert
    const quoted = new Set(
      found!.selectedLines.map((line) => source.lines[line]),
    )
    assert.deepEqual(
      lines.filter((line) => !quoted.has(line)),
      [],
    )
  })

test('a long function leaves room for the blocks of the other matches', () => {
  // Arrange: `first` alone would take all the room; `second` and `third` stand far away.
  const body = (count: number): string[] =>
    Array.from({ length: count }, (_, index) => `  step(${index})`)
  const lines = [
    'function first() {',
    ...body(3_000),
    '}',
    ...Array.from({ length: 500 }, () => 'other()'),
    'function second() {',
    ...body(20),
    '}',
    ...Array.from({ length: 500 }, () => 'other()'),
    'function third() {',
    ...body(20),
    '}',
  ]

  // Act
  const [source] = withLinesInRoom(
    [
      {
        path: 'src/steps.ts',
        lines,
        selectedLines: NO_LINES,
        identifiers: ['first', 'second', 'third'],
      },
    ],
    [],
    8_192,
  )

  // Assert
  const chosen = new Set(source!.selectedLines)
  const isWhole = (from: number, count: number): boolean =>
    Array.from({ length: count }, (_, at) => from + at).every((line) =>
      chosen.has(line),
    )
  assert.ok(chosen.has(0))
  assert.ok(isWhole(lines.indexOf('function second() {'), 22))
  assert.ok(isWhole(lines.indexOf('function third() {'), 22))
})
