import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../utils/captureStudy'
import { describeRunGaps } from '../utils/describeRunGaps'
import { journaledBindingOfSnapshot } from '../utils/journaledBindingOfSnapshot'

import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './utils/configuredRuntimeHarness'
import { recordedRunInService } from './utils/recordedRunInService'

const OPERATION_ACTION = 'repository-operation'
const SUBMIT: RepositoryOperation = {
  kind: 'click',
  title: 'Create Booking',
  selector: 'button[type=submit]',
}
const SHOW: RepositoryOperation = { ...SUBMIT, title: 'Show the bookings' }
const CLOSE_BY_KEY: RepositoryOperation = {
  kind: 'press',
  title: 'Close the dialog',
  key: 'Escape',
}
/** A required value of the harness page at a stop. */
const ENABLED_STOP = [
  { path: 'enabled', mode: 'value', required: true },
] as const
/** A file with code on lines 1, 3 and 5, and the map that sends each generated line to the source line of the same number, line 3 also at columns 5 and 15. */
const FIVE_LINES =
  'var nextTheme = "dark";\nvar second = 1;\nvar enabled = false;\nvar fourth = 1;\nvar fifth = 1;\n'
const FIVE_LINES_MAP = 'AAAA;AACA;AACA,IAAI,UAAU;AACd;AACA'

/** Copies a value out of the run module's realm, whose objects a strict deep comparison would not take for this realm's. @example plain(run.view().failures) // [] */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

/** The side that runs a stop, and its line. */
type Stop = {
  side?: 'browser' | 'server'
  line: number
  column?: number
  operation?: number
}

/**
 * Makes a version 3 run over {@link FIVE_LINES} whose page answers each click at once, so that a test alone says which line runs when.
 * @example const harness = await makeRun(context, [{ line: 1 }, { line: 3 }])
 */
async function makeRun(
  context: TestContext,
  [first, ...others]: [Stop, ...Stop[]],
  operation = SUBMIT,
): Promise<ConfiguredRuntimeHarness> {
  const stops = [first, ...others]
  assert.equal(first.line, 1)
  const hasServerStop = stops.some(({ side }) => side === 'server')
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    others.map(({ line, column }) => ({
      line,
      column: column ?? 1,
      inspections: [...ENABLED_STOP],
    })),
    {
      mappings: FIVE_LINES_MAP,
      fixture: { source: FIVE_LINES, citationEndLine: 5 },
      operations: {
        operations: stops.some((stop) => stop.operation === 2)
          ? [operation, SHOW]
          : [operation],
        stopOperations: stops.map((stop) => stop.operation ?? 1),
        stopParticipants: stops.map(({ side }) => side ?? 'browser'),
      },
      ...(hasServerStop
        ? {
            participant: first.side ?? 'browser',
            serverSeal: 'rsc' as const,
            serverRuntime: { route: '/bookings' },
            entryPath: '/bookings',
          }
        : {}),
    },
  )
  harness.suppressInputPause()
  harness.suppressNextPause()
  return harness
}

/** Makes a run ({@link makeRun}) and opens it for its first operation. @example const harness = await openRun(context, [{ line: 1 }, { line: 3 }]) */
async function openRun(
  context: TestContext,
  stops: [Stop, ...Stop[]],
  operation = SUBMIT,
): Promise<ConfiguredRuntimeHarness> {
  const harness = await makeRun(context, stops, operation)
  await harness.run.prepare()
  return harness
}

/** Opens a run whose second stop lies in a file that the page loads only with the press (`harness.loadStopFile('dialog')`). @example const harness = await openRunWithFileOfPress(context) */
async function openRunWithFileOfPress(
  context: TestContext,
): Promise<ConfiguredRuntimeHarness> {
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [{ line: 1, column: 1, inspections: [...ENABLED_STOP] }],
    {
      adapter: 'vite-dev',
      additionalStopFile: 'src/dialog.tsx',
      isStopFileUnloaded: true,
      operations: { operations: [SUBMIT], stopOperations: [1, 1] },
    },
  )
  harness.suppressInputPause()
  harness.suppressNextPause()
  await harness.run.prepare()
  return harness
}

/** Sends the next operation and waits until the page answered it. @example await press(harness, 1) */
async function press(
  { run }: ConfiguredRuntimeHarness,
  operation: number,
): Promise<void> {
  run.action(`press-${operation}`, OPERATION_ACTION)
  await waitUntil(
    () => run.view().operations?.[operation - 1]?.ack === 'yes',
    `the page's answer to operation ${operation}`,
  )
}

/** The page runs a line that holds a breakpoint; `hitBreakpointIds` are the ones the debugger names. @example pageRunsLine(harness, 3) */
function pageRunsLine(
  harness: ConfiguredRuntimeHarness,
  line: number,
  column = 1,
  hitBreakpointIds?: number[],
): void {
  assert.equal(harness.isLineWatched(line), true)
  harness.emitCdpPauseAt({
    scriptId: 'actual',
    lineNumber: line - 1,
    columnNumber: column - 1,
    functionName: 'press',
    hitBreakpoints: ['mapped-source'],
  })
  harness.emitStopped({ hitBreakpointIds, source: { line, column } })
}

/** The server runs a line that holds a breakpoint. @example serverRunsLine(harness, 3) */
function serverRunsLine(harness: ConfiguredRuntimeHarness, line: number): void {
  assert.equal(harness.isLineWatched(line), true)
  harness.server!.hit({
    generated: { line: line - 1, column: 0 },
    source: { line, column: 1 },
  })
}

/** Waits for the pause after the ones shown so far, and says which declared stop it is. @example await nextPause(harness, 0) // 1 for the stop declared second */
async function nextPause(
  { run }: ConfiguredRuntimeHarness,
  shownBefore: number,
): Promise<number | undefined> {
  const snapshot = await waitUntil(
    () => {
      const view = run.view()
      if (view.failures.length) throw new Error(view.failures.join('; '))
      return view.status.startsWith('paused-')
        ? view.snapshots[shownBefore]
        : undefined
    },
    `pause ${shownBefore + 1}`,
  )
  return snapshot.declaredIndex
}

/** Presses Continue at the pause shown last. @example await goOn(harness) */
async function goOn({ run }: ConfiguredRuntimeHarness): Promise<void> {
  const { participant, pause } = run.view().snapshots.at(-1)!
  await run.continue(participant, pause)
  await waitUntil(
    () => !run.view().status.startsWith('paused-'),
    'the run goes on',
  )
}

/** Lets the wait for the stops that are left pass, and gives the run's end. @example await endOf(harness) */
async function endOf(harness: ConfiguredRuntimeHarness) {
  const { run } = harness
  if (run.view().status === 'acting') harness.advance(20_000)
  await waitUntil(
    () => ['completed', 'failed'].includes(run.view().status),
    'the end of the run',
  )
  await run.stop()
  const view = run.view()
  return plain({
    failures: view.failures,
    pauses: view.snapshots.map(({ declaredIndex }) => declaredIndex),
    notReached: (view.stopsNotReached ?? []).map(({ declaredIndex, reason }) =>
      [declaredIndex, reason].join(' '),
    ),
  })
}

// Value: protects=a press whose first declared line never runs still shows the second one with its value, after no wait, and names the first one as not reached; fails_when=the breakpoint of a later stop is set only once the stop declared before it paused, so one wrong guess costs the learner every value of the run; no_claim=a real debugger (the harness stands in for the page and js-debug)
test('a declared stop whose line never runs costs no other stop of the same press', async (context) => {
  // Arrange
  const harness = await openRun(context, [{ line: 1 }, { line: 3 }])

  // Act: only the line of the second stop runs.
  await press(harness, 1)
  pageRunsLine(harness, 3)
  const shown = await nextPause(harness, 0)
  const values = plain(harness.run.view().snapshots[0]?.values)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.equal(shown, 1)
  assert.deepEqual(values, { 'value:enabled': false })
  assert.deepEqual(end, {
    failures: [],
    pauses: [1],
    notReached: [
      '0 Declared stop src/theme.ts:1 was not reached in the 20 s after the pause at src/theme.ts:3 was continued, nor earlier in operation 1.',
    ],
  })
})

// Value: protects=two lines of one file that run in the other order are shown in the order in which they ran, each under its own declared stop; fails_when=the pause of the second stop is refused as out of turn, or taken for the first one; no_claim=none beyond protects
test('two stops of one press in one file pause in the order in which their lines run', async (context) => {
  // Arrange
  const harness = await openRun(context, [{ line: 1 }, { line: 3 }])

  // Act
  await press(harness, 1)
  pageRunsLine(harness, 3)
  const first = await nextPause(harness, 0)
  await goOn(harness)
  pageRunsLine(harness, 1)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second], [1, 0])
  assert.deepEqual(end, { failures: [], pauses: [1, 0], notReached: [] })
})

// Value: protects=a stop on the server that is not reached between two of the page leaves both of them watched; fails_when=the page's third stop waits for the server's; no_claim=none beyond protects
test('a server stop that is not reached leaves the page stops before and behind it', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { side: 'server', line: 3 },
    { line: 5 },
  ])

  // Act
  await press(harness, 1)
  pageRunsLine(harness, 1)
  const first = await nextPause(harness, 0)
  await goOn(harness)
  pageRunsLine(harness, 5)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second], [0, 2])
  assert.deepEqual(end.failures, [])
  assert.deepEqual(end.pauses, [0, 2])
  assert.equal(end.notReached.length, 1)
  assert.match(end.notReached[0]!, /^1 Declared stop src\/theme\.ts:3/)
})

// Value: protects=the server reaches its stop while the learner still reads the page's, or the other way round, and is shown after the learner's continue; fails_when=the second pause ends the run as an unexpected stop, or is lost; no_claim=how long a real server waits for it
test('a stop of the other side that is reached while one is shown waits for its turn', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { side: 'server', line: 3 },
    { line: 5 },
  ])

  // Act: the server pauses while the page stands, then the page while the server stands.
  await press(harness, 1)
  pageRunsLine(harness, 5)
  const first = await nextPause(harness, 0)
  serverRunsLine(harness, 3)
  await goOn(harness)
  const second = await nextPause(harness, 1)
  pageRunsLine(harness, 1)
  await goOn(harness)
  const third = await nextPause(harness, 2)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second, third], [2, 1, 0])
  assert.deepEqual(end, { failures: [], pauses: [2, 1, 0], notReached: [] })
})

// Value: protects=a line that runs in the very moment the run stops waiting is still shown, and only the other stop is named as not reached; fails_when=the late pause ends the run because the breakpoints of the other stops are gone, and the learner loses what was there to see; no_claim=how often a real page is that late
test('a stop that is reached as the wait for all of them ends is shown, and only the others are given up', async (context) => {
  // Arrange
  const harness = await openRun(context, [{ line: 1 }, { line: 3 }])
  await press(harness, 1)

  // Act: the wait ends, and the line runs before the debugger took the breakpoints back.
  harness.advance(20_000)
  pageRunsLine(harness, 3)
  const shown = await nextPause(harness, 0)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.equal(shown, 1)
  assert.deepEqual(end, {
    failures: [],
    pauses: [1],
    notReached: [
      '0 Declared stop src/theme.ts:1 was not reached in the 20 s after operation 1 was accepted.',
    ],
  })
})

// Value: protects=each operation keeps its own stops: the line of the second press does not pause the first one, and a stop the first press does not reach is named before the second is sent; fails_when=a stop of a later operation is watched too early, or one that was not reached stays armed; no_claim=none beyond protects
test('a stop of the next press is not watched during this one', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { line: 3, operation: 2 },
  ])

  // Act
  await press(harness, 1)
  const watchedDuringFirst = harness.ownedBreakpointsRequested()
  harness.advance(20_000)
  await waitUntil(
    () => harness.run.view().status === 'ready',
    'the second operation',
  )
  await press(harness, 2)
  pageRunsLine(harness, 3)
  const shown = await nextPause(harness, 0)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.equal(watchedDuringFirst, 1)
  assert.equal(shown, 1)
  assert.deepEqual(end, {
    failures: [],
    pauses: [1],
    notReached: [
      '0 Declared stop src/theme.ts:1 was not reached in the 20 s after operation 1 was accepted.',
    ],
  })
})

// Value: protects=a line declared twice pauses twice: the second stop is watched once the first was continued, and is named when the line did not run again; fails_when=both stops ask for one place at once, which a debugger refuses for the second one, so the run waits 20 s before the click and loses it; no_claim=none beyond protects
test('a line that is declared twice is watched once more after its first pause', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { line: 3 },
    { line: 3 },
  ])

  // Act
  await press(harness, 1)
  const watchedAtFirst = harness.ownedBreakpointsRequested()
  pageRunsLine(harness, 3)
  const first = await nextPause(harness, 0)
  await goOn(harness)
  pageRunsLine(harness, 3)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.equal(watchedAtFirst, 2)
  assert.deepEqual([first, second], [1, 2])
  assert.deepEqual(end.pauses, [1, 2])
  assert.deepEqual(end.failures, [])
})

// Value: protects=a function that the page and then the server run for one press, with a stop for each side on the same line, shows both; fails_when=both breakpoints are set at once: the editor keeps one of them, so the page's pause is taken for the server's and let go, and the run ends without a pause; no_claim=a line that the server runs before the page although the page's stop is declared first
test('a line that the page and the server both run shows a stop of each side', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { side: 'server', line: 1 },
  ])

  // Act
  await press(harness, 1)
  const idsInPage = harness.acknowledgeOwnedBreakpointsInPage()
  pageRunsLine(harness, 1, 1, idsInPage)
  const first = await nextPause(harness, 0)
  await goOn(harness)
  serverRunsLine(harness, 1)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second], [0, 1])
  assert.deepEqual(end, { failures: [], pauses: [0, 1], notReached: [] })
})

// Value: protects=the same with the server's stop declared first: the press goes out at once, and the page's stop is shown after the server's; fails_when=the page's breakpoint is asked for while the server's stands there, so 20 s pass before the press and the run ends; no_claim=none beyond protects
test('a stop of the page on the line of a server stop declared before it holds the press up for nothing', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { side: 'server', line: 1 },
    { line: 1 },
  ])

  // Act
  await press(harness, 1)
  serverRunsLine(harness, 1)
  const first = await nextPause(harness, 0)
  await goOn(harness)
  pageRunsLine(harness, 1)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second], [0, 1])
  assert.deepEqual(end, { failures: [], pauses: [0, 1], notReached: [] })
})

// Value: protects=a stop of the page and one of the server on neighbouring lines whose breakpoints the page's debugger puts at one place: the page's pause there is the page's stop, whichever of the two breakpoints the debugger names; fails_when=the pause is taken for the page's hit of the server's breakpoint and let go, and the run ends without a pause; no_claim=which breakpoint a real debugger names there
test("a page pause at the place of a page stop is that stop, also when the debugger names the server's breakpoint", async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { side: 'server', line: 2 },
    { line: 3 },
  ])
  await press(harness, 1)
  const [, idOfServerStop] = harness.acknowledgeOwnedBreakpointsInPage()

  // Act
  pageRunsLine(harness, 3, 1, [idOfServerStop!])
  const shown = await nextPause(harness, 0)

  // Assert
  assert.equal(shown, 2)
})

// Value: protects=the same place when the debugger's word comes before the page's own pause, as it does natively: the pause is the page's stop in both orders; fails_when=the run lets the pause go on by the breakpoint's id alone before it knows where the page stands, and the learner loses the stop; no_claim=how far apart the two events come
test("a page pause at the place of a page stop is that stop, also when the debugger's word comes before the page's own", async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { side: 'server', line: 2 },
    { line: 3 },
  ])
  await press(harness, 1)
  const [, idOfServerStop] = harness.acknowledgeOwnedBreakpointsInPage()

  // Act
  harness.emitStopped({
    hitBreakpointIds: [idOfServerStop!],
    source: { line: 3, column: 1 },
  })
  harness.emitCdpPauseAt({
    scriptId: 'actual',
    lineNumber: 2,
    columnNumber: 0,
    functionName: 'press',
    hitBreakpoints: ['mapped-source'],
  })
  const shown = await nextPause(harness, 0)

  // Assert
  assert.equal(shown, 2)
})

for (const order of ['the page first', 'the debugger first'] as const)
  // Value: protects=the page's hit of a server stop's breakpoint in a file that also holds a page stop is let go on, whichever event comes first, and the page stop is still shown; fails_when=the hit is taken for the page stop, or holds the page, in one of the two orders; no_claim=none beyond protects
  test(`the page's hit of a server stop beside a page stop is let go on (${order})`, async (context) => {
    // Arrange
    const harness = await openRun(context, [
      { line: 1 },
      { side: 'server', line: 5 },
    ])
    await press(harness, 1)
    const [, idOfServerStop] = harness.acknowledgeOwnedBreakpointsInPage()
    const pageSays = (): void =>
      harness.emitCdpPauseAt({
        scriptId: 'actual',
        lineNumber: 4,
        columnNumber: 0,
        functionName: 'press',
        hitBreakpoints: ['mapped-source'],
      })
    const debuggerSays = (): void =>
      harness.emitStopped({
        hitBreakpointIds: [idOfServerStop!],
        source: { line: 5, column: 1 },
      })

    // Act
    const events =
      order === 'the page first'
        ? [pageSays, debuggerSays]
        : [debuggerSays, pageSays]
    for (const happens of events) happens()
    await waitUntil(
      () =>
        harness.run.view().status === 'failed' ||
        harness.run
          .view()
          .events.some(
            ({ type }) => type === 'dap.server-breakpoint-browser-stop-resumed',
          ),
      'the hit was let go on',
    )
    pageRunsLine(harness, 1)
    const shown = await nextPause(harness, 0)

    // Assert
    assert.equal(shown, 0)
  })

// Value: protects=the page runs into a server stop's breakpoint right after the learner's Continue, and the debugger tells of it before the page has said that it went on: the hit is let go on; fails_when=the pause that has just been continued counts as the one the debugger tells of, so the hit ends the run as an unexpected stop; no_claim=how late the page's word comes natively
test("the page's hit of a server stop right after a Continue is let go on", async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { side: 'server', line: 5 },
  ])
  const { run } = harness
  await press(harness, 1)
  const [, idOfServerStop] = harness.acknowledgeOwnedBreakpointsInPage()
  pageRunsLine(harness, 1)
  const first = await nextPause(harness, 0)
  const receipts = harness.holdContinuation()
  const continued = run.continue('browser', run.view().snapshots[0]!.pause)
  await receipts.started

  // Act
  receipts.dap()
  receipts.response()
  await continued
  harness.emitStopped({
    hitBreakpointIds: [idOfServerStop!],
    source: { line: 5, column: 1 },
  })
  receipts.cdp()
  harness.emitCdpPauseAt({
    scriptId: 'actual',
    lineNumber: 4,
    columnNumber: 0,
    functionName: 'press',
    hitBreakpoints: ['mapped-source'],
  })
  receipts.response()
  receipts.dap()
  receipts.cdp()
  serverRunsLine(harness, 5)
  const second = await nextPause(harness, 1)

  // Assert
  assert.deepEqual([first, second], [0, 1])
})

// Value: protects=of two stops on one line, the server's is watched while the page has not loaded the file of the page's; fails_when=the server's stop waits for one that cannot be watched yet, so neither is and both are lost; no_claim=none beyond protects
test('a server stop is watched although the page has not loaded its file for the stop declared before it', async (context) => {
  // Arrange: the page's stop lies in a file that the press loads.
  const harness = await makeRun(context, [
    { line: 1 },
    { side: 'server', line: 1 },
  ])
  harness.run['isStopFileLoaded'] = ({ participant }): boolean =>
    participant === 'server'
  await harness.run.prepare()

  // Act
  await press(harness, 1)
  serverRunsLine(harness, 1)
  const shown = await nextPause(harness, 0)

  // Assert
  assert.equal(shown, 1)
})

// Value: protects=a line of the server that is declared twice, with nothing before it, pauses twice as the help promises; fails_when=both breakpoints are set as the run opens: the editor keeps one, it goes with the first pause, and the run says of the second run of the line that it did not come; no_claim=none beyond protects
test('a server line that is declared twice as the first stops of the press pauses twice', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { side: 'server', line: 1 },
    { side: 'server', line: 1 },
  ])

  // Act
  await press(harness, 1)
  serverRunsLine(harness, 1)
  const first = await nextPause(harness, 0)
  await goOn(harness)
  serverRunsLine(harness, 1)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second], [0, 1])
  assert.deepEqual(end, { failures: [], pauses: [0, 1], notReached: [] })
})

// Value: protects=two stops on one line of a file that the press loads, behind another stop: the first run of the line is the stop that was declared first, with its values; fails_when=the stops are watched in the order the run's list has after the pause before them, so the chat and the replay show the first run under the second declaration; no_claim=none beyond protects
test('two stops on one line of a file that comes late pause in the order they were declared', async (context) => {
  // Arrange: the file of line 1 comes with the press, line 3 is there from the start.
  const harness = await makeRun(context, [
    { line: 1 },
    { line: 1 },
    { line: 3 },
  ])
  let isFileThere = false
  harness.run['isStopFileLoaded'] = ({ source }): boolean =>
    isFileThere || source.line === 3
  await harness.run.prepare()
  await press(harness, 1)
  pageRunsLine(harness, 3)
  const first = await nextPause(harness, 0)

  // Act
  isFileThere = true
  await goOn(harness)
  pageRunsLine(harness, 1)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  pageRunsLine(harness, 1)
  const third = await nextPause(harness, 2)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second, third], [2, 0, 1])
  assert.deepEqual(end, { failures: [], pauses: [2, 0, 1], notReached: [] })
})

// Value: protects=a line that is declared twice and never runs is named twice with what is known: the first stop was not reached, the second one was not watched; fails_when=the second one is said to be not reached although no breakpoint of its own ever stood; no_claim=none beyond protects
test('of a line that is declared twice and never runs, the second stop is named as not watched', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { line: 3 },
    { line: 3 },
  ])

  // Act
  await press(harness, 1)
  pageRunsLine(harness, 1)
  await nextPause(harness, 0)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual(end, {
    failures: [],
    pauses: [0],
    notReached: [
      '1 Declared stop src/theme.ts:3 (stop 2 of 3) was not reached in the 20 s after the pause at src/theme.ts:1 was continued, nor earlier in operation 1.',
      '2 Declared stop src/theme.ts:3 (stop 3 of 3) was not watched: declared stop src/theme.ts:3 (stop 2 of 3) on the same line comes first, and it was not reached.',
    ],
  })
})

// Value: protects=a line that also runs by a timer, between the moment its breakpoint is set and the click, does not end the run: that hit is let go on and the first one after the click is shown; fails_when=the stops that are armed with the operation end the run as before its input, which a stop behind another one never did; no_claim=none beyond protects
test('a hit of the second stop just before the click is let go on, and the one after it is shown', async (context) => {
  // Arrange: once both breakpoints stand, the page takes its time to settle, so the click waits.
  const harness = await openRun(context, [{ line: 1 }, { line: 3 }])
  const { run } = harness
  const armStops = run['armStopsOfOperation'].bind(run)
  let settlePage: (() => void) | undefined
  run['armStopsOfOperation'] = async (index): Promise<void> => {
    await armStops(index)
    settlePage = harness.holdReadyStateReads()
  }
  run.action('press-1', OPERATION_ACTION)
  await waitUntil(() => settlePage, 'both breakpoints')
  const [, second] = harness.acknowledgeOwnedBreakpointsInPage()

  // Act
  harness.emitCdpPauseAt({
    scriptId: 'actual',
    lineNumber: 2,
    columnNumber: 0,
    functionName: 'tick',
    hitBreakpoints: ['mapped-source'],
  })
  harness.emitStopped({
    hitBreakpointIds: [second!],
    source: { line: 3, column: 1 },
  })
  await waitUntil(
    () =>
      run.view().status === 'failed' ||
      run
        .view()
        .events.some((event) => event.type === 'breakpoint.before-operation'),
    'the hit was let go on',
  )
  const inputsBefore = harness.inputsSeen()
  settlePage!()
  await waitUntil(
    () => run.view().operations?.[0]?.ack === 'yes',
    "the page's answer",
  )
  pageRunsLine(harness, 3)
  const shown = await nextPause(harness, 0)

  // Assert
  assert.equal(inputsBefore, 0)
  assert.equal(shown, 1)
  assert.equal(run.view().snapshots.length, 1)
})

// Value: protects=a line that also runs by a timer pauses right before a key press: the hit is let go on and the key goes out once the page runs; fails_when=the press is refused because the page was paused, and the learner has to start again although nothing of theirs was in the way; no_claim=a page that stays paused, which still gets no key (pressOperationSend.test.ts)
test('a key press waits for a hit that is let go on instead of being refused', async (context) => {
  // Arrange: once both breakpoints stand, the page takes its time to settle, so the key waits.
  const harness = await openRun(
    context,
    [{ line: 1 }, { line: 3 }],
    CLOSE_BY_KEY,
  )
  const { run } = harness
  const armStops = run['armStopsOfOperation'].bind(run)
  let settlePage: (() => void) | undefined
  run['armStopsOfOperation'] = async (index): Promise<void> => {
    await armStops(index)
    settlePage = harness.holdReadyStateReads()
  }
  run.action('press-1', OPERATION_ACTION)
  await waitUntil(() => settlePage, 'both breakpoints')
  const [, second] = harness.acknowledgeOwnedBreakpointsInPage()

  // Act: the page stands as the key would go out, and the debugger names the breakpoint a moment later.
  harness.emitCdpPauseAt({
    scriptId: 'actual',
    lineNumber: 2,
    columnNumber: 0,
    functionName: 'tick',
    hitBreakpoints: ['mapped-source'],
  })
  const looksBefore = harness.pagePausedReads()
  settlePage!()
  await waitUntil(
    () => harness.pagePausedReads() > looksBefore,
    'the look at the page right before the key',
  )
  harness.emitStopped({
    hitBreakpointIds: [second!],
    source: { line: 3, column: 1 },
  })
  await waitUntil(
    () =>
      run.view().status === 'failed' ||
      run.view().operations?.[0]?.ack === 'yes',
    "the page's answer to the key",
  )

  // Assert
  assert.deepEqual(plain(run.view().failures), [])
  assert.deepEqual(plain(harness.keys), [
    { type: 'keyDown', key: 'Escape' },
    { type: 'keyUp', key: 'Escape' },
  ])
  assert.deepEqual(plain(harness.lostKeys), [])
})

// Value: protects=the debugger renews the stack of a pause that waits behind the learner's, as js-debug does once it has read a source map, and the pause is still shown in its turn; fails_when=the renewal is taken for a resume by somebody else and ends the run while the learner reads; no_claim=when js-debug renews a stack
test('a waiting pause whose stack the debugger renews is still shown after the learner goes on', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { side: 'server', line: 1 },
    { line: 3 },
  ])
  await press(harness, 1)
  serverRunsLine(harness, 1)
  const first = await nextPause(harness, 0)
  pageRunsLine(harness, 3)

  // Act
  harness.emitDap('continued', { threadId: 1 })
  harness.emitStopped({ source: { line: 3, column: 1 } })
  await goOn(harness)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second], [0, 1])
  assert.deepEqual(end, { failures: [], pauses: [0, 1], notReached: [] })
})

// Value: protects=the breakpoint that the debugger names decides which of two stops paused while the page has not said yet where it stands; fails_when=the stop declared first is taken for the pause of the second one, and the run waits for a pause at the wrong line and ends; no_claim=which of the two events a real debugger sends first
test('a pause that names its breakpoint belongs to that stop, also before the page reported where it stands', async (context) => {
  // Arrange
  const harness = await openRun(context, [{ line: 1 }, { line: 3 }])
  await press(harness, 1)
  const [, second] = harness.acknowledgeOwnedBreakpointsInPage()

  // Act: the debugger's word comes first, the page's own pause after it.
  harness.emitStopped({
    hitBreakpointIds: [second!],
    source: { line: 3, column: 1 },
  })
  harness.emitCdpPauseAt({
    scriptId: 'actual',
    lineNumber: 2,
    columnNumber: 0,
    functionName: 'press',
    hitBreakpoints: ['mapped-source'],
  })
  const shown = await nextPause(harness, 0)

  // Assert
  assert.equal(shown, 1)
})

// Value: protects=a file that only the press loads costs the stops beside it nothing: they are watched at once, and it is watched from the next Continue on, as before; fails_when=the click waits 20 s for a file that the click itself loads, or that stop is given up before its file came; no_claim=that a real page loads the file before the first pause
test('a stop in a file that the press loads is watched after the first pause and holds nobody up', async (context) => {
  // Arrange
  const harness = await openRunWithFileOfPress(context)

  // Act
  await press(harness, 1)
  const watchedAtFirst = harness.ownedBreakpointsRequested()
  harness.loadStopFile('dialog')
  pageRunsLine(harness, 1)
  await nextPause(harness, 0)
  await goOn(harness)
  const watchedAfterPause = harness.ownedBreakpointsRequested()

  // Assert
  assert.deepEqual(plain([...harness.moduleWaitBudgetsMs]), [])
  assert.deepEqual([watchedAtFirst, watchedAfterPause], [1, 2])
  assert.deepEqual(plain(harness.run.view().failures), [])
})

// Value: protects=a learner whose press draws a component from a new file: the component ran before a breakpoint could stand there, and the run says only from when on it watched; fails_when=the chat and the saved study read that the line did not run before the pause, which the run cannot know; no_claim=none beyond protects
test('a stop in a file that the press loads is not said to have been missed before it was watched', async (context) => {
  // Arrange
  const harness = await openRunWithFileOfPress(context)
  await press(harness, 1)

  // Act: the file comes and its line runs with no breakpoint there, before the first pause.
  harness.loadStopFile('dialog')
  pageRunsLine(harness, 1)
  await nextPause(harness, 0)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual(end, {
    failures: [],
    pauses: [0],
    notReached: [
      '1 Declared stop src/dialog.tsx:1 was not reached in the 20 s after the pause at src/theme.ts:1 was continued. Its breakpoint stood only once the pause at src/theme.ts:1 was continued, so this says nothing of an earlier run of its line.',
    ],
  })
})

// Value: protects=a line that is declared twice and runs once: the second stop is named with what is known, right after the learner stood on that line; fails_when=the run says that the line did not run before the pause that it has just shown on that line; no_claim=none beyond protects
test('of a line that is declared twice and runs once, the second stop is not said to have been missed before', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { line: 3 },
    { line: 3 },
  ])
  await press(harness, 1)

  // Act
  pageRunsLine(harness, 3)
  await nextPause(harness, 0)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual(end, {
    failures: [],
    pauses: [1],
    notReached: [
      '0 Declared stop src/theme.ts:1 was not reached in the 20 s after the pause at src/theme.ts:3 (stop 2 of 3) was continued, nor earlier in operation 1.',
      '2 Declared stop src/theme.ts:3 (stop 3 of 3) was not reached in the 20 s after the pause at src/theme.ts:3 (stop 2 of 3) was continued. Its breakpoint stood only once the pause at src/theme.ts:3 (stop 2 of 3) was continued, so this says nothing of an earlier run of its line.',
    ],
  })
})

// Value: protects=the same for a line of a server render, whose sentence names what the render may have done; fails_when=the learner reads that the render did not reach a line on which it has just paused, and is told to declare it elsewhere and start again; no_claim=none beyond protects
test('of a server line that is declared twice and runs once, the second stop is not said to lie outside the render', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { side: 'server', line: 1 },
    { side: 'server', line: 1 },
  ])
  await press(harness, 1)

  // Act
  serverRunsLine(harness, 1)
  await nextPause(harness, 0)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual(end, {
    failures: [],
    pauses: [0],
    notReached: [
      '1 Declared stop src/theme.ts:1 (stop 2 of 2) was not reached in the 20 s after the last Continue. Its breakpoint stood only once the pause at src/theme.ts:1 (stop 1 of 2) was continued, so this says nothing of an earlier run of its line.',
    ],
  })
})

/** The mappings of {@link FIVE_LINES} in a module that the server parsed again, whose generated code has one line more. */
const MAP_OF_MODULE_PARSED_AGAIN = `;${FIVE_LINES_MAP}`

for (const { what, renew } of [
  { what: 'a module that is parsed again', renew: (): void => {} },
  {
    what: 'a module that is parsed again, whose stack the debugger renews',
    renew: ({ server }: ConfiguredRuntimeHarness): void => {
      server!.emitContinued()
      server!.stopDap()
    },
  },
])
  // Value: protects=the server compiles a route for the press and stands at its declared stop before Codebook has read the module's new text, while the learner reads the page's stop: the server's stop is shown after their continue; fails_when=the run ends at once as an unexpected stop because the pause is held until the text was read; no_claim=how often a real server is that quick
  test(`a server stop in ${what} waits while the learner reads the page's`, async (context) => {
    // Arrange
    const harness = await openRun(context, [
      { line: 1 },
      { side: 'server', line: 3 },
    ])
    const { run, server } = harness
    await press(harness, 1)
    pageRunsLine(harness, 1)
    const first = await nextPause(harness, 0)
    server!.announceScript('server')
    const readText = server!.holdScriptRead('parsed-again')
    server!.announceInstance(
      'parsed-again',
      undefined,
      MAP_OF_MODULE_PARSED_AGAIN,
    )

    // Act
    server!.hit({
      scriptId: 'parsed-again',
      generated: { line: 3, column: 0 },
      source: { line: 3, column: 1 },
      hitBreakpoints: ['owned-breakpoint-2'],
    })
    await waitUntil(
      () =>
        run['pendingDapStops'].has('server') || run.view().status === 'failed',
      "the news of the server's pause",
    )
    renew(harness)
    readText()
    await goOn(harness)
    const second = await nextPause(harness, 1)
    await goOn(harness)
    const end = await endOf(harness)

    // Assert
    assert.deepEqual([first, second], [0, 1])
    assert.deepEqual(end, { failures: [], pauses: [0, 1], notReached: [] })
  })

// Value: protects=the debugger puts the page's breakpoint at another column of its line and the page pauses there while the learner reads the server's stop: the page's stop is shown after their continue; fails_when=the run ends at once as an unexpected stop because the page's own pause came before the debugger's word; no_claim=when js-debug moves a breakpoint
test("a page stop whose breakpoint moved along its line waits while the learner reads the server's", async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { side: 'server', line: 1 },
    { line: 3, column: 5 },
  ])
  await press(harness, 1)
  const [, idOfPageStop] = harness.acknowledgeOwnedBreakpointsInPage()
  serverRunsLine(harness, 1)
  const first = await nextPause(harness, 0)

  // Act
  harness.bindLaterStopsAt(3, 15)
  pageRunsLine(harness, 3, 15, [idOfPageStop!])
  await goOn(harness)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second], [0, 1])
  assert.deepEqual(end, { failures: [], pauses: [0, 1], notReached: [] })
})

// Value: protects=the page and the server both reach a stop in the moment the run stops waiting: both are shown, one after the other, and only the third is named; fails_when=the one that waits is named as not reached while it stands there, and the run ends at the learner's continue; no_claim=how often two sides are that late
test('stops of both sides that are reached as the wait ends are both shown', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { side: 'server', line: 3 },
    { line: 5 },
  ])
  await press(harness, 1)

  // Act: the wait ends, and both lines run before the debugger took their breakpoints back.
  harness.advance(20_000)
  pageRunsLine(harness, 5)
  serverRunsLine(harness, 3)
  const first = await nextPause(harness, 0)
  await goOn(harness)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second], [2, 1])
  assert.deepEqual(end, {
    failures: [],
    pauses: [2, 1],
    notReached: [
      '0 Declared stop src/theme.ts:1 was not reached in the 20 s after operation 1 was accepted.',
    ],
  })
})

// Value: protects=the learner's page stop that is reached as the wait ends, behind the server's, while the debugger renews its stack: it is shown after their Continue; fails_when=the run counts only pauses whose news it holds, so it takes the breakpoint back and tells the chat that a line was not reached on which the page stands; no_claim=when js-debug renews a stack
test('a stop that waits as the wait ends is no missed one while the debugger renews its stack', async (context) => {
  // Arrange: the debugger moves the page's breakpoint along its line.
  const harness = await openRun(context, [
    { line: 1 },
    { side: 'server', line: 5 },
    { line: 3, column: 5 },
  ])
  await press(harness, 1)
  const [, , idOfPageStop] = harness.acknowledgeOwnedBreakpointsInPage()
  harness.bindLaterStopsAt(3, 15)
  const giveUp = harness.run['releaseUnreachedStops'].bind(harness.run)
  let isReleaseOver = false
  harness.run['releaseUnreachedStops'] = async (...stops): Promise<void> => {
    await giveUp(...stops)
    isReleaseOver = true
  }

  // Act: the wait ends, both sides reach a stop, and the debugger takes its word back for a moment.
  harness.advance(20_000)
  serverRunsLine(harness, 5)
  pageRunsLine(harness, 3, 15, [idOfPageStop!])
  harness.emitDap('continued', { threadId: 1 })
  await waitUntil(() => isReleaseOver, 'the end of the release')
  harness.emitStopped({
    hitBreakpointIds: [idOfPageStop!],
    source: { line: 3, column: 15 },
  })
  const first = await nextPause(harness, 0)
  await goOn(harness)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second], [1, 2])
  assert.deepEqual(end, {
    failures: [],
    pauses: [1, 2],
    notReached: [
      '0 Declared stop src/theme.ts:1 was not reached in the 20 s after operation 1 was accepted.',
    ],
  })
})

// Value: protects=a line that is declared twice and runs for the first time as the wait ends: the first stop is shown, and the second one is watched from the Continue on as at any other time; fails_when=the chat and the saved study read that the second stop was not watched because the first one was not reached, beside the pause at the first one; no_claim=none beyond protects
test('the second stop of a line keeps its turn when the first one is reached as the wait ends', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { line: 3 },
    { line: 3 },
  ])
  await press(harness, 1)

  // Act
  harness.advance(20_000)
  pageRunsLine(harness, 3)
  const first = await nextPause(harness, 0)
  await goOn(harness)
  pageRunsLine(harness, 3)
  const second = await nextPause(harness, 1)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.deepEqual([first, second], [1, 2])
  assert.deepEqual(end, {
    failures: [],
    pauses: [1, 2],
    notReached: [
      '0 Declared stop src/theme.ts:1 was not reached in the 20 s after operation 1 was accepted.',
    ],
  })
})

// Value: protects=what the chat reads of a server stop that was not reached: the other stops it names are those the run went on without; fails_when=a stop that is reached as the wait ends is shown and at the same time named as not reached; no_claim=none beyond protects
test('a server stop that is reached as the wait ends is not named among the missed ones', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { side: 'server', line: 1 },
    { side: 'server', line: 3 },
    { side: 'server', line: 5 },
  ])
  await press(harness, 1)

  // Act
  harness.advance(20_000)
  serverRunsLine(harness, 3)
  const shown = await nextPause(harness, 0)
  const missed = plain(harness.run.view().stopsNotReached)

  // Assert
  assert.equal(shown, 1)
  assert.deepEqual(
    missed?.map(({ declaredIndex, serverRender }) => [
      declaredIndex,
      serverRender?.notReachedStops,
    ]),
    [
      [0, ['src/theme.ts:1', 'src/theme.ts:5']],
      [2, ['src/theme.ts:1', 'src/theme.ts:5']],
    ],
  )
})

// Value: protects=what is said of a breakpoint that the debugger moved: the place where it stood, though the run has taken it back by the time it writes the sentence; fails_when=the sentence is written from what is left of the breakpoint after the release; no_claim=none beyond protects
test('a missed stop still tells where its breakpoint stood', async (context) => {
  // Arrange
  const harness = await openRun(context, [{ line: 1 }, { line: 3 }])
  await press(harness, 1)
  harness.run['stopBinding'].movedPlace = (stop) =>
    stop.breakpoint?.retired === false && stop.source.line === 3
      ? { line: 4, column: 1 }
      : undefined

  // Act
  const end = await endOf(harness)

  // Assert
  assert.deepEqual(end.notReached, [
    '0 Declared stop src/theme.ts:1 was not reached in the 20 s after operation 1 was accepted.',
    '1 Declared stop src/theme.ts:3 was not reached in the 20 s after operation 1 was accepted. Its breakpoint stood at 4:1.',
  ])
})

// Value: protects=two stops on one line are both watched where the debugger can pause at two places of it, so the second one is shown when only its call runs; fails_when=stops of one line wait for each other although each has a place of its own; no_claim=where a real debugger can pause on such a line
test('two places of one line are two stops, and the second one pauses without the first', async (context) => {
  // Arrange
  const harness = await openRun(context, [
    { line: 1 },
    { line: 3, column: 5 },
    { line: 3, column: 15 },
  ])
  harness.listPossibleBreakLocations([
    { lineNumber: 2, columnNumber: 4 },
    { lineNumber: 2, columnNumber: 14 },
  ])

  // Act
  await press(harness, 1)
  const watched = harness.ownedBreakpointsRequested()
  pageRunsLine(harness, 3, 15)
  const shown = await nextPause(harness, 0)
  await goOn(harness)
  const end = await endOf(harness)

  // Assert
  assert.equal(watched, 3)
  assert.equal(shown, 2)
  assert.deepEqual(end.pauses, [2])
  assert.deepEqual(end.failures, [])
})

// Value: protects=the saved replay of a run whose page stops paused in another order than declared says which stop each pause is, also after it was opened again; fails_when=the study names a stop by the position of its pause, so the second stop's line and values stand under the first one's place, or the study is refused and the learner has no replay; no_claim=what the replay draws
test('the replay of stops that paused in another order keeps each pause at its own stop', async (context) => {
  // Arrange
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, () =>
      makeRun(context, [{ line: 1 }, { line: 3 }]),
    )

  // Act
  await service.performAction({
    ...receipt,
    action: OPERATION_ACTION,
    key: 'press-1',
  })
  await waitUntil(
    () => harness.run.view().operations?.[0]?.ack === 'yes',
    "the page's answer",
  )
  for (const line of [3, 1]) {
    pageRunsLine(harness, line)
    await waitUntil(
      () => service.state(record).participants.browser.continueArguments,
      `the pause at line ${line}`,
    )
    await service.continue(
      service.state(record).participants.browser.continueArguments!,
    )
  }
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the end of the run',
  )
  await service.stop(receipt)
  const archive = await captureStudy(service, record, library.workspaceKey)
  assert.ok(archive)
  await library.saveStudy(archive)
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(archive.id)

  // Assert
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.version, 31)
  // The format says nothing of a gap: every stop was reached.
  assert.equal(describeRunGaps(reopened), undefined)
  assert.deepEqual(
    reopened.observations.map(({ declaredIndex, source }) => [
      declaredIndex,
      source.line,
    ]),
    [
      [1, 3],
      [0, 1],
    ],
  )
})

// Value: protects=each pause tells where its own breakpoint was bound and that it stood before the pause, although all breakpoints of the press are placed before the first one; fails_when=the first pause is given the place of the stop that was armed last, or the second one has none; no_claim=the wording of the place sentence
test('each stop of one press keeps the place its own breakpoint was bound at', async (context) => {
  // Arrange
  const harness = await openRun(context, [{ line: 1 }, { line: 3 }])

  // Act
  await press(harness, 1)
  pageRunsLine(harness, 3)
  await nextPause(harness, 0)
  await goOn(harness)
  pageRunsLine(harness, 1)
  await nextPause(harness, 1)
  const { events, snapshots } = harness.run.view()
  const bindings = snapshots.map(({ id }) =>
    journaledBindingOfSnapshot(events, snapshots, id),
  )

  // Assert
  assert.deepEqual(plain(bindings), [
    { acknowledged: 'before-pause' },
    { acknowledged: 'before-pause' },
  ])
})
