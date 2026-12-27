import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isOneRowOfColumns } from '../utils/isOneRowOfColumns'

for (const [groups, layout, expected] of [
  ['one group', { orientation: 0, groups: [{ size: 1_300 }] }, true],
  [
    'two groups side by side',
    { orientation: 0, groups: [{ size: 650 }, { size: 650 }] },
    true,
  ],
  [
    'one row of two groups in an area that is split into rows',
    {
      orientation: 1,
      groups: [{ size: 800, groups: [{ size: 650 }, { size: 650 }] }],
    },
    true,
  ],
  [
    'two groups one above the other',
    { orientation: 1, groups: [{ size: 400 }, { size: 400 }] },
    false,
  ],
  [
    'a column of two groups beside another column',
    {
      orientation: 0,
      groups: [
        { size: 650, groups: [{ size: 400 }, { size: 400 }] },
        { size: 650 },
      ],
    },
    false,
  ],
  ['an answer that is no layout', undefined, false],
] as const)
  // protects=a learner's split changes its size, because the editor resizes the active group instead of the bottom panel; fails_when=groups one above the other are read as one row at any depth; no_claim=which layout an editor answers.
  test(`the bottom panel may ${expected ? '' : 'not '}be resized above ${groups}`, () => {
    // Arrange, Act
    const isOneRow = isOneRowOfColumns(layout)

    // Assert
    assert.equal(isOneRow, expected)
  })
