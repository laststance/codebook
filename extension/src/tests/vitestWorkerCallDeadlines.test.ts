import assert from 'node:assert/strict'
import { createHook } from 'node:async_hooks'
import { afterEach, test } from 'node:test'
import { runInThisContext } from 'node:vm'

import {
  hasVitestWorkerCallDeadlines,
  VITEST_WORKER_CALL_RELEASE_EXPRESSION,
} from '../utils/vitestWorkerCallDeadlines'

/** A Node timer as the test reads it: Node marks a timer that ended or was cleared. */
type ReadableTimer = NodeJS.Timeout & { _destroyed: boolean }

const started: NodeJS.Timeout[] = []
const realSetTimeout = globalThis.setTimeout
const realToString = Function.prototype.toString

afterEach(() => {
  globalThis.setTimeout = realSetTimeout
  Function.prototype.toString = realToString
  for (const timer of started.splice(0)) clearTimeout(timer)
})

/** Keeps the release function as the run does before the test file runs, on the realm's own functions. */
const prepareRelease = () =>
  runInThisContext(VITEST_WORKER_CALL_RELEASE_EXPRESSION) as () => unknown

/** Starts a timer and has it cleared once the test ends. */
function keep(timer: NodeJS.Timeout): ReadableTimer {
  started.push(timer.unref())
  return timer as ReadableTimer
}

/** Starts the timer Vitest 3.1.4's call library (`birpc`) sets for one call from the worker. */
function waitingVitestCall(method: string): ReadableTimer {
  const options: { onTimeoutError?: (name: string) => unknown } = {}
  const rpcPromiseMap = new Map<string, unknown>()
  const id = method
  return keep(
    realSetTimeout(() => {
      try {
        const handleResult = options.onTimeoutError?.(method)
        if (handleResult !== true)
          throw new Error(`[birpc] timeout on calling "${method}"`)
      } finally {
        rpcPromiseMap.delete(id)
      }
    }, 60_000),
  )
}

// protects=a learner who reads for over a minute at a pause of a Vitest 3 test gets a run that failed with `Timeout calling "onTaskUpdate"`, although the test passed.
test("a pause ends the time limit of every call Vitest 3's worker waits on", () => {
  // Arrange
  const release = prepareRelease()
  const update = waitingVitestCall('onTaskUpdate')
  const fetched = waitingVitestCall('fetch')

  // Act
  const released = release()

  // Assert
  assert.equal(released, 2)
  assert.equal(update._destroyed, true)
  assert.equal(fetched._destroyed, true)
  assert.equal(release(), 0)
})

// protects=a studied test's own 60-second timer (a cache's lifetime, or one that also names onTimeoutError) never fires after a pause, so the explained behavior is not the code's (Codex, focused check of cbd24e261).
test("a pause leaves the test's own 60-second timers running, also those that name onTimeoutError", () => {
  // Arrange
  const release = prepareRelease()
  const options = { onTimeoutError: () => undefined }
  const cache = keep(realSetTimeout(() => undefined, 60_000))
  const named = keep(realSetTimeout(function onTimeoutError() {}, 60_000))
  const repeated = keep(setInterval(() => options.onTimeoutError(), 60_000))
  const call = waitingVitestCall('onTaskUpdate')

  // Act
  const released = release()

  // Assert
  assert.equal(released, 1)
  assert.equal(call._destroyed, true)
  assert.equal(cache._destroyed, false)
  assert.equal(named._destroyed, false)
  assert.equal(repeated._destroyed, false)
})

// protects=a test that fakes the timers or watches Function.prototype.toString counts a call of Codebook's, or still fails after a long pause.
test('a pause while the test uses fake timers and spies ends the limit through the functions kept before the test ran', () => {
  // Arrange
  const release = prepareRelease()
  const call = waitingVitestCall('onTaskUpdate')
  const seen: string[] = []
  globalThis.setTimeout = (() => {
    seen.push('setTimeout')
    return {}
  }) as unknown as typeof setTimeout
  Function.prototype.toString = function (this: () => unknown) {
    seen.push('toString')
    return realToString.call(this)
  }

  // Act
  const released = release()

  // Assert
  assert.equal(released, 1)
  assert.equal(call._destroyed, true)
  assert.deepEqual(seen, [])
})

// protects=a test that sets very many 60-second timers after Vitest's call still fails after a long pause, with no word why (Codex, focused check of 315bf76cf).
test("a pause ends the limit of a call behind 20,000 of the test's own 60-second timers", () => {
  // Arrange
  const release = prepareRelease()
  const call = waitingVitestCall('onTaskUpdate')
  for (let count = 0; count < 20_000; count += 1)
    keep(realSetTimeout(() => undefined, 60_000))

  // Act
  const released = release()

  // Assert
  assert.equal(released, 1)
  assert.equal(call._destroyed, true)
})

// protects=a test that counts async resources sees a timer of Codebook's at each pause (Codex, focused check of 315bf76cf).
test('a pause creates no timer that the async hooks of the test see', () => {
  // Arrange
  const release = prepareRelease()
  waitingVitestCall('onTaskUpdate')
  const created: string[] = []
  const hook = createHook({
    init: (_id, type) => {
      created.push(type)
    },
  }).enable()

  // Act
  const released = release()
  hook.disable()

  // Assert
  assert.equal(released, 1)
  assert.deepEqual(created, [])
})

// protects=Codebook touches the timers of a Vitest that sets no limit.
test('only Vitest 3 limits the calls of its worker', () => {
  // Arrange, Act, Assert
  assert.equal(hasVitestWorkerCallDeadlines(3), true)
  assert.equal(hasVitestWorkerCallDeadlines(4), false)
  assert.equal(hasVitestWorkerCallDeadlines(5), false)
})
