import assert from 'node:assert/strict'
import { test } from 'node:test'

import { stateLabelsOf } from '../replayFigures/stateLabels'

// Value: protects=the learner whose form writes a sentence into its state: each box has a label that fits and that they can tell from the next one; fails_when=a short value is changed, two long values that begin alike get one label, or a label is longer than a box holds; why_new=seen natively in Devin Desktop: a state of 43 characters was refused; seam=none
test('a long state gets a short label, and two that begin alike get labels that show where they differ', () => {
  // Arrange
  const first =
    "'The invoice could not be saved because the amount is missing in the form.'"
  const second =
    "'The invoice could not be saved because the customer is missing in the form.'"
  const third =
    "'The invoice could not be saved because the amount is missing in the draft.'"

  // Act
  const labels = stateLabelsOf([
    "'pending'",
    "'Missing Fields. Failed to Create Invoice.'",
    first,
    second,
    third,
  ])

  // Assert
  assert.deepEqual(labels, [
    "'pending'",
    "'Missing Fields. Failed to Create Invoi…",
    "'The invoice…the form.'",
    "'The invoice…the customer is missing in…",
    "'The invoice…the draft.'",
  ])
  assert.ok(labels.every((label) => label.length <= 40))
})

// Value: protects=the learner from a box without words and from two boxes that read the same; fails_when=an empty text leaves its box empty, or two values that differ only in what kind of value they are read alike; why_new=seen natively in Devin Desktop: a form's message starts as an empty text; seam=none
test('an empty state is named, and values that read alike are numbered', () => {
  // Act and assert
  assert.deepEqual(stateLabelsOf(['', "''"]), ['(empty text)', "''"])
  assert.deepEqual(stateLabelsOf(['1', '1', '2']), ['1', '1 (2)', '2'])
})
