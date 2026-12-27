import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { BashScriptState } from '../bashScriptRuntimeTypes'
import type { PhpTestState } from '../phpTestRuntimeTypes'
import type { StudyService } from '../service'
import { waitForRunNews } from '../utils/waitForRunNews'

const RUN =
  'codebook://96d7e433-5d09-433f-8b75-90f3c1a9f24f/runs/5ef4c3b5-28a1-4d2e-8135-dc560a378b30'

type RunView = {
  state: string
  nextActions?: string[]
  whileAsking?: string
  cleanupError?: { code: string }
}

/** A run in one state; while it is `confirming`, the editor asks the learner. */
const viewOf = (state: string): RunView =>
  state === 'confirming'
    ? { state, whileAsking: 'The editor asks the learner now.' }
    : { state }

/** A service whose run looks like the next of these each time it is looked at, and stays like the last. */
function runThrough(...views: Array<string | RunView>) {
  const seen: RunView[] = []
  const run = {}
  const service = {
    record: () => run,
    state: () => {
      const next = views[Math.min(seen.length, views.length - 1)] ?? ''
      const view = typeof next === 'string' ? viewOf(next) : next
      seen.push(view)
      return view
    },
  } as unknown as Pick<StudyService, 'record' | 'state'>
  return { service, seen, lastState: () => seen.at(-1)?.state }
}

/** A wait of one chat, as long as it may be, that nobody takes back. */
const wait = {
  waitSeconds: 45,
  signal: new AbortController().signal,
  reader: {},
}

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
  await waitForRunNews(service, RUN, wait)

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
    whileAsking: 'The editor asks the learner now.',
  })

  // Act
  await waitForRunNews(swift.service, RUN, wait)
  const looksUntilAsked = swift.seen.length
  await waitForRunNews(swift.service, RUN, wait)
  await waitForRunNews(library.service, RUN, wait)

  // Assert
  assert.equal(looksUntilAsked, 1)
  assert.equal(swift.lastState(), 'failed')
  assert.equal(library.seen.length, 2)
})

// Protects from: a chat that asks the learner in the chat whether they chose Run once, because its second read came back at once with the open dialog it had just seen (Copilot Chat with MAI Code 2, 2026-12-25).
test('a waiting read after one that did not wait and showed the open question answers once the learner decided', async () => {
  // Arrange
  const { service, seen, lastState } = runThrough(
    'confirming',
    'confirming',
    'confirming',
    'running',
    'paused',
  )

  // Act
  await waitForRunNews(service, RUN, {
    ...wait,
    waitSeconds: 0,
    reader: service,
  })
  const looksOfTheFirstRead = seen.length
  await waitForRunNews(service, RUN, { ...wait, reader: service })

  // Assert
  assert.equal(looksOfTheFirstRead, 1)
  assert.equal(lastState(), 'paused')
})

// Protects from: a chat that never hears of the dialog because another chat, or its own request that was taken back, heard of it first.
test('each chat that waits on a run hears of its question', async () => {
  // Arrange
  const { service, lastState } = runThrough('confirming')
  const takenBack = AbortSignal.abort()
  const secondChat = { ...wait, reader: {} }

  // Act
  await waitForRunNews(service, RUN, { ...secondChat, signal: takenBack })
  await waitForRunNews(service, RUN, wait)
  const startedMs = performance.now()
  await waitForRunNews(service, RUN, secondChat)

  // Assert
  assert.equal(lastState(), 'confirming')
  assert.ok(performance.now() - startedMs < 1_000)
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
  await waitForRunNews(click.service, RUN, wait)
  await waitForRunNews(failedStop.service, RUN, wait)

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
  await waitForRunNews(ready.service, RUN, wait)
  await waitForRunNews(history.service, 'codebook://node-history', wait)
  const startedMs = performance.now()
  await waitForRunNews(slow.service, RUN, { ...wait, waitSeconds: 1 })
  const waitedMs = performance.now() - startedMs
  const cancelledWait = waitForRunNews(cancelled.service, RUN, {
    ...wait,
    signal: request.signal,
  })
  request.abort()
  await cancelledWait

  // Assert
  assert.equal(ready.seen.length, 1)
  assert.deepEqual(history.seen, [])
  assert.ok(waitedMs >= 990 && waitedMs < 5_000, String(waitedMs))
  assert.ok(cancelled.seen.length <= 3)
})

// Protects from: a chat that is sent back at once, again and again, while a Bash script or a PHP test runs, or that sleeps past its pause; a new state of the run has to be sorted here before it compiles.
test('a waiting read knows for every state of a Bash script and a PHP test run whether the chat has something to do', async () => {
  // Arrange
  const answers: Record<
    BashScriptState | PhpTestState | 'stopping',
    'waits' | 'answers'
  > = {
    preparing: 'waits',
    confirming: 'answers',
    running: 'waits',
    paused: 'answers',
    'learner-paused': 'answers',
    stopping: 'waits',
    ended: 'answers',
    stopped: 'answers',
    failed: 'answers',
  }

  // Act
  const observed = await Promise.all(
    Object.keys(answers).map(async (state) => {
      const { service, seen } = runThrough('preparing', state, 'paused')
      await waitForRunNews(service, RUN, { ...wait, reader: {} })
      return [state, seen.length === 2 ? 'answers' : 'waits']
    }),
  )

  // Assert
  assert.deepEqual(Object.fromEntries(observed), answers)
})
