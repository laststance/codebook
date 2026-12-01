import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isPaneActivityRetained } from '../utils/isPaneActivityRetained'

// Value: protects=a placement guard that took the report of another own pane accepts each pane's state before and after the editor told that pane; fails_when=only the state of one of the two moments is accepted, so the pane's own report refuses the entry; no_claim=when the editor sends those reports
test('a pane that reports its state after its group did is no change of the learner’s', () => {
  // Arrange
  const beforeItsReport = false,
    afterItsReport = true,
    settled = true

  // Act
  const answers = [
    isPaneActivityRetained(beforeItsReport, false, settled),
    isPaneActivityRetained(afterItsReport, false, settled),
  ]

  // Assert
  assert.deepEqual(answers, [true, true])
})

// Value: protects=a pane whose active state changed while the guard took no report of an own pane is the learner's change; fails_when=a missing settled state counts as any state, so a learner's click into a pane is adopted; no_claim=the Application's inactive report that Cursor sends as noise, which the guard accepts elsewhere
test('a pane that became active while no own pane was reported is the learner’s change', () => {
  // Arrange
  const settled = undefined

  // Act
  const answers = [
    isPaneActivityRetained(true, false, settled),
    isPaneActivityRetained(false, true, settled),
    isPaneActivityRetained(undefined, true, settled),
  ]

  // Assert
  assert.deepEqual(answers, [false, false, false])
})

// Value: protects=a pane that neither reports the armed state nor the settled one is refused also after a report was taken; fails_when=a taken report accepts every state of both panes; no_claim=a report the guard takes again for another own pane
test('a pane that was closed after an own pane’s report was taken is refused', () => {
  // Arrange
  const closed = undefined

  // Act
  const answer = isPaneActivityRetained(closed, false, true)

  // Assert
  assert.equal(answer, false)
})
