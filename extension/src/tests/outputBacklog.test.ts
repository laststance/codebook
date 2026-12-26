import assert from 'node:assert/strict'
import { test } from 'node:test'

import { OutputBacklog } from '../utils/outputBacklog'

// protects=a run that prints much behind a dialog fills the memory, or shows a cut output as if it were whole.
test('output beyond the limit keeps its end and says that its start is left out', () => {
  // Arrange
  const backlog = new OutputBacklog(6)

  // Act
  backlog.push('first\n')
  backlog.push('last\n')

  // Assert
  assert.equal(
    backlog.take(),
    '[Codebook: earlier output is left out here.]\n\nlast\n',
  )
})

// protects=the same output shows twice.
test('output that was taken is not given again', () => {
  // Arrange
  const backlog = new OutputBacklog(100)
  backlog.push('ready\n')
  backlog.take()

  // Act & Assert
  assert.equal(backlog.take(), '')
})
