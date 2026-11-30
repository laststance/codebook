import assert from 'node:assert/strict'
import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks'
import { mock, test } from 'node:test'

import type { BunTestWindow } from '../runtimeSupport/bunTestHold'
import { markOtherTimersWork } from '../runtimeSupport/bunTestTimers'

/** A callback as a timer function is given one. */
type Callback = (this: unknown, ...args: unknown[]) => unknown

/** The three timer functions an owner holds. */
type Timers = Record<'setTimeout' | 'setInterval' | 'setImmediate', unknown>

/**
 * Timer functions that fire only when a test says so, in place of Bun's.
 * @returns The functions as the global object holds them; `fire`, which runs the callback that was set last with the `this` and arguments a runtime gives it; and `latest`, that callback's own runner, which a later timer does not change.
 */
function timersOnDemand() {
  let latestCallback: Callback | undefined
  const set = (callback: Callback): string => {
    latestCallback = callback
    return 'a timer'
  }
  const runnerOf =
    (callback: Callback | undefined) =>
    (...args: unknown[]): unknown =>
      callback?.call('the timer', ...args)
  return {
    timers: {
      setTimeout: (callback: Callback) => set(callback),
      setInterval: (callback: Callback) => set(callback),
      setImmediate: (callback: Callback) => set(callback),
    } satisfies Timers,
    fire: (...args: unknown[]): unknown => runnerOf(latestCallback)(...args),
    latest: () => runnerOf(latestCallback),
  }
}

/**
 * Timer functions that fire only when a test says so, and run each callback in the async context it was set in, as Bun's timers do.
 * @returns The functions as the global object holds them, and `latest`, the runner of the callback that was set last, which a later timer does not change.
 */
function timersKeepingContext() {
  let latestCallback: () => unknown = () => undefined
  const set = (callback: Callback): string => {
    latestCallback = AsyncLocalStorage.bind(() => callback.call('the timer'))
    return 'a timer'
  }
  return {
    timers: {
      setTimeout: (callback: Callback) => set(callback),
      setInterval: (callback: Callback) => set(callback),
      setImmediate: (callback: Callback) => set(callback),
    } satisfies Timers,
    latest: () => latestCallback,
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
    const marks = markOtherTimersWork(testWindow, [timers])
    const readings: unknown[] = []
    callTimer(timers, name, () => readings.push(marks?.isOtherTimersWork()))

    // Act
    testWindow.insideTest = true
    testWindow.testsEntered = 1
    fire()
    readings.push(marks?.isOtherTimersWork())

    // Assert
    assert.deepEqual(readings, [true, false])
  })

// Value: protects=the running test's own timer is its work: a callback the test set and that fires while the same test runs reads as no other timer's; fails_when=every callback is marked, so a stop the test reaches through its own timer is never captured; no_claim=a callback that fires after the test ended.
test('a callback the running test set does not read as another timer’s work', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: true, testsEntered: 1 }
  const { timers, fire } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []

  // Act
  callTimer(timers, 'setTimeout', () =>
    readings.push(marks?.isOtherTimersWork()),
  )
  fire()

  // Assert
  assert.deepEqual(readings, [false])
})

// Value: protects=a timer an earlier attempt of the cited test left behind is not the running attempt's work: set while the first test entry ran, it fires while the second runs and reads as another timer's; fails_when=any test's timer counts as the running test's; no_claim=Bun's retry itself (bunTestOutsideWork.test.ts).
test('a callback an earlier attempt of the test set reads as another timer’s work in the next attempt', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: true, testsEntered: 1 }
  const { timers, fire } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  callTimer(timers, 'setTimeout', () =>
    readings.push(marks?.isOtherTimersWork()),
  )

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
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  callTimer(timers, 'setTimeout', () => {
    callTimer(timers, 'setTimeout', () =>
      readings.push(marks?.isOtherTimersWork()),
    )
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
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  callTimer(timers, 'setTimeout', async () => {
    await Promise.resolve()
    readings.push(marks?.isOtherTimersWork())
  })
  testWindow.insideTest = true
  testWindow.testsEntered = 1

  // Act
  await fire()
  readings.push(marks?.isOtherTimersWork())

  // Assert
  assert.deepEqual(readings, [true, false])
})

// Value: protects=nothing is marked while no test runs: a callback that fires while the file loads, while the tests are held or in a beforeAll hook's time runs in no context, so a test it registers ends and a server it opens does not keep the mark for the test's own requests; fails_when=a callback that prepares what the tests use runs marked, so the test's stops in that server's handlers read as another timer's and are never captured; no_claim=Bun's own servers and registrations (bunTestOutsideWork.test.ts).
test('a callback that fires while no test runs is not marked, and neither is what it bound', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  let handler: () => void = () => undefined
  callTimer(timers, 'setTimeout', () => {
    readings.push(marks?.isOtherTimersWork())
    // A server opened here calls its handler in the context it was opened in.
    handler = AsyncResource.bind(() =>
      readings.push(marks?.isOtherTimersWork()),
    )
  })

  // Act
  fire()
  testWindow.insideTest = true
  testWindow.testsEntered = 1
  handler()

  // Assert
  assert.deepEqual(readings, [false, false])
})

// Value: protects=code that a marked callback runs in a context bound earlier (AsyncResource.bind, AsyncLocalStorage.snapshot, an EventEmitterAsyncResource) is still another timer's work; fails_when=the mark is only the async context's value, which such code replaces with the one it was bound in, so the pause reads as the test's; no_claim=the asynchronous rest of such code, which runs in the context it was bound in.
test('code that another timer’s callback runs in a context bound earlier reads as another timer’s work', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  const boundWhileLoading = AsyncResource.bind(() =>
    readings.push(marks?.isOtherTimersWork()),
  )
  callTimer(timers, 'setTimeout', () => boundWhileLoading())
  testWindow.insideTest = true
  testWindow.testsEntered = 1

  // Act
  fire()
  readings.push(marks?.isOtherTimersWork())

  // Assert
  assert.deepEqual(readings, [true, false])
})

// Value: protects=the running test's own callback stays its work also when it fires inside another timer's callback, as it does when that callback runs the event loop (Bun's expect(promise).resolves), and the other callback's work is another timer's again after it; fails_when=the mark of the callback around it reaches the test's own, so its stop is never captured, or ends with it; no_claim=Bun's own event loop (bunTestOutsideWork.test.ts).
test('the running test’s callback that fires inside another timer’s callback does not read as another timer’s work', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, latest } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  let fireTestsOwn: () => unknown = () => undefined
  callTimer(timers, 'setTimeout', () => {
    fireTestsOwn()
    readings.push(marks?.isOtherTimersWork())
  })
  const fireOthers = latest()
  testWindow.insideTest = true
  testWindow.testsEntered = 1
  callTimer(timers, 'setTimeout', () =>
    readings.push(marks?.isOtherTimersWork()),
  )
  fireTestsOwn = latest()

  // Act
  fireOthers()

  // Assert
  assert.deepEqual(readings, [false, true])
})

// Value: protects=a timer callback set before the test that throws while the test runs passes its error on unchanged and leaves the test's own work unmarked after it;
// fails_when=the mark set around the callback outlives its throw, so every later pause of the cited test reads outside it and its stop is resumed, never captured;
// why_new=no callback in these or the real-Bun tests throws while marked, and only the finally of the marks' flag clears it then; seam=none;
// no_claim=what Bun does with the error (it fails the running test or reports it between tests).
test('a callback set before the test that throws while the test runs leaves the test’s own work unmarked', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  callTimer(timers, 'setTimeout', () => {
    throw new Error('the poll failed')
  })
  testWindow.insideTest = true
  testWindow.testsEntered = 1

  // Act
  let thrown: unknown
  try {
    fire()
  } catch (error) {
    thrown = error
  }
  const isMarkedAfterTheThrow = marks?.isOtherTimersWork()

  // Assert
  assert.deepEqual(
    {
      thrown: thrown instanceof Error ? thrown.message : thrown,
      isMarkedAfterTheThrow,
    },
    { thrown: 'the poll failed', isMarkedAfterTheThrow: false },
  )
})

// Value: protects=a timer that Bun's fake clock holds is the work of whoever advances that clock: a callback set before the test under fake timers (setTimeout carries Bun's clock property) fires when the test advances the clock, and reads as the test's, while setImmediate, which Bun's clock leaves real, is still marked; fails_when=a fake timer is marked by who set it, so a library poll that the test drives with jest.advanceTimersByTime is never captured; no_claim=Bun's fake timers (bunTestOutsideWork.test.ts).
test('a callback set under Bun’s fake timers is not marked, and a setImmediate callback still is', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  Reflect.set(timers.setTimeout, 'clock', true)

  // Act
  for (const name of ['setTimeout', 'setInterval', 'setImmediate'] as const) {
    testWindow.insideTest = false
    testWindow.testsEntered = 0
    callTimer(timers, name, () => readings.push(marks?.isOtherTimersWork()))
    testWindow.insideTest = true
    testWindow.testsEntered = 1
    fire()
  }

  // Assert
  assert.deepEqual(readings, [false, false, true])
})

// Value: protects=a test that spies on AsyncLocalStorage or Reflect reaches neither the marks nor the debugger's read of them: getStore and Reflect.apply replaced after the bootstrap loaded answer nothing and are called by neither; fails_when=the marks look the functions up when they need them, so the read at a pause adds a call to the learner's spy, or a mocked getStore makes another timer's work read as the test's; no_claim=the spies of bun:test (bunTestOutsideWork.test.ts).
test('functions that a test replaces after the bootstrap loaded reach neither the marks nor their read', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  callTimer(timers, 'setTimeout', () =>
    readings.push(marks?.isOtherTimersWork()),
  )
  testWindow.insideTest = true
  testWindow.testsEntered = 1
  const replaced = {
    getStore: mock.method(
      AsyncLocalStorage.prototype,
      'getStore',
      () => undefined,
    ),
    run: mock.method(AsyncLocalStorage.prototype, 'run', () => undefined),
    apply: mock.method(Reflect, 'apply', () => undefined),
  }

  // Act
  fire()
  const callsWhileTheCallbackRan = [replaced.run, replaced.apply].map(
    ({ mock: spy }) => spy.callCount(),
  )
  // Node's own AsyncLocalStorage.run looks getStore up, so its calls are counted for a read alone.
  const getStoreCallsBeforeRead = replaced.getStore.mock.callCount()
  readings.push(marks?.isOtherTimersWork())
  const getStoreCallsOfRead =
    replaced.getStore.mock.callCount() - getStoreCallsBeforeRead
  mock.restoreAll()

  // Assert
  assert.deepEqual(readings, [true, false])
  assert.deepEqual(callsWhileTheCallbackRan, [0, 0])
  assert.equal(getStoreCallsOfRead, 0)
})

// Value: protects=what the bootstrap runs unmarked is in no async context of the marks: work run through runUnmarked inside another timer's callback reads no store value, so Bun registers an onTestFinished callback there as it does elsewhere; fails_when=runUnmarked keeps the context of the callback it is called in; no_claim=Bun's registration (bunTestOutsideWork.test.ts).
test('work that another timer’s callback runs unmarked is in no context of the marks', async () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  callTimer(timers, 'setTimeout', async () => {
    await Promise.resolve()
    readings.push(marks?.isOtherTimersWork())
    marks?.runUnmarked(() => readings.push(marks.isOtherTimersWork()))
  })
  testWindow.insideTest = true
  testWindow.testsEntered = 1

  // Act
  await fire()

  // Assert
  assert.deepEqual(readings, [true, false])
})

// Value: protects=a timer function and its callback keep what they are given and give: the function's result, the callback's this, arguments and result, for the test's own timer and for another timer's; fails_when=a replaced function swallows the timer it made, or a marked callback loses its this, an argument or the promise it returns; no_claim=Bun's own timer objects (bunTestOutsideWork.test.ts).
test('a replaced timer function returns its timer, and a marked callback keeps its this, arguments and result', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: true, testsEntered: 1 }
  const { timers, fire } = timersOnDemand()
  markOtherTimersWork(testWindow, [timers])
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
  markOtherTimersWork({ insideTest: false, testsEntered: 0 }, [timers])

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
  markOtherTimersWork({ insideTest: false, testsEntered: 0 }, [timers])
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
  const marks = markOtherTimersWork({ insideTest: false, testsEntered: 0 }, [
    global,
    module,
  ])

  // Assert
  assert.notEqual(marks, undefined)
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
  const marks = markOtherTimersWork({ insideTest: false, testsEntered: 0 }, [
    locked,
  ])

  // Assert
  assert.equal(marks, undefined)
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
  const readerOfFrozen = markOtherTimersWork(testWindow, [frozen])
  const readerWithoutImmediate = markOtherTimersWork(testWindow, [
    withoutImmediate,
  ])

  // Assert
  assert.deepEqual(
    [readerOfFrozen, readerWithoutImmediate],
    [undefined, undefined],
  )
})

// Value: protects=F1-A (/gstack-ship pass 1): a timer that another timer's work set while the test ran, and that fires once no test runs, keeps the learner's own AsyncLocalStorage value, as Bun keeps it without Codebook; fails_when=the marks run that callback in the context the bootstrap loaded in (AsyncLocalStorage.snapshot), which empties every store of the test process, so a library's tenant or request context reads undefined from then on; why_new=no test read a learner's store in a callback the marks run unmarked; seam=none; no_claim=Bun's own propagation of the context through its timers (bunTestOutsideWork.test.ts).
test('a callback that another timer’s work set keeps the learner’s AsyncLocalStorage value when it fires after the test', () => {
  // Arrange
  const tenant = new AsyncLocalStorage<string>()
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, latest } = timersKeepingContext()
  markOtherTimersWork(testWindow, [timers])
  const seen: unknown[] = []
  let fireAfterTheTest: () => unknown = () => undefined
  tenant.run('acme', () =>
    callTimer(timers, 'setTimeout', () => {
      callTimer(timers, 'setTimeout', () => seen.push(tenant.getStore()))
      fireAfterTheTest = latest()
    }),
  )
  const firePoll = latest()
  testWindow.insideTest = true
  testWindow.testsEntered = 1
  firePoll()
  testWindow.insideTest = false

  // Act
  fireAfterTheTest()

  // Assert
  assert.deepEqual(seen, ['acme'])
})

// Value: protects=F1-A (/gstack-ship pass 1): the running test's own callback that fires inside another timer's callback (when that callback runs the event loop) keeps the learner's AsyncLocalStorage value it was set with, and still reads as the test's work; fails_when=the marks run it in the context the bootstrap loaded in, which empties the learner's stores, or in the other callback's mark; why_new=no test read a learner's store in the test's own callback that the marks run unmarked; seam=none; no_claim=Bun's event loop inside expect(promise).resolves (bunTestOutsideWork.test.ts).
test('the running test’s callback that fires inside another timer’s callback keeps the learner’s AsyncLocalStorage value', () => {
  // Arrange
  const tenant = new AsyncLocalStorage<string>()
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, latest } = timersKeepingContext()
  const marks = markOtherTimersWork(testWindow, [timers])
  const seen: unknown[] = []
  let fireTestsOwn: () => unknown = () => undefined
  callTimer(timers, 'setTimeout', () => fireTestsOwn())
  const fireOthers = latest()
  testWindow.insideTest = true
  testWindow.testsEntered = 1
  tenant.run('acme', () =>
    callTimer(timers, 'setTimeout', () =>
      seen.push([tenant.getStore(), marks?.isOtherTimersWork()]),
    ),
  )
  fireTestsOwn = latest()

  // Act
  fireOthers()

  // Assert
  assert.deepEqual(seen, [['acme', false]])
})

// Value: protects=what the bootstrap registers through runUnmarked (an onTestFinished callback) leaves the async context alone where the marks never ran, and runs in none wherever they ran work, also outside their mark (the test's own callback inside another timer's callback); fails_when=runUnmarked always empties the context, so a learner's store is lost where Codebook changed nothing, or keeps the marks' context where they ran the test's own callback unmarked, in which Bun 1.4.5 never ends an onTestFinished callback; why_new=runUnmarked decides by itself now (F1-A, /gstack-ship pass 1); seam=none; no_claim=Bun's reading of a registered callback (bunTestOutsideWork.test.ts).
test('work run unmarked keeps the learner’s context where the marks never ran, and holds none where they ran work', () => {
  // Arrange
  const tenant = new AsyncLocalStorage<string>()
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, latest } = timersKeepingContext()
  const marks = markOtherTimersWork(testWindow, [timers])
  const seen: unknown[] = []
  let fireTestsOwn: () => unknown = () => undefined
  callTimer(timers, 'setTimeout', () => fireTestsOwn())
  const fireOthers = latest()
  testWindow.insideTest = true
  testWindow.testsEntered = 1
  tenant.run('acme', () =>
    callTimer(timers, 'setTimeout', () =>
      marks?.runUnmarked(() => seen.push(['own callback', tenant.getStore()])),
    ),
  )
  fireTestsOwn = latest()

  // Act
  tenant.run('acme', () =>
    marks?.runUnmarked(() => seen.push(['test body', tenant.getStore()])),
  )
  fireOthers()

  // Assert
  assert.deepEqual(seen, [
    ['test body', 'acme'],
    ['own callback', undefined],
  ])
})

// Value: protects=F1-I (/gstack-ship pass 1): a timer function that cannot be replaced leaves no other replaced: the function replaced before it is the owner's own again, so the process is not left half patched while the bootstrap keeps no window; fails_when=the replacements made before the failure stay, so callbacks set through them are still marked although the bootstrap reported no marks; why_new=no test failed on a later property than the first; seam=none; no_claim=a property the test's code replaced since, which keeps the test's function (restoreFunctions).
test('a timer function that cannot be replaced puts back the ones replaced before it', () => {
  // Arrange
  const { timers } = timersOnDemand()
  const owner = Object.defineProperty({ ...timers }, 'setInterval', {
    value: timers.setInterval,
    writable: false,
  })

  // Act
  const marks = markOtherTimersWork({ insideTest: false, testsEntered: 0 }, [
    owner,
  ])

  // Assert
  assert.deepEqual(
    {
      marks,
      isSetTimeoutItsOwn: owner.setTimeout === timers.setTimeout,
      isSetIntervalItsOwn: owner.setInterval === timers.setInterval,
    },
    { marks: undefined, isSetTimeoutItsOwn: true, isSetIntervalItsOwn: true },
  )
})

// Value: protects=F1-E (/gstack-ship pass 1): stopped marks give each owner its timer functions back, and a callback marked before the stop runs as without the marks when it fires while a test runs, so it opens no async context in which an onTestFinished callback that the test registers would never end; fails_when=a callback marked before the stop still runs in the marks' context, or an owner keeps the replacement; why_new=the bootstrap stops the marks when it cannot make sure of bun:test's functions; seam=none; no_claim=the bootstrap's check of the test file's imports (bunTestOutsideWork.test.ts).
test('stopped marks give each owner its timer functions back and run a callback marked before as without the marks', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const owner: Timers = { ...timers }
  const marks = markOtherTimersWork(testWindow, [owner])
  const readings: unknown[] = []
  callTimer(owner, 'setTimeout', () =>
    readings.push(marks?.isOtherTimersWork()),
  )
  testWindow.insideTest = true
  testWindow.testsEntered = 1

  // Act
  marks?.stop()
  fire()

  // Assert
  assert.deepEqual(
    {
      readings,
      areTheOwnersOwn: [
        owner.setTimeout === timers.setTimeout,
        owner.setInterval === timers.setInterval,
        owner.setImmediate === timers.setImmediate,
      ],
    },
    { readings: [false], areTheOwnersOwn: [true, true, true] },
  )
})
