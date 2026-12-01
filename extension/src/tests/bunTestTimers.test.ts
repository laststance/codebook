import assert from 'node:assert/strict'
import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks'
import { test } from 'node:test'

import type { BunTestWindow } from '../runtimeSupport/bunTestHold'
import {
  markOtherTimersWork,
  replaceFunction,
  restoreFunctions,
} from '../runtimeSupport/bunTestTimers'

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

// Value: protects=a test that spies on AsyncLocalStorage or Reflect reaches neither the marks nor the debugger's read of them: getStore and Reflect.apply replaced after the bootstrap loaded answer nothing and are called by neither; fails_when=the marks look the functions up when they need them, so the read at a pause adds a call to the learner's spy, or a mocked getStore makes another timer's work read as the test's; why_changed=/gstack-ship pass 3 (specialist testing, informational, C2): the stubs are the test context's, which the runner restores also when the test throws before its own restore, so no later test of the file runs with Reflect.apply answering undefined; seam=none; no_claim=the spies of bun:test (bunTestOutsideWork.test.ts).
test('functions that a test replaces after the bootstrap loaded reach neither the marks nor their read', (t) => {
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
    getStore: t.mock.method(
      AsyncLocalStorage.prototype,
      'getStore',
      () => undefined,
    ),
    run: t.mock.method(AsyncLocalStorage.prototype, 'run', () => undefined),
    apply: t.mock.method(Reflect, 'apply', () => undefined),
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
  // Restored before the assertions as well; a throw above leaves the restore to the runner.
  t.mock.restoreAll()

  // Assert
  assert.deepEqual(readings, [true, false])
  assert.deepEqual(callsWhileTheCallbackRan, [0, 0])
  assert.equal(getStoreCallsOfRead, 0)
})

// Value: protects=A1 (/gstack-ship pass 2): what the bootstrap runs in no context (the registration of its guard before a hook of the test file) holds neither the marks' context nor the learner's own store, also when the test file registers its hook inside its AsyncLocalStorage context or another timer's async callback does; fails_when=work run there keeps the caller's context, in which Bun 1.4.5 waits for a done call that the guard never makes; why_changed=runInNoContext replaces runUnmarked for the guard, which the bootstrap registered in the learner's context; seam=none; no_claim=Bun's registration (bunTestOutsideWork.test.ts).
test('work run in no context holds neither the marks’ context nor the learner’s store', async () => {
  // Arrange
  const tenant = new AsyncLocalStorage<string>()
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  callTimer(timers, 'setTimeout', async () => {
    await Promise.resolve()
    readings.push(['before', marks?.isOtherTimersWork()])
    tenant.run('acme', () =>
      marks?.runInNoContext(() =>
        readings.push([
          'in no context',
          marks.isOtherTimersWork(),
          tenant.getStore(),
        ]),
      ),
    )
  })
  testWindow.insideTest = true
  testWindow.testsEntered = 1

  // Act
  await fire()

  // Assert
  assert.deepEqual(readings, [
    ['before', true],
    ['in no context', false, undefined],
  ])
})

// Value: protects=A4 (/gstack-ship pass 2, Codex structured review): a test that begins while a timer callback that fired before it still runs (it ran the event loop, and Bun began the test there) begins in other work, which that callback's work is then not told from, while the callback itself still runs in no context of the marks, and neither a test that begins after it returned nor one that begins inside the running test's own callback does; fails_when=the marks track only the callbacks that fire while a test runs, so the callback that fired before the test acquires its window midway (9ade2276), or the callback runs in an async context that what it prepares keeps for good; why_new=no test began a test inside a callback that fired while no test ran; seam=none; no_claim=Bun's event loop inside expect(promise).resolves (bunTestOutsideWork.test.ts).
test('a test that begins inside a callback that fired before it begins in other work, and one that begins after it returned does not', () => {
  // Arrange
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, fire } = timersOnDemand()
  const marks = markOtherTimersWork(testWindow, [timers])
  const readings: unknown[] = []
  callTimer(timers, 'setTimeout', () =>
    readings.push([
      'inside a callback that fired before the test',
      marks?.beginsInOtherWork(),
      marks?.isOtherTimersWork(),
    ]),
  )

  // Act
  fire()
  readings.push(['once it returned', marks?.beginsInOtherWork()])
  testWindow.insideTest = true
  testWindow.testsEntered = 1
  callTimer(timers, 'setTimeout', () =>
    readings.push([
      'inside the running test’s own callback',
      marks?.beginsInOtherWork(),
    ]),
  )
  fire()

  // Assert
  assert.deepEqual(readings, [
    ['inside a callback that fired before the test', true, false],
    ['once it returned', false],
    ['inside the running test’s own callback', false],
  ])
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

// Value: protects=A2 (/gstack-ship pass 2) where the marks never ran work: a callback the test registers (an onTestFinished callback) reaches Bun as the test gave it, registered in the test's own async context, as without Codebook, and so does a registration without a function; fails_when=the marks register it elsewhere or wrapped, so it loses the learner's store or the arity Bun reads where Codebook changes nothing; why_changed=registerOutsideMarks replaces runUnmarked; seam=none; no_claim=Bun's reading of a registered callback (bunTestOutsideWork.test.ts).
test('a callback that the test registers where the marks never ran reaches Bun as given, in the test’s context', () => {
  // Arrange
  const tenant = new AsyncLocalStorage<string>()
  const marks = markOtherTimersWork({ insideTest: true, testsEntered: 1 }, [
    timersOnDemand().timers,
  ])
  const callback = (): void => undefined
  const seen: unknown[] = []

  // Act
  tenant.run('acme', () => {
    marks?.registerOutsideMarks([callback, 'its option'], (registration) =>
      seen.push([
        registration[0] === callback,
        registration[1],
        tenant.getStore(),
      ]),
    )
    marks?.registerOutsideMarks([], (registration) =>
      seen.push(['no function', registration.length]),
    )
  })

  // Assert
  assert.deepEqual(seen, [
    [true, 'its option', 'acme'],
    ['no function', 0],
  ])
})

// Value: protects=A2 (/gstack-ship pass 2, Codex outside voice and structured review) where the marks ran work (the test's own callback that fires inside another timer's callback): a callback the test registers inside its AsyncLocalStorage context reaches Bun in no async context, through a function with the callback's length, which runs the callback with Bun's this and arguments in the context the test registered it in (the learner's store, and no other timer's work) and returns its result; fails_when=the callback is registered in the context the bootstrap loaded in and runs there, so it reads undefined (9ade2276), or keeps the marks' context, where Bun 1.4.5 waits for a done the callback never calls, or the function's length differs, so Bun passes no done to a callback that takes one; why_new=registerOutsideMarks keeps the caller's context; seam=none; no_claim=how Bun reads the length and calls the function (bunTestOutsideWork.test.ts).
test('a callback that the test registers where the marks ran work reaches Bun in no context, and runs in the context it was registered in', () => {
  // Arrange
  const tenant = new AsyncLocalStorage<string>()
  const testWindow: BunTestWindow = { insideTest: false, testsEntered: 0 }
  const { timers, latest } = timersKeepingContext()
  const marks = markOtherTimersWork(testWindow, [timers])
  const seen: unknown[] = []
  let registered: unknown
  let fireTestsOwn: () => unknown = () => undefined
  callTimer(timers, 'setTimeout', () => fireTestsOwn())
  const fireOthers = latest()
  testWindow.insideTest = true
  testWindow.testsEntered = 1
  const callback = function (this: unknown, done: unknown): string {
    seen.push([
      'callback',
      this,
      done,
      tenant.getStore(),
      marks?.isOtherTimersWork(),
    ])
    return 'its result'
  }
  callTimer(timers, 'setTimeout', () =>
    tenant.run('tenantA', () =>
      marks?.registerOutsideMarks([callback, 'its option'], (registration) => {
        registered = registration[0]
        seen.push(['registered', registration[1], tenant.getStore()])
      }),
    ),
  )
  fireTestsOwn = latest()
  fireOthers()

  // Act
  assert.ok(typeof registered === 'function')
  const result: unknown = Reflect.apply(registered, 'Bun’s this', [
    'Bun’s done',
  ])

  // Assert
  assert.deepEqual(
    {
      seen,
      result,
      length: registered.length,
      isWrapped: registered !== callback,
    },
    {
      seen: [
        ['registered', 'its option', undefined],
        ['callback', 'Bun’s this', 'Bun’s done', 'tenantA', false],
      ],
      result: 'its result',
      length: 1,
      isWrapped: true,
    },
  )
})

// Value: protects=putting the replaced functions back leaves a function that the test's code put in an owner's place since the bootstrap replaced it (a fake clock that the test file installed while it loaded, before the check of its imports stopped the marks): it stays the test's; fails_when=restoreFunctions writes the original over it, so the learner's timers are replaced only under Codebook; why_new=/gstack-ship pass 2 (testing specialist, informational): neither guard of restoreFunctions had a test; seam=none; no_claim=which functions the bootstrap restores when (the real-Bun window tests).
test('putting the replaced functions back keeps one that the test’s code put in their place since', () => {
  // Arrange
  const owner: Record<string, unknown> = {
    setTimeout: (): string => 'Bun’s setTimeout',
  }
  const replaced = replaceFunction(
    owner,
    'setTimeout',
    (target, thisArgument, callArguments) =>
      Reflect.apply(target, thisArgument, callArguments),
    new Map(),
  )
  assert.ok(replaced !== undefined)
  owner.setTimeout = (): string => 'the test’s fake clock'

  // Act
  restoreFunctions([replaced])

  // Assert
  assert.ok(typeof owner.setTimeout === 'function')
  assert.equal(
    Reflect.apply(owner.setTimeout, owner, []),
    'the test’s fake clock',
  )
})

// Value: protects=putting the replaced functions back survives a property that throws when it is set, and still puts back the functions after it, so the bootstrap's stop never ends the learner's process before its tests start; fails_when=the setter's error leaves restoreFunctions, which ends the preload with that error, or stops it before the other owners got their functions back; why_new=/gstack-ship pass 2 (testing specialist, informational): neither guard of restoreFunctions had a test; seam=none; no_claim=a property that refuses silently (strict mode throws, which this covers).
test('putting the replaced functions back survives a property that throws when set, and puts back the others', () => {
  // Arrange
  const owner: Record<string, unknown> = {
    setTimeout: (): string => 'Bun’s setTimeout',
    setInterval: (): string => 'Bun’s setInterval',
  }
  const call = (
    target: Parameters<typeof Reflect.apply>[0],
    thisArgument: unknown,
    callArguments: unknown[],
  ): unknown => Reflect.apply(target, thisArgument, callArguments)
  const replacements = new Map<unknown, unknown>()
  const replacedTimeout = replaceFunction(
    owner,
    'setTimeout',
    call,
    replacements,
  )
  const replacedInterval = replaceFunction(
    owner,
    'setInterval',
    call,
    replacements,
  )
  assert.ok(replacedTimeout !== undefined && replacedInterval !== undefined)
  const heldReplacement = owner.setTimeout
  Object.defineProperty(owner, 'setTimeout', {
    configurable: true,
    get: () => heldReplacement,
    set: () => {
      throw new Error('locked')
    },
  })

  // Act
  let thrown: unknown
  try {
    restoreFunctions([replacedTimeout, replacedInterval])
  } catch (error) {
    thrown = error
  }

  // Assert
  assert.ok(typeof owner.setInterval === 'function')
  assert.deepEqual(
    {
      thrown: thrown instanceof Error ? thrown.message : thrown,
      setInterval: Reflect.apply(owner.setInterval, owner, []),
    },
    { thrown: undefined, setInterval: 'Bun’s setInterval' },
  )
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
