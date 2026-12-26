import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BashSteps } from '../bashSteps'

/** What the shell a step was asked in reports, and what a shell it started reports. */
const own = (step: number) => ({ step, isStartedMeanwhile: false })
const started = (step: number) => ({ step, isStartedMeanwhile: true })

// All members of a pipeline inherit the step; each of them would pause for it.
test('a step pauses one of the shells it started, and still the shell it was asked in', () => {
  // Arrange
  const steps = new BashSteps()
  const step = steps.begin('into')

  // Act
  steps.end(started(step))

  // Assert
  assert.equal(steps.openAt(started(step)), undefined)
  assert.notEqual(steps.openAt(own(step)), undefined)
})

// Without this the learner would be thrown back into a background job they had left.
test('a step that ends in its own shell ends the later ones in the shells it started', () => {
  // Arrange
  const steps = new BashSteps()
  const step = steps.begin('into')
  steps.end(started(step))
  const stepInSubshell = steps.begin('into')

  // Act
  steps.end(own(step))

  // Assert
  assert.equal(steps.openAt(own(step)), undefined)
  assert.equal(steps.openAt(own(stepInSubshell)), undefined)
})

// A subshell that is over reports nothing any more; the step before it must not be lost with it.
test('a step that ends in a subshell leaves the one of the shell that started it open', () => {
  // Arrange
  const steps = new BashSteps()
  const step = steps.begin('into')
  steps.end(started(step))
  const stepInSubshell = steps.begin('into')

  // Act
  steps.end(own(stepInSubshell))

  // Assert
  assert.notEqual(steps.openAt(own(step)), undefined)
})

test('Continue ends every step', () => {
  // Arrange
  const steps = new BashSteps()
  const step = steps.begin('into')
  const next = steps.begin('into')

  // Act
  steps.cancel()

  // Assert
  assert.equal(steps.openAt(own(step)), undefined)
  assert.equal(steps.openAt(own(next)), undefined)
})
