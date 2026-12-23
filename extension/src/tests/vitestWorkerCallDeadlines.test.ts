import assert from 'node:assert/strict'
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
const safeTimers = Symbol('vitest:SAFE_TIMERS')

afterEach(() => {
  for (const timer of started.splice(0)) clearTimeout(timer)
  globalThis.setTimeout = realSetTimeout
  Reflect.deleteProperty(globalThis, safeTimers)
})

/** Starts the timer Vitest 3's call library (`birpc`) sets for one call from the worker: 60 seconds, unreferenced, with its own callback. */
function waitingVitestCall(method: string): ReadableTimer {
  const options: { onTimeoutError?: (method: string) => unknown } = {}
  const timer = realSetTimeout(() => {
    if (options.onTimeoutError?.(method) !== true)
      throw new Error(`[birpc] timeout on calling "${method}"`)
  }, 60_000).unref()
  started.push(timer)
  return timer as ReadableTimer
}

/** Starts a timer of the studied test. */
function testTimer(milliseconds: number): ReadableTimer {
  const timer = realSetTimeout(() => undefined, milliseconds).unref()
  started.push(timer)
  return timer as ReadableTimer
}

// protects=a learner who reads for over a minute at a pause of a Vitest 3 test gets a run that failed with `Timeout calling "onTaskUpdate"`, although the test passed.
test("a pause ends the time limit of every call Vitest 3's worker waits on", () => {
  // Arrange
  const update = waitingVitestCall('onTaskUpdate')
  const fetched = waitingVitestCall('fetch')

  // Act
  const released: unknown = runInThisContext(
    VITEST_WORKER_CALL_RELEASE_EXPRESSION,
  )

  // Assert
  assert.equal(released, 2)
  assert.equal(update._destroyed, true)
  assert.equal(fetched._destroyed, true)
})

// protects=a studied test's own 60-second timer (a cache's lifetime, for example) never fires after a pause, so the explained behavior is not the code's.
test("a pause leaves the test's own timers running, one of 60 seconds included", () => {
  // Arrange
  const before = testTimer(60_000)
  const call = waitingVitestCall('onTaskUpdate')
  const after = testTimer(60_000)
  const shorter = testTimer(59_000)

  // Act
  const released: unknown = runInThisContext(
    VITEST_WORKER_CALL_RELEASE_EXPRESSION,
  )

  // Assert
  assert.equal(released, 1)
  assert.equal(call._destroyed, true)
  assert.equal(before._destroyed, false)
  assert.equal(after._destroyed, false)
  assert.equal(shorter._destroyed, false)
})

// protects=a test that uses vi.useFakeTimers() still fails after a long pause, or finds a timer of Codebook's in its fake clock.
test('a pause while the test uses fake timers still ends the limit, and sets no fake timer', () => {
  // Arrange
  const call = waitingVitestCall('onTaskUpdate')
  let fakeTimers = 0
  Object.defineProperty(globalThis, safeTimers, {
    configurable: true,
    value: { setTimeout: realSetTimeout, clearTimeout },
  })
  globalThis.setTimeout = (() => {
    fakeTimers += 1
    return { id: fakeTimers }
  }) as unknown as typeof setTimeout

  // Act
  const released: unknown = runInThisContext(
    VITEST_WORKER_CALL_RELEASE_EXPRESSION,
  )

  // Assert
  assert.equal(released, 1)
  assert.equal(call._destroyed, true)
  assert.equal(fakeTimers, 0)
})

// protects=Codebook touches the timers of a Vitest that sets no limit.
test('only Vitest 3 limits the calls of its worker', () => {
  // Arrange, Act, Assert
  assert.equal(hasVitestWorkerCallDeadlines(3), true)
  assert.equal(hasVitestWorkerCallDeadlines(4), false)
  assert.equal(hasVitestWorkerCallDeadlines(5), false)
})
