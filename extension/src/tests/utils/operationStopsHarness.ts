import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { setTimeout } from 'node:timers/promises'

import type { SourcePlace } from '../../domainTypes'
import type { RepositoryOperation } from '../../repositoryConfigSchemas'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './configuredRuntimeHarness'

export const OPERATION_ACTION = 'repository-operation'
const SUBMIT: RepositoryOperation = {
  kind: 'click',
  title: 'Create Booking',
  selector: 'button[type=submit]',
}
const SHOW: RepositoryOperation = { ...SUBMIT, title: 'Show the bookings' }
export const CLOSE_BY_KEY: RepositoryOperation = {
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
export const FIVE_LINES_MAP = 'AAAA;AACA;AACA,IAAI,UAAU;AACd;AACA'

/** Copies a value out of the run module's realm, whose objects a strict deep comparison would not take for this realm's. @example plain(run.view().failures) // [] */
export function plain<Value>(value: Value): Value {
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
export async function makeRun(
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
export async function openRun(
  context: TestContext,
  stops: [Stop, ...Stop[]],
  operation = SUBMIT,
): Promise<ConfiguredRuntimeHarness> {
  const harness = await makeRun(context, stops, operation)
  await harness.run.prepare()
  return harness
}

/** Opens a run whose second stop lies in a file that the page loads only with the press (`harness.loadStopFile('dialog')`). @example const harness = await openRunWithFileOfPress(context) */
export async function openRunWithFileOfPress(
  context: TestContext,
  operation: 1 | 2 = 1,
): Promise<ConfiguredRuntimeHarness> {
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [{ line: 1, column: 1, inspections: [...ENABLED_STOP] }],
    {
      adapter: 'vite-dev',
      additionalStopFile: 'src/dialog.tsx',
      isStopFileUnloaded: true,
      operations: {
        operations: [SUBMIT, { ...SUBMIT, title: 'Create another' }].slice(
          0,
          operation,
        ),
        stopOperations: [operation, operation],
      },
    },
  )
  harness.suppressInputPause()
  harness.suppressNextPause()
  await harness.run.prepare()
  return harness
}

/** Sends the next operation and waits until the page answered it. @example await press(harness, 1) */
export async function press(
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
export function pageRunsLine(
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
export function serverRunsLine(
  harness: ConfiguredRuntimeHarness,
  line: number,
): void {
  assert.equal(harness.isLineWatched(line), true)
  harness.server!.hit({
    generated: { line: line - 1, column: 0 },
    source: { line, column: 1 },
  })
}

/** Waits for the pause after the ones shown so far, and says which declared stop it is. @example await nextPause(harness, 0) // 1 for the stop declared second */
export async function nextPause(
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
export async function goOn({ run }: ConfiguredRuntimeHarness): Promise<void> {
  const { participant, pause } = run.view().snapshots.at(-1)!
  await run.continue(participant, pause)
  await waitUntil(
    () => !run.view().status.startsWith('paused-'),
    'the run goes on',
  )
}

/** Lets the wait for the stops that are left pass, and gives the run's end. @example await endOf(harness) */
export async function endOf(harness: ConfiguredRuntimeHarness) {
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

/** What happens around one pause: the page's own word for it, the debugger's, and the end of the 20 s that the run waits. */
type Moment = 'page' | 'debugger' | 'deadline'

/** Every order in which the two words of a pause can come, with and without the deadline before, between or behind them. */
export const ORDERS: readonly (readonly Moment[])[] = [
  ['page', 'debugger'],
  ['debugger', 'page'],
  ['deadline', 'page', 'debugger'],
  ['deadline', 'debugger', 'page'],
  ['page', 'deadline', 'debugger'],
  ['debugger', 'deadline', 'page'],
  ['page', 'debugger', 'deadline'],
  ['debugger', 'page', 'deadline'],
]

/**
 * Lets the page pause at a place, and has the debugger name the breakpoint it is told to. One word comes 20 ms after the other; once the wait is over, both come before the run has taken its breakpoints back, since no breakpoint stops the page after that.
 * @param harness - The run, after its press.
 * @param order - What comes when.
 * @param place - Where the page stands.
 * @param hitBreakpointIds - The ids the debugger names.
 * @example await pagePausesAt(harness, ['debugger', 'deadline', 'page'], { line: 3, column: 15 }, [102])
 */
export async function pagePausesAt(
  harness: ConfiguredRuntimeHarness,
  order: readonly Moment[],
  place: SourcePlace,
  hitBreakpointIds: number[],
): Promise<void> {
  // The wait ends a second after the first of the two words, never a whole wait later.
  const isBetween = order.indexOf('deadline') === 1
  if (isBetween) harness.advance(19_000)
  const happens: Record<Moment, () => void> = {
    page: () => {
      harness.emitCdpPauseAt({
        scriptId: 'actual',
        lineNumber: place.line - 1,
        columnNumber: place.column - 1,
        functionName: 'press',
        hitBreakpoints: ['mapped-source'],
      })
      // The page tells of a pause before it tells of its end, also when the run has let it go on by then.
      if (harness.commands.includes('continue')) harness.manualResume()
    },
    debugger: () => harness.emitStopped({ hitBreakpointIds, source: place }),
    deadline: () => harness.advance(isBetween ? 1_000 : 20_000),
  }
  for (const moment of order) {
    happens[moment]()
    if (order[0] !== 'deadline') await setTimeout(20)
  }
}

/**
 * Opens a run with a page stop on line 1, a server stop, and a page stop in column 5 of line 3, presses, and gives the ids under which the page's debugger knows the three breakpoints.
 * @example const { harness, idOfServerStop } = await pressedRun(context, 2)
 */
export async function pressedRun(context: TestContext, serverLine: number) {
  const harness = await openRun(context, [
    { line: 1 },
    { side: 'server', line: serverLine },
    { line: 3, column: 5 },
  ])
  await press(harness, 1)
  const [, idOfServerStop, idOfPageStop] =
    harness.acknowledgeOwnedBreakpointsInPage()
  return {
    harness,
    idOfServerStop: idOfServerStop!,
    idOfPageStop: idOfPageStop!,
  }
}
