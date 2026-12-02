import assert from 'node:assert/strict'
import { test } from 'node:test'

import { groupAwaitingPaneTab } from '../utils/groupAwaitingPaneTab'

// Value: protects=the empty group an editor adds for a pane's column, which it reports before the pane's tab, is named as the pane's, so a Living book layout's registration beside a locked only group waits for the tab instead of refusing; fails_when=that group is taken for one the learner opened (review pass 2 of Cycle 0158, outside voice 1); no_claim=that the pane's tab comes into that group, which the registration checks once the tab is there
test('the one empty group added at the pane’s column is named as the pane’s', () => {
  // Arrange
  const added = { viewColumn: 2, tabs: [] }

  // Act
  const awaited = groupAwaitingPaneTab([added], 2)

  // Assert
  assert.equal(awaited, added)
})

// Value: protects=a group added at another column than the pane asked for is never named as the pane's; fails_when=any one added group is accepted, so a learner's group at another column passes the registration; no_claim=a learner's group opened at the pane's own column before its tab, which the registration refuses once the tab lands elsewhere
test('a group added at another column than the pane asked for is not named', () => {
  // Arrange
  const added = { viewColumn: 3, tabs: [] }

  // Act
  const awaited = groupAwaitingPaneTab([added], 2)

  // Assert
  assert.equal(awaited, undefined)
})

// Value: protects=an added group that holds a tab is never named as the pane's; fails_when=a group with the learner's file passes for the group the pane's tab is on its way to; no_claim=the pane's own tab, which the registration finds without this function
test('an added group that holds a tab is not named', () => {
  // Arrange
  const added = { viewColumn: 2, tabs: ['notes.ts'] }

  // Act
  const awaited = groupAwaitingPaneTab([added], 2)

  // Assert
  assert.equal(awaited, undefined)
})

// Value: protects=two added groups are never taken for the one group a pane's column brings; fails_when=the first of them is accepted, so a learner's second group passes the registration; no_claim=the order in which the editor reports the groups
test('two added groups are not named', () => {
  // Arrange
  const addedGroups = [
    { viewColumn: 2, tabs: [] },
    { viewColumn: 3, tabs: [] },
  ]

  // Act
  const awaited = groupAwaitingPaneTab(addedGroups, 2)

  // Assert
  assert.equal(awaited, undefined)
})
