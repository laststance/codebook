import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { moduleStartPatternOf } from '../utils/moduleStartPatternOf'

import type { ConfiguredRuntimeHarness } from './utils/configuredRuntimeHarness'
import {
  armedBrowserEntry,
  entryBrowserHarness,
  journaled,
  THREE_LINE_MAP,
  THREE_LINE_SOURCE,
} from './utils/entryBrowserStopHarness'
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
async function entryPageRuns(context: TestContext) {
  const harness = await entryBrowserHarness(context, {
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

// Protects from: a learner told that the page did not reach a stop, when the run's time ended while the server stood somewhere that nobody could name.
test('a run whose time is over while a place is still awaited says so, and not that a stop was missed', async (context) => {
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
  const chunk = await run.loadInServer('_orders._.js', [
    await run.moduleOf('app/api/orders/route.ts', 'app-route'),
  ])
  run.advance(8_000)

  // Act: the 20 s of the operation are over 12 s after the debugger's word.
  run.standAtStart(chunk, 'dap-only')
  await sleep(50)
  run.advance(12_000)
  await waitUntil(
    () => run.run.view().failures.length > 0,
    'the end of the run',
  )

  // Assert
  assert.match(
    run.run.view().failures[0]!,
    /^The debugger announced a pause of the server, but the server's runtime did not say within \d+ s where the server stands, so nobody can tell whose pause it is\./,
  )
  assert.equal(run.run.view().stopsNotReached, undefined)
})
