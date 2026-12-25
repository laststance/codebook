import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hasChangedColumnWidths } from '../utils/hasChangedColumnWidths'

/** Makes what the editor answers for columns side by side. */
const columnsOf = (...widths: number[]): unknown => ({
  orientation: 0,
  groups: widths.map((size) => ({ size })),
})

const CONFIRMED = JSON.stringify(columnsOf(385, 385, 330))

// protects=the widths of the Study stay as the editor left them when it expanded the source's column in a hidden editor area.
test('columns whose shares differ after a source was shown have changed', () => {
  // Act, Assert
  assert.equal(
    hasChangedColumnWidths(
      columnsOf(385, 385, 330),
      columnsOf(220, 660, 220),
      CONFIRMED,
    ),
    true,
  )
})

for (const [answer, before, after] of [
  [
    'the same shares in a wider window',
    columnsOf(385, 385, 330),
    columnsOf(770, 770, 660),
  ],
  [
    'another number of columns before, as a chat’s part has',
    columnsOf(300),
    columnsOf(385, 385, 330),
  ],
  [
    'another number of columns afterwards',
    columnsOf(385, 385, 330),
    columnsOf(550, 550),
  ],
  [
    'rows',
    { orientation: 1, groups: [{ size: 200 }, { size: 300 }, { size: 300 }] },
    columnsOf(385, 385, 330),
  ],
  ['no answer', columnsOf(385, 385, 330), undefined],
] as const)
  // protects=Codebook sets the Study's widths on a chat's part, a floating window or a layout it cannot read.
  test(`${answer} is no change of the Study’s columns`, () => {
    // Act, Assert
    assert.equal(hasChangedColumnWidths(before, after, CONFIRMED), false)
  })
