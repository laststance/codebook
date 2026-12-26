import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isColumnExpandedByEditor } from '../utils/isColumnExpandedByEditor'

/** Makes what the editor answers for columns side by side. */
const columnsOf = (...widths: number[]): unknown => ({
  orientation: 0,
  groups: widths.map((size) => ({ size })),
})

const CONFIRMED = JSON.stringify(columnsOf(385, 385, 330)),
  BEFORE = columnsOf(385, 385, 330)

// protects=the Study keeps the widths the editor gave it when it expanded the source's column in a hidden editor area.
test('a source column whose neighbours went to their minimum was expanded by the editor', () => {
  // Act, Assert
  assert.equal(
    isColumnExpandedByEditor({
      before: BEFORE,
      after: columnsOf(220, 660, 220),
      confirmed: CONFIRMED,
      column: 2,
    }),
    true,
  )
})

for (const [change, before, after] of [
  ['a sash the learner dragged', BEFORE, columnsOf(300, 470, 330)],
  ['a wider window', BEFORE, columnsOf(770, 770, 660)],
  [
    'a layout that had these widths already',
    columnsOf(220, 660, 220),
    columnsOf(220, 660, 220),
  ],
  [
    'an answer for a chat’s part before the show',
    columnsOf(300),
    columnsOf(220, 660, 220),
  ],
  ['an answer for a floating window afterwards', BEFORE, columnsOf(220, 660)],
  [
    'an expansion of rows',
    { orientation: 1, groups: [{ size: 385 }, { size: 385 }, { size: 330 }] },
    columnsOf(220, 660, 220),
  ],
  ['no answer', BEFORE, undefined],
] as const)
  // protects=a width the learner chose while a source opened is taken back, or the Study's widths are set on another editor part.
  test(`${change} is no expansion by the editor`, () => {
    // Act, Assert
    assert.equal(
      isColumnExpandedByEditor({
        before,
        after,
        confirmed: CONFIRMED,
        column: 2,
      }),
      false,
    )
  })
