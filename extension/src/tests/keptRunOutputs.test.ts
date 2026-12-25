import assert from 'node:assert/strict'
import { test } from 'node:test'

import { KeptRunOutputs } from '../studyWorkspace/keptRunOutputs'

// protects=a finished run's terminal stands beside every later run, because the editor refused its close once and nobody asked again.
test('a finished output the editor did not close is asked again with the next run', async () => {
  // Arrange
  const outputs = new KeptRunOutputs()
  const answers = [false, true]
  const asked: string[] = []
  outputs.keep(async () => {
    asked.push('stuck')
    return answers.shift()!
  })
  outputs.keep(async () => {
    asked.push('closes')
    return true
  })

  // Act
  await outputs.closeAll()
  await outputs.closeAll()
  await outputs.closeAll()

  // Assert
  assert.deepEqual(asked, ['stuck', 'closes', 'stuck'])
})

// protects=one terminal whose close throws leaves the others open.
test('a close that throws counts as refused and stops no other', async () => {
  // Arrange
  const outputs = new KeptRunOutputs()
  const asked: string[] = []
  outputs.keep(async () => {
    asked.push('throws')
    throw new Error('The terminal is gone from the editor.')
  })
  outputs.keep(async () => {
    asked.push('closes')
    return true
  })

  // Act
  await outputs.closeAll()
  await outputs.closeAll()

  // Assert
  assert.deepEqual(asked, ['throws', 'closes', 'throws'])
})
