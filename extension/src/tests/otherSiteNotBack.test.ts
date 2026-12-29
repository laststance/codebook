import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { OPEN, pageStopsRun } from './utils/pageStopsRunHarness'

const OTHER = 'http://127.0.0.1:4555'

// Value: protects=a run whose every input was sent keeps its pauses when the page leaves for good while the picture of its result is taken: it ends as completed, and says that the result was not seen again; fails_when=the run's own deadline comes first and ends it as failed
test('a page that leaves for good while its result is pictured ends the run with what was seen', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()
  run.follow('22', '/orders/new').answer()
  await run.pauseInForm()
  const { pause } = await run.pauseOf('browser')
  run.landOn('/orders/new', 'within-document')
  const steps = run.run as unknown as {
    captureResult(...given: unknown[]): Promise<void>
  }
  const take = steps.captureResult.bind(run.run)
  let hasLeft = false
  steps.captureResult = async (...given): Promise<void> => {
    if (!hasLeft) {
      hasLeft = true
      run.openDocument('7', '/start').redirect(`${OTHER}/authorize`)
      run.landOn(`${OTHER}/authorize`, 'document', 'loader-7')
    }
    await take(...given)
  }

  // Act
  await run.run.continue('browser', pause)
  await waitUntil(
    () => ['completed', 'failed'].includes(run.run.view().status),
    'the end of the run',
    45_000,
  )

  // Assert
  assert.deepEqual([...run.run.view().failures], [])
  assert.equal(run.run.view().status, 'completed')
})
