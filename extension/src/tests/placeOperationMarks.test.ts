import assert from 'node:assert/strict'
import { test } from 'node:test'

import { placeOperationMarks } from '../ui/utils/placeOperationMarks'

const RANGE = { startMs: 0, endMs: 10_000 }
/** What a mark takes on the page, and the two lines the strip has. */
const ROOM = { stackPx: 24, symbolWidthPx: 12, labelWidthPx: 52, maxLines: 2 }
/** Makes the operations of a run, by the moments their inputs were sent at. */
const sentAt = (...moments: (number | undefined)[]) =>
  moments.map((atMs, index) => ({
    index: index + 1,
    state: atMs === undefined ? 'pending' : 'done',
    ...(atMs === undefined ? {} : { atMs }),
  }))
/** Says what each mark stands for and where. */
const marksOf = (
  placed: ReturnType<
    typeof placeOperationMarks<ReturnType<typeof sentAt>[number]>
  >,
) =>
  placed.places.map(({ operations, x, line }) => ({
    numbers: operations.map(({ index }) => index).join(' '),
    x,
    line,
  }))

// protects=marks of operations at different moments leave their places in the timeline; fails_when=marks with room are stacked or gathered; no_claim=how a page draws them.
test('operations apart from each other stand on one line at their moments', () => {
  // Arrange, Act
  const placed = placeOperationMarks(
    sentAt(1_000, 5_000, 9_000),
    RANGE,
    400,
    ROOM,
  )

  // Assert
  assert.equal(placed.lineCount, 1)
  assert.deepEqual(marksOf(placed), [
    { numbers: '1', x: 40, line: 0 },
    { numbers: '2', x: 200, line: 0 },
    { numbers: '3', x: 360, line: 0 },
  ])
})

// protects=many quick operations push the controls out of the low strip; fails_when=a third line of marks appears, or an operation has no mark; no_claim=the height a line takes.
test('seven operations within a tenth of a second take two lines, the last of which names how many it gathers', () => {
  // Arrange, Act
  const placed = placeOperationMarks(
    sentAt(5_000, 5_010, 5_020, 5_030, 5_040, 5_050, 5_060),
    RANGE,
    400,
    ROOM,
  )

  // Assert
  assert.equal(placed.lineCount, 2)
  assert.deepEqual(
    marksOf(placed).map(({ numbers, line }) => ({ numbers, line })),
    [
      { numbers: '1', line: 0 },
      { numbers: '2 3 4 5 6 7', line: 1 },
    ],
  )
})

// protects=a mark covers the one beside it, and a press moves the replay to another operation; fails_when=a gathering mark grows over the mark before it; no_claim=marks at the row's right end (the test below).
test('a mark that gathers others does not cover the mark in front of it on its line', () => {
  // Arrange: 1 and 2 stand at one place, 3 to 5 right behind them.
  const operations = sentAt(5_000, 5_000, 5_600, 5_600, 5_600)

  // Act
  const placed = placeOperationMarks(operations, RANGE, 400, ROOM)

  // Assert
  const secondLine = marksOf(placed).filter(({ line }) => line === 1)
  assert.deepEqual(secondLine, [
    { numbers: '2', x: 200, line: 1 },
    { numbers: '4 5', x: 230, line: 1 },
  ])
})

// protects=a failed operation disappears behind a count because its word needs more room than it has; fails_when=a mark is gathered before it gave up its word; no_claim=where a pane is too narrow for the word at all.
test('a failed operation without room for its word keeps a mark of its own', () => {
  // Arrange: 1 and 2 take both lines, and 3 stands 40 px behind 2.
  const operations = [
    ...sentAt(5_000, 5_000),
    { index: 3, atMs: 6_000, state: 'failed' },
  ]

  // Act
  const placed = placeOperationMarks(operations, RANGE, 400, ROOM)

  // Assert
  assert.deepEqual(marksOf(placed).at(-1), { numbers: '3', x: 240, line: 0 })
  assert.equal(placed.places.at(-1)!.hasWord, false)
})

// protects=an operation that was never sent has no mark, or widens the page; fails_when=it is left out or stands outside the row; no_claim=its words.
test('an operation that was never sent stands at the row’s end, inside it', () => {
  // Arrange, Act
  const placed = placeOperationMarks(sentAt(1_000, undefined), RANGE, 400, ROOM)

  // Assert
  assert.deepEqual(marksOf(placed).at(-1), { numbers: '2', x: 382, line: 0 })
})

// protects=the learner cannot press a mark at the end of the timeline, because another one covers it; fails_when=a mark the row's end pushes back stays a mark of its own over the one before it; no_claim=how often operations stand that close.
test('marks at the end of the row that cannot stand beside each other share one mark', () => {
  // Arrange: 1 and 2 stand 36 px before the row's end, 3 to 5 at the end itself.
  const operations = sentAt(9_100, 9_100, 10_000, 10_000, 10_000)

  // Act
  const placed = placeOperationMarks(operations, RANGE, 400, ROOM)

  // Assert
  assert.deepEqual(marksOf(placed), [
    { numbers: '1', x: 364, line: 0 },
    { numbers: '2 4 5', x: 364, line: 1 },
    { numbers: '3', x: 388, line: 0 },
  ])
})

// protects=a mark covers another one, leaves the row or loses an operation in some recording nobody tried; fails_when=the places overlap for any of 5,000 rows of random moments, states and widths, half of them with the one line of the Learning summary; no_claim=how a page draws them.
test('no mark covers another one or leaves the row, whatever the operations are', () => {
  // Arrange: a row of numbers that is the same in each run.
  let seed = 1
  const random = (): number =>
    (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647
  const halfOf = (place: {
    operations: { state: string }[]
    hasWord: boolean
  }): number => {
    const hasFailed = place.operations.some(({ state }) => state === 'failed')
    if (place.operations.length > 1) return hasFailed ? 24 : 18
    return (
      (24 +
        (place.operations[0]!.state === 'done' ? 0 : 12) +
        (place.hasWord ? 52 : 0)) /
      2
    )
  }
  const faults: string[] = []

  // Act
  for (let row = 0; row < 5_000; row++) {
    const widthPx = 180 + Math.floor(random() * 1_000),
      operations = Array.from(
        { length: 1 + Math.floor(random() * 10) },
        (_, index) => {
          const kind = random(),
            atMs = 9_000 * Math.round(random()) + random() * 1_000
          return kind < 0.1
            ? { index: index + 1, state: 'pending' }
            : { index: index + 1, state: kind < 0.2 ? 'failed' : 'done', atMs }
        },
      )
    const { places } = placeOperationMarks(operations, RANGE, widthPx, {
      ...ROOM,
      maxLines: 1 + (row % 2),
    })
    if (
      places.flatMap((place) => place.operations).length !== operations.length
    )
      faults.push(`row ${row} lost an operation`)
    for (const line of [0, 1]) {
      let clearFromPx = 0
      for (const place of places.filter((mark) => mark.line === line)) {
        if (place.x - halfOf(place) < clearFromPx - 0.001)
          faults.push(`row ${row} covers a mark at ${place.x}`)
        clearFromPx = place.x + halfOf(place)
      }
      if (clearFromPx > widthPx + 0.001)
        faults.push(`row ${row} leaves the row`)
    }
  }

  // Assert
  assert.deepEqual(faults, [])
})
