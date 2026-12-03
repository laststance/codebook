import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  failedPlacementChecks,
  type PlacementChecks,
} from '../utils/failedPlacementChecks'

const ALL_SAME: PlacementChecks = {
  groups: true,
  panePositions: true,
  focusGroup: true,
  webviewTab: true,
  closeRevision: true,
  source: true,
  appActive: true,
  contextActive: true,
}

// Value: protects=a refusal's report names every comparison that failed, in report order, with the words the native take reads; fails_when=a failed comparison is left out or renamed; why_new=Cycle 0056 task 17 stage 1; seam=none; no_claim=how the guard computes each comparison
test('names every failed comparison of a guard that retains the focus', () => {
  // Arrange
  const checks: PlacementChecks = {
    groups: false,
    panePositions: false,
    focusGroup: false,
    webviewTab: false,
    closeRevision: false,
    source: false,
    appActive: false,
    contextActive: false,
  }

  // Act
  const failed = failedPlacementChecks(checks, true)

  // Assert
  assert.deepEqual(failed, [
    'groups',
    'pane positions',
    'focus group',
    'webview tab',
    'close revision',
    'source',
    'app active',
    'context active',
  ])
})

// Value: protects=a guard that does not retain the focus is refused only by the groups and the pane positions, as before; fails_when=a changed focus comparison is reported (or refuses) for such a guard; why_new=Cycle 0056 task 17 stage 1; seam=none; no_claim=the guard's own decision
test('ignores the focus comparisons for a guard that retains no focus', () => {
  // Arrange
  const checks: PlacementChecks = {
    ...ALL_SAME,
    panePositions: false,
    focusGroup: false,
    source: false,
  }

  // Act
  const failed = failedPlacementChecks(checks, false)

  // Assert
  assert.deepEqual(failed, ['pane positions'])
})

// Value: protects=a guard whose comparisons all hold passes; fails_when=a passing guard reports a failed comparison; why_new=Cycle 0056 task 17 stage 1; seam=none; no_claim=the refusal itself
test('names nothing when every comparison holds', () => {
  // Arrange
  const checks = ALL_SAME

  // Act
  const failed = failedPlacementChecks(checks, true)

  // Assert
  assert.deepEqual(failed, [])
})

// Value: protects=a change of the focus alone that the placement takes for the editor's echo of its source show refuses nothing (Cycle 0159, Cycle 0158 Task 26); fails_when=the guard still names the focus comparisons, so the placement refuses with "Native pane, group or focus changed while presentation waited"; why_new=Cycle 0159 review round (route B); seam=none; no_claim=how the placement tells an echo from a click (its window from the source show)
test('names nothing when only the focus changed and the guard takes the change for the editor echo', () => {
  // Arrange
  const checks: PlacementChecks = {
    ...ALL_SAME,
    focusGroup: false,
    source: false,
    contextActive: false,
  }

  // Act
  const failed = failedPlacementChecks(checks, true, () => true)

  // Assert
  assert.deepEqual(failed, [])
})

// Value: protects=a change of the focus alone that the placement does not take for the editor's echo (the learner's click, long after the source show) still refuses, and the refusal names each failed focus comparison; fails_when=the guard takes every focus-only change for an echo whatever the placement answers, so the placement arranges over the learner's click, or the report names none of the comparisons; why_new=Cycle 0159 pass 2 of the test audit (the echo tests above only answer true, so a guard that never reads the answer passed them); seam=none; no_claim=how the placement tells an echo from a click (its window from the source show)
test('names each failed focus comparison when only the focus changed and the guard does not take the change for the editor echo', () => {
  // Arrange
  const checks: PlacementChecks = {
    ...ALL_SAME,
    focusGroup: false,
    contextActive: false,
  }

  // Act
  const failed = failedPlacementChecks(checks, true, () => false)

  // Assert
  assert.deepEqual(failed, ['focus group', 'context active'])
})

// Value: protects=a moved pane or a changed group still refuses although the focus also moved to a pane's group soon after the source show; fails_when=the echo also hides a change of the groups or the panes, so the placement arranges over the learner's move; why_new=Cycle 0159 review round (route B); seam=none; no_claim=the guard's own decision
test('still names the groups and the focus when the groups changed beside a focus the guard would take for an echo', () => {
  // Arrange
  const checks: PlacementChecks = {
    ...ALL_SAME,
    groups: false,
    focusGroup: false,
  }
  let echoAsked = false

  // Act
  const failed = failedPlacementChecks(checks, true, () => {
    echoAsked = true
    return true
  })

  // Assert
  assert.deepEqual(failed, ['groups', 'focus group'])
  assert.equal(echoAsked, false)
})

// Value: protects=the placement is asked about an echo only when a focus comparison failed, so a passing guard notes no echo and gives back no keyboard; fails_when=an unchanged focus is taken for an echo, and the placement shows the source again for nothing; why_new=Cycle 0159 review round (route B); seam=none; no_claim=the placement's keyboard return
test('does not ask about an echo when every comparison holds', () => {
  // Arrange
  let echoAsked = false

  // Act
  const failed = failedPlacementChecks(ALL_SAME, true, () => {
    echoAsked = true
    return true
  })

  // Assert
  assert.deepEqual(failed, [])
  assert.equal(echoAsked, false)
})
