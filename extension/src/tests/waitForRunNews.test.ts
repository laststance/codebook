import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { StudyService } from '../service'
import { waitForRunNews } from '../utils/waitForRunNews'

const RUN =
  'codebook://96d7e433-5d09-433f-8b75-90f3c1a9f24f/runs/5ef4c3b5-28a1-4d2e-8135-dc560a378b30'

/** A service whose run is in the next of these states each time it is looked at, and stays in the last. */
function runThrough(...states: string[]) {
  const seen: string[] = []
  const service = {
    record: () => ({}),
    state: () => {
      const state = states[Math.min(seen.length, states.length - 1)] ?? ''
      seen.push(state)
      return { state }
    },
  } as unknown as Pick<StudyService, 'record' | 'state'>
  return { service, seen }
}

const never = new AbortController().signal

// Protects from: a pause that stands for minutes while the chat sleeps, and a chat that reads its run before its own sleep and gives it up.
test('a waiting read goes on through the build and the start, and ends at the first pause', async () => {
  // Arrange
  const { service, seen } = runThrough(
    'preparing',
    'preparing',
    'building',
    'running',
    'paused',
  )

  // Act
  await waitForRunNews(service, RUN, 45, never)

  // Assert
  assert.equal(seen.at(-1), 'paused')
})

// Protects from: a chat that never tells the learner about the open dialog, or that is sent back at once, again and again, while they decide.
test('a waiting read ends when the editor asks the learner, and the next one when the learner answered', async () => {
  // Arrange
  const asks = runThrough('preparing', 'preparing', 'confirming')
  const answered = runThrough(
    'confirming',
    'confirming',
    'confirming',
    'building',
    'failed',
  )

  // Act
  await waitForRunNews(asks.service, RUN, 45, never)
  await waitForRunNews(answered.service, RUN, 45, never)

  // Assert
  assert.equal(asks.seen.at(-1), 'confirming')
  assert.equal(answered.seen.at(-1), 'failed')
})

// Protects from: a wait that keeps a chat from a run it could act on, or that outlives its time or its request.
test('a waiting read answers at once when the run is ready or is no run, and ends with its time and its request', async () => {
  // Arrange
  const ready = runThrough('ready')
  const history = runThrough('running')
  const slow = runThrough('running')
  const cancelled = runThrough('running')
  const request = new AbortController()

  // Act
  await waitForRunNews(ready.service, RUN, 45, never)
  await waitForRunNews(history.service, 'codebook://node-history', 45, never)
  const startedMs = performance.now()
  await waitForRunNews(slow.service, RUN, 1, never)
  const waitedMs = performance.now() - startedMs
  const wait = waitForRunNews(cancelled.service, RUN, 45, request.signal)
  request.abort()
  await wait

  // Assert
  assert.deepEqual(ready.seen.at(-1), 'ready')
  assert.deepEqual(history.seen, [])
  assert.ok(waitedMs >= 1_000 && waitedMs < 5_000, String(waitedMs))
  assert.ok(cancelled.seen.length <= 3)
})
