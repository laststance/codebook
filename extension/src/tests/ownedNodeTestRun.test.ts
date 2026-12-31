import assert from 'node:assert/strict'
import { mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import * as constants from '../constants'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import type * as OwnedNodeTestRunModule from '../ownedNodeTestRun'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { ListVitestTestFilesRequest } from '../utils/listVitestTestFiles'
import {
  RunnerListingDeadlineError,
  RunnerListingFailedError,
  type RetryRunnerListingRelease,
  type RunnerListingReleaseFailure,
} from '../utils/listWithTestRunner'
import type { CauseRoots } from '../utils/sanitizeCause'
import * as vitestOwnTimeout from '../utils/vitestOwnTimeout'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import {
  ROOT_MODE_EXECUTION,
  ROOT_MODE_EXECUTION_PLAN,
} from './utils/rootModeExecutionPlan'
import { sourceBreakpointRequest } from './utils/sourceBreakpointRequest'
import { within } from './utils/within'

/** The adapter's DAP id for Codebook's own breakpoint, as its registration receipt reports it. */
const OWNED_BREAKPOINT_ID = 7
/** A breakpoint the learner set in the editor. */
const LEARNER_BREAKPOINT_ID = 12

/**
 * Drives one owned Node test run through fake editor/process ports, recording the order of breakpoint, continuation and release effects.
 *
 * @param options.declaredStops - Ordered checked stops, all at the same source line as a loop body would declare them.
 * @param options.observedLine - Line the native debugger reports for every breakpoint pause.
 * @param options.duringRetire - Learner action performed while the owned breakpoint is being retired.
 * @param options.adapterPauseAfterContinue - After each Codebook continue the debug adapter pauses for a breakpoint of its own and resumes it: no `stopped`, only the `continued` it announces for its own resume, before the next declared stop.
 * @param options.exitAfterEntry - The test process exits after the entry pause, as when Vitest skips the cited test.
 * @param options.exitAfterStop - The test process exits on the continuation from this declared stop (one-based), as when the next declared stop lies on a line the test ran before it and does not run again.
 * @param options.entryPauseAbsent - js-debug reports no entry pause because the owned breakpoint lies in the test file Vitest pauses at the start of: the first `stopped` event is the owned breakpoint's own hit at the first declared stop (the DAP transcript of F155).
 * @param options.reportFailure - Error the Vitest report check raises after the process finishes.
 * @param options.reportStatus - Actual assertion result reported by Vitest, independent of the process exit code.
 * @param options.exitCode - The process result, which a repository plugin can reset even after a failed assertion.
 * @param options.firstPause - A pause that is not Codebook's (a learner breakpoint, for example) reached before the first declared stop; `file` is relative to the test repository.
 * @param options.neverReachStop - The test keeps running after the entry pause without reaching a declared stop.
 * @param options.budgetMs - Replaces the time of one debugger step and of the test's own running, so an end by time can be observed quickly.
 * @param options.acknowledgements - Uses the real breakpoint tracker instead of the stand-in: the adapter's registration reply for each owned breakpoint in the order they are armed, passed through the run's own tracker as the editor would send it.
 * @param options.listingNotReleased - The preparation asks the run for its Vitest listing, as the real one does, and the listing answers that its release failed with this report.
 * @param options.listingFailure - The preparation asks the run for its Vitest listing, and the listing fails with this error.
 * @param options.listingRelease - The retry the failed listing hands to the run, which runs it at its release; without it the retry succeeds at once.
 * @param options.endsWhileFirstStopIsRevealed - Right after the first stop was captured, its test process exits, the owned session ends and the output tab cannot be shown, so the preparation fails after its stop.
 * @param options.launchListingMs - The preparation asks the run for its Vitest listing, which takes this long and ends early only when its signal aborts, as the real one does.
 * @param options.typedWhileRunning - The learner types this text into the cited source right after Codebook's continue request with this number (1 is the continue of the entry pause, 2 the first continuation of a declared stop), while the test runs to its next stop.
 * @param options.openDocumentText - The text the editor holds for the cited source `theme.ts` from the start, whose file and article text is `export const nextTheme = "dark";\n`; without it the editor has no document open until a test types into the source (`typeIntoCitedSource`).
 * @param options.closeFailures - How many first releases of the owned test process fail, each with "process group still running (close <n>)"; the later ones succeed.
 * @param options.stopFailures - How many first stops of a debug session the editor rejects, each with "the debug adapter did not answer the terminate request (stop <n>)", as when the adapter does not answer; the later ones resolve.
 * @param options.testProgram - The text of a program the run's real launcher starts in place of Vitest (`node <program> run theme.test.ts --inspect-brk=<port>` in the checkout), so the run's output is the program's own; without it the launcher is a stand-in that starts nothing.
 * @param options.privateRoots - The private roots the run is given, as the service gives its own; without them the run hides the checkout and the home folder.
 * @param options.endWorkerCallLimits - Answers the run's request to end the 60-second limits of a Vitest 3 worker's calls, and makes the launch a Vitest 3's.
 * @param options.finalContinueRefusedAfterExit - The test process exits before the adapter answers Codebook's final continuation, which the adapter then refuses ("Unable to resume"), as js-debug answers once the process it resumes is gone.
 *
 * @example
 * ```ts
 * const harness = await nodeRunHarness({ declaredStops: 2 }); await harness.run.prepare(); await harness.run.advance();
 * ```
 */
async function nodeRunHarness({
  declaredStops = 1,
  observedLine = 1,
  duringRetire,
  adapterPauseAfterContinue,
  exitAfterEntry,
  exitAfterStop,
  entryPauseAbsent,
  reportFailure,
  reportStatus = 'passed',
  exitCode = 0,
  exitSignal = null,
  reportRead,
  firstPause,
  neverReachStop,
  budgetMs,
  acknowledgements,
  bindingReportedLater,
  bindingReadUnanswered,
  listingNotReleased,
  listingFailure,
  listingRelease = async () => undefined,
  endsWhileFirstStopIsRevealed = false,
  launchListingMs,
  declaredColumn = 14,
  pausedColumn,
  verifiedByNews,
  sourcePath = 'theme.ts',
  sourceText = 'export const nextTheme = "dark";\n',
  declaredLine = 1,
  learnerBreakpointLine,
  learnerCondition,
  secondLearnerLine,
  hitBreakpointIds = [OWNED_BREAKPOINT_ID],
  hitsBeforeTheTest = 0,
  openDocumentText,
  typedWhileRunning,
  closeFailures = 0,
  stopFailures = 0,
  outputRefusesOnceClosed = false,
  unansweredRequest,
  unavailableFacts = [],
  duringInspection,
  vitestRoot,
  childStartDelayMs = 0,
  testProgram,
  privateRoots,
  finalContinueRefusedAfterExit = false,
  vitestWindow,
  endWorkerCallLimits,
  ownTimeoutAnswer = 'none',
  whileTimeoutsAreSwitchedOff,
  isForeignInspector = false,
  answerEarly = async () => ({}),
  keepsOutput,
  refusesOutputColumn = false,
}: {
  declaredStops?: number
  testProgram?: string
  privateRoots?: CauseRoots
  vitestWindow?: () => Promise<unknown> | unknown
  /** The launch is a Vitest 3's, whose worker answers the request to end its call limits this way; without it the launch is a later Vitest's, which has none. */
  endWorkerCallLimits?: () => Promise<unknown> | unknown
  finalContinueRefusedAfterExit?: boolean
  /** How long after js-debug's root session the target child session starts; the root is announced first, as in the real tree. */
  childStartDelayMs?: number
  observedLine?: number
  /** The name of the cited source, and its text. */
  sourcePath?: string
  sourceText?: string
  /** One-based line every stop is declared on. */
  declaredLine?: number
  /** The editor lists an enabled breakpoint of the learner on this line of the cited source; the adapter names it by {@link LEARNER_BREAKPOINT_ID}. Only with `acknowledgements`. */
  learnerBreakpointLine?: number
  /** The condition of that breakpoint. */
  learnerCondition?: string
  /** One more enabled breakpoint of the learner, without a condition, on this line. */
  secondLearnerLine?: number
  /** The breakpoints that the adapter names at each pause on a declared stop; Codebook's own by default. */
  hitBreakpointIds?: number[]
  /** How often the test process runs the stop's line before the cited test does, as another test that loads the same file. */
  hitsBeforeTheTest?: number
  /** The required facts, as `<mode>:<path>`, that the inspector reports it could not read at each stop. */
  unavailableFacts?: string[]
  /** Runs while the inspector reads a stop's facts, after the capture's first read of the stopped source. */
  duringInspection?: () => Promise<void>
  /** The folder below the opened checkout the launch runs Vitest in (a package-mode run); the checkout itself when absent. */
  vitestRoot?: string
  duringRetire?: () => void
  adapterPauseAfterContinue?: boolean
  exitAfterEntry?: boolean
  exitAfterStop?: number
  entryPauseAbsent?: boolean
  reportFailure?: Error
  reportStatus?: 'passed' | 'failed'
  exitCode?: number | null
  /** The signal that ended the test process, as the process's exit reports it. */
  exitSignal?: NodeJS.Signals | null
  /** Holds the check of Vitest's report until it settles, as a slow read of a large report would. */
  reportRead?: Promise<void>
  firstPause?: {
    line: number
    file?: string
    reason?: string
    hitBreakpointIds?: number[]
  }
  neverReachStop?: boolean
  budgetMs?: number
  acknowledgements?: Array<{
    verified: boolean
    line?: number
    column?: number
  }>
  /** What the adapter answers when it is asked where an owned breakpoint is bound, after a pending registration reply. */
  bindingReportedLater?: { verified: boolean; line: number; column: number }
  /** The adapter never answers when it is asked where an owned breakpoint is bound. */
  bindingReadUnanswered?: boolean
  listingNotReleased?: RunnerListingReleaseFailure
  /** The preparation asks the run for its Vitest listing, and the listing fails with this error, as Vitest's own failure or deadline does. */
  listingFailure?: Error
  listingRelease?: RetryRunnerListingRelease
  endsWhileFirstStopIsRevealed?: boolean
  launchListingMs?: number
  /** One-based column every stop is declared at on line 1; at column 1 the editor's breakpoint has no column of its own. */
  declaredColumn?: number
  /** The column the debugger reports for the paused frame when it is not the declared one: the debugger bound the declared line at another column. */
  pausedColumn?: number
  /** Where the adapter verifies a registration it answered as pending, by a `breakpoint` event with the reason `changed`, and when that news arrives. The editor stand-in then answers the binding from that news and, as VS Code and Cursor do, without its column for a breakpoint that has none of its own. Sent after the continuation, the news stands in for the stop: the bound place does not run. Before the pause, the module loads and the stop is hit; during the capture, the pause comes first and the news after it was judged. */
  verifiedByNews?: {
    line: number
    column?: number
    when:
      | 'after the reply'
      | 'at the binding read'
      | 'right after the binding read'
      | 'after the continuation'
      | 'before the pause'
      | 'during the capture'
  }
  openDocumentText?: string
  typedWhileRunning?: { continueRequest: number; text: string }
  closeFailures?: number
  stopFailures?: number
  /** The output terminal refuses a reveal or a write once the run released it or the learner closed it, as the real terminal does ("Owned Node test output terminal was closed."). */
  outputRefusesOnceClosed?: boolean
  /** What Vitest answers at the first stop about the cited test's own timeout; `none` (a test without one) by default. */
  ownTimeoutAnswer?: string
  /** Lets the run find where Vitest arms its timeouts, and runs while js-debug's connection takes the change over, before the entry pause is continued. */
  whileTimeoutsAreSwitchedOff?: (learner: {
    runsOnToAnotherPause: () => void
  }) => void
  /** Answers a request of the connection that switches the timeouts off before js-debug attaches; at once by default. */
  answerEarly?: (method: string) => Promise<object>
  /** Whether the announced inspector proves to be another process's. */
  isForeignInspector?: boolean
  /** Answers whether the window keeps the output of the test once it is over; without it the run opens its terminal without a window that could. */
  keepsOutput?: () => boolean
  /** Whether the window refuses the output its column, as it does while a browser has the focus in Cursor. */
  refusesOutputColumn?: boolean
  /** The adapter never answers the `nth` request of this command (1 is the first), as an adapter that hangs; a `continue` held this way also never resumes the test. */
  unansweredRequest?: {
    command: 'continue' | 'stackTrace' | 'scopes'
    nth: number
  }
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-owned-node-run-'))
  const reportDirectory = await mkdtemp(
    join(tmpdir(), 'codebook-owned-node-report-'),
  )
  const sourceFile = join(directory, sourcePath)
  await writeFile(sourceFile, sourceText)
  const source = {
    path: sourcePath,
    hash: sha256(sourceText),
    line: declaredLine,
    column: declaredColumn,
  }
  const testTitles = ['theme', 'loads the dark theme']
  // A run of a test program of its own launches that program for real, so it holds the program's file and an Inspector pause the launcher fills with a port.
  const programFile = join(directory, 'runner.cjs')
  if (testProgram !== undefined) await writeFile(programFile, testProgram)
  const launch = {
    workspace: directory,
    vitestRoot:
      vitestRoot === undefined ? directory : join(directory, vitestRoot),
    execution: ROOT_MODE_EXECUTION,
    testFile: join(directory, 'theme.test.ts'),
    sourceFile,
    program: testProgram === undefined ? 'vitest' : programFile,
    args:
      testProgram === undefined
        ? []
        : ['run', 'theme.test.ts', '--inspect-brk'],
    testTitles,
    report: {
      directory: reportDirectory,
      file: join(reportDirectory, 'vitest-report.json'),
    },
    stops: Array.from({ length: declaredStops }, () => ({
      file: sourceFile,
      source,
      inspections: [],
    })),
    ...(endWorkerCallLimits ? { hasWorkerCallDeadlines: true as const } : {}),
  }
  const calls: string[] = [],
    verified: unknown[][] = [],
    events: Array<{ type: string; detail: unknown }> = [],
    // What the run asked of the editor beside the configuration of each debug session it started.
    debugStartOptions: (vscode.DebugSessionOptions | undefined)[] = [],
    // The working directory of each debug session the run attached, and the folder each binding checked the worker's identity against.
    attachDirectories: unknown[] = [],
    boundDirectories: string[] = [],
    // The id of each session the binding stand-in was offered, in order, and each request js-debug's silent root received.
    boundSessionIds: string[] = [],
    rootRequests: string[] = []
  // When each journal event was recorded, in wall-clock milliseconds.
  const eventTimes: Array<{ type: string; at: number }> = []
  // When the target child session was announced to the run's tracker factory.
  let childStartedAt: number | undefined
  // The timer of a delayed target start, and whether the run was stopped: a target never starts on a stopped run.
  let childStartTimer: NodeJS.Timeout | undefined
  let runStopped = false
  // How often the run began to check and seal its test, the step that asks Vitest for its files: nothing of the test is listed, launched or attached before it.
  let launchPreparations = 0
  /** The failed releases the launch's own listing callback heard of, beside the run's journal. */
  const releaseFailuresHeardByLaunch: RunnerListingReleaseFailure[] = []
  // The text the editor holds for the cited source, and the editor's open documents: the cited source's document once it has a text.
  let documentText = ''
  const textDocuments: Array<{
    uri: { scheme: string; fsPath: string }
    isDirty: boolean
    getText: () => string
  }> = []
  /** Opens the cited source's document with this text, or replaces its text, as a learner who types and does not save. */
  const typeIntoCitedSource = (text: string): void => {
    // The first typing opens the document; later typing only changes what it holds.
    if (!textDocuments.length)
      textDocuments.push({
        uri: { scheme: 'file', fsPath: sourceFile },
        isDirty: true,
        getText: () => documentText,
      })
    documentText = text
  }
  if (openDocumentText !== undefined) typeIntoCitedSource(openDocumentText)
  // How many continue requests Codebook has sent to the session.
  let continueRequests = 0
  // How many times the run asked to release its owned test process.
  let closeRequests = 0
  // How many times the run asked the editor to stop a debug session, and the sessions the editor still lists, as VS Code's debug model does.
  let stopRequests = 0
  // The id of the session each of those requests asks the editor to stop, in order.
  const stoppedSessionIds: string[] = []
  const listedSessions = new Set<string>()
  let trackerFactory: vscode.DebugAdapterTrackerFactory | undefined,
    tracker: vscode.DebugAdapterTracker | undefined,
    // With no entry pause the first declared stop is already reached before any continue.
    continued = entryPauseAbsent ? 1 : 0,
    pausedLine = observedLine,
    pausedFile = sourceFile
  let terminate: ((session: vscode.DebugSession) => void) | undefined
  // Whether the test process exited after a declared stop (`exitAfterStop`), as its exit reports it.
  let testExited = false
  let bindingReadAsked = (): void => {}
  /** Settles when the run asks an adapter that does not answer where its owned breakpoint is bound. */
  const bindingReadStarted = new Promise<void>((resolve) => {
    bindingReadAsked = resolve
  })
  // How many requests of the unanswered command the run has sent.
  let unansweredCommandRequests = 0
  let unansweredRequestAsked = (): void => {}
  /** Settles when the run sends the request the adapter never answers. */
  const unansweredRequestStarted = new Promise<void>((resolve) => {
    unansweredRequestAsked = resolve
  })
  const stopped = (reason: string, hitBreakpointIds?: number[]) =>
    tracker?.onDidSendMessage?.({
      type: 'event',
      event: 'stopped',
      body: {
        threadId: 1,
        reason,
        ...(hitBreakpointIds ? { hitBreakpointIds } : {}),
      },
    })
  const clientRequest = (command: string) =>
    tracker?.onWillReceiveMessage?.({
      type: 'request',
      seq: 90,
      command,
      arguments: { threadId: 1 },
    })
  // js-debug's root of an attach owns no target and never answers `requestCDPProxy`: its request stays open for good.
  const rootSession = {
    id: 'owned-node-root-session',
    type: 'pwa-node',
    name: '',
    workspaceFolder: undefined,
    parentSession: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    customRequest(command: string): Promise<unknown> {
      rootRequests.push(command)
      return new Promise<never>(() => {})
    },
    getDebugProtocolBreakpoint: async () => undefined,
  }
  const session = {
    id: 'owned-node-session',
    parentSession: rootSession,
    type: 'pwa-node',
    name: '',
    workspaceFolder: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    // The adapter knows only breakpoints the editor still holds; a retired one is answered as gone.
    getDebugProtocolBreakpoint: async (breakpoint: unknown) => {
      const kept = editorBreakpoints.find(
        (candidate) => candidate === breakpoint,
      )
      if (!kept) return undefined
      // An adapter that does not answer leaves the read open for as long as the caller waits.
      if (bindingReadUnanswered) {
        bindingReadAsked()
        return new Promise<never>(() => {})
      }
      // The adapter resolved the pending breakpoint between its reply and this read.
      if (verifiedByNews?.when === 'at the binding read') announceVerified()
      // The adapter resolves it only after this read was answered with the pending reply; the news reaches the run before the read's caller goes on.
      if (verifiedByNews?.when === 'right after the binding read') {
        queueMicrotask(announceVerified)
        return adapterReplies.get(kept)
      }
      const news = newsBindings.get(kept)
      if (!news) return bindingReportedLater
      // As VS Code and Cursor do: the editor drops the column of the adapter's news about a breakpoint that has no column of its own.
      const keepsColumn =
        kept.location.range.start.character > 0 && news.column !== undefined
      return {
        id: OWNED_BREAKPOINT_ID,
        verified: true,
        line: news.line,
        ...(keepsColumn ? { column: news.column } : {}),
      }
    },
    async customRequest(command: string): Promise<unknown> {
      // The target answers the binding's `requestCDPProxy` probe; it is no part of the DAP traffic the tests count.
      if (command === 'requestCDPProxy') return {}
      // The editor passes Codebook's own requests through the same tracker as the learner's.
      clientRequest(command)
      // A hung adapter leaves this one request unanswered for as long as the caller waits.
      if (
        command === unansweredRequest?.command &&
        ++unansweredCommandRequests === unansweredRequest.nth
      ) {
        if (command === 'continue') calls.push('continue')
        unansweredRequestAsked()
        return new Promise<never>(() => {})
      }
      if (command === 'continue') {
        calls.push('continue')
        // The test runs again: a learner who types now does so between the resume and the next stop.
        if (++continueRequests === typedWhileRunning?.continueRequest)
          typeIntoCitedSource(typedWhileRunning.text)
        // A cited test that Vitest skipped never reaches the source: its process exits and the owned session ends.
        if (exitAfterEntry) {
          queueMicrotask(() => terminate?.(session))
          return {}
        }
        // The test finishes without passing the next declared stop's line again: its process exits and the owned session ends.
        if (exitAfterStop !== undefined && continued >= exitAfterStop) {
          testExited = true
          queueMicrotask(() => terminate?.(session))
          return {}
        }
        if (neverReachStop) return {}
        // The module loads only now: the adapter verifies the pending breakpoint by news, at a place the test does not run.
        if (
          verifiedByNews?.when === 'after the continuation' &&
          hasPendingBreakpoint()
        ) {
          continued++
          queueMicrotask(announceVerified)
          return {}
        }
        // A pause Codebook did not make holds the test before its first declared stop; only the learner releases it.
        if (firstPause && continued === 0) {
          continued++
          pausedLine = firstPause.line
          pausedFile = firstPause.file
            ? join(directory, firstPause.file)
            : sourceFile
          queueMicrotask(() =>
            stopped(
              firstPause.reason ?? 'breakpoint',
              firstPause.hitBreakpointIds,
            ),
          )
          return {}
        }
        // js-debug announces the resume of a pause it made for itself (module entry breakpoint, WebAssembly hook) and never a stop for it.
        if (adapterPauseAfterContinue)
          queueMicrotask(() =>
            tracker?.onDidSendMessage?.({
              type: 'event',
              event: 'continued',
              body: { threadId: 1 },
            }),
          )
        // Each continuation before a declared stop reaches the line again; the final one lets the test finish.
        if (++continued <= declaredStops + hitsBeforeTheTest)
          queueMicrotask(() => {
            // The module is loaded before its line runs, so a pending breakpoint gets its place first.
            if (verifiedByNews?.when === 'before the pause') announceVerified()
            stopped('breakpoint', hitBreakpointIds)
          })
        // The test process exits before the adapter answers the final one, which the adapter then refuses, when a test says so.
        else if (finalContinueRefusedAfterExit) {
          testExited = true
          throw new Error('Unable to resume')
        }
        return {}
      }
      if (command === 'stackTrace')
        return {
          stackFrames: [
            {
              id: 1,
              name: 'loadTheme',
              line: pausedLine,
              column: pausedColumn ?? source.column,
              source: { path: pausedFile },
            },
          ],
        } satisfies DebugProtocol.StackTraceResponse['body']
      // The pause was judged before its scopes are read.
      if (command === 'scopes' && verifiedByNews?.when === 'during the capture')
        announceVerified()
      if (command === 'scopes')
        return {
          scopes: [{ name: 'Local', variablesReference: 1, expensive: false }],
        } satisfies DebugProtocol.ScopesResponse['body']
      throw new Error(`Unexpected request ${command}`)
    },
  }
  class Breakpoint {
    constructor() {
      calls.push('arm')
    }
    async registered() {
      return { status: 'bound', breakpointId: OWNED_BREAKPOINT_ID }
    }
    async retire(): Promise<void> {
      calls.push('retire')
      duringRetire?.()
    }
    remove(): void {
      calls.push('remove')
    }
    onRequest(): void {}
    onResponse(): void {}
    onEvent(): void {}
    refusedPlace(): undefined {
      return undefined
    }
    verifiedPlace(): undefined {
      return undefined
    }
  }
  class Position {
    constructor(
      readonly line: number,
      readonly character: number,
    ) {}
  }
  class Location {
    readonly range
    constructor(
      readonly uri: { fsPath: string },
      start: Position,
    ) {
      this.range = { start }
    }
  }
  let nextEditorBreakpointId = 0
  class SourceBreakpoint {
    readonly id = String(++nextEditorBreakpointId)
    enabled = true
    constructor(
      readonly location: Location,
      readonly condition?: string,
    ) {}
  }
  const editorBreakpoints: SourceBreakpoint[] = [],
    adapterReplies = new Map<SourceBreakpoint, DebugProtocol.Breakpoint>(),
    // Where the adapter's news verified a breakpoint it had answered as pending, by editor breakpoint.
    newsBindings = new Map<
      SourceBreakpoint,
      { line: number; column?: number }
    >()
  if (learnerBreakpointLine !== undefined) {
    const learners = new SourceBreakpoint(
      new Location(
        { fsPath: sourceFile },
        new Position(learnerBreakpointLine - 1, 0),
      ),
      learnerCondition,
    )
    editorBreakpoints.push(learners)
    if (secondLearnerLine !== undefined) {
      const second = new SourceBreakpoint(
        new Location(
          { fsPath: sourceFile },
          new Position(secondLearnerLine - 1, 0),
        ),
      )
      editorBreakpoints.push(second)
      adapterReplies.set(second, {
        id: LEARNER_BREAKPOINT_ID + 100,
        verified: true,
        line: secondLearnerLine,
        column: 1,
      })
    }
    adapterReplies.set(learners, {
      id: LEARNER_BREAKPOINT_ID,
      verified: true,
      line: observedLine,
      column: pausedColumn ?? declaredColumn,
    })
  }
  /** Tells whether the editor holds a breakpoint the adapter answered as pending and has sent no news about. */
  const hasPendingBreakpoint = (): boolean =>
    editorBreakpoints.some(
      (breakpoint) =>
        adapterReplies.get(breakpoint)?.verified === false &&
        !newsBindings.has(breakpoint),
    )
  /** Sends the adapter's `breakpoint` event for every breakpoint it answered as pending: verified at the place of `verifiedByNews`. The run's tracker reads it before the editor stand-in keeps it. */
  const announceVerified = (): void => {
    if (!verifiedByNews) return
    const { line, column } = verifiedByNews
    for (const breakpoint of editorBreakpoints) {
      if (adapterReplies.get(breakpoint)?.verified !== false) continue
      if (newsBindings.has(breakpoint)) continue
      newsBindings.set(breakpoint, { line, column })
      tracker?.onDidSendMessage?.({
        type: 'event',
        event: 'breakpoint',
        body: {
          reason: 'changed',
          breakpoint: {
            id: OWNED_BREAKPOINT_ID,
            verified: true,
            line,
            ...(column === undefined ? {} : { column }),
          },
        },
      })
    }
  }
  let setBreakpointsSequence = 100,
    armedBreakpoints = 0
  /** Passes the editor's replacement of this source's breakpoints, and the adapter's reply to it, through the run's tracker. */
  const replaceSourceBreakpoints = (): void => {
    const sequence = ++setBreakpointsSequence
    tracker?.onWillReceiveMessage?.({
      type: 'request',
      seq: sequence,
      command: 'setBreakpoints',
      arguments: {
        source: { path: sourceFile },
        breakpoints: editorBreakpoints.map((breakpoint) =>
          sourceBreakpointRequest(breakpoint.location.range.start),
        ),
      },
    })
    tracker?.onDidSendMessage?.({
      type: 'response',
      seq: sequence + 1_000,
      request_seq: sequence,
      command: 'setBreakpoints',
      success: true,
      body: {
        breakpoints: editorBreakpoints.map((breakpoint) =>
          adapterReplies.get(breakpoint)!,
        ),
      },
    })
    // The adapter resolved the pending breakpoint right after it answered.
    if (verifiedByNews?.when === 'after the reply') announceVerified()
  }
  const outputSurfaces: {
    closeByLearner(): void
    isDisposed(): boolean
  }[] = []
  let outputReveals = 0
  class OutputTerminal {
    readonly terminal = { name: 'Codebook · Test output' }
    private closed = false
    constructor(
      _runId: string,
      _editor: unknown,
      private readonly onUnexpectedClose?: () => void,
    ) {
      outputSurfaces.push(this)
    }
    async ready(): Promise<void> {}
    write(): void {
      this.refuseOnceClosed()
    }
    reveal(): void {
      this.refuseOnceClosed()
      outputReveals += 1
      // The test process ends right after the first stop was captured, and the tab cannot be shown.
      if (endsWhileFirstStopIsRevealed && outputReveals === 1) {
        testExited = true
        terminate?.(session)
        throw new Error('Owned Node test output tab could not be shown.')
      }
    }
    dispose(): void {
      this.closed = true
    }
    /** The learner closes the tab: the real terminal marks itself closed and tells the run, which aborts. */
    closeByLearner(): void {
      this.closed = true
      this.onUnexpectedClose?.()
    }
    isDisposed(): boolean {
      return this.closed
    }
    showsOutput(): boolean {
      return !this.closed
    }
    outliveRun(): void {}
    private refuseOnceClosed(): void {
      if (outputRefusesOnceClosed && this.closed)
        throw new Error('Owned Node test output terminal was closed.')
    }
  }
  const editor = {
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    Position,
    Location,
    SourceBreakpoint,
    workspace: { getWorkspaceFolder: () => undefined, textDocuments },
    debug: {
      breakpoints: editorBreakpoints,
      addBreakpoints(added: SourceBreakpoint[]): void {
        calls.push('arm')
        for (const breakpoint of added) {
          const acknowledgement = acknowledgements![armedBreakpoints++]!
          adapterReplies.set(breakpoint, {
            id: OWNED_BREAKPOINT_ID,
            ...acknowledgement,
            ...(acknowledgement.verified ? {} : { reason: 'pending' }),
          })
          editorBreakpoints.push(breakpoint)
        }
        // Before the session exists the editor only keeps the breakpoint; it is sent when the adapter starts. Afterwards the editor sends the replacement once the caller has returned.
        if (tracker) queueMicrotask(replaceSourceBreakpoints)
      },
      removeBreakpoints(removed: SourceBreakpoint[]): void {
        calls.push('retire')
        for (const breakpoint of removed) {
          const index = editorBreakpoints.indexOf(breakpoint)
          if (index >= 0) editorBreakpoints.splice(index, 1)
        }
        // The stand-in breakpoint reports its own retirement; the real one retires through the editor.
        duringRetire?.()
        if (tracker) queueMicrotask(replaceSourceBreakpoints)
      },
      registerDebugAdapterTrackerFactory(
        _type: string,
        factory: vscode.DebugAdapterTrackerFactory,
      ) {
        trackerFactory = factory
        // A disposed factory is asked for no tracker of a session that starts later.
        return {
          dispose(): void {
            if (trackerFactory === factory) trackerFactory = undefined
          },
        }
      },
      onDidTerminateDebugSession: (
        listener: (session: vscode.DebugSession) => void,
      ) => {
        terminate = listener
        // A disposed listener hears of no later end of a session.
        return {
          dispose(): void {
            if (terminate === listener) terminate = undefined
          },
        }
      },
      async startDebugging(
        _folder: unknown,
        configuration: vscode.DebugConfiguration,
        startOptions?: vscode.DebugSessionOptions,
      ) {
        debugStartOptions.push(startOptions)
        attachDirectories.push(configuration.cwd)
        // The run recognizes only sessions carrying its own configuration name.
        session.name = configuration.name
        session.configuration = {
          ...session.configuration,
          name: configuration.name,
        }
        rootSession.name = configuration.name
        rootSession.configuration = {
          ...rootSession.configuration,
          name: configuration.name,
        }
        // js-debug announces its root first; the root has no target and its adapter is never read.
        listedSessions.add(rootSession.id)
        await trackerFactory?.createDebugAdapterTracker(rootSession)
        const startTarget = async (): Promise<void> => {
          // A stop that came first leaves nothing to start.
          if (runStopped) return
          childStartedAt = Date.now()
          listedSessions.add(session.id)
          const created =
            await trackerFactory?.createDebugAdapterTracker(session)
          tracker = created ?? undefined
          // The starting adapter receives the breakpoints the editor already holds.
          if (editorBreakpoints.length) replaceSourceBreakpoints()
          queueMicrotask(() =>
            entryPauseAbsent
              ? stopped('breakpoint', [OWNED_BREAKPOINT_ID])
              : stopped('entry'),
          )
        }
        // The target child follows its root at once, or after the delay a test asks for.
        if (childStartDelayMs > 0)
          childStartTimer = setTimeout(startTarget, childStartDelayMs)
        else await startTarget()
        return true
      },
      async stopDebugging(stopped?: vscode.DebugSession): Promise<void> {
        stoppedSessionIds.push(stopped?.id ?? 'no session named')
        // A stopped run starts no target later.
        runStopped = true
        clearTimeout(childStartTimer)
        // The release stops js-debug's root as well as the target; only requests for the target and its children are counted and failed, as before the root was modelled.
        if (stopped === rootSession) return
        calls.push('stop-debugging')
        stopRequests += 1
        // As VS Code 1.120 to 1.142 answer for a session their debug model no longer lists; an ended session it still lists is stopped again without a refusal.
        if (stopped && !listedSessions.has(stopped.id))
          throw new Error('debug session not found')
        // The first stops fail as they do when the adapter does not answer.
        if (stopRequests <= stopFailures)
          throw new Error(
            `the debug adapter did not answer the terminate request (stop ${stopRequests})`,
          )
      },
    },
  }
  const trackerModule = acknowledgements
    ? await loadModule<{ OwnedRepositoryBreakpoint: unknown }>(
        resolve(__dirname, '../ownedRepositoryBreakpoint.js'),
        { vscode: editor },
      )
    : {
        OwnedRepositoryBreakpoint: Breakpoint,
        OwnedBreakpointMovedError: class extends Error {},
      }
  const module = await loadModule<typeof OwnedNodeTestRunModule>(
    resolve(__dirname, '../ownedNodeTestRun.js'),
    {
      vscode: editor,
      './constants': {
        ...constants,
        NODE_TEST_ATTACH_TIMEOUT_MS:
          budgetMs ?? constants.NODE_TEST_ATTACH_TIMEOUT_MS,
        PROGRAM_RUNNING_TIMEOUT_MS:
          budgetMs ?? constants.PROGRAM_RUNNING_TIMEOUT_MS,
      },
      './ownedRepositoryBreakpoint': trackerModule,
      './nodeTestOutputTerminal': { NodeTestOutputTerminal: OutputTerminal },
      './utils/prepareNodeTestLaunch': {
        prepareNodeTestLaunch: async (
          _workspace: string,
          _configuration: NodeTestConfiguration,
          listTestFiles: (request: ListVitestTestFilesRequest) => unknown,
        ) => {
          launchPreparations += 1
          // Only a test of the listing asks for it; every other test gets its launch at once.
          if (
            listingNotReleased ||
            listingFailure ||
            launchListingMs !== undefined
          )
            await listTestFiles({
              program: 'vitest',
              vitestRoot: directory,
              filter: 'theme.test.ts',
              excludes: [],
              onReleaseFailed: (failure) =>
                releaseFailuresHeardByLaunch.push(failure),
            })
          // The preparation goes on after its last listing ended, ignoring the listings' signal as the real one does.
          return launch
        },
      },
      './utils/vitestOwnTimeout': {
        ...vitestOwnTimeout,
        findVitestOwnTimeoutPlace: async () =>
          whileTimeoutsAreSwitchedOff && {
            url: 'file:///vitest/run.js',
            lineNumber: 3,
            condition: 'false',
          },
      },
      './utils/verifyNodeTestInspectorOwnership': {
        verifyNodeTestInspectorOwnership: async () => {
          if (whileTimeoutsAreSwitchedOff) calls.push('early ownership check')
          if (isForeignInspector)
            throw new Error(
              'Node test Inspector belongs to a different process group.',
            )
        },
        NodeTestInspectorFolderError: class extends Error {},
      },
      './runtimeSupport/cdp': {
        Cdp: {
          connect: async () => ({
            request: async (method: string) => {
              calls.push(`early ${method}`)
              return answerEarly(method)
            },
            close: (): void => {
              if (whileTimeoutsAreSwitchedOff) calls.push('early close')
            },
          }),
        },
      },
      './utils/listVitestTestFiles': {
        listVitestTestFiles: async (request: {
          signal?: AbortSignal
          onReleaseFailed?: (
            failure: RunnerListingReleaseFailure,
            retryRelease: RetryRunnerListingRelease,
          ) => void
        }) => {
          // A slow listing: it ends early only when the signal it was given aborts.
          if (launchListingMs !== undefined)
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(resolve, launchListingMs)
              request.signal?.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer)
                  reject(request.signal?.reason)
                },
                { once: true },
              )
            })
          if (listingFailure) throw listingFailure
          if (listingNotReleased)
            request.onReleaseFailed?.(listingNotReleased, listingRelease)
          return []
        },
      },
      // A run of a test program of its own keeps the real launcher, which starts that program.
      ...(testProgram === undefined
        ? {
            './utils/launchNodeTest': {
              launchNodeTest: async () => ({
                processGroup: 4242,
                inspectorEndpoint: async () => 'ws://127.0.0.1:9229/owned',
                elapsedMs: () => 10,
                async result() {
                  calls.push('result')
                  return {
                    exitCode,
                    signal: exitSignal,
                    output:
                      reportStatus === 'failed'
                        ? 'Tests 1 failed'
                        : 'Tests 1 passed',
                  }
                },
                async waitForExit() {
                  return exitAfterEntry || testExited
                    ? { exitCode, signal: exitSignal }
                    : undefined
                },
                async close(): Promise<void> {
                  closeRequests += 1
                  // The first releases fail as a process group that outlives its signal would.
                  if (closeRequests <= closeFailures)
                    throw new Error(
                      `process group still running (close ${closeRequests})`,
                    )
                },
              }),
            },
          }
        : {}),
      './utils/verifyVitestTestResult': {
        verifyVitestTestResult: async (...request: unknown[]) => {
          calls.push('verify')
          verified.push(request)
          await reportRead
          if (reportFailure) throw reportFailure
          return reportStatus
        },
      },
      './utils/bindOwnedNodeTestDebugSession': {
        bindOwnedNodeTestDebugSession: async (
          value: vscode.DebugSession,
          _runId: string,
          workingDirectory: string,
          _processGroup: number,
          signal: AbortSignal,
        ) => {
          // As the real binding does, ask the session before adopting it: a root that never answers holds this call open until the run is stopped.
          await Promise.race([
            value.customRequest('requestCDPProxy'),
            new Promise<never>((_resolve, reject) =>
              signal.addEventListener('abort', () =>
                reject(new Error('the run was stopped')),
              ),
            ),
          ])
          boundDirectories.push(workingDirectory)
          boundSessionIds.push(value.id)
          return {
            session: value,
            identity: {
              pid: 1,
              processGroup: 4242,
              workspace: workingDirectory,
            },
            cdp: {
              async request(
                method: string,
                params: { expression?: string; objectId?: string },
              ) {
                if (method === 'Debugger.setBreakpointByUrl') {
                  calls.push('takes the change over')
                  whileTimeoutsAreSwitchedOff?.({
                    runsOnToAnotherPause: () => {
                      tracker?.onDidSendMessage?.({
                        type: 'event',
                        event: 'continued',
                        body: { threadId: 1 },
                      })
                      stopped('breakpoint', [99])
                    },
                  })
                  return {}
                }
                if (params.expression?.includes('codebookOwnTimeouts'))
                  return { result: { type: 'string', value: ownTimeoutAnswer } }
                // The one function the run keeps in the worker, and each call of it.
                if (params.expression?.includes('onTimeoutError')) {
                  calls.push('prepare-worker-call-release')
                  return { result: { type: 'function', objectId: 'release' } }
                }
                if (method === 'Runtime.callFunctionOn') {
                  assert.equal(params.objectId, 'release')
                  calls.push('end-worker-call-limits')
                  const value = await endWorkerCallLimits?.()
                  return { result: { type: typeof value, value } }
                }
                if (method === 'Runtime.evaluate') {
                  const value = vitestWindow
                    ? await vitestWindow()
                    : {
                        kind: 'test',
                        titlePath: testTitles,
                        filepath: launch.testFile,
                      }
                  return { result: { type: 'object', value } }
                }
                throw new Error(`Unexpected CDP request ${method}`)
              },
              close(): void {},
            },
          }
        },
      },
      './utils/inspectNodeTestVariables': {
        inspectNodeTestVariables: async () => {
          await duringInspection?.()
          return { variables: [], facts: [], unavailable: unavailableFacts }
        },
      },
      './utils/captureReplayDebugSnapshot': {
        captureReplayDebugSnapshot: async () => ({
          version: 1,
          frames: [],
          variables: [],
          limitations: [],
        }),
      },
    },
  )
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'vitest-node',
    book: { bookId: 'interface', revision: 1, nodeId: 'theme', anchorIndex: 0 },
    testFile: 'theme.test.ts',
    testTitles,
    testHash: sha256('test'),
    source,
    inspections: [],
  }
  const run = new module.OwnedNodeTestRun(
    directory,
    configuration,
    process.execPath,
    (type, detail) => {
      events.push({ type, detail })
      eventTimes.push({ type, at: Date.now() })
    },
    [
      {
        path: sourcePath,
        hash: source.hash,
        text: sourceText,
        lineCount: sourceText.split('\n').length,
      },
    ],
    ROOT_MODE_EXECUTION_PLAN,
    privateRoots,
    keepsOutput || refusesOutputColumn
      ? async () => {
          if (refusesOutputColumn) throw new Error('Focus this window first.')
          return {
            viewColumn: 1,
            finalizeAfterOpen: async () => undefined,
            release: async () => undefined,
            keepAfterRun: () => Boolean(keepsOutput?.()),
          }
        }
      : undefined,
  )
  return {
    run,
    calls,
    /** How many output terminals the run opened by itself. */
    openedOutputs: (): number => outputSurfaces.length,
    /** Whether the run's output terminal was closed by its run. */
    isOutputDisposed: (): boolean => outputSurfaces.at(-1)!.isDisposed(),
    verified,
    /** The learner closes the run's test output tab. */
    closeOutputAsLearner: (): void => outputSurfaces.at(-1)?.closeByLearner(),
    /** The learner stops the owned debug session in the native debugger, and its test process exits. */
    endSessionAsLearner: (): void => {
      testExited = true
      terminate?.(session)
    },
    events,
    debugStartOptions,
    attachDirectories,
    boundDirectories,
    boundSessionIds,
    rootRequests,
    rootSessionId: rootSession.id,
    eventTimes: (): Array<{ type: string; at: number }> => eventTimes,
    /** When the target child session started, in wall-clock milliseconds; absent before it did. */
    childStartedAt: (): number | undefined => childStartedAt,
    launchPreparations: (): number => launchPreparations,
    releaseFailuresHeardByLaunch: (): RunnerListingReleaseFailure[] =>
      releaseFailuresHeardByLaunch,
    closeRequests: (): number => closeRequests,
    /** How many times the run brought its test output tab back to the front. */
    outputReveals: (): number => outputReveals,
    stopRequests: (): number => stopRequests,
    /** The ids of the sessions the run asked the editor to stop, one entry for each request, in order. */
    stoppedSessionIds: (): string[] => [...stoppedSessionIds],
    /** The owned debug session ends, and the editor drops it from its list, as VS Code does when a newer session of the same name starts: a listener still registered hears of the end, and a later stop of the session is refused with "debug session not found". */
    endSessionAndDropIt: (): void => {
      terminate?.(session)
      listedSessions.delete(session.id)
    },
    /** A child debug session of the owned one starts (js-debug starts one for each worker or child process), and the editor lists it; only a factory still registered hears of it. */
    startChildSession: async (): Promise<void> => {
      const child = {
        ...session,
        id: 'owned-node-child-session',
        parentSession: session,
      }
      listedSessions.add(child.id)
      await trackerFactory?.createDebugAdapterTracker(child)
    },
    typeIntoCitedSource,
    launch,
    reportDirectory,
    sourceFile,
    bindingReadStarted,
    unansweredRequestStarted,
    cleanup: async (): Promise<void> => {
      runStopped = true
      clearTimeout(childStartTimer)
      await removeTestFolder(directory)
      await removeTestFolder(reportDirectory)
    },
    // Another debugger control resumes the accepted source pause outside Codebook.
    resume: () =>
      tracker?.onDidSendMessage?.({
        type: 'event',
        event: 'continued',
        body: { threadId: 1 },
      }),
    // The learner steps in the native debugger: the editor sends `next` and the adapter reports the new pause without a `continued` event.
    stepToLaterPause: (): void => {
      clientRequest('next')
      stopped('step')
    },
    // The native debugger sends a resume request; adapters need not follow it with a `continued` event.
    requestResume: clientRequest,
    // js-debug refreshes the stack (e.g. Toggle Skipping this File) by re-announcing the same pause with no client resume request.
    refreshPause: (): void => {
      tracker?.onDidSendMessage?.({
        type: 'event',
        event: 'continued',
        body: { threadId: 1 },
      })
      stopped('breakpoint')
    },
    // Something outside the editor client moves the paused thread, so the stack reports another position.
    movePausedFrame: (line: number): void => {
      pausedLine = line
    },
    // The learner presses Continue at their own pause; the test then runs for `runningMs` before reaching Codebook's declared stop.
    learnerContinues: (runningMs = 0): void => {
      clientRequest('continue')
      pausedLine = observedLine
      pausedFile = sourceFile
      setTimeout(() => stopped('breakpoint', [OWNED_BREAKPOINT_ID]), runningMs)
    },
  }
}

for (const [keeps, isDisposed, outcome] of [
  [true, false, 'leaves its output to the window'],
  [false, true, 'closes its output when the window is going away'],
] as const)
  // protects=the output of a test closes when the chat ends its run, before the learner read the answer; or it stays with nobody who could close it.
  test(`a Node test that is stopped ${outcome}`, async () => {
    // Arrange
    const harness = await nodeRunHarness({ keepsOutput: () => keeps })
    try {
      await harness.run.prepare()

      // Act
      await harness.run.stop()

      // Assert
      assert.equal(harness.isOutputDisposed(), isDisposed)
    } finally {
      await harness.cleanup()
    }
  })

// protects=a test asked for before the learner went to the browser does not start, or opens its output over the source it stops in.
test('a Node test whose output gets no column yet starts and stops without a terminal over the source', async () => {
  // Arrange
  const harness = await nodeRunHarness({ refusesOutputColumn: true })
  try {
    // Act
    const stop = await harness.run.prepare()

    // Assert
    assert.equal(stop.source.path, 'theme.ts')
    assert.equal(harness.openedOutputs(), 0)
    assert.deepEqual(
      harness.events
        .map(({ type }) => type)
        .filter((type) => type.startsWith('node-test.output-surface')),
      ['node-test.output-surface-placement-fallback'],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a package-mode run checking its Vitest worker's identity against the Vitest root the worker was started in, while the native debugger's attach stays bound to the opened checkout; fails_when=the binding checks the worker against the opened checkout, so every test that runs in its package refuses its own worker as "a different repository" and never reaches its first stop, or the attach moves away from the checkout the citations resolve against; why_new=red-team review of Cycle 0053 (the launch moved to the Vitest root, the worker check did not); seam=the editor, the launch and the binding are stand-ins that record their arguments; no_claim=the worker's real cwd (launchNodeTest tests)
test('a test that runs in its package binds its worker in that package while the debugger attaches in the opened checkout', async () => {
  // Arrange
  const harness = await nodeRunHarness({ vitestRoot: 'packages/theme' })
  try {
    // Act
    await harness.run.prepare()

    // Assert
    assert.deepEqual(harness.boundDirectories, [
      join(harness.launch.workspace, 'packages', 'theme'),
    ])
    assert.deepEqual(harness.attachDirectories, [harness.launch.workspace])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a Vitest run binds the child session that holds its worker, so its first stop is not held for the 20 s answer bound by js-debug's silent attach root; fails_when=the binding loop offers the root first, so the stand-in asks the root `requestCDPProxy` as the real binding does and waits on a request that never answers (the real binding waits its 20 s bound), and the preparation does not finish within 2 s, the root received a request, the verified worker is not the child, or the verification comes later than 1 s after the child started; why_new=Cycle 0085: the editor fake had one session that always answered, so the root's silence was never modelled; seam=the editor's session tree (a root whose requestCDPProxy never settles, and the target child started 100 ms later) and a binding stand-in that records the sessions it is offered; no_claim=real Vitest and js-debug timing (native check C85-3)
test('a Vitest run verifies its worker in the target child within a second of the child starting while the attach root never answers', async () => {
  // Arrange
  const harness = await nodeRunHarness({ childStartDelayMs: 100 })
  let timer: NodeJS.Timeout | undefined
  const timedOut = new Promise<'timed out'>((resolve) => {
    timer = setTimeout(() => resolve('timed out'), 2_000)
  })
  try {
    // Act
    const prepared = harness.run.prepare()
    prepared.catch(() => undefined)
    const outcome = await Promise.race([prepared, timedOut])
    const verifiedAt = harness
      .eventTimes()
      .find((event) => event.type === 'node-test.worker-verified')?.at

    // Assert
    assert.deepEqual(harness.boundSessionIds, ['owned-node-session'])
    assert.deepEqual(harness.rootRequests, [])
    assert.notEqual(outcome, 'timed out')
    // gstack-timing-ok: the defect this guards waits the 20 s answer bound; the binding takes about 0.1-0.25 s here, so the 1 s bound only tells the two apart and the adopted-session and root-request assertions above carry the outcome
    assert.ok(
      verifiedAt !== undefined &&
        verifiedAt - harness.childStartedAt()! < 1_000,
      'the worker was verified 1 s or more after the child started',
    )
  } finally {
    clearTimeout(timer)
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Protects from: Codebook continues the learner's own pause as if it were the entry pause, so the test runs past what the learner stopped at.
test("a pause that replaced the entry pause while the test's timeouts were switched off is refused and never continued", async () => {
  // Arrange
  const harness = await nodeRunHarness({
    whileTimeoutsAreSwitchedOff: (learner) => learner.runsOnToAnotherPause(),
  })
  try {
    // Act
    const failure = await harness.run.prepare().then(
      () => undefined,
      (error: unknown) => error,
    )

    // Assert: the module runs in its own context, so its error is read by its message.
    assert.match(
      String((failure as { message?: unknown } | undefined)?.message),
      /^The entry pause changed while Codebook prepared theme\.test\.ts; Codebook did not resume the changed pause\./,
    )
    assert.deepEqual(
      harness.calls.filter((call) => /early|takes|continue/.test(call)),
      [
        'early ownership check',
        'early Debugger.enable',
        'early Debugger.setBreakpointByUrl',
        'takes the change over',
        'early close',
      ],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Protects from: a Stop during the change waits for a debugger that answers nothing, or starts the native debugger all the same.
test("a run stopped while its test's timeouts are switched off ends at once and starts no debugger", async () => {
  // Without an answer, and stopped so many reactions after the last answer that some lie between it and the attach.
  for (const reactions of [undefined, ...Array.from({ length: 16 }).keys()]) {
    // Arrange
    let harness: Awaited<ReturnType<typeof nodeRunHarness>>
    let release: Promise<void> | undefined
    let attachesAtStop: number | undefined
    const stopLater = async (): Promise<void> => {
      for (let each = 0; each < (reactions ?? 0); each++)
        await Promise.resolve()
      attachesAtStop = harness.attachDirectories.length
      release = harness.run.stop()
    }
    harness = await nodeRunHarness({
      whileTimeoutsAreSwitchedOff: () => undefined,
      answerEarly: async (method) => {
        if (method !== 'Debugger.setBreakpointByUrl') return {}
        void stopLater()
        return reactions === undefined ? new Promise(() => undefined) : {}
      },
    })
    try {
      // Act
      const ending = await Promise.race([
        harness.run.prepare().then(
          () => 'prepared',
          () => 'ended',
        ),
        delay(1_000, 'still waiting', { ref: false }),
      ])

      // Assert
      assert.equal(ending, 'ended', `${reactions} reactions`)
      // A stop that came after the attach had begun finds that one, and no later one.
      assert.equal(
        harness.attachDirectories.length,
        attachesAtStop,
        `${reactions} reactions`,
      )
      await release
      assert.ok(harness.calls.includes('early close'))
    } finally {
      await harness.cleanup()
    }
  }
})

// Protects from: a process that is not the run's own is changed because its inspector answered at the announced address.
test("nothing is switched off in a process that is not the run's own", async () => {
  // Arrange
  const harness = await nodeRunHarness({
    whileTimeoutsAreSwitchedOff: () => undefined,
    isForeignInspector: true,
    ownTimeoutAnswer: 'on',
  })
  try {
    // Act
    const stop = await harness.run.prepare()

    // Assert
    assert.deepEqual(
      harness.calls.filter((call) => /early|takes/.test(call)),
      ['early ownership check', 'early close'],
    )
    assert.equal(JSON.stringify(stop.ownTimeout), '{"countsPauses":true}')
    assert.equal(
      JSON.stringify(
        harness.events.find(
          ({ type }) => type === 'node-test.own-timeouts-count-pauses',
        )?.detail,
      ),
      '{"reason":"Node test Inspector belongs to a different process group."}',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Protects from: a pass of a test that Codebook let run past its timeout reads as fast enough, or a test without a timeout of its own gets a sentence about one.
test("every stop of a run says what became of the test's own timeout, and a test without one says nothing", async () => {
  // Arrange
  const seen: unknown[] = []
  for (const ownTimeoutAnswer of ['off 300', 'on', 'none']) {
    const harness = await nodeRunHarness({ ownTimeoutAnswer, declaredStops: 2 })
    try {
      // Act
      const stops = [await harness.run.prepare(), await harness.run.advance()]
      seen.push([
        ...stops.map((stop) => stop?.ownTimeout),
        harness.events
          .map(({ type }) => type)
          .filter((type) => /own-timeouts|source-stopped/.test(type))
          .join(),
      ])
    } finally {
      await harness.run.stop()
      await harness.cleanup()
    }
  }

  // Assert: the run's objects live in another context, so they are compared as text.
  assert.equal(
    JSON.stringify(seen),
    JSON.stringify([
      [
        { offMs: 300 },
        { offMs: 300 },
        'node-test.source-stopped,node-test.source-stopped',
      ],
      [
        { countsPauses: true },
        { countsPauses: true },
        'node-test.own-timeouts-count-pauses,node-test.source-stopped,node-test.source-stopped',
      ],
      [null, null, 'node-test.source-stopped,node-test.source-stopped'],
    ]),
  )
})

test('continuing the final declared stop retires its owned breakpoint first so a repeated line cannot pause the finished test again', async () => {
  // Arrange
  const harness = await nodeRunHarness()
  try {
    await harness.run.prepare()
    harness.calls.length = 0

    // Act
    const result = await harness.run.complete()

    // Assert
    assert.deepEqual(harness.calls, ['retire', 'continue', 'result', 'verify'])
    assert.equal(result.exitCode, 0)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a Node test whose declared stop lies in the test file itself reaching that stop, because js-debug reports no entry pause there and the owned breakpoint's own hit is the first pause (F155, the DAP transcript of 16:29 in utils.test.ts); fails_when=the first pause is taken for the entry pause and continued, so the test runs past its declared stop and ends "exited with code 0 before declared stop 1"; why_new=every harness run sent an entry pause first, which js-debug does not send for a breakpoint in the entered module; seam=the harness adapter sends the owned hit as the first stop and counts the continue requests; no_claim=a real js-debug or Vitest
test("a declared stop in the test file itself is captured from the owned breakpoint's own first pause without continuing it as an entry pause", async () => {
  // Arrange: the adapter reports no entry pause; the first pause is the owned breakpoint's hit.
  const harness = await nodeRunHarness({ entryPauseAbsent: true })
  try {
    // Act
    const stop = await harness.run.prepare()

    // Assert
    assert.equal(stop.index, 0)
    assert.equal(
      harness.calls.filter((call) => call === 'continue').length,
      0,
      'the first pause is the declared stop and is not continued',
    )
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          harness.events
            .filter((event) => event.type === 'node-test.entry-pause-absent')
            .map((event) => event.type),
        ),
      ),
      ['node-test.entry-pause-absent'],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=the second declared stop after a first stop reached without an entry pause; fails_when=the stop counting still assumes one entry continue before stop 1, so the run ends or repeats stop 1; why_new=only runs with an entry pause were advanced; seam=the harness adapter reaches stop 2 on the first continue; no_claim=a real js-debug
test('a run whose first declared stop came without an entry pause advances to its second declared stop and finishes', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    entryPauseAbsent: true,
    declaredStops: 2,
  })
  try {
    await harness.run.prepare()

    // Act
    const next = await harness.run.advance()
    const result = await harness.run.complete()

    // Assert
    assert.equal(next?.index, 1)
    assert.equal(result.exitCode, 0)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=the imports a stop's facts are read with come from the same bytes the capture verifies: a stopped source that differs from the declared one when it is first read fails the capture, even when it is back to the declared text when the capture reads it again; fails_when=only the second read is verified, so facts read with another version's import declarations are saved beside the declared source (Cycle 0052 task 97); why_new=hosted CodeRabbit review of 657d677b (outside-diff, ownedNodeTestRun.ts:693-701); seam=the stopped source file, changed before the capture and restored while the inspector reads; no_claim=a change after the second read, which the editor-document check covers
test('a stop whose source differs from the declared one when the capture first reads it fails the capture, though the source is restored before its second read', async () => {
  // Arrange: the source holds another version until the inspector runs, then the declared text again.
  let restore: () => Promise<void> = async () => {}
  const harness = await nodeRunHarness({
    duringInspection: () => restore(),
  })
  const sourceFile = join(harness.launch.workspace, 'theme.ts')
  const declaredText = 'export const nextTheme = "dark";\n'
  await writeFile(sourceFile, 'export const nextTheme = "light";\n')
  restore = (): Promise<void> => writeFile(sourceFile, declaredText)
  try {
    // Act
    const outcome = await harness.run.prepare().then(
      () => 'captured',
      (error: unknown) => String(error),
    )

    // Assert
    assert.equal(
      outcome,
      'Error: Node test source changed during historical debugger capture.',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a declared stop whose required fact the debugger cannot read is still accepted: the run keeps that stop, names the fact among its debugger limitations and stays able to finish, instead of releasing the owned test; fails_when=the stop is captured without naming the missing fact, or a missing fact releases the run (N51-V5, Cycle 0052 task 5); why_new=the inspector used to throw, and advance releases the run on any capture failure; seam=the harness's inspector reporting one unreadable required fact; no_claim=the inspector's own reading (inspectNodeTestVariables tests) and the service's refusal (nodeTestService)
test('a declared stop whose required fact the debugger cannot read is accepted with the fact named among its limitations, and the test still finishes', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    declaredStops: 2,
    unavailableFacts: ['value:revalidatePath.mock.calls.length'],
  })
  try {
    await harness.run.prepare()

    // Act
    const next = await harness.run.advance()
    const result = await harness.run.complete()

    // Assert
    assert.deepEqual(
      {
        index: next?.index,
        limitations: next?.debuggerSnapshot.limitations,
        exitCode: result.exitCode,
      },
      {
        index: 1,
        limitations: [
          'Required fact value:revalidatePath.mock.calls.length could not be read at this stop.',
        ],
        exitCode: 0,
      },
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('advancing to the next declared stop retires the captured breakpoint before arming and continuing to the next one', async () => {
  // Arrange
  const harness = await nodeRunHarness({ declaredStops: 2 })
  try {
    await harness.run.prepare()
    harness.calls.length = 0

    // Act
    const next = await harness.run.advance()

    // Assert
    assert.deepEqual(harness.calls, ['retire', 'arm', 'continue'])
    assert.equal(next?.index, 1)
    assert.equal(harness.run.hasNextStop(), false)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=the test output tab coming back to the front after each captured stop and after the result, because the native debugger opens its own console over it (F80); fails_when=a captured stop or the result no longer reveals the output tab, so the learner is left on the debug console instead of the test's output; why_new=no test counted the reveals (F80, EN5); seam=the output terminal stand-in counts reveals; no_claim=VS Code's real terminal focus
test('a live run brings its test output tab back after each captured stop and after its result', async () => {
  // Arrange
  const harness = await nodeRunHarness({ declaredStops: 2 })
  try {
    await harness.run.prepare()
    const afterFirstStop = harness.outputReveals()
    await harness.run.advance()
    const afterSecondStop = harness.outputReveals()
    await writeFile(harness.launch.report.file, '{}')

    // Act
    await harness.run.complete()

    // Assert
    assert.deepEqual(
      { afterFirstStop, afterSecondStop, afterResult: harness.outputReveals() },
      { afterFirstStop: 1, afterSecondStop: 2, afterResult: 3 },
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a source pause resumed outside Codebook cannot advance and releases the owned test', async () => {
  // Arrange
  const harness = await nodeRunHarness({ declaredStops: 2 })
  try {
    await harness.run.prepare()
    harness.calls.length = 0

    // Act
    harness.resume()
    const advancing = harness.run.advance()

    // Assert
    await assert.rejects(advancing, /resumed before the next declared stop/)
    assert.deepEqual(harness.calls, ['remove', 'stop-debugging'])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a native stop at another line of the declared source fails preparation instead of recording the wrong position', async () => {
  // Arrange
  const harness = await nodeRunHarness({ observedLine: 2 })
  try {
    // Act
    const preparing = harness.run.prepare()

    // Assert
    await assert.rejects(preparing, /stopped at 2:14 instead of declared 1:14/)
    assert.deepEqual(harness.calls, [
      'arm',
      'continue',
      'remove',
      'stop-debugging',
    ])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('finishing the test is refused while another declared source stop remains uncaptured', async () => {
  // Arrange
  const harness = await nodeRunHarness({ declaredStops: 2 })
  try {
    await harness.run.prepare()
    harness.calls.length = 0

    // Act
    const completing = harness.run.complete()

    // Assert
    await assert.rejects(completing, /no final owned source pause/)
    assert.deepEqual(harness.calls, [])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a final Codebook continue is refused after the learner stepped to a later pause, so it cannot resume that unaccepted pause', async () => {
  // Arrange
  const harness = await nodeRunHarness()
  try {
    await harness.run.prepare()
    harness.calls.length = 0
    harness.stepToLaterPause()

    // Act
    const completing = harness.run.complete()

    // Assert
    await assert.rejects(completing, /resumed before the final continuation/)
    assert.deepEqual(
      harness.calls,
      [],
      'neither the owned breakpoint nor the later pause is touched',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a final Codebook continue is refused when the learner resumes while the owned breakpoint is being retired', async () => {
  // Arrange
  let requestResume = (_command: string): void => undefined
  const harness = await nodeRunHarness({
    duringRetire: () => requestResume('continue'),
  })
  requestResume = harness.requestResume
  try {
    await harness.run.prepare()
    harness.calls.length = 0

    // Act
    const completing = harness.run.complete()

    // Assert
    await assert.rejects(completing, /resumed before the final continuation/)
    assert.deepEqual(
      harness.calls,
      ['retire'],
      'the stale continue request is never sent',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a native step request revokes the accepted pause before Codebook advances to the next declared stop', async () => {
  // Arrange
  const harness = await nodeRunHarness({ declaredStops: 2 })
  try {
    await harness.run.prepare()
    harness.calls.length = 0
    harness.requestResume('next')

    // Act
    const advancing = harness.run.advance()

    // Assert
    await assert.rejects(advancing, /resumed before the next declared stop/)
    assert.deepEqual(harness.calls, ['remove', 'stop-debugging'])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('advancing refuses a stale Codebook continue when the learner resumes while the previous owned breakpoint is being retired', async () => {
  // Arrange
  let requestResume = (_command: string): void => undefined
  const harness = await nodeRunHarness({
    declaredStops: 2,
    duringRetire: () => requestResume('continue'),
  })
  requestResume = harness.requestResume
  try {
    await harness.run.prepare()
    harness.calls.length = 0

    // Act
    const advancing = harness.run.advance()

    // Assert
    await assert.rejects(advancing, /resumed before the next declared stop/)
    assert.equal(
      harness.calls.includes('continue'),
      false,
      'the stale continue request is never sent',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('advancing is refused after the learner stepped to a later pause, so it cannot resume that unaccepted pause', async () => {
  // Arrange
  const harness = await nodeRunHarness({ declaredStops: 2 })
  try {
    await harness.run.prepare()
    harness.calls.length = 0
    harness.stepToLaterPause()

    // Act
    const advancing = harness.run.advance()

    // Assert
    await assert.rejects(advancing, /resumed before the next declared stop/)
    assert.deepEqual(harness.calls, ['remove', 'stop-debugging'])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('Codebook finishes a two-stop Node test even though its own continue requests pass through the pause-revoking tracker', async () => {
  // Arrange
  const harness = await nodeRunHarness({ declaredStops: 2 })
  try {
    await harness.run.prepare()
    harness.calls.length = 0

    // Act
    await harness.run.advance()
    const result = await harness.run.complete()

    // Assert
    assert.deepEqual(harness.calls, [
      'retire',
      'arm',
      'continue',
      'retire',
      'continue',
      'result',
      'verify',
    ])
    assert.equal(result.exitCode, 0)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// protects=a Vitest 3 test explained with pauses of more than a minute ends with exit code 1 and `Timeout calling "onTaskUpdate"`, although it passed.
test("each pause of a Vitest 3 test ends the 60-second limits of its worker's calls, and the run journals it once", async () => {
  // Arrange
  const answers = [0, 1, 1]
  const harness = await nodeRunHarness({
    declaredStops: 2,
    endWorkerCallLimits: () => answers.shift(),
  })
  try {
    // Act
    await harness.run.prepare()
    await harness.run.advance()
    const result = await harness.run.complete()

    // Assert
    assert.equal(result.exitCode, 0)
    // The pause the debugger was bound at, and the two declared stops.
    assert.deepEqual(
      harness.calls.filter((call) => /worker-call/.test(call)),
      [
        'prepare-worker-call-release',
        'end-worker-call-limits',
        'end-worker-call-limits',
        'end-worker-call-limits',
      ],
    )
    // The run's module is loaded in a realm of its own, so its details are compared as JSON.
    assert.deepEqual(
      harness.events
        .filter(({ type }) => type === 'node-test.worker-call-deadlines')
        .map(({ detail }) => JSON.stringify(detail)),
      ['{"released":1}'],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// protects=a Vitest 3 run whose call limits cannot be ended is lost, instead of going on with the reason in its events.
test('a Vitest 3 run whose worker cannot end its call limits goes on and journals why', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    endWorkerCallLimits: () => {
      throw new Error('Cannot find context with specified id')
    },
  })
  try {
    // Act
    await harness.run.prepare()
    const result = await harness.run.complete()

    // Assert
    assert.equal(result.exitCode, 0)
    assert.deepEqual(
      harness.events
        .filter(({ type }) => type === 'node-test.worker-call-deadlines')
        .map(({ detail }) => JSON.stringify(detail)),
      ['{"reason":"Cannot find context with specified id"}'],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// protects=a worker whose timers cannot be read journals an empty answer, which reads as if the limits had ended (Codex, focused check of cbd24e261).
test("a Vitest 3 run whose worker's timers cannot be read journals that they could not", async () => {
  // Arrange
  const harness = await nodeRunHarness({ endWorkerCallLimits: () => undefined })
  try {
    // Act
    await harness.run.prepare()
    await harness.run.complete()

    // Assert
    assert.deepEqual(
      harness.events
        .filter(({ type }) => type === 'node-test.worker-call-deadlines')
        .map(({ detail }) => JSON.stringify(detail)),
      ['{"reason":"The test process\'s timers could not be read."}'],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// protects=Codebook evaluates code about timers in a Vitest 4 or 5 worker, which has no such limit.
test('a run on a later Vitest is not asked to end any call limit', async () => {
  // Arrange
  const harness = await nodeRunHarness()
  try {
    // Act
    await harness.run.prepare()
    await harness.run.complete()

    // Assert
    assert.deepEqual(
      harness.calls.filter((call) => /worker-call/.test(call)),
      [],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Cycle 0044 (0042-ER-limit2): the inspection the review left open. The Node path reads only the debugger's DAP events, where the adapter's own pause shows as one extra `continued` before the next stop; that `continued` finds no accepted pause and drops none.
test('a pause the debugger makes for itself and resumes between two declared Node stops keeps both stops and the test finishes', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    declaredStops: 2,
    adapterPauseAfterContinue: true,
  })
  try {
    await harness.run.prepare()
    harness.calls.length = 0

    // Act
    await harness.run.advance()
    const result = await harness.run.complete()

    // Assert
    assert.deepEqual(harness.calls, [
      'retire',
      'arm',
      'continue',
      'retire',
      'continue',
      'result',
      'verify',
    ])
    assert.equal(result.exitCode, 0)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a native stack refresh at the accepted pause (Toggle Skipping this File) still lets Codebook finish the test', async () => {
  // Arrange
  const harness = await nodeRunHarness()
  try {
    await harness.run.prepare()
    harness.calls.length = 0
    harness.refreshPause()

    // Act
    const result = await harness.run.complete()

    // Assert
    assert.deepEqual(harness.calls, ['retire', 'continue', 'result', 'verify'])
    assert.equal(result.exitCode, 0)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a native stack refresh while the previous owned breakpoint is being retired still lets Codebook advance to the next declared stop', async () => {
  // Arrange
  let refreshPause = (): void => undefined
  const harness = await nodeRunHarness({
    declaredStops: 2,
    duringRetire: () => refreshPause(),
  })
  refreshPause = harness.refreshPause
  try {
    await harness.run.prepare()
    harness.calls.length = 0

    // Act
    const next = await harness.run.advance()

    // Assert
    assert.deepEqual(harness.calls, ['retire', 'arm', 'continue'])
    assert.equal(next?.index, 1)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a pause re-announced at another position without a client resume is refused, so Codebook never continues an unaccepted pause', async () => {
  // Arrange
  const harness = await nodeRunHarness()
  try {
    await harness.run.prepare()
    harness.calls.length = 0
    harness.movePausedFrame(5)
    harness.refreshPause()

    // Act
    const completing = harness.run.complete()

    // Assert
    await assert.rejects(completing, /resumed before the final continuation/)
    assert.equal(
      harness.calls.includes('continue'),
      false,
      'the unaccepted pause is never continued',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test("a finished run is checked against the cited test in Vitest's report before its result is returned", async () => {
  // Arrange
  const harness = await nodeRunHarness()
  try {
    await harness.run.prepare()

    // Act
    await harness.run.complete()

    // Assert
    assert.deepEqual(harness.verified, [
      [
        harness.launch.report.file,
        harness.launch.testFile,
        ['theme', 'loads the dark theme'],
      ],
    ])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=F2-K (Cycle 0157 /gstack-ship pass 1, native adversarial Low): a Vitest test whose process exits before the adapter answers Codebook's final Continue, which the adapter then refuses, is recorded with its result as a Bun test is, and the run's events keep that refusal as node-test.final-continue-refused with the adapter's words; fails_when=the run swallows the refusal for a Vitest run without any record (the README then describes the behavior only for Bun), or fails a test that ran to its end; why_new=the run takes a refused final Continue for an accepted one for every runner since Cycle 0157's review round, and only the Bun harness refused one; seam=none; no_claim=how often a real Vitest worker exits before js-debug answers its Continue
test('a Vitest test whose final Continue the adapter refuses because the process already ended is recorded with its result, and its events show the refusal', async () => {
  // Arrange
  const harness = await nodeRunHarness({ finalContinueRefusedAfterExit: true })
  try {
    await harness.run.prepare()

    // Act
    const result = await harness.run.complete()

    // Assert
    assert.deepEqual(
      { exitCode: result.exitCode, signal: result.signal },
      { exitCode: 0, signal: null },
    )
    assert.equal(harness.verified.length, 1)
    // Event details are created inside the loaded module's context, so compare their JSON form.
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          harness.events.filter(
            (event) => event.type === 'node-test.final-continue-refused',
          ),
        ),
      ),
      [
        {
          type: 'node-test.final-continue-refused',
          detail: { reason: 'Unable to resume', elapsedMs: 10 },
        },
      ],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a finished run whose Vitest report shows another executed test fails instead of returning a result', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    reportFailure: new Error(
      'Vitest ran "theme > loads the light theme" instead of the cited test.',
    ),
  })
  try {
    await harness.run.prepare()

    // Act
    const completing = harness.run.complete()

    // Assert
    await assert.rejects(completing, /instead of the cited test/)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a failed cited assertion cannot return a successful result when a plugin resets the process exit code to zero', async () => {
  // Arrange
  const harness = await nodeRunHarness({ reportStatus: 'failed', exitCode: 0 })
  try {
    await harness.run.prepare()

    // Act
    const completing = harness.run.complete()

    // Assert
    await assert.rejects(completing, /cited test failed.*exit code 0/)
    assert.equal(
      harness.events.some((event) => event.type === 'node-test.result'),
      false,
      'a success-shaped result never reaches the history writer',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a failing test with a failing process exit keeping its observed result for the partial history; fails_when=the result is dropped when the process exit fails too; why_new=a failed assertion and a failing exit arrive together; seam=a fake adapter and process; no_claim=real Vitest output
test('a failed cited assertion with a failing process exit preserves its observed result for partial history', async () => {
  // Arrange
  const harness = await nodeRunHarness({ reportStatus: 'failed', exitCode: 1 })
  try {
    await harness.run.prepare()

    // Act
    const result = await harness.run.complete()

    // Assert
    assert.equal(result.exitCode, 1)
    assert.equal(result.signal, null)
    assert.equal(result.output, 'Tests 1 failed')
    assert.equal(
      harness.events.some((event) => event.type === 'node-test.result'),
      true,
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=the result of a test that a signal ended after its last stop, kept although Vitest wrote no report, with the report's problem beside it; fails_when=complete() throws before it returns the exit facts, so the run records no result and no verdict; why_new=verifyVitestTestResult throws on a missing report and complete() threw with it (EN5, AC19); seam=the owned launch and the report check are fakes; no_claim=how real Vitest behaves under each signal
test('a test that a signal ended after its last stop keeps its result and names the missing report beside it', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    exitCode: null,
    exitSignal: 'SIGTERM',
    reportFailure: new Error(
      'Vitest wrote no test report, so Codebook cannot confirm that the cited test ran.',
    ),
  })
  try {
    await harness.run.prepare()

    // Act
    const result = await harness.run.complete()

    // Assert
    assert.equal(result.exitCode, null)
    assert.equal(result.signal, 'SIGTERM')
    assert.equal(
      result.reportFailure,
      'Vitest wrote no test report, so Codebook cannot confirm that the cited test ran.',
    )
    assert.equal(
      harness.events.some((event) => event.type === 'node-test.result'),
      true,
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a failing exit kept with its report's problem; fails_when=a non-zero exit whose report is missing loses its exit code; why_new=the same branch as the signal, for an exit code (EN5); seam=the owned launch and the report check are fakes; no_claim=none beyond protects
test('a test that exited with a failing code keeps its result when its report is missing', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    exitCode: 1,
    reportFailure: new Error('Vitest wrote an unreadable test report.'),
  })
  try {
    await harness.run.prepare()

    // Act
    const result = await harness.run.complete()

    // Assert
    assert.equal(result.exitCode, 1)
    assert.equal(
      result.reportFailure,
      'Vitest wrote an unreadable test report.',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=that an exit 0 without a report confirming the cited test returns no result; fails_when=a passing-shaped result reaches the history although nothing confirmed that the cited test ran; why_new=the exit-facts branch must not cover a passing exit (EN5); seam=the owned launch and the report check are fakes; no_claim=none beyond protects
test('an exit 0 whose report is missing returns no result', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    reportFailure: new Error(
      'Vitest wrote no test report, so Codebook cannot confirm that the cited test ran.',
    ),
  })
  try {
    await harness.run.prepare()

    // Act
    const completing = harness.run.complete()

    // Assert
    await assert.rejects(completing, /Vitest wrote no test report/)
    assert.equal(
      harness.events.some((event) => event.type === 'node-test.result'),
      false,
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=the private Vitest report while the result check reads it; fails_when=a stop removes the report folder during the check, so the check reports a missing report for a test that passed; why_new=releaseOwned removed the report at once (releaseOwned's report removal, EN5, AC19); seam=the report check is held by the test; no_claim=the service's seal (service tests)
test('a stop while the report is being checked removes the report only after the check read it', async () => {
  // Arrange
  let finishRead!: () => void
  const reportRead = new Promise<void>((resolve) => {
    finishRead = resolve
  })
  const harness = await nodeRunHarness({ reportRead })
  try {
    await harness.run.prepare()
    await writeFile(harness.launch.report.file, '{}')
    const completing = harness.run.complete()
    await waitUntil(
      () => harness.calls.includes('verify'),
      'the report check',
      1_000,
    )

    // Act
    const stopping = harness.run.stop()
    // Gate: the release has stopped the session and closed the process, so the next step of the release is the wait for the check (no timer).
    await waitUntil(
      () =>
        harness.calls.includes('stop-debugging') &&
        harness.closeRequests() >= 1,
      'the release reaching the wait for the report check',
      1_000,
    )
    // A release that removed the folder at once would finish this I/O before the reads below do; three reads in turn give it that chance.
    let reportKeptDuringCheck = true
    for (let read = 0; read < 3; read++)
      reportKeptDuringCheck &&= await stat(harness.launch.report.file).then(
        () => true,
        () => false,
      )
    finishRead()
    const result = await completing
    await stopping

    // Assert
    assert.equal(reportKeptDuringCheck, true)
    assert.equal(result.exitCode, 0)
    assert.equal(
      await stat(harness.launch.report.file).then(
        () => true,
        () => false,
      ),
      false,
    )
  } finally {
    finishRead()
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a passing test's result when a stop lands while the final continuation checks Vitest's report: the result is returned although the stop disposed the output terminal; fails_when=the end of the check reveals the terminal the stop disposed, so the continuation fails and the run seals partial without its result; why_new=the stop-during-check test's terminal stand-in reveals after its release, and the real terminal refuses (Step 9 pass 2 red team, EN5, AC19); seam=the report check is held by the test; no_claim=the service's seal (service tests) and VS Code's terminal
test('a stop while the report is being checked keeps the passing result although it released the output terminal', async () => {
  // Arrange
  let finishRead!: () => void
  const reportRead = new Promise<void>((resolve) => {
    finishRead = resolve
  })
  const harness = await nodeRunHarness({
    reportRead,
    outputRefusesOnceClosed: true,
  })
  try {
    await harness.run.prepare()
    await writeFile(harness.launch.report.file, '{}')
    const completing = harness.run.complete()
    await waitUntil(
      () => harness.calls.includes('verify'),
      'the report check',
      1_000,
    )

    // Act
    const stopping = harness.run.stop()
    // Gate: the release has stopped the session (and so disposed the terminal) before the check ends, not by microtask order.
    await waitUntil(
      () => harness.calls.includes('stop-debugging'),
      'the release stopping the debug session',
      1_000,
    )
    finishRead()
    const outcome = await completing.then(
      (result) => result.exitCode,
      (error: unknown) => (error instanceof Error ? error.message : 'failed'),
    )
    await stopping

    // Assert
    assert.equal(outcome, 0)
  } finally {
    finishRead()
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a passing test's result when the learner closes the test output tab while the final continuation checks Vitest's report: the result is returned although the closed tab aborted the run; fails_when=the end of the check reveals the tab the learner closed, so the continuation fails and the run seals partial without its result; why_new=the stop-during-check test closes the tab by a release only, and a learner's close aborts the run without one (Step 9 pass 3 red team, the sibling of F62); seam=the report check is held by the test; no_claim=VS Code's terminal (a stand-in that refuses a reveal once closed)
test('closing the test output tab while the report is being checked keeps the passing result', async () => {
  // Arrange
  let finishRead!: () => void
  const reportRead = new Promise<void>((resolve) => {
    finishRead = resolve
  })
  const harness = await nodeRunHarness({
    reportRead,
    outputRefusesOnceClosed: true,
  })
  try {
    await harness.run.prepare()
    await writeFile(harness.launch.report.file, '{}')
    const completing = harness.run.complete()
    await waitUntil(
      () => harness.calls.includes('verify'),
      'the report check',
      1_000,
    )

    // Act
    harness.closeOutputAsLearner()
    finishRead()
    const outcome = await completing.then(
      (result) => result.exitCode,
      (error: unknown) => (error instanceof Error ? error.message : 'failed'),
    )

    // Assert
    assert.equal(outcome, 0)
  } finally {
    finishRead()
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a cited test that ends before its first declared stop fails at once with the exit code and the testTitles hint', async () => {
  // Arrange
  const harness = await nodeRunHarness({ exitAfterEntry: true })
  try {
    const startedAt = performance.now()

    // Act
    const preparing = harness.run.prepare()

    // Assert
    await assert.rejects(
      preparing,
      /exited with code 0 before declared stop 1.*testTitles.*codebook:\/\/help\/node-test/s,
    )
    assert.ok(
      performance.now() - startedAt < 5_000,
      'the ended session fails the run instead of waiting for the attach deadline',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a test that ends before its first declared stop being told that the first stop is reached when the test runs its line, with no previous stop it cannot have; fails_when=the sentence for stop 1 says a stop is reached only when the test runs its line after the previous stop, as at 95b155d8, which misleads the agent about a stop that has no previous one; why_new=hosted CodeRabbit outside-diff finding on PR #131 at 95b155d8; seam=the fake process exits after the entry pause; no_claim=the real test process and js-debug
test('a test that ends before its first declared stop is told how the first stop is reached, with no previous stop', async () => {
  // Arrange
  const harness = await nodeRunHarness({ exitAfterEntry: true })
  try {
    // Act
    const failure = await harness.run.prepare().then(
      () => undefined,
      (error: unknown) => error,
    )

    // Assert: the module runs in its own context, so its error is read by its message.
    assert.equal(
      (failure as { message?: unknown } | undefined)?.message,
      'Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. If Vitest skipped the cited test, check that testTitles names it exactly; see codebook://help/node-test.',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a continuation whose test ends before the next declared stop naming the exit, the stop it did not reach and the stop order, so the agent can tell a stop declared on a line the test ran earlier; fails_when=the continuation fails with the generic message that the debugger session ended, as at 1b2dcfa7, so the agent cannot tell why stop 2 never came; why_new=Cycle 0054 task 1 (N53-F1: N53's VS Code run declared stop 2 on a line the test ran before stop 1); seam=the fake session ends and the fake process exits with code 0 on the continuation from stop 1; no_claim=the real test process and js-debug (N54 native check)
test('a test that exits before its next declared stop names the exit, the stop and the stop order', async () => {
  // Arrange
  const harness = await nodeRunHarness({ declaredStops: 2, exitAfterStop: 1 })
  try {
    await harness.run.prepare()

    // Act
    const failure = await harness.run.advance().then(
      () => undefined,
      (error: unknown) => error,
    )

    // Assert: the module runs in its own context, so its error is read by its message.
    assert.equal(
      (failure as { message?: unknown } | undefined)?.message,
      'Owned Node test exited with code 0 before declared stop 2. A declared stop is reached only when the test runs its line after the previous stop; its output is in the Codebook test output. If Vitest skipped the cited test, check that testTitles names it exactly; see codebook://help/node-test.',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Cycle 0045 (AD-12, C-L2): red while a failed release of the listing reached nobody.
test('a Vitest listing whose process group could not be released is journaled by the run with the group, the folder it left and the reason', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    listingNotReleased: {
      processGroup: 4141,
      directory: '/tmp/codebook-vitest-list-left',
      reason: 'Error: Timed out waiting for Vitest listing process group exit',
    },
  })
  try {
    // Act
    await harness.run.prepare()
    // Assert
    assert.deepEqual(
      harness.events.filter(
        (event) => event.type === 'node-test.vitest-listing-not-released',
      ),
      [
        {
          type: 'node-test.vitest-listing-not-released',
          detail: {
            processGroup: 4141,
            directory: '/tmp/codebook-vitest-list-left',
            reason:
              'Error: Timed out waiting for Vitest listing process group exit',
          },
        },
      ],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a node-test run that Vitest itself ends before its first stop (the cited-test listing fails or times out, or the test exits before stop 1) ending with RUNTIME_FAILED and a recovery for a test run, not the browser-click wording; fails_when=the recovery still says to read the terminal reason and not retry the click, or omits fixing Vitest's error in the Vitest root and starting anew deliberately; why_new=Cycle 0067 F5 (native VS Code run with an unresolvable jsdom); seam=a stand-in listing that fails or times out and a fake process that exits after the entry pause; no_claim=a real Vitest or the service's sanitizing of the text (service tests)
test('a node-test run that Vitest ends before its first stop reports a recovery for a test run, not the click wording', async () => {
  // Arrange
  const listingExit = new RunnerListingFailedError(
    "Vitest could not list the cited test file (exit code 1): MISSING DEPENDENCY Cannot find dependency 'jsdom'",
  )
  const listingDeadline = new RunnerListingDeadlineError(
    'Vitest did not list the cited test file within 300 seconds.',
  )
  const described = async (
    options: Parameters<typeof nodeRunHarness>[0],
  ): Promise<unknown> => {
    const harness = await nodeRunHarness(options)
    try {
      const failure = await harness.run.prepare().then(
        () => undefined,
        (error: unknown) => error,
      )
      const described = (
        failure as { describe?: () => object } | undefined
      )?.describe?.()
      const cause = (failure as { cause?: unknown } | undefined)?.cause
      return cause === undefined
        ? described
        : { ...described, originalCause: String(cause) }
    } finally {
      await harness.run.stop()
      await harness.cleanup()
    }
  }
  const recovery =
    "Vitest itself ended the run before the test's first stop; no stop was recorded and no learning was saved. Read the cause for Vitest's own error (after launch it is also in the Codebook test output) and fix what it names in the test's Vitest root, for example install the missing dependency, correct the config, or make testTitles name the cited test exactly. Then start a new run deliberately with a new key; never retry automatically."
  const earlyExitMessage =
    'Owned Node test exited with code 0 before declared stop 1. The first declared stop is reached only when the test runs its line; its output is in the Codebook test output. If Vitest skipped the cited test, check that testTitles names it exactly; see codebook://help/node-test.'

  // Act
  const listingFailed = await described({ listingFailure: listingExit })
  const listingTimedOut = await described({ listingFailure: listingDeadline })
  const exitedBeforeStop = await described({ exitAfterEntry: true })

  // Assert
  assert.deepEqual(listingFailed, {
    code: 'RUNTIME_FAILED',
    message:
      'The node-test run ended before its first stop: Vitest could not list the cited test file.',
    cause:
      "Vitest could not list the cited test file (exit code 1): MISSING DEPENDENCY Cannot find dependency 'jsdom'",
    recovery,
    docs: 'codebook://help/errors/RUNTIME_FAILED',
  })
  assert.deepEqual(listingTimedOut, {
    code: 'RUNTIME_FAILED',
    message:
      'The node-test run ended before its first stop: Vitest did not list the cited test file in time.',
    cause: 'Vitest did not list the cited test file within 300 seconds.',
    recovery,
    docs: 'codebook://help/errors/RUNTIME_FAILED',
  })
  assert.deepEqual(exitedBeforeStop, {
    code: 'RUNTIME_FAILED',
    message: earlyExitMessage,
    cause: `${earlyExitMessage} Original error: Owned Node debugger session terminated or was cancelled.`,
    originalCause:
      'Error: Owned Node debugger session terminated or was cancelled.',
    recovery,
    docs: 'codebook://help/errors/RUNTIME_FAILED',
  })
})

// Value: protects=a test ended by a signal before its next declared stop being named by that signal and the stop it did not reach; fails_when=the signal branch of the early-exit sentence names a code or drops the stop number; why_new=Cycle 0054 hosted CodeRabbit review (the fixture's exit was always code 0, so the signal branch had no test); seam=the harness reports the process's exit with exitCode null and SIGKILL; no_claim=which signal a real run receives
test('a test that a signal ended before its next declared stop names the signal and the stop', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    declaredStops: 2,
    exitAfterStop: 1,
    exitCode: null,
    exitSignal: 'SIGKILL',
  })
  try {
    await harness.run.prepare()

    // Act
    const failure = await harness.run.advance().then(
      () => undefined,
      (error: unknown) => error,
    )

    // Assert
    assert.match(
      (failure as { message?: string } | undefined)?.message ?? '',
      /^Owned Node test exited with signal SIGKILL before declared stop 2\. /,
    )
  } finally {
    await harness.run.stop().catch(() => undefined)
    await harness.cleanup()
  }
})

// Value: protects=a continuation refused before Codebook asks the test to run on keeping its own words, though the learner ended the session and the test exited; fails_when=the refusal is reworded as the test exiting before the next declared stop, which blames the stop order for the learner's action; why_new=Cycle 0054 /ship Step 9 red team (advance explained every failure); seam=the harness ends the session as the learner's Stop would; no_claim=how a real Stop ends the debuggee
test('a continuation refused before the test runs on keeps its own words after the learner stopped the session', async () => {
  // Arrange
  const harness = await nodeRunHarness({ declaredStops: 2 })
  try {
    await harness.run.prepare()
    harness.endSessionAsLearner()

    // Act
    const refusal = await harness.run.advance().then(
      () => 'advanced',
      (error: unknown) => String(error),
    )

    // Assert
    assert.equal(
      refusal,
      'Error: Owned Node debugger session terminated or was cancelled.',
    )
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 1)
  } finally {
    await harness.run.stop().catch(() => undefined)
    await harness.cleanup()
  }
})

// Value: protects=the attach budget starting after the launch's Vitest listings, which each have their own deadline, so a slow root and package listing do not use up the time the attach needs; fails_when=the listings share the attach budget and a launch whose listings outlast it fails with a bare timeout before the debugger attaches; why_new=Cycle 0054 /ship Step 9 red team (the root claim asked again at launch adds a third listing); seam=a stand-in listing that takes longer than the budget; no_claim=the real listing deadline (listVitestTestFiles tests)
test('a launch whose Vitest listings take longer than the attach budget still attaches and reaches its first stop', async () => {
  // Arrange
  const harness = await nodeRunHarness({ budgetMs: 300, launchListingMs: 500 })
  try {
    // Act
    const stop = await harness.run.prepare()

    // Assert
    assert.equal(stop.frame.line, 1)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a continuation whose next stop was reached keeping the capture's own error when the session ends while that stop's values are read; fails_when=the capture failure is reworded as the test exiting before the stop it reached; why_new=Cycle 0054 /ship Step 11 (Codex adversarial and structured review: frame-checked exact, then reported as not reached); seam=the inspection stand-in ends the session during the second stop's capture; no_claim=which capture request fails in a real session
test('a continuation whose next stop was reached keeps the capture error when the session ends while it is captured', async () => {
  // Arrange
  let inspections = 0
  const harness: Awaited<ReturnType<typeof nodeRunHarness>> =
    await nodeRunHarness({
      declaredStops: 2,
      duringInspection: async () => {
        inspections += 1
        if (inspections === 2) harness.endSessionAsLearner()
      },
    })
  try {
    await harness.run.prepare()

    // Act
    const failure = await harness.run.advance().then(
      () => 'advanced',
      (error: unknown) => String(error),
    )

    // Assert
    assert.equal(
      failure,
      'Error: Owned Node debugger session terminated or was cancelled.',
    )
  } finally {
    await harness.run.stop().catch(() => undefined)
    await harness.cleanup()
  }
})

// Value: protects=a preparation that fails after its first stop was captured keeping its own error, though the test process has exited by then; fails_when=the failure is reworded as the test exiting before declared stop 1, which it reached; why_new=Cycle 0054 /ship Step 7 (the guard moved from explainEarlyExit into prepare had no test); seam=the output tab stand-in ends the session and fails at the first reveal; no_claim=which later step fails in a real run
test('a preparation that fails after its first stop was captured keeps its own error rather than naming an early exit', async () => {
  // Arrange
  const harness = await nodeRunHarness({ endsWhileFirstStopIsRevealed: true })
  try {
    // Act
    const failure = await harness.run.prepare().then(
      () => undefined,
      (error: unknown) => error,
    )

    // Assert
    assert.equal(
      (failure as { message?: unknown } | undefined)?.message,
      'Owned Node test output tab could not be shown.',
    )
  } finally {
    await harness.run.stop().catch(() => undefined)
    await harness.cleanup()
  }
})

// Value: protects=a failed listing release reaching the launch's own listing callback beside the run's journal, so the root claim asked again at launch refuses a clean failure whose process group may still run instead of reading it as listing-failed; fails_when=the run's listing keeps the failure to itself; why_new=Cycle 0054 task 2 (CR-OD1); seam=the launch stand-in asks for the listing with its own callback; no_claim=the launch's refusal itself (nodeTestVitestRootLaunch tests)
test('a Vitest listing whose release failed is told to the launch that asked for it as well as journaled by the run', async () => {
  // Arrange
  const failure: RunnerListingReleaseFailure = {
    processGroup: 4141,
    directory: '/tmp/codebook-vitest-list-left',
    reason: 'Error: kill EPERM',
  }
  const harness = await nodeRunHarness({ listingNotReleased: failure })
  try {
    // Act
    await harness.run.prepare()

    // Assert
    assert.deepEqual(
      {
        heardByLaunch: harness.releaseFailuresHeardByLaunch(),
        journaled: harness.events
          .filter(
            (event) => event.type === 'node-test.vitest-listing-not-released',
          )
          .map((event) => event.detail),
      },
      { heardByLaunch: [failure], journaled: [failure] },
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a Vitest listing whose process group could not be confirmed as ended staying the run's to release: the run's release fails while the listing's retry fails, and a later release runs the retry again and succeeds; fails_when=the run releases without the listing, so its stop succeeds and a next run can start beside a listing member that may still run; why_new=Cycle 0053 /ship Step 11 (Codex adversarial review: a listing that was not released was named but owned by nobody); seam=the listing hands the run a retry that fails once; no_claim=the real retry's signals (listVitestTestFiles tests)
test("a run's release fails while its unreleased Vitest listing cannot be released, and a later release releases it", async () => {
  // Arrange
  let retries = 0
  const harness = await nodeRunHarness({
    listingNotReleased: {
      processGroup: 4141,
      directory: '/tmp/codebook-vitest-list-left',
      reason: 'Error: kill EPERM',
    },
    listingRelease: async () => {
      retries++
      if (retries === 1)
        throw new Error(
          "Codebook still could not confirm that the Vitest listing's process group 4141 ended (Error: kill EPERM), so a process of that group may still run, and its folder /tmp/codebook-vitest-list-left is kept. Stop the run again.",
        )
    },
  })
  try {
    await harness.run.prepare()

    // Act
    const firstStop = await harness.run.stop().then(
      () => undefined,
      (error: unknown) => error,
    )
    const secondStop = await harness.run.stop().then(
      () => undefined,
      (error: unknown) => error,
    )

    // Assert
    assert.ok(firstStop instanceof Error)
    assert.equal(
      firstStop.message,
      "Codebook still could not confirm that the Vitest listing's process group 4141 ended (Error: kill EPERM), so a process of that group may still run, and its folder /tmp/codebook-vitest-list-left is kept. Stop the run again.",
    )
    assert.equal(secondStop, undefined)
    assert.equal(retries, 2)
  } finally {
    await harness.run.stop().catch(() => undefined)
    await harness.cleanup()
  }
})

test('releasing a run removes its private Vitest report folder', async () => {
  // Arrange
  const harness = await nodeRunHarness()
  await harness.run.prepare()

  // Act
  await harness.run.stop()

  // Assert
  await assert.rejects(stat(harness.reportDirectory), { code: 'ENOENT' })
  await harness.cleanup()
})

// Value: protects=a Node test run whose release failed once (its process group outlived the signal) being released by the next stop, so the service can mark the run stopped and admit the next codebook_start; fails_when=the run keeps the rejected release and answers every later stop with it without asking the process again, so the run is never stopped and every codebook_start answers BUSY until a reload; why_new=Cycle 0047 row 40 (P3RT18); seam=the owned test process's close, which fails the first time; no_claim=a real process group that outlives SIGKILL
test('a Node test run whose release failed once is released by the next stop, which asks the test process again', async () => {
  // Arrange: the first release of the owned test process fails.
  const harness = await nodeRunHarness({ closeFailures: 1 })
  try {
    await harness.run.prepare()
    const firstStop = await harness.run.stop().then(
      () => 'released',
      (error: unknown) => String(error),
    )

    // Act
    const secondStop = await harness.run.stop().then(
      () => 'released',
      (error: unknown) => String(error),
    )

    // Assert
    assert.deepEqual(
      { firstStop, secondStop, closeRequests: harness.closeRequests() },
      {
        firstStop: 'Error: process group still running (close 1)',
        secondStop: 'released',
        closeRequests: 2,
      },
    )
  } finally {
    await harness.cleanup()
  }
})

// Value: protects=the owned test's pause after a release that failed: the run is being released, and nothing resumes, steps or re-arms the test the service is about to stop; fails_when=advance() runs after a failed release, which retires the captured breakpoint, arms the next one and continues the test while its release waits to be run again (row 40's guard dropped); why_new=Cycle 0047 row 95 (TEST-2): the guard of row 40 had no test that a refused continuation stays refused; seam=the owned test process's close, which fails the first time
test('after a failed release of a Node test run, Codebook refuses to advance it to its next declared stop and arms, retires and continues nothing', async () => {
  // Arrange: a run with a next declared stop, whose first release of the owned test process fails.
  const harness = await nodeRunHarness({ declaredStops: 2, closeFailures: 1 })
  try {
    await harness.run.prepare()
    const failedRelease = await harness.run.stop().then(
      () => 'released',
      (error: unknown) => String(error),
    )
    const callsBefore = harness.calls.length

    // Act
    const advance = await harness.run.advance().then(
      () => 'advanced',
      (error: unknown) => String(error),
    )

    // Assert
    assert.deepEqual(
      {
        failedRelease,
        advance,
        callsAfterTheRelease: harness.calls.slice(callsBefore),
      },
      {
        failedRelease: 'Error: process group still running (close 1)',
        advance:
          'Error: Node test has no next declared source stop to capture.',
        callsAfterTheRelease: [],
      },
    )
  } finally {
    await harness.run.stop().catch(() => undefined)
    await harness.cleanup()
  }
})

// Value: protects=the owned test's final pause after a release that failed: the run is being released, and Codebook does not continue the test to its end and check its result while its release waits to be run again; fails_when=complete() runs after a failed release and fails with the abort of the release ("This operation was aborted") instead of its refusal, or continues the paused test (row 40's guard dropped); why_new=Cycle 0047 row 95 (TEST-2): the guard of row 40 had no test that a refused finish stays refused; seam=the owned test process's close, which fails the first time
test('after a failed release of a Node test run, Codebook refuses to finish it and continues nothing', async () => {
  // Arrange: a run at its last declared stop, whose first release of the owned test process fails.
  const harness = await nodeRunHarness({ declaredStops: 1, closeFailures: 1 })
  try {
    await harness.run.prepare()
    const failedRelease = await harness.run.stop().then(
      () => 'released',
      (error: unknown) => String(error),
    )
    const callsBefore = harness.calls.length

    // Act
    const finish = await harness.run.complete().then(
      () => 'finished',
      (error: unknown) => String(error),
    )

    // Assert
    assert.deepEqual(
      {
        failedRelease,
        finish,
        callsAfterTheRelease: harness.calls.slice(callsBefore),
      },
      {
        failedRelease: 'Error: process group still running (close 1)',
        finish: 'Error: Node test has no final owned source pause to continue.',
        callsAfterTheRelease: [],
      },
    )
  } finally {
    await harness.run.stop().catch(() => undefined)
    await harness.cleanup()
  }
})

// Value: protects=the release of a Node test run whose first release failed at the owned test process after its debug session was stopped, when that session then ends and the editor drops it (VS Code 1.120 to 1.142 drop an ended session when a newer session of its name starts); fails_when=the retry stops every session the first attempt stopped again, the editor refuses the one it no longer lists with "debug session not found", every retry fails, and every codebook_start answers BUSY until a reload (row 40 back); why_new=Cycle 0047 row 96 (ADV-4 = CORE-4); seam=the editor's stop of a debug session, which refuses a session it no longer lists, and the owned test process's close, which fails the first time
test('a Node test run whose release failed at its test process after its debug session was stopped is released by the next stop without stopping that session again, after the editor dropped it', async () => {
  // Arrange: the first release stops the session and then fails at the owned test process; the session then ends and the editor drops it.
  const harness = await nodeRunHarness({ closeFailures: 1 })
  try {
    await harness.run.prepare()
    const firstStop = await harness.run.stop().then(
      () => 'released',
      (error: unknown) => String(error),
    )
    harness.endSessionAndDropIt()

    // Act
    const secondStop = await harness.run.stop().then(
      () => 'released',
      (error: unknown) => String(error),
    )

    // Assert
    assert.deepEqual(
      {
        firstStop,
        secondStop,
        stopRequests: harness.stopRequests(),
        closeRequests: harness.closeRequests(),
      },
      {
        firstStop: 'Error: process group still running (close 1)',
        secondStop: 'released',
        stopRequests: 1,
        closeRequests: 2,
      },
    )
  } finally {
    await harness.cleanup()
  }
})

// Value: protects=the release of a Node test run whose debug session the editor could not stop at the first release (the adapter did not answer), when that session ends afterwards and the editor drops it; fails_when=the run stops watching for ended sessions at its first failed release, so the retry stops the ended session, the editor refuses it with "debug session not found", every retry fails, and every codebook_start answers BUSY until a reload (row 40 back); why_new=Cycle 0047 row 96 (ADV-4 = CORE-4); seam=the editor's stop of a debug session, which fails the first time and refuses a session it no longer lists, and its end of the session, which reaches only a listener still registered
test('a Node test run whose debug session could not be stopped at the first release, and which ends afterwards, is released by the next stop without stopping the ended session', async () => {
  // Arrange: the first release cannot stop the session; the session then ends and the editor drops it.
  const harness = await nodeRunHarness({ stopFailures: 1 })
  try {
    await harness.run.prepare()
    const firstStop = await harness.run.stop().then(
      () => 'released',
      (error: unknown) => String(error),
    )
    harness.endSessionAndDropIt()

    // Act
    const secondStop = await harness.run.stop().then(
      () => 'released',
      (error: unknown) => String(error),
    )

    // Assert
    assert.deepEqual(
      {
        firstStop,
        secondStop,
        stopRequests: harness.stopRequests(),
        closeRequests: harness.closeRequests(),
      },
      {
        firstStop:
          'Error: the debug adapter did not answer the terminate request (stop 1)',
        secondStop: 'released',
        stopRequests: 1,
        closeRequests: 2,
      },
    )
  } finally {
    await harness.cleanup()
  }
})

// Value: protects=the release of a Node test run whose first release failed at the owned test process while that process still ran and started a child debug session afterwards (js-debug starts one for each child process); fails_when=the run stops hearing of new debug sessions at its first failed release, so the retry cannot stop the child session, which keeps running under the debugger after the run is reported released; why_new=Cycle 0048 task 23 (S11-N17c); seam=the editor's debug adapter tracker factory, which hears of a new session only while it is registered, and the owned test process's close, which fails the first time; no_claim=a real js-debug child session
test('a Node test run whose release failed at its test process stops a child debug session that started after the failure at the next stop', async () => {
  // Arrange: the first release fails at the owned test process; the process then starts a child debug session.
  const harness = await nodeRunHarness({ closeFailures: 1 })
  try {
    await harness.run.prepare()
    const firstStop = await harness.run.stop().then(
      () => 'released',
      (error: unknown) => String(error),
    )
    await harness.startChildSession()

    // Act
    const secondStop = await harness.run.stop().then(
      () => 'released',
      (error: unknown) => String(error),
    )

    // Assert: the first stop asked for the owned session; the second asked for the owned one again (its release failed) and for the child session that started later, by its id.
    assert.deepEqual(
      {
        firstStop,
        secondStop,
        stopRequests: harness.stopRequests(),
        stoppedSessionIds: harness.stoppedSessionIds(),
      },
      {
        firstStop: 'Error: process group still running (close 1)',
        secondStop: 'released',
        stopRequests: 3,
        stoppedSessionIds: [
          'owned-node-root-session',
          'owned-node-session',
          'owned-node-root-session',
          'owned-node-session',
          'owned-node-child-session',
        ],
      },
    )
  } finally {
    await harness.cleanup()
  }
})

test('a learner breakpoint earlier in the declared source holds the run until the learner continues, without failing or being resumed by Codebook', async () => {
  // Arrange: the learner's own breakpoint on line 5 of the cited source pauses the test before Codebook's stop on line 1.
  const harness = await nodeRunHarness({
    firstPause: { line: 5, hitBreakpointIds: [LEARNER_BREAKPOINT_ID] },
  })
  try {
    // Act
    const preparing = harness.run.prepare()
    await waitUntil(
      () =>
        harness.events.some(
          (event) => event.type === 'node-test.learner-paused',
        ),
      'learner pause event',
      2_000,
    )
    harness.learnerContinues()
    const stop = await preparing

    // Assert
    assert.equal(stop.frame.line, 1)
    // Event details are created inside the loaded module's context, so compare their JSON form.
    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          harness.events
            .filter((event) => event.type === 'node-test.learner-paused')
            .map((event) => event.detail),
        ),
      ),
      [
        {
          index: 0,
          path: 'theme.ts',
          line: 5,
          column: 14,
          reason: 'breakpoint',
        },
      ],
    )
    assert.equal(
      harness.calls.filter((call) => call === 'continue').length,
      1,
      'Codebook resumed only its own entry pause',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a test held at a learner pause longer than the stop budget still reaches its declared stop after the learner continues', async () => {
  // Arrange: a 300 ms budget; a learner breakpoint in another file holds the test for 700 ms, then the test runs 150 ms more to the declared stop.
  const harness = await nodeRunHarness({
    budgetMs: 300,
    firstPause: {
      line: 3,
      file: 'helper.ts',
      hitBreakpointIds: [LEARNER_BREAKPOINT_ID],
    },
  })
  try {
    // Act
    const preparing = harness.run.prepare()
    await waitUntil(
      () =>
        harness.events.some(
          (event) => event.type === 'node-test.learner-paused',
        ),
      'learner pause event',
      2_000,
    )
    await new Promise((resolve) => setTimeout(resolve, 700))
    harness.learnerContinues(150)
    const stop = await preparing

    // Assert
    assert.equal(stop.frame.line, 1)
    assert.equal(
      harness.calls.filter((call) => call === 'continue').length,
      1,
      'Codebook never resumed the learner pause',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test('a declared stop that a freely running test never reaches still fails at the stop budget', async () => {
  // Arrange
  const harness = await nodeRunHarness({ budgetMs: 300, neverReachStop: true })
  try {
    const startedAt = performance.now()

    // Act
    const preparing = harness.run.prepare()

    // Assert
    await assert.rejects(
      preparing,
      /^Error: The test ran for 0\.3 seconds, its pauses left out, without reaching theme\.ts:1\.$/,
    )
    assert.ok(
      performance.now() - startedAt < 5_000,
      'the running test is bounded by the stop budget',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

test("Codebook's own breakpoint reported hit elsewhere in the declared source still fails at once as a moved stop", async () => {
  // Arrange: the adapter reports the owned breakpoint id for a pause on line 5 instead of the declared line 1.
  const harness = await nodeRunHarness({
    firstPause: { line: 5, hitBreakpointIds: [OWNED_BREAKPOINT_ID] },
  })
  try {
    // Act
    const preparing = harness.run.prepare()

    // Assert
    await assert.rejects(preparing, /stopped at 5:14 instead of declared 1:14/)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

for (const { acknowledged, refusal } of [
  {
    acknowledged: 'verified',
    refusal: /Declared breakpoint 1:14 is bound at 2:1; /,
  },
  {
    acknowledged: 'pending',
    refusal: /Selected adapter did not acknowledge the breakpoint registration/,
  },
] as const)
  test(`a Node test's first stop whose registration the debugger acknowledges as ${acknowledged} on another line is refused before the test continues`, async () => {
    // Arrange: the stop is declared at 1:14 and the adapter answers 2:1.
    const harness = await nodeRunHarness({
      acknowledgements: [
        { verified: acknowledged === 'verified', line: 2, column: 1 },
      ],
    })
    try {
      // Act / Assert
      await assert.rejects(harness.run.prepare(), refusal)
      assert.equal(
        harness.calls.filter((call) => call === 'continue').length,
        0,
      )
    } finally {
      await harness.run.stop()
      await harness.cleanup()
    }
  })

test('a Node test stop whose pending registration names no column yet is accepted and reaches its declared stop', async () => {
  // Arrange: a lazily loaded module: the adapter acknowledges the breakpoint as pending without a position.
  const harness = await nodeRunHarness({
    acknowledgements: [{ verified: false }],
  })
  try {
    // Act
    const stop = await harness.run.prepare()
    // Assert
    assert.equal(stop.source.line, 1)
    assert.equal(stop.source.column, 14)
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 1)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Protects from: one wrong line ending a test that stands at an earlier stop, or a pending reply taken as accepted, so the other line is found only one resume later (the learner was asked again for a new run, Cycle 0204).
test('a second Node test stop answered as pending and then bound on another line leaves the test at its first stop, and the run lists it with both positions', async () => {
  // Arrange: the first stop is acknowledged at its declared 1:14; the next one is answered pending without a position and is bound at 2:1.
  const harness = await nodeRunHarness({
    declaredStops: 2,
    acknowledgements: [
      { verified: true, line: 1, column: 14 },
      { verified: false },
    ],
    bindingReportedLater: { verified: true, line: 2, column: 1 },
  })
  try {
    await harness.run.prepare()

    // Act
    const next = await harness.run.advance()

    // Assert
    assert.equal(next, undefined)
    assert.deepEqual(structuredClone(harness.run.stopsNotReached), [
      {
        declaredIndex: 1,
        stop: 'theme.ts:1',
        reason:
          'The debugger could not place this stop, so the run went on without it. Declared breakpoint 1:14 is bound at 2:1; this stop is captured only in its own statement, so declare 2:1 or another statement.',
      },
    ])
    // Only the continuation from the entry pause to the first stop was sent.
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 1)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Protects from: a test that ends at its first stop because the second is on a line the debugger moves, although the third could be reached.
test('a test goes on to the stop after the one the debugger cannot place, and that stop names the one left out', async () => {
  // Arrange: the second stop, armed while the test is paused, is answered at 2:1; the first and the third are bound at their declared 1:14.
  const harness = await nodeRunHarness({
    declaredStops: 3,
    acknowledgements: [
      { verified: true, line: 1, column: 14 },
      { verified: true, line: 2, column: 1 },
      { verified: true, line: 1, column: 14 },
    ],
  })
  const leftOut = {
    declaredIndex: 1,
    stop: 'theme.ts:1',
    reason:
      'The debugger could not place this stop, so the run went on without it. Declared breakpoint 1:14 is bound at 2:1; this stop is captured only in its own statement, so declare 2:1 or another statement.',
  }
  try {
    const first = await harness.run.prepare()

    // Act
    const next = await harness.run.advance()

    // Assert
    assert.equal(first.stopsNotReached, undefined)
    assert.equal(next?.index, 2)
    assert.deepEqual(structuredClone(next?.stopsNotReached), [leftOut])
    assert.deepEqual(structuredClone(harness.run.stopsNotReached), [leftOut])
    assert.equal(harness.run.hasNextStop(), false)
    // One continuation led from the entry pause to the first stop and one to the third.
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 2)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Protects from: a test that can never end because its last stop has no place, or a result that hides the stop it has no pause for.
test('a test whose last stop the debugger cannot place runs to its result, which names that stop', async () => {
  // Arrange: the last stop, armed while the test is paused, is answered at 2:1.
  const harness = await nodeRunHarness({
    declaredStops: 2,
    acknowledgements: [
      { verified: true, line: 1, column: 14 },
      { verified: true, line: 2, column: 1 },
    ],
  })
  try {
    await harness.run.prepare()
    const next = await harness.run.advance()

    // Act
    const result = await harness.run.complete()

    // Assert
    assert.equal(next, undefined)
    assert.equal(result.exitCode, 0)
    assert.deepEqual(
      structuredClone(result.stopsNotReached)?.map(
        ({ declaredIndex }) => declaredIndex,
      ),
      [1],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Protects from: a run that offers a pause it no longer holds, because the breakpoint it could not place could not be removed either.
test('a next stop that can neither be placed nor removed ends the run with the placement’s refusal', async () => {
  // Arrange: the second stop is answered at 2:1, and the learner continues the test by hand while its breakpoint is removed.
  let retirements = 0
  const harness = await nodeRunHarness({
    declaredStops: 2,
    acknowledgements: [
      { verified: true, line: 1, column: 14 },
      { verified: true, line: 2, column: 1 },
    ],
    duringRetire: () => {
      retirements += 1
      // The first retirement is the first stop's own; the second is the one that could not be placed.
      if (retirements === 2) harness.requestResume('continue')
    },
  })
  try {
    await harness.run.prepare()

    // Act
    const refusal = await harness.run.advance().then(
      () => 'advanced',
      (error: unknown) => String(error),
    )

    // Assert
    assert.equal(
      refusal,
      'Error: Declared breakpoint 1:14 is bound at 2:1; this stop is captured only in its own statement, so declare 2:1 or another statement.',
    )
    assert.deepEqual(structuredClone(harness.run.stopsNotReached), [])
    await assert.rejects(
      harness.run.advance(),
      /Node test has no next declared source stop to capture/,
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Cycle 0045 (CR-7): red while the read of the next stop's bound place took no cancellation: an adapter that never answered it held the continuation after the run was stopped.
// Value: protects=a run cancelled while the adapter never answers the breakpoint read ending at once; fails_when=the continuation stays held by an unanswered read after the stop; why_new=Cycle 0045 (CR-7); seam=an adapter whose read never answers; no_claim=a real debug adapter
test('a run cancelled while the adapter does not answer the breakpoint read ends at once', async () => {
  // Arrange: the first stop is acknowledged at its declared 1:14; the next one is answered pending, and the adapter never says where it is bound.
  const harness = await nodeRunHarness({
    declaredStops: 2,
    acknowledgements: [
      { verified: true, line: 1, column: 14 },
      { verified: false },
    ],
    bindingReadUnanswered: true,
  })
  try {
    await harness.run.prepare()
    const advancing = harness.run.advance().then(
      () => 'advanced',
      (error: unknown) => String(error),
    )
    // Bounded: a run that never asks where its breakpoint is bound fails this test instead of hanging the file.
    let hasBindingReadStarted = false
    void harness.bindingReadStarted.then(() => {
      hasBindingReadStarted = true
    })
    await waitUntil(
      () => hasBindingReadStarted,
      'the run’s read of its pending breakpoint’s binding',
      2_000,
    )

    // Act
    await harness.run.stop()
    const outcome = await Promise.race([
      advancing,
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('still waiting for the adapter'), 1_000),
      ),
    ])

    // Assert
    assert.equal(outcome, 'Error: Cancelled owned breakpoint binding')
    // Only the continuation from the entry pause to the first stop was sent.
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 1)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=Stop, Save and the next start while the debug adapter never answers the final continue: the stop ends the run instead of waiting for the adapter; fails_when=the final continuation awaits its continue without the run's cancellation, so the release waits on that continuation for good; why_new=/ship Step 11 Codex adversarial review (P1); seam=the harness adapter holds the second continue; no_claim=a real js-debug hang, and the 20 s bound of an answer that never comes while nobody stops the run
test('a stop while the debug adapter never answers the final continue ends the run instead of waiting for the adapter', async () => {
  // Arrange: the first continue leaves the entry pause; the adapter never answers the second, the final continuation's.
  const harness = await nodeRunHarness({
    unansweredRequest: { command: 'continue', nth: 2 },
  })
  try {
    await harness.run.prepare()
    const completing = harness.run.complete().then(
      () => 'completed',
      (error: unknown) => String(error),
    )
    await harness.unansweredRequestStarted

    // Act
    const outcome = await Promise.race([
      harness.run.stop().then(() => 'stopped'),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('still waiting for the adapter'), 1_000),
      ),
    ])

    // Assert
    assert.equal(outcome, 'stopped')
    assert.equal(await completing, 'Error: Cancelled the final continuation')
  } finally {
    // Bounded: a stop that waits for the adapter fails the test above instead of hanging the file here.
    await Promise.race([
      harness.run.stop(),
      new Promise((resolve) => setTimeout(resolve, 1_000)),
    ])
    await harness.cleanup()
  }
})

// Value: protects=a stop while the final continuation re-reads the paused frame of a refreshed pause from an adapter that never answers: the stop ends the run; fails_when=the pause check awaits its stack read without the run's cancellation, so the final continuation and the release wait for good; why_new=the sibling of the final continue's hang (/ship Step 11, Codex P1); seam=the harness adapter holds the stack read after a native stack refresh; no_claim=a real js-debug hang
test('a stop while the debug adapter never answers the paused-frame read of a refreshed pause ends the run', async () => {
  // Arrange: the first stack read finds the declared stop and the second is its call stack; after a native stack refresh the final continuation reads the paused frame again, and the adapter never answers.
  const harness = await nodeRunHarness({
    unansweredRequest: { command: 'stackTrace', nth: 3 },
  })
  try {
    await harness.run.prepare()
    harness.refreshPause()
    const completing = harness.run.complete().then(
      () => 'completed',
      (error: unknown) => String(error),
    )
    await harness.unansweredRequestStarted

    // Act
    const outcome = await Promise.race([
      harness.run.stop().then(() => 'stopped'),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('still waiting for the adapter'), 1_000),
      ),
    ])

    // Assert
    assert.equal(outcome, 'stopped')
    assert.equal(await completing, 'Error: Cancelled the paused frame')
  } finally {
    // Bounded: a stop that waits for the adapter fails the test above instead of hanging the file here.
    await Promise.race([
      harness.run.stop(),
      new Promise((resolve) => setTimeout(resolve, 1_000)),
    ])
    await harness.cleanup()
  }
})

// Value: protects=a stop while the adapter never answers the continue toward the next declared stop: that continuation ends, so the service's stop, which waits for the run's continuation, ends too; fails_when=the continuation awaits its continue without the run's cancellation; why_new=the sibling of the final continue's hang (/ship Step 11, Codex P1 and the Claude adversarial review's finding 5); seam=the harness adapter holds the second continue of a two-stop run; no_claim=the service's own wait for the continuation (nodeTestRunLifecycle tests)
test('a stop while the debug adapter never answers the continue to the next declared stop ends that continuation', async () => {
  // Arrange: the first continue leaves the entry pause; the adapter never answers the second, the continuation from stop 1 toward stop 2.
  const harness = await nodeRunHarness({
    declaredStops: 2,
    unansweredRequest: { command: 'continue', nth: 2 },
  })
  try {
    await harness.run.prepare()
    const advancing = harness.run.advance().then(
      () => 'advanced',
      (error: unknown) => String(error),
    )
    await harness.unansweredRequestStarted

    // Act
    await harness.run.stop()
    const outcome = await Promise.race([
      advancing,
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('still waiting for the adapter'), 1_000),
      ),
    ])

    // Assert
    assert.equal(
      outcome,
      'Error: Cancelled the continuation to the next declared stop',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a stop while the adapter never answers the continue from the entry pause: the preparation ends, so the stop, which waits for it, ends; fails_when=the preparation awaits that continue without the run's cancellation; why_new=the sibling of the final continue's hang (/ship Step 11, Codex P1); seam=the harness adapter holds the first continue; no_claim=a real js-debug hang
test('a stop while the debug adapter never answers the continue from the entry pause ends the preparation', async () => {
  // Arrange: the adapter never answers the first continue, the one that leaves the entry pause.
  const harness = await nodeRunHarness({
    unansweredRequest: { command: 'continue', nth: 1 },
  })
  try {
    const preparing = harness.run.prepare().then(
      () => 'prepared',
      (error: unknown) => String(error),
    )
    await harness.unansweredRequestStarted

    // Act
    const outcome = await Promise.race([
      harness.run.stop().then(() => 'stopped'),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('still waiting for the adapter'), 1_000),
      ),
    ])

    // Assert
    assert.equal(outcome, 'stopped')
    assert.match(await preparing, /Cancelled the entry continuation/)
  } finally {
    // Bounded: a stop that waits for the adapter fails the test above instead of hanging the file here.
    await Promise.race([
      harness.run.stop(),
      new Promise((resolve) => setTimeout(resolve, 1_000)),
    ])
    await harness.cleanup()
  }
})

// Value: protects=a stop while the adapter never answers the stack read that checks whether a pause is the declared stop: the preparation ends, so the stop ends; fails_when=the stop check awaits its stack read without the run's cancellation; why_new=the sibling of the final continue's hang (/ship Step 11, Codex P1); seam=the harness adapter holds the first stack read; no_claim=a real js-debug hang
test('a stop while the debug adapter never answers the stack read of a pause ends the preparation', async () => {
  // Arrange: the test reaches the declared stop, and the adapter never answers the stack read that checks it.
  const harness = await nodeRunHarness({
    unansweredRequest: { command: 'stackTrace', nth: 1 },
  })
  try {
    const preparing = harness.run.prepare().then(
      () => 'prepared',
      (error: unknown) => String(error),
    )
    await harness.unansweredRequestStarted

    // Act
    const outcome = await Promise.race([
      harness.run.stop().then(() => 'stopped'),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('still waiting for the adapter'), 1_000),
      ),
    ])

    // Assert
    assert.equal(outcome, 'stopped')
    assert.match(await preparing, /Cancelled the paused stack/)
  } finally {
    // Bounded: a stop that waits for the adapter fails the test above instead of hanging the file here.
    await Promise.race([
      harness.run.stop(),
      new Promise((resolve) => setTimeout(resolve, 1_000)),
    ])
    await harness.cleanup()
  }
})

// Value: protects=a stop while the adapter never answers the scopes read of the declared stop's frame: the preparation ends, so the stop ends; fails_when=the capture awaits its scopes read without the run's cancellation; why_new=the sibling of the final continue's hang (/ship Step 11, Codex P1 and the Claude adversarial review's finding 5); seam=the harness adapter holds the first scopes read; no_claim=a real js-debug hang
test('a stop while the debug adapter never answers the scopes read of the declared stop ends the preparation', async () => {
  // Arrange: the declared stop is checked, and the adapter never answers the scopes read of its frame.
  const harness = await nodeRunHarness({
    unansweredRequest: { command: 'scopes', nth: 1 },
  })
  try {
    const preparing = harness.run.prepare().then(
      () => 'prepared',
      (error: unknown) => String(error),
    )
    await harness.unansweredRequestStarted

    // Act
    const outcome = await Promise.race([
      harness.run.stop().then(() => 'stopped'),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('still waiting for the adapter'), 1_000),
      ),
    ])

    // Assert
    assert.equal(outcome, 'stopped')
    assert.match(await preparing, /Cancelled the stop's scopes/)
  } finally {
    // Bounded: a stop that waits for the adapter fails the test above instead of hanging the file here.
    await Promise.race([
      harness.run.stop(),
      new Promise((resolve) => setTimeout(resolve, 1_000)),
    ])
    await harness.cleanup()
  }
})

// Value: protects=Stop while the adapter never answers the declared stop's call-stack read, its own request once the pause is the stop, ends the preparation at once, which rejects with that read's cancellation;
// fails_when=that stackTrace request awaits without the run's cancellation, so Stop, Save and the next start wait for the 20 s active bound before the run ends, or the preparation never sends that second stack read, or it ends without that read's cancellation;
// why_new=Cycle 0157 asks for the stop's call stack in its own request after the pause was accepted; the sibling tests hold the 1st and 3rd stack reads; why_changed=/gstack-ship pass 3, final-range CodeRabbit CLI (item 9): both waits are bounded, so a preparation that never sends the second read, or that the Stop leaves waiting, fails its assertion instead of holding the file; seam=none;
// no_claim=a real js-debug hang, and the Bun run's capture, which makes the same request.
test('a stop while the debug adapter never answers the call-stack read of the declared stop ends the preparation', async () => {
  // Arrange: the first stack read finds the declared stop, and the adapter never answers the second, the read of its call stack for the replay.
  const harness = await nodeRunHarness({
    unansweredRequest: { command: 'stackTrace', nth: 2 },
  })
  try {
    const preparing = harness.run.prepare().then(
      () => 'prepared',
      (error: unknown) => `rejected: ${String(error)}`,
    )
    // Bounded: a preparation that never sends the second stack read fails the assertion below instead of holding the file here.
    const callStackRead = await within(
      harness.unansweredRequestStarted.then(() => 'sent'),
      5_000,
    )

    // Act
    const outcome = await Promise.race([
      harness.run.stop().then(() => 'stopped'),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('still waiting for the adapter'), 1_000),
      ),
    ])
    // Bounded: a Stop that leaves the call-stack read waiting fails the assertion below instead of holding the file here.
    const preparation = await within(preparing, 5_000)

    // Assert
    assert.equal(callStackRead, 'sent')
    assert.equal(outcome, 'stopped')
    assert.equal(
      preparation,
      "rejected: Error: Cancelled the stop's call stack",
    )
  } finally {
    // Bounded: a stop that waits for the adapter fails the test above instead of hanging the file here.
    await Promise.race([
      harness.run.stop(),
      new Promise((resolve) => setTimeout(resolve, 1_000)),
    ])
    await harness.cleanup()
  }
})

for (const when of [
  'after the reply',
  'at the binding read',
  'right after the binding read',
] as const)
  // Value: protects=a second stop answered pending and then verified by news on another line is refused before the test continues, with the sentence that names both positions and says the stop is captured only in its own statement; fails_when=the news is missed (the stop ends at its budget) or the refusal names another position or the old wording; why_new=Cycle 0046 (row 130); why_changed=F299: the sentence says the stop is captured only in its own statement (D16), not at its declared position; seam=the fake session's breakpoint news; no_claim=js-debug's own news timing
  // Cycle 0046 (row 130): red while the read of a binding had to name its column and the adapter's news never reached the owned breakpoint: both editors drop the column from the news about a breakpoint requested at column 1, so nothing was refused and the test was resumed towards a stop that could not be captured at its declared position.
  test(`a second Node test stop declared at column 1 that the adapter answers as pending and verifies by news on another line ${when} is left out before the test continues, naming both positions`, async () => {
    // Arrange: both stops are declared at 1:1. The first is acknowledged there; the next one is answered pending and then verified by news at 2:14, and the editor answers its binding without a column.
    const harness = await nodeRunHarness({
      declaredStops: 2,
      declaredColumn: 1,
      acknowledgements: [
        { verified: true, line: 1, column: 1 },
        { verified: false },
      ],
      verifiedByNews: { line: 2, column: 14, when },
    })
    try {
      await harness.run.prepare()

      // Act
      const next = await harness.run.advance()

      // Assert
      assert.equal(next, undefined)
      assert.deepEqual(
        structuredClone(harness.run.stopsNotReached).map(
          ({ reason }) => reason,
        ),
        [
          'The debugger could not place this stop, so the run went on without it. Declared breakpoint 1:1 is bound at 2:14; this stop is captured only in its own statement, so declare 2:14 or another statement.',
        ],
      )
      // Only the continuation from the entry pause to the first stop was sent.
      assert.equal(
        harness.calls.filter((call) => call === 'continue').length,
        1,
      )
    } finally {
      await harness.run.stop()
      await harness.cleanup()
    }
  })

// Value: protects=news that names another line and no column refuses the stop before the test continues, naming that line and saying the stop is captured only in its own statement; fails_when=a binding without a column decides nothing, or the refusal keeps the old wording; why_new=Cycle 0046 (row 130); why_changed=F299: the sentence says the stop is captured only in its own statement (D16); seam=the fake session's breakpoint news; no_claim=which editor drops the column
// Cycle 0046 (row 130): without a column from the editor or from the adapter, the line decides. Red while a binding without a column decided nothing, also on another line.
test('a second Node test stop declared at column 1 whose news names another line and no column is left out before the test continues, naming that line', async () => {
  // Arrange: the next stop is answered pending and then verified by news that names line 2 and no column.
  const harness = await nodeRunHarness({
    declaredStops: 2,
    declaredColumn: 1,
    acknowledgements: [
      { verified: true, line: 1, column: 1 },
      { verified: false },
    ],
    verifiedByNews: { line: 2, when: 'at the binding read' },
  })
  try {
    await harness.run.prepare()

    // Act
    const next = await harness.run.advance()

    // Assert
    assert.equal(next, undefined)
    assert.deepEqual(
      structuredClone(harness.run.stopsNotReached).map(({ reason }) => reason),
      [
        'The debugger could not place this stop, so the run went on without it. Declared breakpoint 1:1 is bound on line 2; this stop is captured only in its own statement, so declare a statement of line 2 or another statement.',
      ],
    )
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 1)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Cycle 0046 (row 130): a verified binding on the declared line that names no column names no other column either, so it refuses nothing and the stop's pause is checked at the declared position as before; red if a missing column were read as another column.
test('a second Node test stop declared at column 1 whose news names its declared line and no column is not refused for it and is captured at its pause', async () => {
  // Arrange: the next stop is answered pending and then verified by news that names line 1 and no column; the test then pauses at 1:1.
  const harness = await nodeRunHarness({
    declaredStops: 2,
    declaredColumn: 1,
    acknowledgements: [
      { verified: true, line: 1, column: 1 },
      { verified: false },
    ],
    verifiedByNews: { line: 1, when: 'at the binding read' },
  })
  try {
    await harness.run.prepare()

    // Act
    const next = await harness.run.advance()

    // Assert
    assert.deepEqual(
      [next?.index, next?.source.line, next?.source.column],
      [1, 1, 1],
    )
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 2)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=news on another line that arrives after the test was resumed ends the wait for the stop at once with the refusal, which says the stop is captured only in its own statement; fails_when=the wait runs to the stop's budget, or the refusal keeps the old wording; why_new=Cycle 0046 (row 130); why_changed=F299: the sentence says the stop is captured only in its own statement (D16); seam=the fake session's breakpoint news and a 300 ms stop budget; no_claim=js-debug's own news timing
// Cycle 0046 (row 130): news that arrives only after the test was resumed ends the wait for the stop at once; red while the adapter's news never reached the owned breakpoint, so a stop bound where the test does not run ended as "Timed out waiting for checked Node source stop".
test('a second Node test stop that the adapter verifies by news on another line after the test was resumed ends the wait for it with the refusal, not with the timeout', async () => {
  // Arrange: the next stop is answered pending and stays so until the test is resumed; then the adapter verifies it at 2:14, which the test does not run. The stop's budget is 300 ms.
  const harness = await nodeRunHarness({
    declaredStops: 2,
    declaredColumn: 1,
    budgetMs: 300,
    acknowledgements: [
      { verified: true, line: 1, column: 1 },
      { verified: false },
    ],
    verifiedByNews: { line: 2, column: 14, when: 'after the continuation' },
  })
  try {
    await harness.run.prepare()

    // Act
    const refusal = await harness.run.advance().then(
      () => 'advanced',
      (error: unknown) => String(error),
    )

    // Assert
    assert.equal(
      refusal,
      'Error: Declared breakpoint 1:1 is bound at 2:14; this stop is captured only in its own statement, so declare 2:14 or another statement.',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Cycle 0046 (row 314): red while the run attached to its test process without the option, so the editor saved every modified editor of the learner when a chat request started a test.
test('a Node test run attaches its debugger without making the editor save the learner’s unsaved documents', async () => {
  // Arrange
  const harness = await nodeRunHarness()
  try {
    // Act
    await harness.run.prepare()

    // Assert: one session was started, and it was told not to save.
    assert.deepEqual(
      harness.debugStartOptions.map(
        (startOptions) => startOptions?.suppressSaveBeforeStart,
      ),
      [true],
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Cycle 0046 (row 314): red while a Node test run never looked at the editor's documents: the test ran the saved file while the editor's debugger showed the unsaved lines at its pause.
test('a Node test run whose cited source is open in the editor with other text than the article cites is refused before the test is listed, launched or attached, naming the file and what the learner and the agent do', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    openDocumentText: 'export const nextTheme = "light";\n',
  })
  try {
    // Act
    const refusal: unknown = await harness.run
      .prepare()
      .catch((error: unknown) => error)

    // Assert
    assert.deepEqual(
      refusal instanceof Error && 'code' in refusal
        ? { code: refusal.code, message: refusal.message }
        : refusal,
      {
        code: 'SOURCE_CHANGED',
        message:
          'The cited source theme.ts is open in the editor with text that differs from the text the article cites, and Codebook neither saves nor reverts a document of the learner. Ask the learner to save or revert the file: after a save read the source again and publish the article again, after a revert change nothing; then start a new run.',
      },
    )
    assert.equal(harness.launchPreparations(), 0)
    assert.equal(harness.debugStartOptions.length, 0)
    assert.deepEqual(harness.events, [])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Cycle 0046 (row 314): the guard of the refusal above. A document the editor marks as modified while it holds the cited text (here with a byte order mark and other line ends) is no other text.
test('a Node test run whose cited source is marked as modified in the editor with the text the article cites, in other line ends, reaches its declared stop', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    openDocumentText: '\uFEFFexport const nextTheme = "dark";\r\n',
  })
  try {
    // Act
    const firstStop = await harness.run.prepare()

    // Assert
    assert.equal(firstStop.index, 0)
    assert.equal(harness.launchPreparations(), 1)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Cycle 0046 (row 322): red while a Node test run compared the editor's documents at its start only: after a change the learner did not save, the next stop was captured although the editor's debugger marked a line of the unsaved text, not the line the test executed. Since row 324 a change made before the continuation ends the run before the resume (the next test), so this one types after the resume.
test('a Node test run whose cited source the learner changes in the editor without saving while the test runs to its next stop ends at that stop with the sentence that names the file, and that stop is not captured', async () => {
  // Arrange: the learner types right after the continuation of the first stop was requested.
  const harness = await nodeRunHarness({
    declaredStops: 2,
    typedWhileRunning: {
      continueRequest: 2,
      text: '// a line the learner typed\nexport const nextTheme = "dark";\n',
    },
  })
  try {
    await harness.run.prepare()
    harness.calls.length = 0

    // Act
    const refusal: unknown = await harness.run
      .advance()
      .catch((error: unknown) => error)

    // Assert
    assert.deepEqual(
      refusal instanceof Error && 'code' in refusal
        ? { code: refusal.code, message: refusal.message }
        : refusal,
      {
        code: 'SOURCE_CHANGED',
        message:
          'The cited source theme.ts is open in the editor with text that differs from the text the article cites, and Codebook neither saves nor reverts a document of the learner. Ask the learner to save or revert the file: after a save read the source again and publish the article again, after a revert change nothing; then start a new run.',
      },
    )
    assert.equal(
      harness.events.filter(
        (event) => event.type === 'node-test.source-stopped',
      ).length,
      1,
    )
    assert.deepEqual(harness.calls, [
      'retire',
      'arm',
      'continue',
      'remove',
      'stop-debugging',
    ])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Cycle 0046 (row 324): red while a Node test run compared the editor's documents only when a stop was captured: after a change the learner did not save, the continuation resumed the test once more and the editor's debugger showed the next pause, on a line of the unsaved text, for the moment of a capture that was then thrown away.
test('a Node test run whose cited source the learner changes in the editor without saving between two stops is ended by the continuation with the sentence that names the file, and the test is not resumed', async () => {
  // Arrange
  const harness = await nodeRunHarness({ declaredStops: 2 })
  try {
    await harness.run.prepare()
    harness.calls.length = 0
    harness.typeIntoCitedSource(
      '// a line the learner typed\nexport const nextTheme = "dark";\n',
    )

    // Act
    const refusal: unknown = await harness.run
      .advance()
      .catch((error: unknown) => error)

    // Assert: no continue request was sent, so the test stayed paused until the run released it.
    assert.deepEqual(
      refusal instanceof Error && 'code' in refusal
        ? { code: refusal.code, message: refusal.message }
        : refusal,
      {
        code: 'SOURCE_CHANGED',
        message:
          'The cited source theme.ts is open in the editor with text that differs from the text the article cites, and Codebook neither saves nor reverts a document of the learner. Ask the learner to save or revert the file: after a save read the source again and publish the article again, after a revert change nothing; then start a new run.',
      },
    )
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 0)
    assert.equal(harness.calls.at(-1), 'stop-debugging')
    assert.equal(
      harness.events.filter((event) => event.type === 'node-test.dap-stopped')
        .length,
      2,
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a Node test stop declared at 1:14 that the debugger binds at 1:1 of the same line (F155, D16): the registration is accepted, the test continues, and the stop is captured at the bound column; fails_when=the same-line column is refused as "did not acknowledge" or "bound at", so the chat cannot reach its first stop by declaring the position the refusal advised; why_new=a declared column that the debugger moved on its line was refused; seam=the fake session answers 1:1 and pauses there; no_claim=js-debug's real binding (a native check of the Space)
test('a Node test stop that the debugger binds at another column of its declared line is accepted and captured at the bound column', async () => {
  // Arrange: declared at 1:14, acknowledged verified at 1:1, and the paused frame is at 1:1.
  const harness = await nodeRunHarness({
    acknowledgements: [{ verified: true, line: 1, column: 1 }],
    pausedColumn: 1,
  })
  try {
    // Act
    const stop = await harness.run.prepare()

    // Assert
    assert.deepEqual(
      [
        stop.source.line,
        stop.source.column,
        stop.frame.line,
        stop.frame.column,
      ],
      [1, 14, 1, 1],
    )
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 1)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=the transcript of a stop declared at 16:5 in the test file itself, which js-debug binds at 16:29 and pauses at with no entry pause before it (F155, both halves together); fails_when=the bound-column stop is continued as an entry pause, or the real tracker's pending reply is refused; why_new=the two halves were only tested apart; seam=the real breakpoint tracker with a pending reply, the first pause being the owned hit at the other column; no_claim=js-debug's real binding
test('a stop declared in the test file at a column the debugger binds elsewhere is captured at the bound column although no entry pause precedes it', async () => {
  // Arrange: declared at 1:14, pending reply, the owned breakpoint's own hit at 1:29 is the first pause.
  const harness = await nodeRunHarness({
    acknowledgements: [{ verified: false }],
    pausedColumn: 29,
    entryPauseAbsent: true,
  })
  try {
    // Act
    const stop = await harness.run.prepare()

    // Assert
    assert.deepEqual(
      [stop.source.column, stop.frame.line, stop.frame.column],
      [14, 1, 29],
    )
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 0)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a Node test stop whose registration is still pending when the owned breakpoint pauses at another column of the declared line: the pause is captured there because the owned breakpoint itself was hit; fails_when=the pause is refused as "stopped at 1:1 instead of declared 1:14"; why_new=the bound column of a pending registration was known only at the pause (F155); seam=the fake session answers pending and pauses at 1:1 with the owned breakpoint id; no_claim=a learner's breakpoint on the same line (it keeps holding the run)
test('a Node test stop with a pending registration that the owned breakpoint hits at another column of its line is captured there', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    acknowledgements: [{ verified: false }],
    pausedColumn: 1,
  })
  try {
    // Act
    const stop = await harness.run.prepare()

    // Assert
    assert.deepEqual([stop.frame.line, stop.frame.column], [1, 1])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a second Node test stop that the adapter answers pending and then binds at another column of its declared line: the continuation goes on and the stop is captured at the bound column; fails_when=the later binding is refused before the test continues as it was before D16; why_new=the pending-then-bound path refused a same-line column (F155); seam=the fake session reports the binding at 1:1 and pauses there; no_claim=the first stop's path (the test above)
test('a second Node test stop answered as pending and then bound at another column of its line is captured at the bound column', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    declaredStops: 2,
    acknowledgements: [
      { verified: true, line: 1, column: 14 },
      { verified: false },
    ],
    bindingReportedLater: { verified: true, line: 1, column: 1 },
  })
  try {
    await harness.run.prepare()

    // Act
    const next = await harness.run.advance()

    // Assert
    assert.deepEqual([next?.index, next?.source.column], [1, 14])
    assert.equal(harness.calls.filter((call) => call === 'continue').length, 2)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a learner's own breakpoint that pauses at the declared column while the owned breakpoint is bound at another column of the line: the pause is the declared stop and is captured; fails_when=every pause on the declared line is checked at the bound column, so the learner's pause at the declared column is held as a learner pause and the preparation never reaches its stop; why_new=checkFrameAtBoundColumn checked at the bound column first (F220); seam=the fake session acknowledges 1:1 and pauses at the declared 1:14 for a learner breakpoint; no_claim=the owned hit at the bound column (the F155 tests)
test('a learner’s breakpoint pausing at the declared column is accepted although the owned breakpoint is bound at another column', async () => {
  // Arrange: declared at 1:14, owned breakpoint acknowledged at 1:1, the learner's breakpoint pauses at 1:14.
  const harness = await nodeRunHarness({
    acknowledgements: [{ verified: true, line: 1, column: 1 }],
    firstPause: { line: 1, hitBreakpointIds: [LEARNER_BREAKPOINT_ID] },
  })
  let giveUp!: NodeJS.Timeout
  try {
    // Act
    const stop = await Promise.race([
      harness.run.prepare(),
      new Promise<never>((_resolve, reject) => {
        giveUp = setTimeout(
          () => reject(new Error('the run is held at the learner’s pause')),
          2_000,
        )
      }),
    ])

    // Assert
    assert.deepEqual([stop.frame.line, stop.frame.column], [1, 14])
  } finally {
    clearTimeout(giveUp)
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a learner's own breakpoint that pauses at the column the owned breakpoint is bound at: the pause is held as the learner's, Codebook neither captures it as the declared stop nor resumes it, and the stop is captured only at the owned breakpoint's own hit after the learner continues; fails_when=every pause at the bound column is captured as the declared stop, so a learner's pause is recorded as the stop and the journal holds a moment the test had not reached; why_new=checkFrameAtBoundColumn accepts the bound column only when the pause is not a learner's hit (F155, F220), and only the declared-column learner pause was tested; seam=the fake session acknowledges 1:1, pauses at 1:1 for a learner breakpoint and then for the owned one; no_claim=a learner's pause at the declared column (the test above)
test('a learner’s breakpoint pausing at the column the owned breakpoint is bound at holds the run and is not captured as the declared stop', async () => {
  // Arrange: declared at 1:14, owned breakpoint acknowledged at 1:1, the learner's breakpoint also pauses at 1:1.
  const harness = await nodeRunHarness({
    acknowledgements: [{ verified: true, line: 1, column: 1 }],
    pausedColumn: 1,
    firstPause: { line: 1, hitBreakpointIds: [LEARNER_BREAKPOINT_ID] },
  })
  try {
    // Act
    const preparing = harness.run.prepare()
    await waitUntil(
      () =>
        harness.events.some(
          (event) => event.type === 'node-test.learner-paused',
        ),
      'learner pause event',
      2_000,
    )
    const settledAtLearnerPause = await Promise.race([
      preparing.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300)),
    ])
    harness.learnerContinues()
    const stop = await preparing

    // Assert
    assert.equal(settledAtLearnerPause, false)
    assert.deepEqual([stop.frame.line, stop.frame.column], [1, 1])
    assert.equal(
      harness.calls.filter((call) => call === 'continue').length,
      1,
      'Codebook never resumed the learner pause',
    )
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

// Value: protects=a test run's saved history output (its node-test.output records, which the service appends to the history) leaves out the announcement and help line a real Node inspector prints on the standard error the test shares with it while the test's own line `loading…` is unfinished, and keeps the test's text; fails_when=that worker's live `ws://` address reaches the history after the unfinished `loading…`, or the test's own text is lost; why_new=pass 2 outside voice High: a test runner and its worker share standard error, and the filter passed the rest of a line released in part through verbatim; seam=none; no_claim=the debugger's attach (stand-in editor; the program exits before any attach) and the retained tail (the capture's test)
test('a test run saves a worker’s inspector announcement that follows the test’s unfinished line without its address, keeping the test’s text', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    testProgram: [
      "const { spawn } = require('node:child_process')",
      "process.stderr.write('loading…', () => {",
      "  const worker = spawn(process.execPath, ['--inspect=127.0.0.1:0', '-e', '0'], { stdio: ['ignore', 'ignore', 'inherit'] })",
      "  worker.on('exit', () => process.stderr.write(' done\\n'))",
      '})',
      '',
    ].join('\n'),
  })
  try {
    // Act
    await assert.rejects(
      harness.run.prepare(),
      /Owned Node test exited with code 0 before declared stop 1\./,
    )

    // Assert
    assert.equal(
      harness.events
        .flatMap(({ type, detail }) =>
          type === 'node-test.output' &&
          typeof detail === 'object' &&
          detail !== null &&
          'text' in detail
            ? [detail.text]
            : [],
        )
        .join(''),
      'loading… done\n',
    )
  } finally {
    await harness.cleanup()
  }
})

// Value: protects=a test run given no private roots (the native trial's run) publishes its test's output with the opened checkout as <workspace>, also where two writes split the path; fails_when=the run launches its test without private roots, so the absolute checkout path reaches the run's events, the chat and the history; why_new=Codex structured P1: the run handed its launch no roots; seam=none; no_claim=the service's own roots (nodeTestVitestRootService) and the debugger's attach (stand-in editor; the program exits before any attach)
test('a test run publishes a checkout path its test prints across two writes as <workspace>', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    testProgram: [
      "const place = process.cwd() + '/theme.test.ts:3:5'",
      "process.stderr.write('    at ' + place.slice(0, 8))",
      "setTimeout(() => process.stderr.write(place.slice(8) + '\\n'), 100)",
      '',
    ].join('\n'),
  })
  try {
    // Act
    await assert.rejects(
      harness.run.prepare(),
      /Owned Node test exited with code 0 before declared stop 1\./,
    )

    // Assert
    assert.equal(
      harness.events
        .flatMap(({ type, detail }) =>
          type === 'node-test.output' &&
          typeof detail === 'object' &&
          detail !== null &&
          'text' in detail
            ? [detail.text]
            : [],
        )
        .join(''),
      '    at <workspace>/theme.test.ts:3:5\n',
    )
  } finally {
    await harness.cleanup()
  }
})

// Value: protects=a test run given the service's private roots hides those roots in its test's output (a Codebook storage folder reads <storage>), not only the checkout and home folder it falls back to; fails_when=the run ignores the roots it is given, so a storage path the test prints reaches the chat and the history; why_new=Codex structured P1: the run took no roots from the service; seam=none; no_claim=that the service gives its roots (nodeTestVitestRootService) and the debugger's attach (stand-in editor; the program exits before any attach)
test('a test run given the service’s private roots publishes a storage path its test prints as <storage>', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    privateRoots: { storage: ['/codebook-storage-root'] },
    testProgram: [
      "process.stderr.write('    at /codebook-sto')",
      "setTimeout(() => process.stderr.write('rage-root/learning/run.json\\n'), 100)",
      '',
    ].join('\n'),
  })
  try {
    // Act
    await assert.rejects(
      harness.run.prepare(),
      /Owned Node test exited with code 0 before declared stop 1\./,
    )

    // Assert
    assert.equal(
      harness.events
        .flatMap(({ type, detail }) =>
          type === 'node-test.output' &&
          typeof detail === 'object' &&
          detail !== null &&
          'text' in detail
            ? [detail.text]
            : [],
        )
        .join(''),
      '    at <storage>/learning/run.json\n',
    )
  } finally {
    await harness.cleanup()
  }
})

/** A component whose element begins on the line below its `return (`, with a hook of its own above and a callback in the element. */
const COMPONENT = [
  'export function Table({ label, rows }: { label: string; rows: string[] }) {',
  '  const count = rows.length',
  '  return (',
  '    <table aria-label={label}>',
  '      {rows.map((row) => (',
  '        <tr key={row}>',
  '          <td>{count}</td>',
  '        </tr>',
  '      ))}',
  '    </table>',
  '  )',
  '}',
  '',
].join('\n')

/** A run whose stops are declared on the component's `return (`, 3:3, and whose debugger pauses where the element begins, 4:5. */
const STOP_AT_RETURN = {
  sourcePath: 'table.tsx',
  sourceText: COMPONENT,
  declaredLine: 3,
  declaredColumn: 3,
  observedLine: 4,
  pausedColumn: 5,
} as const

/** The places at which the run journaled a stop. */
const stoppedPlacesOf = (
  events: readonly { type: string; detail: unknown }[],
) =>
  events.flatMap(({ type, detail }) =>
    type === 'node-test.source-stopped' &&
    typeof detail === 'object' &&
    detail !== null
      ? [
          {
            line: Reflect.get(detail, 'line'),
            column: Reflect.get(detail, 'column'),
            declaredLine: Reflect.get(detail, 'declaredLine'),
          },
        ]
      : [],
  )

for (const { when, acknowledgement, verifiedByNews } of [
  {
    when: 'as it answers for a file that is loaded',
    acknowledgement: { verified: true, line: 4, column: 5 },
    verifiedByNews: undefined,
  },
  {
    when: 'as the test loads the file',
    acknowledgement: { verified: false },
    verifiedByNews: { line: 4, column: 5, when: 'before the pause' },
  },
  {
    when: 'only after the pause',
    acknowledgement: { verified: false },
    verifiedByNews: { line: 4, column: 5, when: 'during the capture' },
  },
] as const) {
  // Value: protects=a learner who asks to see a component test run: the stop on the component's `return (` pauses, and the run says both lines; fails_when=a test's stop is taken on its declared line alone, whatever moment the debugger tells where it put it; why_new=a real run lost three of eight stops to it; seam=the fake session's answers and news, the real breakpoint and the real rule; no_claim=where js-debug puts a given breakpoint
  test(`the first stop of a test that the debugger moves to the next line of its statement ${when} pauses there and names both lines`, async () => {
    // Arrange
    const harness = await nodeRunHarness({
      ...STOP_AT_RETURN,
      acknowledgements: [acknowledgement],
      ...(verifiedByNews ? { verifiedByNews } : {}),
    })
    try {
      // Act
      const stop = await harness.run.prepare()

      // Assert
      assert.deepEqual(
        [stop.source.line, stop.frame.line, stop.frame.column],
        [3, 4, 5],
      )
      assert.deepEqual(stoppedPlacesOf(harness.events), [
        { line: 4, column: 5, declaredLine: 3 },
      ])
      assert.deepEqual(structuredClone(harness.run.stopsNotReached), [])
    } finally {
      await harness.run.stop()
      await harness.cleanup()
    }
  })

  // Value: protects=the same for a stop behind the first one, which is set while the test stands: it is not given up before the test runs on; fails_when=a later stop is left out with "is bound at" although the debugger only moved it within its statement; why_new=these were the stops the real run lost; seam=as above
  test(`two stops of a test on one statement both pause, the second one also when the debugger moves it ${when}`, async () => {
    // Arrange: the statement runs twice, as a component that renders again.
    const harness = await nodeRunHarness({
      ...STOP_AT_RETURN,
      declaredStops: 2,
      acknowledgements: [
        { verified: true, line: 4, column: 5 },
        acknowledgement,
      ],
      ...(verifiedByNews ? { verifiedByNews } : {}),
    })
    try {
      const first = await harness.run.prepare()

      // Act
      const second = await harness.run.advance()

      // Assert
      assert.deepEqual([first.index, first.frame.line], [0, 4])
      assert.deepEqual([second?.index, second?.frame.line], [1, 4])
      assert.deepEqual(structuredClone(harness.run.stopsNotReached), [])
    } finally {
      await harness.run.stop()
      await harness.cleanup()
    }
  })
}

// Value: protects=a stop never being told as one of another statement: the callback inside the element is a function of its own; fails_when=any later line of the declared one's source, or any line within the brackets, is taken for the stop; why_new=a test's stop takes other lines now; seam=as above
test('a later stop of a test that the debugger puts into a callback of its statement is left out with both places', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    ...STOP_AT_RETURN,
    declaredStops: 2,
    acknowledgements: [
      { verified: true, line: 4, column: 5 },
      { verified: true, line: 6, column: 9 },
    ],
  })
  try {
    await harness.run.prepare()

    // Act
    const next = await harness.run.advance()

    // Assert
    assert.equal(next, undefined)
    assert.deepEqual(structuredClone(harness.run.stopsNotReached), [
      {
        declaredIndex: 1,
        stop: 'table.tsx:3',
        reason:
          'The debugger could not place this stop, so the run went on without it. Declared breakpoint 3:3 is bound at 6:9; this stop is captured only in its own statement, so declare 6:9 or another statement.',
      },
    ])
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

for (const { named, hitBreakpointIds, acknowledgement } of [
  {
    named: 'names both breakpoints',
    hitBreakpointIds: [LEARNER_BREAKPOINT_ID, OWNED_BREAKPOINT_ID],
    acknowledgement: { verified: true, line: 4, column: 5 },
  },
  {
    named: 'set the learner’s alone',
    hitBreakpointIds: [LEARNER_BREAKPOINT_ID],
    acknowledgement: { verified: false },
  },
] as const)
  // Value: protects=a learner who has a breakpoint of their own on the same `return (`: the stop is captured with its values, as it is where nothing moves; fails_when=the pause is taken for the learner's alone, so that the run waits for them and the stop is never reached; why_new=Node refuses a second breakpoint for one place of the running code, so Codebook's stays without a place; seam=the fake session's hits; no_claim=which of the two js-debug sets first
  test(`a stop of a test on a line with the learner’s own breakpoint is captured where the debugger moved both, when it ${named}`, async () => {
    // Arrange
    const harness = await nodeRunHarness({
      ...STOP_AT_RETURN,
      learnerBreakpointLine: 3,
      hitBreakpointIds: [...hitBreakpointIds],
      acknowledgements: [acknowledgement],
    })
    try {
      // Act
      const stop = await within(harness.run.prepare(), 5_000)

      // Assert
      assert.ok(typeof stop === 'object', 'the run captured its stop')
      assert.deepEqual([stop.source.line, stop.frame.line], [3, 4])
      assert.equal(
        harness.events.some(({ type }) => type === 'node-test.learner-paused'),
        false,
      )
    } finally {
      await harness.run.stop()
      await harness.cleanup()
    }
  })

// Value: protects=a learner's breakpoint on the element's own line, where Codebook's stop on `return (` was moved to: their pause stays theirs; fails_when=every pause at the moved place counts as the stop; why_new=a stop has a second line now; seam=the fake session's hits
test('a pause that only a learner’s breakpoint on the next line made is theirs although the stop was moved there', async () => {
  // Arrange
  const harness = await nodeRunHarness({
    ...STOP_AT_RETURN,
    learnerBreakpointLine: 4,
    acknowledgements: [{ verified: true, line: 4, column: 5 }],
    firstPause: { line: 4, hitBreakpointIds: [LEARNER_BREAKPOINT_ID] },
  })
  try {
    // Act
    const preparing = harness.run.prepare()
    await waitUntil(
      () =>
        harness.events.some(({ type }) => type === 'node-test.learner-paused'),
      'the learner’s pause',
      5_000,
    )
    const continuesAtTheirPause = harness.calls.filter(
      (call) => call === 'continue',
    ).length
    harness.learnerContinues()
    const stop = await preparing

    // Assert: only the entry pause was continued by Codebook.
    assert.equal(continuesAtTheirPause, 1)
    assert.equal(stop.frame.line, 4)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})

for (const { theirs, secondLearnerLine, isTheirs } of [
  {
    theirs: 'on `return (` alone has one with a condition',
    secondLearnerLine: undefined,
    isTheirs: false,
  },
  {
    theirs: 'on `return (` has one with a condition, and one on the next line',
    secondLearnerLine: 4,
    isTheirs: true,
  },
] as const)
  // Value: protects=a learner whose breakpoint on `return (` has a condition: a pause that their other breakpoint made is theirs, and one that only this breakpoint can have made is the stop; fails_when=any breakpoint of theirs on the declared line makes a pause of the statement the stop; why_new=the lines were compared, not whether the breakpoint can have paused; seam=the fake session's hits; no_claim=that the condition held
  test(`a pause below a stop of a test is ${isTheirs ? 'the learner’s' : 'the stop'} when the learner ${theirs}`, async () => {
    // Arrange
    const harness = await nodeRunHarness({
      ...STOP_AT_RETURN,
      learnerBreakpointLine: 3,
      learnerCondition: 'rows.length > 9',
      secondLearnerLine,
      acknowledgements: [{ verified: false }],
      firstPause: { line: 4, hitBreakpointIds: [LEARNER_BREAKPOINT_ID] },
    })
    try {
      // Act
      const preparing = harness.run.prepare().then(() => 'captured', String)
      const outcome = await Promise.race([
        preparing,
        waitUntil(
          () =>
            harness.events.some(
              ({ type }) => type === 'node-test.learner-paused',
            ),
          'the learner’s pause',
          5_000,
        ).then(
          () => 'left to the learner',
          () => 'no pause',
        ),
      ])

      // Assert
      assert.equal(outcome, isTheirs ? 'left to the learner' : 'captured')
    } finally {
      await harness.run.stop()
      await harness.cleanup()
    }
  })

// Value: protects=a file that two tests load: the other test's run of the statement is no observation of the cited one, also where the stop was moved; fails_when=the moved pause of the other test is captured, or is left standing as the learner's; why_new=the judgment of who made a pause read the declared line alone; seam=the fake session's window
test('a moved stop that another test reaches first runs on, and pauses in the cited test', async () => {
  // Arrange
  let reads = 0
  const harness = await nodeRunHarness({
    ...STOP_AT_RETURN,
    acknowledgements: [{ verified: true, line: 4, column: 5 }],
    hitsBeforeTheTest: 1,
    vitestWindow: () => {
      reads += 1
      return reads === 1
        ? { kind: 'outside', phase: 'outside' }
        : { kind: 'test', titlePath: ['theme', 'loads the dark theme'] }
    },
  })
  try {
    // Act
    const stop = await within(harness.run.prepare(), 5_000)

    // Assert
    assert.ok(typeof stop === 'object', 'the run captured its stop')
    assert.equal(stop.frame.line, 4)
    assert.equal(reads, 2)
    assert.equal(stoppedPlacesOf(harness.events).length, 1)
  } finally {
    await harness.run.stop()
    await harness.cleanup()
  }
})
