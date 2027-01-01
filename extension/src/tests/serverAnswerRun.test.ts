import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type { RuntimeControl } from '../runtime'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  armedServerThenBrowser,
  serverThenBrowserHarness,
} from './utils/entryBrowserStopHarness'
import {
  armedEntry,
  entryControl,
  entryRenderHarness,
  heldEntryPause,
} from './utils/entryRenderHarness'

const READY = '✓ Ready in 7.6s\n'
const COMPILING = '○ Compiling /reception/page ...\n'

/**
 * Opens a run with one stop in the render of its entry page, whose clock the test drives, with the limits that the service gives every run: 300 s to prepare and 600 s in all.
 * @param context - The test, which owns the clock.
 * @param extra - Harness options beside those.
 * @param openHarness - Opens the harness; one with a single stop on the server without it.
 * @returns The harness; `pass` to let time go by for the run's clock and its timers; `print` for what the server has said; and `movedMs`, by how much the service's end of the run stands later than at first.
 */
async function runWithClock(
  context: TestContext,
  extra: Parameters<typeof entryRenderHarness>[1] = {},
  openHarness = (
    options: Parameters<typeof entryRenderHarness>[1],
    control: RuntimeControl,
  ) => entryRenderHarness(context, options, control),
) {
  let nowMs = Date.now()
  context.mock.method(Date, 'now', () => nowMs)
  let output = READY
  let movedMs = 0
  const harness = await openHarness(
    { sharedDate: true, serverOutput: () => output, ...extra },
    {
      ...entryControl(context),
      deadlineAt: nowMs + 600_000,
      preparationDeadlineAt: nowMs + 300_000,
      moveDeadline: (milliseconds) => {
        movedMs += milliseconds
      },
    },
  )
  return {
    harness,
    pass: (seconds: number): void => {
      nowMs += seconds * 1_000
      harness.advance(seconds * 1_000)
    },
    print: (text: string): void => {
      output += text
    },
    movedMs: (): number => movedMs,
    nowMs: (): number => nowMs,
  }
}

type RunWithClock = Awaited<ReturnType<typeof runWithClock>>

/** Starts the run and waits until Codebook's own request for the entry page is under way and its compile has begun. @returns `prepared`, which settles with what the preparation failed with, if it did. */
async function askForPage({ harness, print }: RunWithClock) {
  const prepared = harness.run.prepare().then(
    () => undefined,
    (error: unknown) => error,
  )
  await waitUntil(
    () => harness.readinessRequestHeld(),
    'the request for the entry page',
  )
  print(COMPILING)
  return { prepared }
}

/** Tells the run that the browser asked for the entry page, or that the whole answer came. */
const browserNetwork = {
  asks: ({ harness }: RunWithClock): void =>
    harness.emitPageEvent('Network.requestWillBeSent', {
      requestId: 'entry-page',
      loaderId: 'entry-page',
      frameId: 'main',
      type: 'Document',
      request: { url: harness.navigations.at(-1), method: 'GET', headers: {} },
    }),
  hasAnswer: ({ harness }: RunWithClock): void =>
    harness.emitPageEvent('Network.loadingFinished', {
      requestId: 'entry-page',
    }),
}

// Value: protects=a run whose first compile takes longer than the 300 s of the preparation, and the learner's time after it; fails_when=the compile is cut off at that limit, or the pauses after it end at the 600 s of a run that the compile has used up; no_claim=a real compile
test('a compile of 400 s is waited for, and the learner has the whole time at the stop after it', async (context) => {
  // Arrange
  const run = await runWithClock(context, { holdReadiness: true })
  const { prepared } = await askForPage(run)

  // Act
  run.pass(400)
  const failuresDuringCompile = [...run.harness.run.view().failures]
  run.harness.releaseReadiness()
  const { pause } = await heldEntryPause(run.harness)
  run.pass(280)
  const failuresAtStop = [...run.harness.run.view().failures]
  await run.harness.run.continue('server', pause)
  run.harness.setDocumentReadyState('complete')
  const failure = await prepared

  // Assert
  assert.equal(failure, undefined)
  assert.deepEqual(failuresDuringCompile, [])
  assert.deepEqual(failuresAtStop, [])
  assert.equal(run.movedMs(), 400_000)
  assert.equal(run.harness.run.view().preparationHeldMs, 400_000 + 280_000)
})

// Value: protects=the steps behind a long compile (seen in Cursor, 2026-12-31: the page was there after 254 s, both stops were set, and the run ended while Chrome started); fails_when=they get only what the compile left of the 300 s; no_claim=how long those steps take
test('after a compile of 254 s the steps behind it have all the time that was left before it', async (context) => {
  // Arrange
  const run = await runWithClock(context, {
    holdReadiness: true,
    sealHangs: true,
  })
  const { prepared } = await askForPage(run)
  run.pass(254)
  run.harness.releaseReadiness()
  await waitUntil(
    () =>
      run.harness.run.view().preparationWait?.text ===
      'Codebook is finding the stops in the compiled code.',
    'the step behind the compile',
  )

  // Act
  run.pass(299)
  const failuresBefore = [...run.harness.run.view().failures]
  run.pass(2)
  await prepared

  // Assert
  assert.deepEqual(failuresBefore, [])
  assert.deepEqual([...run.harness.run.view().failures].slice(0, 1), [
    'Repository setup deadline exceeded',
  ])
})

// Value: protects=the learner of a project whose server never answers; fails_when=the run waits without end, or ends without saying what it waited for, what the server said last and what can be done; no_claim=why a server does not answer
test('a server that never answers the page ends the run after 15 minutes with what it printed last', async (context) => {
  // Arrange
  const run = await runWithClock(context, { holdReadiness: true })
  const { prepared } = await askForPage(run)

  // Act
  run.pass(899)
  const failuresBefore = [...run.harness.run.view().failures]
  run.pass(1)
  await prepared

  // Assert
  const { failures, readinessRequest } = run.harness.run.view()
  assert.deepEqual(failuresBefore, [])
  assert.equal(
    failures[0],
    'Repository setup deadline exceeded. The development server was still running and had not answered /reception after 15 minutes; its output said that it was compiling. The last line it printed, in the project\'s own words: "○ Compiling /reception/page ...". The learner can close other programs that keep the computer busy and ask again; when it takes as long again, open the page with the project\'s own start command: if it does not show there either, the cause is the page or its compile.',
  )
  assert.equal(
    readinessRequest?.state === 'closed' &&
      'outcome' in readinessRequest &&
      readinessRequest.outcome,
    'timeout',
  )
})

// Value: protects=the learner who waits in front of an empty Application view; fails_when=the run names no compile although the server did, says of its own accord that one goes on, or counts from another moment than the request; no_claim=how the view draws it
test('a run tells of a compile only while the output of the server says so', async (context) => {
  // Arrange
  const run = await runWithClock(context, { holdReadiness: true })
  await askForPage(run)
  const askedAtMs = run.nowMs()

  // Act
  run.pass(42)
  const whileCompiling = run.harness.run.view().preparationWait
  run.print('✓ Compiled /reception in 42s\n')
  const afterCompile = run.harness.run.view().preparationWait

  // Assert
  assert.deepEqual(
    [{ ...whileCompiling }, { ...afterCompile }],
    [
      {
        text: 'The development server has not answered /reception yet; its output says that it compiles.',
        startedAtMs: askedAtMs,
      },
      {
        text: 'The development server has not answered /reception yet.',
        startedAtMs: askedAtMs,
      },
    ],
  )
})

// Value: protects=the entry page of a busy computer: the server still renders it when 20 s have passed since its last stop was continued (seen in Cursor, 2026-12-31); fails_when=the run ends with ENTRY_LOAD_TIMEOUT while the page is still owed; no_claim=the real browser's events
test('after the last stop of the entry page a server that still works on the page is waited for', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  await waitUntil(() => harness.navigations.length > 0, 'the entry load')
  browserNetwork.asks(run)
  run.print(COMPILING)
  const { pause } = await heldEntryPause(harness)
  run.pass(30)
  const movedAtStopMs = run.movedMs()
  await harness.run.continue('server', pause)

  // Act
  run.pass(120)
  const failuresWhileOwed = [...harness.run.view().failures]
  const wait = harness.run.view().preparationWait?.text
  browserNetwork.hasAnswer(run)
  harness.setDocumentReadyState('complete')
  await prepared

  // Assert
  assert.deepEqual(failuresWhileOwed, [])
  // The stop stood in code of the page, so its compile was over.
  assert.equal(wait, 'The development server has not answered /reception yet.')
  assert.equal(movedAtStopMs, 0)
  assert.deepEqual([...harness.run.view().failures], [])
  assert.equal(run.movedMs(), 120_000)
})

// Value: protects=the end of that wait: 20 s for the page once its answer is there; fails_when=an answered page that never completes holds the run for 15 minutes; no_claim=none
test('a page that is answered and does not finish loading still ends the run after 20 s', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  await waitUntil(() => harness.navigations.length > 0, 'the entry load')
  browserNetwork.asks(run)
  const { pause } = await heldEntryPause(harness)
  await harness.run.continue('server', pause)
  run.pass(60)
  browserNetwork.hasAnswer(run)

  // Act
  run.pass(19)
  const failuresBefore = [...harness.run.view().failures]
  run.pass(2)

  // Assert
  await assert.rejects(prepared)
  assert.deepEqual(failuresBefore, [])
  assert.equal(
    harness.run.view().failures[0],
    "ENTRY_LOAD_TIMEOUT: The entry page did not finish loading within 20 s of the server's answer. Start a new run; if it repeats, check the app's own output.",
  )
})

// Value: protects=the same end and the same words for a server that never sends the page after its last stop; fails_when=the run waits on without end or says 20 s; no_claim=none
test('a server that never sends the page after its last stop ends the run with what it printed last', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  await waitUntil(() => harness.navigations.length > 0, 'the entry load')
  browserNetwork.asks(run)
  const { pause } = await heldEntryPause(harness)
  await harness.run.continue('server', pause)
  run.print('GET /reception\n')

  // Act
  run.pass(901)

  // Assert
  await assert.rejects(prepared)
  assert.match(
    harness.run.view().failures[0]!,
    /^ENTRY_LOAD_TIMEOUT: The entry page did not finish loading after its last entry-load pause\. The development server was still running and had not answered \/reception after 15 minutes.*"GET \/reception"\./,
  )
})

// Value: protects=the learner whose browser asks for the page after Codebook's own request was answered: Next 16 prints no end of a compile; fails_when=the compile of the first request is told of the second; no_claim=the words of other servers
test('the compile of a request that was answered is not told of the next one', async (context) => {
  // Arrange
  const run = await runWithClock(context, { holdReadiness: true })
  const { harness } = run
  await askForPage(run)
  run.pass(42)
  run.harness.releaseReadiness()
  await waitUntil(() => harness.navigations.length > 0, 'the entry load')

  // Act
  browserNetwork.asks(run)
  const wait = harness.run.view().preparationWait?.text

  // Assert
  assert.equal(wait, 'The development server has not answered /reception yet.')
})

// Value: protects=a chat that reads why the page did not come: the program stood where no stop is, for 20 s; fails_when=the failure tells of the 15 minutes that a server has for its answer, and advises to close other programs; no_claim=what paused the server
test('a server that stands paused without a stop ends the entry load with the time that passed', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  browserNetwork.asks(run)

  // Act
  harness.server!.announceScript(
    'other',
    'webpack-internal:///(rsc)/./src/other.ts',
  )
  harness.server!.hit({ scriptId: 'other' }, 'cdp-only')
  run.pass(21)

  // Assert
  await assert.rejects(prepared)
  const failure = harness.run.view().failures[0]!
  assert.match(
    failure,
    /^SERVER_STOP_NOT_REACHED: The page did not reach declared stop src\/theme\.ts:1 within 20 s of the entry navigation\./,
  )
  assert.match(failure, /The server is paused at .* without a debugger stop\.$/)
  assert.doesNotMatch(failure, /15 minutes/)
})

// Value: protects=the learner of a project whose server never answers the first page: that is no line that did not run; fails_when=the stop is given up and the run ends 20 s later as a page that did not load; no_claim=why a server does not answer
test('a server that never answers the page ends the run at a stop of its load, which is not told as missed', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  browserNetwork.asks(run)

  // Act
  run.pass(899)
  const failuresBefore = [...harness.run.view().failures]
  run.pass(2)

  // Assert
  await assert.rejects(prepared)
  assert.deepEqual(failuresBefore, [])
  assert.equal(harness.run.view().stopsNotReached, undefined)
  assert.match(
    harness.run.view().failures[0]!,
    /^SERVER_STOP_NOT_REACHED: The page did not reach declared stop src\/theme\.ts:1 within 900 s of the entry navigation\..*had not answered \/reception after 15 minutes/,
  )
})

// Value: protects=the same after the last stop of the entry page; fails_when=the timeout of the page load tells of the 15 minutes; no_claim=none
test('a server that stands paused without a stop after the last stop ends the page load with the time that passed', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  browserNetwork.asks(run)
  const { pause } = await heldEntryPause(harness)
  await harness.run.continue('server', pause)

  // Act
  harness.server!.announceScript(
    'other',
    'webpack-internal:///(rsc)/./src/other.ts',
  )
  harness.server!.hit({ scriptId: 'other' }, 'cdp-only')
  run.pass(21)

  // Assert
  await assert.rejects(prepared)
  const failure = harness.run.view().failures[0]!
  assert.match(
    failure,
    /^ENTRY_LOAD_TIMEOUT: The entry page did not finish loading within 20 s after its last entry-load pause\./,
  )
  assert.doesNotMatch(failure, /15 minutes/)
})

// Value: protects=the learner at a stop of the entry page when the debugger refreshes its stack and does not report the pause again; fails_when=the run takes the server for one that works and waits without end, while it refuses every continue; no_claim=why js-debug leaves the event out
test('a pause that the debugger does not confirm after a stack refresh ends the run after 20 s', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  browserNetwork.asks(run)
  await heldEntryPause(harness)

  // Act
  harness.server!.emitContinued()
  run.pass(21)

  // Assert
  await assert.rejects(prepared)
  assert.equal(
    harness.run.view().failures[0],
    'Native stack refresh did not confirm the retained pause',
  )
})

// Value: protects=the same learner when the debugger never reports the pause at all; fails_when=a program that stands still counts as a server that works, so the run holds an empty page for 15 minutes; no_claim=why js-debug leaves the event out
test('a pause at the stop that the debugger never reports ends the entry load after 20 s', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  browserNetwork.asks(run)

  // Act
  harness.server!.hit({ route: '/reception' }, 'cdp-only')
  run.pass(21)

  // Assert
  await assert.rejects(prepared)
  assert.match(
    harness.run.view().failures[0]!,
    /^SERVER_STOP_NOT_REACHED: The page did not reach declared stop src\/theme\.ts:1 within 20 s of the entry navigation\./,
  )
})

// Value: protects=a server on a busy computer that the debugger halts for a moment by itself; fails_when=the run ends because it looked in just that moment; no_claim=how long js-debug's own pauses last
test('a pause that has just begun does not end the wait for the server', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  browserNetwork.asks(run)
  run.pass(30)

  // Act
  harness.server!.hit({ route: '/reception' }, 'cdp-only')
  run.pass(2)
  const failuresInThePause = [...harness.run.view().failures]
  harness.server!.stopDap()
  const { pause } = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the published pause',
  )
  await harness.run.continue('server', pause)
  harness.setDocumentReadyState('complete')
  await prepared

  // Assert
  assert.deepEqual(failuresInThePause, [])
  assert.deepEqual([...harness.run.view().failures], [])
})

// Value: protects=a page on a busy computer whose layout another route draws meanwhile; fails_when=the hit that Codebook lets go on leaves the page less than its 20 s after a late answer; no_claim=which routes ask at once
test('a hit of another route leaves the page its 20 s after a late answer', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  browserNetwork.asks(run)
  run.pass(25)
  harness.server!.hit({ route: '/other' })
  await waitUntil(
    () =>
      harness.run
        .view()
        .events.some(({ type }) => type === 'breakpoint.other-route') &&
      harness.server!.continues.length === 1 &&
      harness.run.view().preparationWait !== undefined,
    'the hit of the other route let go on',
  )
  run.pass(2)

  // Act
  browserNetwork.hasAnswer(run)
  run.pass(19)
  const missedBefore = harness.run.view().stopsNotReached
  run.pass(2)
  const [missed] = await waitUntil(
    () => harness.run.view().stopsNotReached,
    'the stop was given up',
  )
  harness.setDocumentReadyState('complete')
  await prepared

  // Assert
  assert.equal(missedBefore, undefined)
  assert.match(
    missed!.reason,
    /^The page did not reach declared stop src\/theme\.ts:1 within 20 s of the server's answer\./,
  )
})

// Value: protects=the end of the run that the learner reads at a stop of the entry page, when the debugger tells of the pause before the browser tells of its request: the time they read is no work of the server, and the server has its whole time from the Continue on; fails_when=the run's end stands 15 minutes too late at the pause, or the minutes at the stop are taken from the server and added to the run; no_claim=which of the two channels is quicker in a real editor
test('a request that the browser reports only at a pause gives the server its time from the Continue on', async (context) => {
  // Arrange
  const run = await runWithClock(context)
  const { harness } = run
  const prepared = harness.run.prepare()
  const { pause } = await heldEntryPause(harness)

  // Act
  browserNetwork.asks(run)
  const movedAtStopMs = run.movedMs()
  run.pass(60)
  await harness.run.continue('server', pause)
  const movedAfterStopMs = run.movedMs()
  run.pass(100)
  browserNetwork.hasAnswer(run)
  harness.setDocumentReadyState('complete')
  await prepared

  // Assert
  assert.equal(movedAtStopMs, 0)
  assert.equal(movedAfterStopMs, 900_000)
  assert.equal(run.movedMs(), 100_000)
})

// Value: protects=a learner who has continued the server's stop of the entry page and waits for the page's: they read what the run waits for and for how long; fails_when=the Application view and the chat have nothing to say for minutes because the run waits for a stop, not for the page; no_claim=how the view draws it
test('between a stop of the server and one of the page the run says that the server still owes the page', async (context) => {
  // Arrange
  const run = await runWithClock(context, {}, (options, control) =>
    serverThenBrowserHarness(context, control, options),
  )
  const { harness } = run
  harness.suppressNextPause()
  const prepared = harness.run.prepare().catch(() => undefined)
  await armedServerThenBrowser(harness)
  browserNetwork.asks(run)
  harness.server!.hit({ route: '/reception' })
  const { pause } = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the pause on the server',
  )
  run.pass(30)

  // Act
  await harness.run.continue('server', pause)
  const continuedAtMs = run.nowMs()
  run.pass(120)
  const { status, preparationWait } = harness.run.view()

  // Assert
  assert.equal(status, 'acting')
  assert.deepEqual(
    { ...preparationWait },
    {
      text: 'The development server has not answered /reception yet.',
      startedAtMs: continuedAtMs,
    },
  )
  await harness.run.stop()
  await prepared
})
