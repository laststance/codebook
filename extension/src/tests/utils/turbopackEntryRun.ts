import { join } from 'node:path'
import type { TestContext } from 'node:test'

import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

import { placeOf } from './madeTurbopackChunk'
import { FORM_FILE, LIST_FILE } from './pageStopsRunHarness'
import type { ServerHit } from './serverRenderParticipant'
import { turbopackPageRun, type MadeScript } from './turbopackPageRun'

/** A file whose first line runs as the server loads it. */
export const TABLES_FILE = 'lib/tables.ts'
/** The text of a server component whose stop stands on line 2: no line of it runs as the file is loaded. */
export const PAGE_TEXT =
  'export default async function Orders() {\n  var nextTheme = "dark"\n  return nextTheme\n}\n'
/** What is read at each stop. */
const INSPECTIONS = [
  { path: 'nextTheme', mode: 'value', required: true } as const,
]

/** Turbopack's own function that runs a module's code, below the paused frame; the ones named stand between the two. */
export const LOADED_BY = (
  ...between: NonNullable<ServerHit['next']>['callers']
): NonNullable<ServerHit['next']> => ({
  paused: 'module evaluation',
  callers: [
    ...between,
    {
      functionName: 'instantiateModule',
      url: 'file:///shop/.next/dev/server/chunks/ssr/%5Bturbopack%5D_runtime.js',
    },
  ],
  store: 'undefined undefined undefined',
})

/** A frame at the words of a script, for a file that calls the paused function as it is loaded itself. */
export const frameAt = (
  { scriptId, scriptUrl, scriptText }: MadeScript,
  words: string,
  behind = '',
): NonNullable<ServerHit['next']>['callers'][number] => ({
  functionName: 'module evaluation',
  url: scriptUrl,
  at: { scriptId, ...placeOf(scriptText, words, behind) },
})

/** The project's proxy, whose stop stands on line 2 or 3: the first one runs as the file is loaded. */
export const PROXY_FILE = 'proxy.ts'

/** Which stops a run of {@link turbopackEntryRun} has: a line of the server's page, a line that runs as its file is loaded, a component of the page, a line of the project's proxy. */
type EntryStops = readonly ('page' | 'first-run' | 'component' | 'proxy')[]

const STOPS = {
  page: {
    participant: 'server',
    file: LIST_FILE,
    text: PAGE_TEXT,
    line: 2,
    column: 7,
  },
  'first-run': {
    participant: 'server',
    file: TABLES_FILE,
    text: 'var nextTheme = "dark"\n',
    line: 1,
    column: 5,
  },
  proxy: {
    participant: 'server',
    file: PROXY_FILE,
    text: 'export function proxy() {\n  var nextTheme = "dark"\n  return nextTheme\n}\n',
    line: 2,
    column: 7,
  },
  component: {
    participant: 'browser',
    file: FORM_FILE,
    text: 'var nextTheme = "dark"\n',
    line: 1,
    column: 5,
  },
} as const

/**
 * Prepares a run of the made-up shop on Turbopack with one or two stops at the load of its entry page, /orders unless an option names another, and leaves it where Codebook's own first request is sent or the page is asked for.
 * Why it exists: such a run pauses while it is still being prepared, so each test sends the pauses itself and lets that request and the page end when it wants to.
 * @param context - The test.
 * @param stops - The stops, in declared order.
 * @param extra - Further options of the harness, `operations` included; none by default.
 * @returns The run of {@link turbopackPageRun} with the steps of its entry load.
 * @example
 * const run = await turbopackEntryRun(context, ['first-run'], { holdReadiness: true })
 * await run.untilJournaled('preparation.window-opened')
 */
export async function turbopackEntryRun(
  context: TestContext,
  stops: EntryStops,
  {
    operations,
    additionalStops,
    ...extra
  }: Partial<NonNullable<Parameters<typeof turbopackPageRun>[2]>> & {
    /** Further stops in the first one's file. */
    additionalStops?: Parameters<typeof turbopackPageRun>[3]
  } = {},
) {
  const [first, second] = stops.map((name) => STOPS[name])
  const hasServerStop = stops.some((name) => name !== 'component')
  const { entryPath = '/orders' } = extra
  let nowMs = Date.now()
  context.mock.method(Date, 'now', () => nowMs)
  const run = await turbopackPageRun(
    context,
    operations ?? {
      operations: [],
      stopOperations: stops.map(() => 0),
      stopParticipants: stops.map((name) => STOPS[name].participant),
      stopRunsIn: stops.map((name) => (name === 'proxy' ? name : undefined)),
    },
    {
      participant: first!.participant,
      sourcePath: first!.file,
      serverRuntime: hasServerStop ? { route: '/orders' } : undefined,
      // Chrome commits a document with the server's answer, which a stop on the server holds back.
      lateCommitReport: hasServerStop ? 'answer-and-event' : undefined,
      documentReadyState: 'loading',
      sharedDate: true,
      fixture: {
        source: first!.text,
        declaredLine: first!.line,
        declaredColumn: first!.column,
        citationEndLine: first!.line,
      },
      ...(second && {
        additionalStopFile: second.file,
        additionalStopFileText: second.text,
      }),
      ...extra,
    },
    additionalStops ??
      (second && [
        {
          line: second.line,
          column: second.column,
          inspections: INSPECTIONS,
        },
      ]),
  )
  /** The page asks for its document. */
  const askForPage = (path: string): void =>
    run.emitPageEvent('Network.requestWillBeSent', {
      requestId: 'entry',
      loaderId: 'entry',
      frameId: 'main',
      type: 'Document',
      request: {
        url: `http://localhost:4321${path}`,
        method: 'GET',
        headers: {},
      },
    })
  /** The server's answer to the page is there whole. */
  const answerPage = (): void =>
    run.emitPageEvent('Network.loadingFinished', { requestId: 'entry' })
  /** Waits for a published pause; a run that ended meanwhile says why. */
  const pauseOf = async (participant: 'browser' | 'server') => {
    const snapshot = await waitUntil(() => {
      const { failures, participants } = run.run.view()
      if (failures.length > 0) throw new Error(failures.join(' | '))
      return participants[participant]?.snapshot
    }, `the published pause of the ${participant}`)
    return snapshot
  }
  return {
    ...run,
    pauseOf,
    /** Waits until Codebook's own first request is on its way, with the stops that it can run. */
    untilOwnRequest: (): Promise<unknown> =>
      waitUntil(
        () => run.readinessRequestHeld(),
        'the readiness request was sent',
      ),
    /** Waits until the page is asked for, answers the breakpoints in it, and has it ask for its document. */
    async untilPageAsked(): Promise<void> {
      const inPage = stops.filter((name) => name === 'component').length
      if (inPage > 0) {
        await waitUntil(
          () =>
            run.breakpoints.some(
              ({ id, location }) =>
                id.startsWith('owned-breakpoint') &&
                location.uri.fsPath.endsWith(FORM_FILE),
            ),
          'the stop of the page was requested',
        )
        run.acknowledgeOwnedBreakpointsInPage({ withoutPlace: true })
      }
      await waitUntil(() => {
        const { failures } = run.run.view()
        if (failures.length > 0) throw new Error(failures.join(' | '))
        return run.navigations.length > 0
      }, 'the entry page was asked for')
      askForPage(entryPath)
    },
    askForPage,
    /** The page pauses at the words of a script, in any file with a stop of the page. */
    pauseInPageOf(
      { scriptId, scriptText }: MadeScript,
      file: string,
      words: string,
      { functionName = 'OrderForm', column = 5 } = {},
    ): void {
      const path = join(run.root, file)
      const paths = run.breakpoints
        .filter(({ id }) => id.startsWith('owned-breakpoint'))
        .map(({ location }) => location.uri.fsPath)
      const id = run.acknowledgeOwnedBreakpointsInPage({ withoutPlace: true })[
        [...new Set(paths)].indexOf(path)
      ]
      const place = placeOf(scriptText, words)
      run.emitCdpPauseAt({
        scriptId,
        lineNumber: place.line,
        columnNumber: place.column,
        functionName,
        hitBreakpoints: ['form'],
      })
      run.emitStopped({
        hitBreakpointIds: [id!],
        source: { line: 1, column, path },
      })
    },
    /** The page's document has come, and its scripts run: from now on Chrome shows the page. */
    showPage(): void {
      run.reportLateCommit()
      run.commitMainFrame(entryPath)
    },
    answerPage,
    /** Lets time go by for the run, its timers included. */
    pass(seconds: number): void {
      nowMs += seconds * 1_000
      run.advance(seconds * 1_000)
    },
    /** The page has loaded whole, so its answer is there too. */
    endLoad(): void {
      answerPage()
      run.setDocumentReadyState('complete')
    },
    /** Gives the reasons of the stops that the run went on without; a run that ended says why. */
    misses(): string[] {
      const { failures, stopsNotReached = [] } = run.run.view()
      if (failures.length > 0) throw new Error(failures.join(' | '))
      // The run's own lists come from another realm, whose arrays no strict comparison takes for these.
      return Array.from(stopsNotReached, ({ reason }) => reason)
    },
    /** Waits for a pause and lets the program go on from it, as the learner does; gives what was shown. */
    async read(participant: 'browser' | 'server') {
      const pause = await pauseOf(participant)
      await run.run.continue(participant, pause.pause)
      return pause
    },
  }
}
