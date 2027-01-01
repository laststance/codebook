import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { moduleStartPatternOf } from '../utils/moduleStartPatternOf'

import type { ConfiguredRuntimeHarness } from './utils/configuredRuntimeHarness'
import {
  armedBrowserEntry,
  armedServerThenBrowser,
  entryBrowserHarness,
  journaled,
  serverStopContinued,
  serverThenBrowserHarness,
  THREE_LINE_MAP,
  THREE_LINE_SOURCE,
} from './utils/entryBrowserStopHarness'
import { nativeParticipantsHarness } from './utils/nativeParticipantsHarness'
import {
  endOf,
  goOn,
  nextPause,
  pagePausesAt,
  pageRunsLine,
  pressedRun,
} from './utils/operationStopsHarness'
import { FORM_FILE, OPEN, pageStopsRun } from './utils/pageStopsRunHarness'
import { HANDLER, turbopackPageRun } from './utils/turbopackPageRun'

/** How much later than the debugger's word the runtime's comes: longer than the second for which a pause was once looked for. On a busy computer it was 1.6 s (VS Code, 2027-01-01). */
const LATE_MS = 1_500

/** Opens the entry page of a webpack run whose component has a stop on line 2, up to the moment in which the page's scripts run. */
async function entryPageRuns(
  context: TestContext,
  extra: Partial<Parameters<typeof entryBrowserHarness>[1]> = {},
) {
  const harness = await entryBrowserHarness(context, {
    ...extra,
    mappings: THREE_LINE_MAP,
    fixture: {
      source: THREE_LINE_SOURCE,
      declaredLine: 2,
      citationEndLine: 3,
    },
  })
  const prepared = harness.run.prepare().catch((error: unknown) => error)
  await armedBrowserEntry(harness, { withoutPlace: true })
  harness.commitMainFrame('/reception')
  return { harness, prepared }
}

/**
 * Gives the test a clock that it moves by hand: the run's timers and every clock it reads go on together. The run has to read the test's own `Date` (`sharedDate`).
 * @param context - The test, whose end gives the real clocks back.
 * @returns A function that lets a time pass at once.
 * @example const pass = clockOf(context); pass(harness, 19_000)
 */
function clockOf(context: TestContext) {
  const readings = [performance.now.bind(performance), Date.now] as const
  let passedMs = 0
  context.mock.method(performance, 'now', () => readings[0]() + passedMs)
  context.mock.method(Date, 'now', () => readings[1]() + passedMs)
  return (harness: ConfiguredRuntimeHarness, milliseconds: number): void => {
    passedMs += milliseconds
    harness.advance(milliseconds)
  }
}

/** The debugger says that the page stands at the first line of a file; it names no breakpoint, since the run set that one itself. */
const debuggerTellsOfHold = (harness: ConfiguredRuntimeHarness): void =>
  harness.emitStopped({
    hitBreakpointIds: [],
    source: { line: 1, column: 1 },
  })

/** The browser says the same of itself. */
const pageTellsOfHold = (
  harness: ConfiguredRuntimeHarness,
  { scriptId, file }: { scriptId: string; file: string },
): void =>
  harness.emitCdpPauseAt({
    scriptId,
    lineNumber: 0,
    columnNumber: 0,
    functionName: '',
    hitBreakpoints: [`br:2:0:0:${moduleStartPatternOf(file)}`],
  })

/** The debugger tells that it placed the stops of the file, so that the page can go on. */
function placeStops(harness: ConfiguredRuntimeHarness, line: number): void {
  for (const id of harness.acknowledgeOwnedBreakpointsInPage({
    withoutPlace: true,
  }))
    harness.emitDap('breakpoint', {
      reason: 'changed',
      breakpoint: { id, verified: true, line, column: 1 },
    })
}

/** Waits for the pause in the page, or for the end of the run. */
const pageShown = ({ run }: ConfiguredRuntimeHarness) =>
  waitUntil(() => {
    const { failures, participants } = run.view()
    if (failures.length > 0) throw new Error(failures.join(' | '))
    return participants.browser.snapshot
  }, 'the pause in the page')

// Value: protects=the component of the first page on a busy computer: the run holds the page at the first line of its file, and the debugger's word on that comes long before the browser's; fails_when=the hold is taken for the declared stop once a second has passed, and the run ends with a place that differs
test('a stop of the first page pauses although the browser tells late that the page was held', async (context) => {
  // Arrange
  const { harness, prepared } = await entryPageRuns(context)

  // Act
  debuggerTellsOfHold(harness)
  await sleep(LATE_MS)
  const takenBefore = journaled(harness, 'dap.stopped')
  pageTellsOfHold(harness, { scriptId: 'actual', file: 'src/theme.ts' })
  placeStops(harness, 2)
  await waitUntil(
    () => journaled(harness, 'breakpoint.module-start').length === 1,
    'the page was let go on',
  )
  harness.emitPause(1, 2)
  const pause = await pageShown(harness)
  harness.setDocumentReadyState('complete')
  await harness.run.continue('browser', pause.pause)
  await prepared

  // Assert
  assert.deepEqual(takenBefore, [])
  assert.equal(pause.attribution, 'entry-load')
  assert.deepEqual([...harness.run.view().failures], [])
})

// Protects from: the same end at a page that an operation leads to, whose file is held in the same way.
test('a stop of a later page pauses although the browser tells late that the page was held', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  await run.operate()
  run.follow('22', '/orders/new').answer()
  run.announceScript(
    'form',
    `webpack-internal:///(app-pages-browser)/${FORM_FILE}`,
  )

  // Act
  debuggerTellsOfHold(run)
  await sleep(LATE_MS)
  pageTellsOfHold(run, { scriptId: 'form', file: FORM_FILE })
  placeStops(run, 1)
  await waitUntil(
    () => run.journaled('breakpoint.module-start').length === 1,
    'the page was let go on',
  )
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.equal(pause.page?.path, '/orders/new')
  assert.deepEqual([...run.run.view().failures], [])
})

// Protects from: the same end on the server of a run on Turbopack, which is held at the first line of a script that Next has just built.
test('a route handler pauses although the server tells late that it was held', async (context) => {
  // Arrange
  const run = await turbopackPageRun(
    context,
    { operations: [OPEN], stopOperations: [1], stopParticipants: ['server'] },
    {
      participant: 'server',
      serverRuntime: {},
      sourcePath: 'app/api/orders/route.ts',
    },
  )
  await run.operate()
  run.pageRequest.start(
    '31',
    'http://localhost:4321/api/orders',
    'Fetch',
    'main',
    'POST',
  )
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf('app/api/orders/route.ts', 'app-route'),
  ])

  // Act
  run.standAtStart(chunk, 'dap-only')
  await sleep(LATE_MS)
  const takenBefore = run.journaled('dap.stopped')
  run.standAtStart(chunk, 'cdp-only')
  await run.placeInServer('app/api/orders/route.ts')
  await run.untilJournaled('page-stop.chunk-held')
  await run.pauseInServer(chunk, 'app/api/orders/route.ts', 'const nextTheme', {
    next: HANDLER('/api/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(takenBefore, [])
  assert.equal(pause.execution, 'route-handler')
  assert.deepEqual([...run.run.view().failures], [])
})

// Value: protects=a page that stands at the breakpoint of a server stop, which the editor sets there too, while neither the debugger nor the browser answers where: the browser's late word settles it, and the page goes on to its own stop; fails_when=the pause is taken for the page's stop once a second has passed, and the run ends with a place that differs
test('a pause of the page that nobody could place is settled by the browser’s late word', async (context) => {
  // Arrange: the server stop is on line 5, the page's own on line 3.
  const { harness, idOfServerStop } = await pressedRun(context, 5)
  const session = harness.run['participants'].browser.selected!
  const answer = session.customRequest.bind(session)
  const silent = context.mock.method(
    session,
    'customRequest',
    (command: string, options: unknown) =>
      command === 'stackTrace'
        ? new Promise(() => undefined)
        : answer(command, options),
  )

  // Act
  await pagePausesAt(harness, ['debugger'], { line: 5, column: 1 }, [
    idOfServerStop,
  ])
  await sleep(LATE_MS)
  silent.mock.restore()
  await pagePausesAt(harness, ['page'], { line: 5, column: 1 }, [])
  await waitUntil(
    () =>
      journaled(harness, 'dap.server-breakpoint-browser-stop-resumed')
        .length === 1,
    'the page was let go on',
  )
  pageRunsLine(harness, 3, 5, [])
  const shown = await nextPause(harness, 0)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.match(
    JSON.stringify(journaled(harness, 'breakpoint.browser-stop-held')),
    /"pauseOf":"server"/,
  )
  assert.equal(shown, 2)
  assert.deepEqual(end.failures, [])
})

// Value: protects=a pause that the debugger ends by itself before the browser has told of it: it is nobody's, and the run goes on to its stop; fails_when=it is kept until the run's time is over, or taken for the stop
test('a stop of the debugger that goes on before the browser told of it is nobody’s', async (context) => {
  // Arrange
  const { harness, prepared } = await entryPageRuns(context)

  // Act
  debuggerTellsOfHold(harness)
  await sleep(50)
  harness.emitDap('continued', { threadId: 1 })
  await waitUntil(
    () => journaled(harness, 'dap.stop-waited-for-pause').length === 1,
    'the stop was dropped',
  )
  harness.emitPause(1, 2)
  const pause = await pageShown(harness)
  harness.setDocumentReadyState('complete')
  await harness.run.continue('browser', pause.pause)
  await prepared

  // Assert
  assert.match(
    JSON.stringify(journaled(harness, 'dap.stop-waited-for-pause')),
    /"outcome":"gone-on"/,
  )
  assert.equal(pause.source.line, 2)
  assert.equal(journaled(harness, 'dap.stopped').length, 1)
  assert.deepEqual([...harness.run.view().failures], [])
})

// Value: protects=a learner whose run cannot go on reads what is known: the debugger says that the page stands, the browser does not say where; fails_when=the run hangs without an end, or ends with a frame that differs from a stop the page never stood at
test('a stop whose place the browser never tells ends the run with that sentence', async (context) => {
  // Arrange
  const { harness, prepared } = await entryPageRuns(context)

  // Act
  debuggerTellsOfHold(harness)
  await sleep(50)
  harness.advance(19_000)
  await sleep(50)
  const failedBefore = [...harness.run.view().failures]
  harness.advance(1_000)
  await prepared

  // Assert
  assert.deepEqual(failedBefore, [])
  assert.deepEqual(
    [...harness.run.view().failures],
    [
      'The debugger announced a pause of the page, but the browser did not say within 20 s where the page stands, so nobody can tell whose pause it is. A very busy computer can be the cause: start one new run once it is less busy.',
    ],
  )
})

// Value: protects=a stop on the server whose word comes after the operation's own 20 s are over: they ran while Codebook only waited to hear where the server stands; fails_when=the run ends with the operation, or names the stop as missed, before that wait is over
test('a stop is shown although the time of its operation ran out while its place was awaited', async (context) => {
  // Arrange: 12 s of the operation are left when the debugger announces the pause.
  const pass = clockOf(context)
  const run = await turbopackPageRun(
    context,
    { operations: [OPEN], stopOperations: [1], stopParticipants: ['server'] },
    {
      participant: 'server',
      serverRuntime: {},
      sharedDate: true,
      sourcePath: 'app/api/orders/route.ts',
    },
  )
  await run.operate()
  run.pageRequest.start(
    '31',
    'http://localhost:4321/api/orders',
    'Fetch',
    'main',
    'POST',
  )
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf('app/api/orders/route.ts', 'app-route'),
  ])
  pass(run, 8_000)

  // Act
  run.standAtStart(chunk, 'dap-only')
  await sleep(50)
  pass(run, 19_000)
  await sleep(50)
  const failedBefore = [...run.run.view().failures]
  run.standAtStart(chunk, 'cdp-only')
  await run.placeInServer('app/api/orders/route.ts')
  await run.untilJournaled('page-stop.chunk-held')
  await sleep(50)
  pass(run, 3_000)
  await run.pauseInServer(chunk, 'app/api/orders/route.ts', 'const nextTheme', {
    next: HANDLER('/api/orders'),
  })
  const pause = await run.pauseOf('server')

  // Assert
  assert.deepEqual(failedBefore, [])
  assert.equal(pause.execution, 'route-handler')
  assert.deepEqual([...run.run.view().failures], [])
})

// Protects from: the same end at a page that an operation leads to.
test('a stop of a later page is shown although the time of its operation ran out while its place was awaited', async (context) => {
  // Arrange
  const pass = clockOf(context)
  const run = await pageStopsRun(
    context,
    {
      operations: [OPEN],
      stopOperations: [1],
      stopPages: ['/orders/new'],
    },
    { sharedDate: true },
  )
  await run.operate()
  run.follow('22', '/orders/new').answer()
  run.announceScript(
    'form',
    `webpack-internal:///(app-pages-browser)/${FORM_FILE}`,
  )
  pass(run, 2_000)

  // Act
  debuggerTellsOfHold(run)
  await sleep(50)
  pass(run, 19_000)
  await sleep(50)
  pageTellsOfHold(run, { scriptId: 'form', file: FORM_FILE })
  placeStops(run, 1)
  await waitUntil(
    () => run.journaled('breakpoint.module-start').length === 1,
    'the page was let go on',
  )
  await sleep(50)
  pass(run, 3_000)
  await sleep(50)
  await run.pauseInForm()
  const pause = await run.pauseOf('browser')

  // Assert
  assert.equal(pause.page?.path, '/orders/new')
  assert.deepEqual([...run.run.view().failures], [])
})

/** Opens the entry page of a run whose server stop was continued, and lets the page stand at the first line of its component's file for 19 s before the browser says so; then the page goes on. 1 s of the page's 20 s is over by then. */
async function pageHeldForLong(context: TestContext) {
  const pass = clockOf(context)
  const { harness, prepared } = await serverStopContinued(context, {
    sharedDate: true,
  })
  const outcome = prepared.catch((error: unknown) => error)
  pass(harness, 1_000)
  debuggerTellsOfHold(harness)
  await sleep(50)
  pass(harness, 19_000)
  await sleep(50)
  pageTellsOfHold(harness, { scriptId: 'actual', file: 'src/theme.ts' })
  placeStops(harness, 3)
  await waitUntil(() => {
    const { failures } = harness.run.view()
    if (failures.length > 0) throw new Error(failures.join(' | '))
    return journaled(harness, 'breakpoint.module-start').length === 1
  }, 'the page was let go on')
  await sleep(50)
  return { harness, outcome, pass }
}

// Value: protects=the component of the first page on a very busy computer (seen in VS Code, 2027-01-01): the page stood at the run's own hold for 19.5 of its 20 s; fails_when=the run ends with ENTRY_LOAD_TIMEOUT a few milliseconds after the page went on, and tells the learner to check the application
test('the entry page has the time back in which it stood for Codebook and the browser had not said so', async (context) => {
  // Arrange
  const { harness, outcome, pass } = await pageHeldForLong(context)

  // Act
  pass(harness, 3_000)
  await sleep(50)
  harness.emitPause(1, 3)
  const pause = await pageShown(harness)
  harness.setDocumentReadyState('complete')
  await harness.run.continue('browser', pause.pause)
  await outcome

  // Assert
  assert.equal(pause.source.line, 3)
  assert.deepEqual([...harness.run.view().failures], [])
})

// Value: protects=an end for a page that never loads although it was let go on, after 20 s of its own; fails_when=the time that was given back is given again and again, or the sentence hides that the learner waited longer
test('an entry page that never loads ends the run after 20 s of its own time and names the seconds left out', async (context) => {
  // Arrange
  const { harness, outcome, pass } = await pageHeldForLong(context)

  // Act: 1 s was over before the page stood.
  pass(harness, 18_500)
  await sleep(50)
  const failedBefore = [...harness.run.view().failures]
  pass(harness, 1_000)
  await outcome

  // Assert
  assert.deepEqual(failedBefore, [])
  assert.deepEqual(
    [...harness.run.view().failures],
    [
      "ENTRY_LOAD_TIMEOUT: The entry page did not finish loading within 20 s after its last entry-load pause. Start a new run; if it repeats, check the app's own output. Not counted are 19 s in which Codebook waited to hear where the page or the server stood; a very busy computer can be the cause.",
    ],
  )
})

// Protects from: a run without an end, when a page pauses for a moment again and again and each moment is given back.
test('pauses whose place the browser tells within a second give no time back', async (context) => {
  // Arrange
  const pass = clockOf(context)
  const { harness, prepared } = await serverStopContinued(context, {
    sharedDate: true,
  })
  const outcome = prepared.catch((error: unknown) => error)

  // Act: 25 pauses of 800 ms are 20 s.
  for (let hold = 1; hold <= 25; hold++) {
    debuggerTellsOfHold(harness)
    await sleep(20)
    pass(harness, 800)
    pageTellsOfHold(harness, { scriptId: 'actual', file: 'src/theme.ts' })
    placeStops(harness, 3)
    await waitUntil(
      () =>
        harness.run.view().status === 'failed' ||
        journaled(harness, 'breakpoint.module-start').length === hold,
      `hold ${hold} is over`,
    )
  }
  await outcome

  // Assert
  assert.match(
    harness.run.view().failures[0]!,
    /^ENTRY_LOAD_TIMEOUT: .* check the app's own output\.$/,
  )
})

/** Opens the entry page of a run up to the pause of its server stop, which the learner still reads, with a clock that the test moves by hand. */
async function serverStopRead(context: TestContext) {
  const pass = clockOf(context)
  const harness = await serverThenBrowserHarness(context, undefined, {
    sharedDate: true,
  })
  // The page's own pause is the test's to send.
  harness.suppressNextPause()
  const outcome = harness.run.prepare().catch((error: unknown) => error)
  await armedServerThenBrowser(harness)
  harness.commitMainFrame('/reception')
  harness.server!.hit({ route: '/reception' })
  const pause = await waitUntil(
    () => harness.run.view().participants.server?.snapshot?.pause,
    'the pause on the server',
  )
  return { harness, outcome, pass, pause }
}

/** Lets the page go on that stood at the first line of its component's file. */
async function pageGoesOn(harness: ConfiguredRuntimeHarness): Promise<void> {
  pageTellsOfHold(harness, { scriptId: 'actual', file: 'src/theme.ts' })
  placeStops(harness, 3)
  await waitUntil(
    () => journaled(harness, 'breakpoint.module-start').length === 1,
    'the page was let go on',
  )
  await sleep(50)
}

// Value: protects=a learner who reads a pause on the server while the browser tells late where the page stands; fails_when=a limit from before the pause runs again and ends the run under the learner's eyes
test('a late word of the page ends no pause that the learner reads on the server', async (context) => {
  // Arrange
  const { harness, pass } = await serverStopRead(context)

  // Act
  debuggerTellsOfHold(harness)
  await sleep(50)
  pass(harness, 19_000)
  await sleep(50)
  await pageGoesOn(harness)
  pass(harness, 60_000)
  await sleep(50)

  // Assert
  assert.equal(harness.run.view().status, 'paused-server')
  assert.deepEqual([...harness.run.view().failures], [])
})

// Protects from: seconds of the learner's own reading that are given back to the application, and named as if Codebook had waited in them.
test('a limit has back no more than it ran while the place of the page was awaited', async (context) => {
  // Arrange: the page stands for 10 s of the learner's pause and for 5 s after Continue.
  const { harness, outcome, pass, pause } = await serverStopRead(context)
  debuggerTellsOfHold(harness)
  await sleep(50)
  pass(harness, 10_000)
  await harness.run.continue('server', pause)
  await sleep(50)
  pass(harness, 5_000)
  await sleep(50)
  await pageGoesOn(harness)

  // Act
  pass(harness, 19_000)
  await sleep(50)
  const failedBefore = [...harness.run.view().failures]
  pass(harness, 1_000)
  await outcome

  // Assert
  assert.deepEqual(failedBefore, [])
  assert.match(
    harness.run.view().failures[0]!,
    /^ENTRY_LOAD_TIMEOUT: .* Not counted are 5 s in which Codebook waited/,
  )
})

// Protects from: a chat that reads an end of the preparation which the run itself has put off.
test('the preparation ends later by the time in which the place of the page was awaited', async (context) => {
  // Arrange
  const pass = clockOf(context)
  const { harness, prepared } = await entryPageRuns(context, {
    sharedDate: true,
  })
  const heldBefore = harness.run.view().preparationHeldMs ?? 0

  // Act
  debuggerTellsOfHold(harness)
  await sleep(50)
  pass(harness, 19_000)
  await sleep(50)
  pageTellsOfHold(harness, { scriptId: 'actual', file: 'src/theme.ts' })
  placeStops(harness, 2)
  await waitUntil(
    () => journaled(harness, 'breakpoint.module-start').length === 1,
    'the page was let go on',
  )
  const heldAfter = harness.run.view().preparationHeldMs ?? 0
  await harness.run.stop()
  await prepared

  // Assert
  assert.equal(Math.round((heldAfter - heldBefore) / 1_000), 19)
})

// Value: protects=the result of an operation whose stop runs again on a very busy computer: the page stood for 19 s before the server said where it stands; fails_when=the run tells that the result was not seen, although the page had 2 s for it
test('the result of an operation has the time back in which the place of the server was awaited', async (context) => {
  // Arrange: the stop was shown and continued, and the page does not show the result yet.
  const pass = clockOf(context)
  const file = 'app/api/orders/route.ts'
  const run = await turbopackPageRun(
    context,
    { operations: [OPEN], stopOperations: [1], stopParticipants: ['server'] },
    {
      participant: 'server',
      serverRuntime: {},
      sharedDate: true,
      sourcePath: file,
    },
  )
  await run.operate()
  run.pageRequest.start(
    '31',
    'http://localhost:4321/api/orders',
    'Fetch',
    'main',
    'POST',
  )
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf(file, 'app-route'),
  ])
  const runsLine = (order?: 'dap-only' | 'cdp-only'): Promise<void> =>
    run.pauseInServer(chunk, file, 'const nextTheme', {
      next: HANDLER('/api/orders'),
      order,
    })
  run.standAtStart(chunk)
  await run.placeInServer(file)
  await run.untilJournaled('page-stop.chunk-held')
  await runsLine()
  const pause = await run.pauseOf('server')
  run.failAfterWith({ conditionIndex: 0, reason: 'not-visible' })
  await run.run.continue('server', pause.pause)
  await sleep(50)

  // Act
  pass(run, 1_000)
  await runsLine('dap-only')
  await sleep(50)
  pass(run, 19_000)
  await sleep(50)
  await runsLine('cdp-only')
  await sleep(200)
  pass(run, 3_000)
  await sleep(50)
  const failedBefore = [...run.run.view().failures]
  const statusBefore = run.run.view().status
  run.failAfterWith(undefined)
  await waitUntil(
    () => ['completed', 'failed'].includes(run.run.view().status),
    'the end of the run',
  )

  // Assert
  assert.deepEqual(failedBefore, [])
  assert.equal(statusBefore, 'acting')
  assert.equal(run.run.view().status, 'completed')
})

/**
 * Opens a run with two stops, the first of them on the server, and goes on from that one. The second stop's two words wait for the test, and a look for its pause in the runtime ends at once, as it does in earnest after 3 s.
 * @param context - The test, whose end stops the run.
 * @param name - Whose the second stop is.
 * @example const { harness, second } = await secondStopAwaited(context, 'browser')
 */
async function secondStopAwaited(
  context: TestContext,
  name: 'browser' | 'server',
) {
  const harness = await nativeParticipantsHarness(context, ['server', name], {
    manualClock: true,
  })
  await harness.run.prepare()
  const second = harness.holdNextPause()
  harness.expireSourceBoundWait()
  harness.run.action('once', 'repository-click')
  const first = await waitUntil(
    () => harness.run.view().snapshots[0],
    'the first pause',
  )
  await harness.run.continue('server', first.pause)
  return { harness, second }
}

for (const name of ['browser', 'server'] as const)
  // Value: protects=a declared stop on a busy computer: the debugger names its breakpoint, and the runtime's own word on the pause comes 4 s later; fails_when=the run ends after 3 s with "Timed out waiting for source-bound CDP stop" although the program stands at the stop
  test(`a declared stop of the ${name} is shown although the ${name} tells of it 4 s after the debugger`, async (context) => {
    // Arrange
    const { harness, second } = await secondStopAwaited(context, name)

    // Act
    second.stopped()
    await sleep(50)
    harness.advance(4_000)
    await sleep(50)
    const shownBefore = harness.run.view().snapshots.length
    second.paused()
    const pause = await waitUntil(() => {
      const { failures, snapshots } = harness.run.view()
      if (failures.length > 0) throw new Error(failures.join(' | '))
      return snapshots[1]
    }, 'the second pause')

    // Assert
    assert.equal(shownBefore, 1)
    assert.equal(pause.participant, name)
    assert.equal(
      pause.values[name === 'browser' ? 'value:nextTheme' : 'value:mode'],
      name === 'browser' ? 'dark' : 'display',
    )
  })

// Protects from: a run that hangs at a declared stop, or ends with the name of an inner wait, when the browser never says where the page stands.
test('a declared stop of which the browser never tells ends the run with that sentence after 20 s', async (context) => {
  // Arrange
  const { harness, second } = await secondStopAwaited(context, 'browser')

  // Act
  second.stopped()
  await sleep(50)
  harness.advance(19_000)
  await sleep(50)
  const failedBefore = [...harness.run.view().failures]
  harness.advance(1_000)
  await waitUntil(
    () => harness.run.view().status === 'failed',
    'the end of the run',
  )

  // Assert
  assert.deepEqual(failedBefore, [])
  assert.deepEqual(
    [...harness.run.view().failures],
    [
      'The debugger announced a pause of the page, but the browser did not say within 20 s where the page stands, so nobody can tell whose pause it is. A very busy computer can be the cause: start one new run once it is less busy.',
    ],
  )
  assert.equal(harness.run.view().snapshots.length, 1)
})

// Protects from: a learner who presses Stop and waits up to 20 s, or reads a failure, because the run still waits for the browser's word.
test('Stop ends a run at once that waits for the browser’s word on a declared stop', async (context) => {
  // Arrange
  const { harness, second } = await secondStopAwaited(context, 'browser')
  second.stopped()
  await sleep(50)
  const startedMs = performance.now()

  // Act
  await harness.run.stop()

  // Assert
  assert.ok(performance.now() - startedMs < 2_000)
  assert.deepEqual([...harness.run.view().failures], [])
  assert.equal(harness.run.view().snapshots.length, 1)
})

// Protects from: a stop that is lost because the debugger read the stack anew while the browser's word was still on its way; it then sends `continued` and `stopped` for the same pause.
test('a declared stop that the debugger announces again before the browser tells of it is shown once', async (context) => {
  // Arrange
  const { harness, second } = await secondStopAwaited(context, 'browser')

  // Act
  second.stopped()
  await sleep(50)
  harness.emitContinued('browser')
  second.stopped()
  await sleep(50)
  second.paused()
  const pause = await waitUntil(() => {
    const { failures, snapshots } = harness.run.view()
    if (failures.length > 0) throw new Error(failures.join(' | '))
    return snapshots[1]
  }, 'the second pause')

  // Assert
  assert.equal(pause.participant, 'browser')
  assert.equal(harness.run.view().snapshots.length, 2)
})

// Protects from: a wait of 20 s for a pause that the debugger itself called over.
test('a declared stop that the debugger lets go on before the browser tells of it ends the run as before', async (context) => {
  // Arrange
  const { harness, second } = await secondStopAwaited(context, 'browser')

  // Act
  second.stopped()
  await sleep(50)
  harness.emitContinued('browser')
  await waitUntil(
    () => harness.run.view().status === 'failed',
    'the end of the run',
  )

  // Assert
  assert.deepEqual(
    [...harness.run.view().failures],
    ['Error: Timed out waiting for source-bound CDP stop'],
  )
})

// Value: protects=two programs that stop at the same time on a busy computer: the page's declared stop waits for the browser's word while the server reaches its own; fails_when=the server's pause takes the place of the page's, is lost, or ends the run
test('a server stop that is reached while the page’s word is awaited is shown after the page’s stop', async (context) => {
  // Arrange: the server stop is on line 2, the page's on line 3.
  const { harness, idOfPageStop } = await pressedRun(context, 2)
  harness.holdSourceBoundWait().release()

  // Act
  await pagePausesAt(harness, ['debugger'], { line: 3, column: 5 }, [
    idOfPageStop,
  ])
  harness.server!.hit({
    generated: { line: 1, column: 0 },
    source: { line: 2, column: 1 },
  })
  await sleep(50)
  await pagePausesAt(harness, ['page'], { line: 3, column: 5 }, [])
  const first = await nextPause(harness, 0)
  await goOn(harness)
  const second = await nextPause(harness, 1)

  // Assert
  assert.equal(first, 2)
  assert.equal(second, 1)
})
