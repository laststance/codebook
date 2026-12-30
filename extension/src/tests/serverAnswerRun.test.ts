import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  entryControl,
  entryRenderHarness,
  heldEntryPause,
} from './utils/entryRenderHarness'

const COMPILING = '✓ Ready in 7.6s\n○ Compiling /reception/page ...\n'

/**
 * Opens a run with one stop in the render of its entry page, whose clock the test drives, with the limits that the service gives every run: 300 s to prepare and 600 s in all.
 * @param context - The test, which owns the clock.
 * @param extra - Harness options beside those.
 * @returns The harness; `pass` to let time go by for the run's clock and its timers; `print` for what the server has said; and `movedMs`, by how much the service's end of the run stands later than at first.
 */
async function runWithClock(
  context: TestContext,
  extra: Parameters<typeof entryRenderHarness>[1] = {},
) {
  let nowMs = Date.now()
  context.mock.method(Date, 'now', () => nowMs)
  let output = COMPILING
  let movedMs = 0
  const harness = await entryRenderHarness(
    context,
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

/** Starts the run and waits until Codebook's own request for the entry page is under way. @returns `prepared`, which settles with what the preparation failed with, if it did. */
async function askForPage({ harness }: RunWithClock) {
  const prepared = harness.run.prepare().then(
    () => undefined,
    (error: unknown) => error,
  )
  await waitUntil(
    () => harness.readinessRequestHeld(),
    'the request for the entry page',
  )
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
  await prepared

  // Assert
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
    'Repository setup deadline exceeded. The development server was still running and had not answered /reception after 15 minutes; its output said that it was still compiling. The last line it printed, in the project\'s own words: "○ Compiling /reception/page ...". The learner can close other programs that keep the computer busy and ask again; when it takes as long again, open the page with the project\'s own start command: if it does not show there either, the cause is the page or its compile.',
  )
  assert.equal(
    readinessRequest?.state === 'closed' &&
      'outcome' in readinessRequest &&
      readinessRequest.outcome,
    'timeout',
  )
})

// Value: protects=the learner who waits in front of an empty Application view; fails_when=the run names no compile although the server did, names one that nobody saw, or counts from another moment than the request; no_claim=how the view draws it
test('a run tells that the server compiles the page only while its output says so', async (context) => {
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
        text: 'The development server is compiling /reception.',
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
  const { pause } = await heldEntryPause(harness)
  run.pass(30)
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
  assert.equal(wait, 'The development server is compiling /reception.')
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
    "ENTRY_LOAD_TIMEOUT: The entry page did not finish loading within 20 s after its last entry-load pause. Start a new run; if it repeats, check the app's own output.",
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
