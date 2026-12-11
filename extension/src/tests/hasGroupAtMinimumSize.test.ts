import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  EDITOR_GROUP_MINIMUM_HEIGHT_PX,
  EDITOR_GROUP_MINIMUM_WIDTH_PX,
  HORIZONTAL_EDITOR_ORIENTATION,
  LIVE_EDITOR_LAYOUT,
  STUDY_PRESENTATIONS,
} from '../constants'
import { hasGroupAtMinimumSize } from '../utils/hasGroupAtMinimumSize'
import { isBalancedEditorLayout } from '../utils/isBalancedEditorLayout'
import { spaceGroupsAtOneSize } from '../utils/spaceGroupsAtOneSize'

// Value: protects=the side-by-side default layout constants (`LIVE_EDITOR_LAYOUT` horizontal 2-column split and `STUDY_PRESENTATIONS['study-workspace']` flat 3-column horizontal split with 220 px minimum width constant); fails_when=either default layout reverts to vertical stacking (`orientation: 1` or nested left rows) or `isBalancedEditorLayout` rejects flat 3-column horizontal Study layouts; no_claim=real workbench layout rendering (covered by StudyWorkspace integration tests and Native QA)
test('default live and Study workspace layouts are flat horizontal side-by-side splits', () => {
  // Arrange & Act
  const liveLayout = LIVE_EDITOR_LAYOUT
  const studyPresentation = STUDY_PRESENTATIONS['study-workspace']

  // Assert
  assert.equal(EDITOR_GROUP_MINIMUM_HEIGHT_PX, 70)
  assert.equal(EDITOR_GROUP_MINIMUM_WIDTH_PX, 220)
  assert.deepEqual(liveLayout, {
    orientation: HORIZONTAL_EDITOR_ORIENTATION,
    groups: [{ size: 0.5 }, { size: 0.5 }],
  })
  assert.equal(
    studyPresentation.description,
    'Application beside source, with explanation alongside.',
  )
  assert.deepEqual(studyPresentation.layout, {
    orientation: HORIZONTAL_EDITOR_ORIENTATION,
    groups: [{ size: 0.35 }, { size: 0.35 }, { size: 0.3 }],
  })
  assert.equal(
    isBalancedEditorLayout(
      { orientation: 0, groups: [{ size: 300 }, { size: 300 }, { size: 300 }] },
      'study',
    ),
    true,
  )
  assert.equal(
    isBalancedEditorLayout(
      {
        orientation: 0,
        groups: [
          { size: 550, groups: [{ size: 300 }, { size: 300 }] },
          { size: 450 },
        ],
      },
      'study',
    ),
    false,
  )
})

// Value: protects=minimum-size split detection across both horizontal (220 px) and vertical (70 px) splits while ignoring uniformly minimum splits (hidden editor areas or all-220 px narrow windows); fails_when=a squeezed 220 px column beside a wider sibling goes undetected, or a uniform [220, 220] / [70, 70] split is falsely flagged; no_claim=workbench `doRestoreGroup` execution
test('hasGroupAtMinimumSize detects squeezed horizontal columns and vertical rows while ignoring uniform minimum splits', () => {
  // Arrange
  const squeezedColumns = {
    orientation: 0,
    groups: [{ size: 220 }, { size: 900 }],
  }
  const uniformMinimumColumns = {
    orientation: 0,
    groups: [{ size: 220 }, { size: 220 }],
  }
  const normalColumns = {
    orientation: 0,
    groups: [{ size: 560 }, { size: 560 }],
  }
  const squeezedRows = { orientation: 1, groups: [{ size: 70 }, { size: 587 }] }
  const uniformMinimumRows = {
    orientation: 1,
    groups: [{ size: 70 }, { size: 70 }],
  }
  const nestedSqueezedColumnsInRow = {
    orientation: 1,
    groups: [
      { size: 340 },
      { size: 340, groups: [{ size: 220 }, { size: 780 }] },
    ],
  }
  const nestedSqueezedRowsInColumn = {
    orientation: 0,
    groups: [
      { size: 550, groups: [{ size: 70 }, { size: 580 }] },
      { size: 550 },
    ],
  }

  // Act & Assert
  assert.equal(hasGroupAtMinimumSize(squeezedColumns), true)
  assert.equal(hasGroupAtMinimumSize(uniformMinimumColumns), false)
  assert.equal(hasGroupAtMinimumSize(normalColumns), false)
  assert.equal(hasGroupAtMinimumSize(squeezedRows), true)
  assert.equal(hasGroupAtMinimumSize(uniformMinimumRows), false)
  assert.equal(hasGroupAtMinimumSize(nestedSqueezedColumnsInRow), true)
  assert.equal(hasGroupAtMinimumSize(nestedSqueezedRowsInColumn), true)
  // Unspaceable narrow splits where integer pixel division cannot lift every sibling strictly above minimumPx must not be flagged.
  assert.equal(
    hasGroupAtMinimumSize({
      orientation: 0,
      groups: [{ size: 220 }, { size: 221 }],
    }),
    false,
  )
  assert.equal(
    hasGroupAtMinimumSize({
      orientation: 0,
      groups: [{ size: 220 }, { size: 220 }, { size: 221 }],
    }),
    false,
  )
  assert.equal(
    hasGroupAtMinimumSize({
      orientation: 1,
      groups: [{ size: 70 }, { size: 71 }],
    }),
    false,
  )
  assert.equal(hasGroupAtMinimumSize(undefined), false)
  assert.equal(hasGroupAtMinimumSize({ orientation: 2, groups: [] }), false)
})

// Value: protects=selective evening of only squeezed splits (both 220 px horizontal columns and 70 px vertical rows) while leaving non-squeezed sibling splits and manual proportions untouched; fails_when=evening overwrites unrelated splits, fails to even a 220 px horizontal column, or mutates the caller's input object; no_claim=host pixel rounding after `vscode.setEditorLayout`
test('spaceGroupsAtOneSize evens only squeezed splits and preserves every other split untouched', () => {
  // Arrange
  const nested = {
    orientation: 1,
    groups: [
      { size: 260 },
      { size: 420, groups: [{ size: 220 }, { size: 780 }] },
    ],
  }
  const snapshot = JSON.stringify(nested)

  // Act
  const spaced = spaceGroupsAtOneSize(nested)

  // Assert
  assert.deepEqual(spaced, {
    orientation: 1,
    groups: [
      { size: 260 },
      { size: 420, groups: [{ size: 500 }, { size: 500 }] },
    ],
  })
  assert.equal(JSON.stringify(nested), snapshot)
  assert.equal(spaceGroupsAtOneSize(null), undefined)
})
