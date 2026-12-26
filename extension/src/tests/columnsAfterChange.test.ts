import assert from 'node:assert/strict'
import { test } from 'node:test'

import { columnsAfterChange } from '../utils/columnsAfterChange'

/** Makes the layout answer of columns side by side. */
const columnsOf = (...widths: number[]) => ({
  orientation: 0,
  groups: widths.map((size) => ({ size })),
})

/** The Study's own three columns in a 1,300 px editor area. */
const STUDY = columnsOf(455, 455, 390)

// protects=a replay opened from the Study leaves the Application at 18 % of the window (Cycle 0190's stills).
test('the Application and the source get one width once the Study pane beside them closed', () => {
  // Act
  const shared = columnsAfterChange({
    confirmed: STUDY,
    before: columnsOf(455, 845),
    after: columnsOf(227, 1073),
  })

  // Assert
  assert.deepEqual(shared, columnsOf(650, 650))
})

// protects=a learner who widened the Application loses that width at the next replay.
test('the width the learner gave the Application comes back beside the source', () => {
  // Act
  const shared = columnsAfterChange({
    confirmed: STUDY,
    before: columnsOf(600, 700),
    after: columnsOf(300, 1000),
  })

  // Assert
  assert.deepEqual(shared, columnsOf(600, 700))
})

// protects=a run started beside an open Study turns its three widths into thirds, or leaves the Application a strip.
test('a Study whose Application only moved into a group of its own keeps its three widths', () => {
  // Act
  const shared = columnsAfterChange({
    confirmed: STUDY,
    before: columnsOf(455, 455, 390),
    after: columnsOf(227, 853, 220),
  })

  // Assert
  assert.deepEqual(shared, columnsOf(455, 455, 390))
})

// protects=the learner's own two columns are resized for a run they did not arrange anything for.
test('the learner’s own columns beside a new one keep what the editor gave them', () => {
  // Act
  const shared = columnsAfterChange({
    confirmed: undefined,
    before: columnsOf(900, 400),
    after: columnsOf(450, 630, 220),
  })

  // Assert
  assert.equal(shared, undefined)
})

// protects=a third column of the learner's makes Codebook apply the learner's two widths to three columns.
test('widths the learner chose are not applied to another number of columns', () => {
  // Act
  const shared = columnsAfterChange({
    confirmed: STUDY,
    before: columnsOf(900, 400),
    after: columnsOf(450, 630, 220),
  })

  // Assert
  assert.equal(shared, undefined)
})

for (const [kept, after] of [
  ['columns that are even already', columnsOf(650, 650)],
  ['rows', { orientation: 1, groups: [{ size: 300 }, { size: 500 }] }],
  [
    'a nested split',
    {
      orientation: 0,
      groups: [
        { size: 300, groups: [{ size: 400 }, { size: 300 }] },
        { size: 1000 },
      ],
    },
  ],
  ['a hidden editor area', columnsOf(100, 200)],
  ['a layout in proportions', columnsOf(0.2, 0.8)],
  ['one column', columnsOf(1300)],
  ['no answer', undefined],
] as const)
  // protects=a layout Codebook has no widths for is set all the same.
  test(`${kept} stay as they are`, () => {
    // Act
    const shared = columnsAfterChange({
      confirmed: undefined,
      before: columnsOf(1300),
      after,
    })

    // Assert
    assert.equal(shared, undefined)
  })
