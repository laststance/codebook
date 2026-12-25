import assert from 'node:assert/strict'
import { test } from 'node:test'

import { columnsWithoutFirst } from '../utils/columnsWithoutFirst'

/** Makes the layout answer of columns side by side. */
const columnsOf = (...widths: number[]) => ({
  orientation: 0,
  groups: widths.map((size) => ({ size })),
})

// protects=Codebook takes the grid an ended run's output leaves for one the learner changed, or the other way round.
test('the second column takes the width of a first column that closes', () => {
  assert.deepEqual(
    columnsWithoutFirst(columnsOf(450, 630, 220)),
    columnsOf(1080, 220),
  )
})

// protects=the editor's even columns after an ended run are taken for a change of the learner's.
test('columns that were even are even again without the first', () => {
  assert.deepEqual(
    columnsWithoutFirst(columnsOf(433, 433, 434)),
    columnsOf(1, 1),
  )
})

for (const [name, layout] of [
  ['one column', columnsOf(1300)],
  ['rows', { orientation: 1, groups: [{ size: 300 }, { size: 500 }] }],
  ['no answer', undefined],
] as const)
  // protects=a grid that has no first column of an output is compared as if it had one.
  test(`${name} give no grid without a first column`, () => {
    assert.equal(columnsWithoutFirst(layout), undefined)
  })
