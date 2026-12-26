import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describeNodeServerLearningSave } from '../utils/describeNodeServerLearningSave'

// protects=the partial notice prints no terminal control or bidi override from the store's reason; fails_when=a color escape or the right-to-left override reaches the notice; no_claim=the store's own stripping
test('the partial notice strips controls from the reason', () => {
  // Arrange
  const firstReason = 'No response\u202E was\u001b[31m recorded.'

  // Act
  const notice = describeNodeServerLearningSave({
    kind: 'partial',
    firstReason,
    moreCount: 1,
  })

  // Assert
  assert.equal(
    notice.text,
    'Server replay saved as partial: No response was recorded (+1 more).',
  )
})

// protects=a cause the seal already worded is shown as it is, and a bare cause gets the prefix once; fails_when=the prefix appears twice; no_claim=cause cutting
test('a seal failure already worded is not prefixed twice', () => {
  // Arrange
  const worded = 'Learning replay could not be saved: timed out after 10 s.'

  // Act
  const alreadyWorded = describeNodeServerLearningSave({
    kind: 'failed',
    cause: worded,
  })
  const bare = describeNodeServerLearningSave({
    kind: 'failed',
    cause: 'EROFS: read-only.',
  })

  // Assert
  assert.equal(alreadyWorded.text, worded)
  assert.equal(
    bare.text,
    'Learning replay could not be saved: EROFS: read-only.',
  )
})

// protects=a failed notice prints no terminal or bidi control from the store's cause; fails_when=the raw cause with its controls reaches the notice; no_claim=how the notification renders
test('the failed notice strips controls from the cause', () => {
  // Arrange
  const cause = 'disk\u202E full\u001b[31m now'

  // Act
  const notice = describeNodeServerLearningSave({ kind: 'failed', cause })

  // Assert
  assert.equal(
    notice.text,
    'Learning replay could not be saved: disk full now.',
  )
})

// protects=a learner who presses Save while the second request is out reads that the first answer is kept and the second is not there yet; fails_when=the question says that no response will be saved although one is recorded, or hides the open one; no_claim=the dialog itself
test('the save question of a run with several requests says how many are not answered yet', () => {
  // Arrange
  const question = {
    kind: 'question',
    reached: 1,
    declared: 2,
    requestsLeft: 1,
    requestsUnanswered: 1,
  } as const

  // Act
  const texts = [true, false].map(
    (responseRecorded) =>
      describeNodeServerLearningSave({ ...question, responseRecorded }).text,
  )

  // Assert
  assert.deepEqual(texts, [
    'Saving stops the server run (1 of 2 stops recorded, response recorded; 1 sent request not answered yet; 1 declared request not sent yet). Save now?',
    'Saving stops the server run (1 of 2 stops recorded; no response recorded yet, so the response will not be saved; 1 declared request not sent yet). Save now?',
  ])
})

// protects=a learner who presses Save after the second of four requests reads what the replay will lack; fails_when=the question says the response is recorded and hides the unsent ones, or a run with one request changes its words; no_claim=the dialog itself
test('the save question of a run with several requests says how many are not sent yet', () => {
  // Arrange
  const question = {
    kind: 'question',
    reached: 1,
    declared: 2,
    responseRecorded: true,
  } as const

  // Act
  const texts = [2, 1, 0].map(
    (requestsLeft) =>
      describeNodeServerLearningSave({ ...question, requestsLeft }).text,
  )

  // Assert
  assert.deepEqual(texts, [
    'Saving stops the server run (1 of 2 stops recorded, response recorded; 2 declared requests not sent yet). Save now?',
    'Saving stops the server run (1 of 2 stops recorded, response recorded; 1 declared request not sent yet). Save now?',
    'Saving stops the server run (1 of 2 stops recorded, response recorded). Save now?',
  ])
})
