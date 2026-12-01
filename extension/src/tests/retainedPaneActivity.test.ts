import assert from 'node:assert/strict'
import { test } from 'node:test'

import { retainedPaneActivity } from '../utils/retainedPaneActivity'
import { settledPaneActivities } from '../utils/settledPaneActivities'

// Value: protects=until a pane reported after its group's change was taken, the guard compares the state it reported before; fails_when=the guard expects the new state before the editor told the pane, and refuses at once; no_claim=when the editor sends the pane's report
test('a pane that has not reported since its group’s change is compared with the state it reported before', () => {
  // Arrange
  const settled = { active: true, reports: 4 }

  // Act
  const state = retainedPaneActivity(false, settled, 4)

  // Assert
  assert.equal(state, false)
})

// Value: protects=once a pane reported after its group's change, only the state it was to report counts; fails_when=the old state counts for good, so a later click of the learner's that brings it back is not seen; no_claim=what the pane reported
test('a pane that reported once after its group’s change is compared with the state it was to report', () => {
  // Arrange
  const settled = { active: true, reports: 4 }

  // Act
  const state = retainedPaneActivity(false, settled, 5)

  // Assert
  assert.equal(state, true)
})

// Value: protects=a guard that took no group's change compares what it armed with, however often the pane reports; fails_when=a pane's report alone changes what the guard compares; no_claim=the comparison itself
test('a guard that took no group’s change compares the state it armed with', () => {
  // Arrange
  const settled = undefined

  // Act
  const states = [
    retainedPaneActivity(true, settled, 9),
    retainedPaneActivity(undefined, settled, 9),
  ]

  // Assert
  assert.deepEqual(states, [true, undefined])
})

// Value: protects=the two panes' expected reports are opposite, each with its own count; fails_when=the Study pane is expected to be active beside the Application, or a pane is judged by the other's count; no_claim=which pane the group shows
test('the pane of the newly active group is expected active and the other inactive, each by its own reports', () => {
  // Arrange
  const reports = { Application: 4, Study: 7 }

  // Act
  const application = settledPaneActivities(true, reports),
    study = settledPaneActivities(false, reports)

  // Assert
  assert.deepEqual(
    { application, study },
    {
      application: {
        Application: { active: true, reports: 4 },
        Study: { active: false, reports: 7 },
      },
      study: {
        Application: { active: false, reports: 4 },
        Study: { active: true, reports: 7 },
      },
    },
  )
})
