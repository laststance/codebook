import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { BunTestWindow } from '../runtimeSupport/bunTestHold'
import { markOtherTimersWork } from '../runtimeSupport/bunTestTimers'

/** A callback as a timer function is given one. */
type Callback = (this: unknown, ...args: unknown[]) => unknown

/** The three timer functions an owner holds. */
type Timers = Record<'setTimeout' | 'setInterval' | 'setImmediate', unknown>

/**
 * Timer functions that fire only when a test says so, in place of Bun's.
 * @returns The functions as the global object holds them, and `fire`, which runs the callback that was set last, with the `this` and arguments a runtime gives it.
 */
function timersOnDemand() {
  let latest: Callback | undefined
  const set = (callback: Callback): string => {
    latest = callback
    return 'a timer'
  }
  return {
    timers: {
      setTimeout: (callback: Callback) => set(callback),
      setInterval: (callback: Callback) => set(callback),
      setImmediate: (callback: Callback) => set(callback),
    } satisfies Timers,
    fire: (...args: unknown[]): unknown =>
      latest === undefined
        ? undefined
        : Reflect.apply(latest, 'the timer', args),
  }
}

/**
 * Calls the timer function an owner holds now, as the test's code calls it.
 * @param timers - The owner.
 * @param name - Which timer function.
 * @param args - What it is called with.
 * @returns What it returned.
 */
function callTimer(
  timers: Timers,
  name: keyof Timers,
  ...args: unknown[]
): unknown {
  const timerFunction = timers[name]
  assert.ok(typeof timerFunction === 'function')
  return Reflect.apply(timerFunction, undefined, args)
}

for (const name of ['setTimeout', 'setInterval', 'setImmediate'] as const)
  // Value: protects=each timer function marks the work of a callback set before the test: when the callback fires while the test runs, the work reads as another timer's, and once it returned, the test's own work does not; fails_when=one of the three functions is not replaced, or the mark stays after the callback; no_claim=Bun's own timers (bunTestOutsideWork.test.ts).
  test(`a ${name} callback set before the test reads as another timer’s work while the test runs`, () => {
    // Arrange
    const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
    const { timers, fire } = timersOnDemand()
    const isOtherTimersWork = markOtherTimersWork(testWindow, () => true, [
      timers,
    ])
    const readings: unknown[] = []
    callTimer(timers, name, () => readings.push(isOtherTimersWork?.()))

    // Act
    testWindow.insideTest = true
    testWindow.testsEntered = 1
    fire()
    readings.push(isOtherTimersWork?.())

    // Assert
    assert.deepEqual(readings, [true, false])
  })

// Value: protects=the running test's own timer is its work: a callback the test set and that fires while the same test runs reads as no other timer's; fails_when=every callback is marked, so a stop the test reaches through its own timer is never captured; no_claim=a callback that fires after the test ended.
test('a callback the running test set does not read as another timer’s work', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: true, testsEntered: 1 }
  const { timers, fire } = timersOnDemand()
  const isOtherTimersWork = markOtherTimersWork(testWindow, () => true, [
    timers,
  ])
  const readings: unknown[] = []

  // Act
  callTimer(timers, 'setTimeout', () => readings.push(isOtherTimersWork?.()))
  fire()

  // Assert
  assert.deepEqual(readings, [false])
})

// Value: protects=a timer an earlier attempt of the cited test left behind is not the running attempt's work: set while the first test entry ran, it fires while the second runs and reads as another timer's; fails_when=any test's timer counts as the running test's; no_claim=Bun's retry itself (bunTestOutsideWork.test.ts).
test('a callback an earlier attempt of the test set reads as another timer’s work in the next attempt', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: true, testsEntered: 1 }
  const { timers, fire } = timersOnDemand()
  const isOtherTimersWork = markOtherTimersWork(testWindow, () => true, [
    timers,
  ])
  const readings: unknown[] = []
  callTimer(timers, 'setTimeout', () => readings.push(isOtherTimersWork?.()))

  // Act
  testWindow.testsEntered = 2
  fire()

  // Assert
  assert.deepEqual(readings, [true])
})

// Value: protects=another timer's work stays so in the timers it sets: a callback set before the test fires while the test runs and sets a timer, whose callback then reads as another timer's too; fails_when=a timer set while a test runs counts as the test's whoever set it, so a chain of load-time timers becomes the test's work at its second link; no_claim=the promise continuations of that work (the next test).
test('a callback set by another timer’s work while the test runs reads as another timer’s work', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const isOtherTimersWork = markOtherTimersWork(testWindow, () => true, [
    timers,
  ])
  const readings: unknown[] = []
  callTimer(timers, 'setTimeout', () => {
    callTimer(timers, 'setTimeout', () => readings.push(isOtherTimersWork?.()))
  })
  testWindow.insideTest = true
  testWindow.testsEntered = 1

  // Act
  fire()
  fire()

  // Assert
  assert.deepEqual(readings, [true])
})

// Value: protects=another timer's work stays so past its awaits: an async callback set before the test awaits, and its continuation still reads as another timer's, while a continuation of the test's own work does not; fails_when=the mark lasts only while the callback runs synchronously; no_claim=a promise continuation that began before the test outside any timer callback.
test('another timer’s async callback reads as another timer’s work after its await, and the test’s own await does not', async () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const isOtherTimersWork = markOtherTimersWork(testWindow, () => true, [
    timers,
  ])
  const readings: unknown[] = []
  callTimer(timers, 'setTimeout', async () => {
    await Promise.resolve()
    readings.push(isOtherTimersWork?.())
  })
  testWindow.insideTest = true
  testWindow.testsEntered = 1

  // Act
  await fire()
  readings.push(isOtherTimersWork?.())

  // Assert
  assert.deepEqual(readings, [true, false])
})

// Value: protects=nothing is marked while the test file loads: a callback that fires then reads as no other timer's, so a test or hook it registers is registered outside any async context; fails_when=a load-time callback runs in an async context while tests are registered, and Bun 1.4.5 then never ends such a test; no_claim=Bun's reading of a test's parameters (bunTestOutsideWork.test.ts).
test('a callback that fires while the test file loads runs unmarked', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const isOtherTimersWork = markOtherTimersWork(testWindow, () => false, [
    timers,
  ])
  const readings: unknown[] = []

  // Act
  callTimer(timers, 'setTimeout', () => readings.push(isOtherTimersWork?.()))
  fire()

  // Assert
  assert.deepEqual(readings, [false])
})

// Value: protects=a timer function and its callback keep what they are given and give: the function's result, the callback's this, arguments and result, for the test's own timer and for another timer's; fails_when=a replaced function swallows the timer it made, or a marked callback loses its this, an argument or the promise it returns; no_claim=Bun's own timer objects (bunTestOutsideWork.test.ts).
test('a replaced timer function returns its timer, and a marked callback keeps its this, arguments and result', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: true, testsEntered: 1 }
  const { timers, fire } = timersOnDemand()
  markOtherTimersWork(testWindow, () => true, [timers])
  const calls: unknown[] = []
  const callback: Callback = function (...args) {
    calls.push([this, ...args])
    return 'its result'
  }

  // Act
  const timer = callTimer(timers, 'setTimeout', callback, 5)
  const ownResult = fire('first', 'second')
  testWindow.testsEntered = 2
  const otherResult = fire('third')

  // Assert
  assert.deepEqual(
    { timer, ownResult, otherResult, calls },
    {
      timer: 'a timer',
      ownResult: 'its result',
      otherResult: 'its result',
      calls: [
        ['the timer', 'first', 'second'],
        ['the timer', 'third'],
      ],
    },
  )
})

// Value: protects=a call the timer function refuses reaches it as the test made it, so the test sees the runtime's own refusal: no arguments, or a first argument that is no function; fails_when=the replaced function adds an argument or wraps a value that is no function, which changes the error the test gets; no_claim=Bun's wording of the refusal.
test('a timer function called without a function gets exactly the arguments it was called with', () => {
  // Arrange
  const received: unknown[][] = []
  const timers: Timers = {
    setTimeout: (...args: unknown[]) => received.push(args),
    setInterval: () => undefined,
    setImmediate: () => undefined,
  }
  markOtherTimersWork({ insideTest: false, testsEntered: 0 }, () => true, [
    timers,
  ])

  // Act
  callTimer(timers, 'setTimeout')
  callTimer(timers, 'setTimeout', 'no function', 5)

  // Assert
  assert.deepEqual(received, [[], ['no function', 5]])
})

// Value: protects=a replaced timer function keeps its own properties, in both directions: the promisify form a test reads, and a property set later, as Bun's fake timers set clock; fails_when=the replacement is a plain function without them, so util.promisify calls it with the delay first and test libraries miss the fake timers; no_claim=String(setTimeout).
test('a replaced timer function keeps the properties of the one it replaces', () => {
  // Arrange
  const custom = Symbol('promisify')
  const original = Object.assign(() => undefined, { [custom]: 'a promise' })
  const timers: Timers = {
    setTimeout: original,
    setInterval: () => undefined,
    setImmediate: () => undefined,
  }

  // Act
  markOtherTimersWork({ insideTest: false, testsEntered: 0 }, () => true, [
    timers,
  ])
  const replacement = timers.setTimeout
  assert.ok(typeof replacement === 'function')
  Reflect.set(replacement, 'clock', true)

  // Assert
  assert.deepEqual(
    {
      isReplaced: replacement !== original,
      custom: Reflect.get(replacement, custom),
      clock: Reflect.get(original, 'clock'),
    },
    { isReplaced: true, custom: 'a promise', clock: true },
  )
})

// Value: protects=two owners that share their timer functions still share them once replaced, as the global object and node:timers do; fails_when=each owner gets its own replacement, so a test that compares the two, or a library that keys on the function, sees two functions; no_claim=Bun's node:timers (bunTestOutsideWork.test.ts).
test('timer functions that two owners share stay shared once replaced', () => {
  // Arrange
  const { timers } = timersOnDemand()
  const global: Timers = { ...timers }
  const module: Timers = { ...timers }

  // Act
  const isOtherTimersWork = markOtherTimersWork(
    { insideTest: false, testsEntered: 0 },
    () => true,
    [global, module],
  )

  // Assert
  assert.equal(typeof isOtherTimersWork, 'function')
  assert.notEqual(global.setTimeout, timers.setTimeout)
  assert.deepEqual(
    [
      global.setTimeout === module.setTimeout,
      global.setInterval === module.setInterval,
      global.setImmediate === module.setImmediate,
    ],
    [true, true, true],
  )
})

// Value: protects=a test process whose bunfig.toml preload made a timer function a property that throws when it is set still runs its tests: the bootstrap learns that it cannot tell the work apart, and nothing is thrown; fails_when=the setter's error leaves the marks, which ends the preload before the hold is published, so the learner's test never starts; no_claim=what the run does without a window (ownedNodeTestRunBun.test.ts).
test('a timer function whose property throws when it is set yields no reader and no error', () => {
  // Arrange
  const { timers } = timersOnDemand()
  const locked = Object.defineProperty({ ...timers }, 'setTimeout', {
    configurable: true,
    get: () => timers.setTimeout,
    set: () => {
      throw new Error('locked')
    },
  })

  // Act
  const isOtherTimersWork = markOtherTimersWork(
    { insideTest: false, testsEntered: 0 },
    () => true,
    [locked],
  )

  // Assert
  assert.equal(isOtherTimersWork, undefined)
})

// Value: protects=the bootstrap learns that it cannot tell the work apart: an owner that keeps its own timer function, or has none, yields no reader, so no window is kept and the run attributes no stop; fails_when=a timer function that stays as it was counts as replaced, so a load-time timer's pause counts as the cited test's again; no_claim=what the run does without a window (ownedNodeTestRunBun.test.ts).
test('a timer function that cannot be replaced, or is missing, yields no reader', () => {
  // Arrange
  const { timers } = timersOnDemand()
  const frozen: Timers = Object.freeze({ ...timers })
  const withoutImmediate = {
    setTimeout: timers.setTimeout,
    setInterval: timers.setInterval,
  }
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }

  // Act
  const readerOfFrozen = markOtherTimersWork(testWindow, () => true, [frozen])
  const readerWithoutImmediate = markOtherTimersWork(testWindow, () => true, [
    withoutImmediate,
  ])

  // Assert
  assert.deepEqual(
    [readerOfFrozen, readerWithoutImmediate],
    [undefined, undefined],
  )
})
