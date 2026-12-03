import assert from 'node:assert/strict'
import { test } from 'node:test'

import { answerWhenSettled } from '../utils/answerWhenSettled'
import { OwnEffectAnswers } from '../utils/ownEffectAnswers'

// Value: protects=an editor report that comes while Codebook's own step is not answered yet counts as that step's, however late a busy editor sends it, up to the answer wait (Issue 398 Task 21: a handoff reported 1,600 ms after its command); fails_when=the window runs from the step's issue, so a report 1,600 ms later reads as the learner's change; no_claim=how late a real editor answers
test('a report while Codebook’s own step waits for its answer counts as that step’s until the answer wait ends', () => {
  // Arrange
  const answers = new OwnEffectAnswers(5_000, 1_500)
  answers.issue(0)

  // Act
  const follows = [
    answers.follows(1_600),
    answers.follows(5_000),
    answers.follows(5_001),
  ]

  // Assert
  assert.deepEqual(follows, [true, true, false])
})

// Value: protects=once the editor answered Codebook's step, only reports within the noise window after that answer count as the step's; fails_when=an answered step keeps the allowance open, so the learner's click long after it passes for Codebook's own report; no_claim=which reports the editor sends after the answer
test('a report counts as Codebook’s own step’s only within the noise window after the editor answered it', () => {
  // Arrange
  const answers = new OwnEffectAnswers(5_000, 1_500)
  const answer = answers.issue(0)

  // Act
  answer(1_700)
  const follows = [answers.follows(3_200), answers.follows(3_201)]

  // Assert
  assert.deepEqual(follows, [true, false])
})

// Value: protects=an answer that comes after the answer wait opens no window, so a step the editor answers only much later never excuses the learner's click at that moment; fails_when=a late answer opens the noise window again; no_claim=why the editor answered late
test('an answer after the answer wait opens no window for Codebook’s own step', () => {
  // Arrange
  const answers = new OwnEffectAnswers(5_000, 1_500)
  const answer = answers.issue(0)

  // Act
  answer(5_001)

  // Assert
  assert.equal(answers.follows(5_002), false)
})

// Value: protects=one step's second answer opens no new window, so a pane's later report of the learner's click cannot answer a step the editor answered before; fails_when=every report re-opens the window of an answered step; no_claim=which report answered the step first
test('a second answer of one of Codebook’s own steps opens no new window', () => {
  // Arrange
  const answers = new OwnEffectAnswers(5_000, 1_500)
  const answer = answers.issue(0)
  answer(100)

  // Act
  answer(4_000)

  // Assert
  assert.equal(answers.follows(4_100), false)
})

// Value: protects=before Codebook issued any step, no report counts as its own; fails_when=an empty record excuses the learner's first click; no_claim=what the guard does with the answer
test('no report counts as Codebook’s own step before Codebook issued one', () => {
  // Arrange
  const answers = new OwnEffectAnswers(5_000, 1_500)

  // Act
  const follows = answers.follows(0)

  // Assert
  assert.equal(follows, false)
})

// Value: protects=a command or shown document is answered once the editor settled it, fulfilled or rejected, and the caller still gets the editor's own result; fails_when=a rejected step is never answered and holds the allowance open until the wait ends, or the answer swallows the caller's rejection; no_claim=the time the editor took
test('a step the editor settles, fulfilled or rejected, is answered and the caller keeps its result', async () => {
  // Arrange
  const answered: string[] = []
  const fulfilled = Promise.resolve('done')
  const rejected = Promise.reject(new Error('Injected command failure'))

  // Act
  answerWhenSettled(fulfilled, () => answered.push('fulfilled'))
  answerWhenSettled(rejected, () => answered.push('rejected'))
  const results = await Promise.allSettled([fulfilled, rejected])

  // Assert
  assert.deepEqual(answered, ['fulfilled', 'rejected'])
  assert.deepEqual(
    results.map((result) =>
      result.status === 'fulfilled' ? result.value : result.reason.message,
    ),
    ['done', 'Injected command failure'],
  )
})
