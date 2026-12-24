import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { StudyService } from '../service'
import { waitForRunNews } from '../utils/waitForRunNews'

const RUN =
  'codebook://96d7e433-5d09-433f-8b75-90f3c1a9f24f/runs/5ef4c3b5-28a1-4d2e-8135-dc560a378b30'

type RunView = {
  state: string
  nextActions?: string[]
  libraryPhase?: string
  cleanupError?: { code: string }
}

/** A service whose run looks like the next of these each time it is looked at, and stays like the last. */
function runThrough(...views: Array<string | RunView>) {
  const seen: RunView[] = []
  const run = {}
  const service = {
    record: () => run,
    state: () => {
      const next = views[Math.min(seen.length, views.length - 1)] ?? ''
      const view = typeof next === 'string' ? { state: next } : next
      seen.push(view)
      return view
    },
  } as unknown as Pick<StudyService, 'record' | 'state'>
  return { service, seen, lastState: () => seen.at(-1)?.state }
}

const never = new AbortController().signal

// Protects from: a pause that stands for minutes while the chat sleeps, and a chat that reads its run before its own sleep and gives it up.
test('a waiting read goes on through the build and the start, and ends at the first pause', async () => {
  // Arrange
  const { service, lastState } = runThrough(
    'preparing',
    'preparing',
    'building',
    'running',
    'paused',
  )

  // Act
  await waitForRunNews(service, RUN, 45, never)

  // Assert
  assert.equal(lastState(), 'paused')
})

// Protects from: a chat that never tells the learner about the open dialog, also one that opened before the first read or for a library's build, or that is sent back at once, again and again, while they decide.
test('a waiting read ends when the editor asks the learner, and the next one when something came of the answer', async () => {
  // Arrange
  const swift = runThrough(
    'confirming',
    'confirming',
    'confirming',
    'building',
    'failed',
  )
  const library = runThrough('preparing', {
    state: 'preparing',
    libraryPhase: 'confirming',
  })

  // Act
  await waitForRunNews(swift.service, RUN, 45, never)
  const looksUntilAsked = swift.seen.length
  await waitForRunNews(swift.service, RUN, 45, never)
  await waitForRunNews(library.service, RUN, 45, never)

  // Assert
  assert.equal(looksUntilAsked, 1)
  assert.equal(swift.lastState(), 'failed')
  assert.equal(library.seen.length, 2)
})

// Protects from: a chat that reads a Chrome extension run over and over while a click is under way, and one that waits for a stop that nobody finishes.
test('a waiting read goes on while an extension click is under way, and answers at once when a stop failed', async () => {
  // Arrange
  const click = runThrough(
    { state: 'ready', nextActions: ['read-run', 'stop'] },
    { state: 'observing', nextActions: ['read-run', 'stop'] },
    { state: 'ready', nextActions: ['extension-click', 'stop'] },
  )
  const failedStop = runThrough({
    state: 'stopping',
    cleanupError: { code: 'CLEANUP_FAILED' },
    nextActions: ['stop'],
  })

  // Act
  await waitForRunNews(click.service, RUN, 45, never)
  await waitForRunNews(failedStop.service, RUN, 45, never)

  // Assert
  assert.equal(click.seen.length, 3)
  assert.equal(failedStop.seen.length, 1)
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
  assert.equal(ready.seen.length, 1)
  assert.deepEqual(history.seen, [])
  assert.ok(waitedMs >= 990 && waitedMs < 5_000, String(waitedMs))
  assert.ok(cancelled.seen.length <= 3)
})
