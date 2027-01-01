import { join, resolve } from 'node:path'
import type { TestContext } from 'node:test'

import type { DebugSession, DebugSessionOptions } from 'vscode'

import type { ConfiguredBrowserRun } from '../../configuredBrowserRun'
import { configuredDefinitionSchema } from '../../configuredStudySchemas'
import { SOURCE_BOUND_PAUSE_WAIT_DESCRIPTION } from '../../constants'
import type * as OwnedRepositoryBreakpointModule from '../../ownedRepositoryBreakpoint'
import { crossRuntimeRepositoryConfigSchema } from '../../repositoryConfigSchemas'
import type { Participant } from '../../runtime'
import type { ViewportRecordingObserver } from '../../runtimeSupport/browserViewport'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import { citationContext } from '../../utils/citationContext'
import { configuredDomExpression } from '../../utils/configuredDomExpression'
import { configuredStops } from '../../utils/configuredStops'
import { pausePlace } from '../../utils/pausePlace'
import * as resolveNextPackageModule from '../../utils/resolveNextPackage'
import type { ResolvedNextPackage } from '../../utils/resolveNextPackage'

import {
  answerBreakLocationRequest,
  type BreakLocationRange,
  type GeneratedPlace,
  type ScriptPlace,
} from './breakLocationsInRange'
import { commandAsWritten } from './commandAsWritten'
import { createCrossRuntimeStudy } from './createCrossRuntimeStudy'
import { createManualClock } from './createManualClock'
import { createSourceBoundWaitHold } from './createSourceBoundWaitHold'
import { debuggerPausedEvent } from './debuggerPausedEvent'
import { loadBrowserRun } from './loadBrowserRun'
import {
  loadConstantsWith,
  type RuntimeConstantOverrides,
} from './loadConstantsWith'
import { loadModule } from './loadModule'
import { repositoryHarness } from './repositoryHarness'
import { sourceBreakpointRequest } from './sourceBreakpointRequest'

/** The adapter id of the first editor breakpoint a harness's adapter sees; later ones count up from it. */
const FIRST_ADAPTER_BREAKPOINT_ID = 12
/** How far the id of a breakpoint the adapter rebound at its pause lies from the acknowledged one. */
const REBOUND_ID_OFFSET = 1_000
/** The script and frame id of the page's stub of the server module, in which js-debug pauses the page at a server stop's breakpoint. */
const SERVER_MODULE_STUB_ID = 'server-module-stub'
/** Where the runtime first pauses in that stub: its first position, hit by the debugger's own breakpoint there. */
const SERVER_MODULE_STUB_START = {
  lineNumber: 0,
  columnNumber: 0,
  hitBreakpoints: ['2:0:0:mode'],
}

/** The source of a participant's fixture that gives none: the one statement of {@link createCrossRuntimeStudy} on line 1 and an empty line 2, declared with `var` so that the participant's stop on line 1, which requires the binding it declares, stays on its declared line. */
const FIXTURE_SOURCES: Record<Participant, string> = {
  browser: 'var nextTheme = "dark";\n',
  server: 'export var mode = "display";\n',
}

/** Exercises the real coordinator using two controlled native transports and inert source records; never native product proof. @example const harness = await nativeParticipantsHarness(context); await harness.run.prepare() */
export async function nativeParticipantsHarness(
  context: TestContext,
  stopParticipants: readonly Participant[] = ['server', 'browser', 'server'],
  options: {
    duplicateServerSession?: boolean
    /** How long after js-debug's silent root the server's first target session starts; the root is announced first, as in the real tree. */
    serverTargetStartDelayMs?: number
    /** Another run's server attach is also announced, before this run's own: its child answers `requestCDPProxy` as a real server would, under a root named for another run. */
    foreignServerRun?: boolean
    distinctServerWorker?: boolean
    /** Models a background Node worker whose PID/cwd match the main server but whose JavaScript thread owns no declared route. */
    serverWorkerThread?: boolean
    /** Declares a participant's stops at another column of line 1 than the default 1:1, to model a request the debugger binds elsewhere on the line. */
    declaredColumn?: Partial<Record<Participant, number>>
    /** Replaces a participant's sealed map; the default maps only generated 0:0 to source 1:1. */
    mappings?: Partial<Record<Participant, string>>
    /** Opts a participant into a stop the debugger can bind on another line than declared. The executed module is the source text, so generated line n is source line n + 1 under a map such as 'AAAA;AACA'. */
    fixture?: Partial<
      Record<
        Participant,
        {
          /** Replaces the participant's one-statement source; its default ({@link FIXTURE_SOURCES}) already has an empty line 2. */
          source?: string
          /** The module the participant executes, when a build changed the source's text or order (a statement appended at the module's end); by default the executed module is the source text. */
          javascript?: string
          /** Last line of the participant's citation instead of line 1. */
          citationEndLine?: number
          /** Line the participant's stops are declared on instead of line 1. */
          declaredLine?: number
        }
      >
    >
    /** Opts the run into a clock that only `advance` moves, so a test can let a 20 s deadline expire without waiting for it; by default the run keeps real timers. */
    manualClock?: boolean
    /** Gives a participant's sealed map a second original, so a map such as 'AAAA;ACAA' puts generated line 1 in that other source. */
    otherOriginal?: Partial<Record<Participant, boolean>>
    /** Replaces runtime bounds in the run's own module and in the constants it reads ({@link loadConstantsWith}), so a test can move one bound and see which other bound follows it. The modules the run requires (the owned breakpoint, `waitUntil`) keep the real bounds. */
    runtimeConstants?: RuntimeConstantOverrides
    /** Gives the run a resolved Next package whose root is a folder of the repository, so a stop's repository-relative file is announced by Next as a package-relative module path (the form of a nested app); by default the run has none and the page's stub carries the stop's path unchanged. */
    nextPackage?: Pick<ResolvedNextPackage, 'toPackageRelative'>
  } = {},
) {
  let owned: ConfiguredBrowserRun | undefined
  let recordingObserver = (): ViewportRecordingObserver | undefined => undefined
  context.after(async () => {
    await owned?.stop()
  })
  const repository = await repositoryHarness(context),
    history = createCrossRuntimeStudy()
  const original = configuredStops(history.configuration),
    described = history.descriptor!
  // A fixture replaces a participant's source text or widens its citation; every hash that names that source follows.
  for (const stop of [original[0]!, original[1]!]) {
    const fixture = options.fixture?.[stop.participant]
    if (!fixture) continue
    const source = described.sources.find(
        (candidate) => candidate.path === stop.source.path,
      )!,
      anchor = described.anchors[stop.anchorIndex]!
    // A fixture without its own source declares the stop's binding with `var`, which the run reads where it was declared: a `const` on the stop's own line would make the run request the stop on the next mapped line, as it does for an agent's declaration.
    const text = fixture.source ?? FIXTURE_SOURCES[stop.participant]
    source.text = text
    source.hash = anchor.hash = sha256(text)
    source.lineCount = text.split(/\r\n?|\n/).length
    anchor.endLine = fixture.citationEndLine ?? anchor.endLine
  }
  described.citationContext = citationContext(described.anchors)
  const declared = (stop: (typeof original)[number]) => ({
    ...stop,
    source: {
      ...stop.source,
      hash: described.anchors[stop.anchorIndex]!.hash,
      line:
        options.fixture?.[stop.participant]?.declaredLine ?? stop.source.line,
      column: options.declaredColumn?.[stop.participant] ?? stop.source.column,
    },
  })
  const server = declared(original[1]!),
    browser = declared(original[0]!),
    first = stopParticipants[0] === 'browser' ? browser : server
  const configuration = crossRuntimeRepositoryConfigSchema.parse({
    ...history.configuration,
    version: 2 as const,
    participant: first.participant,
    source: first.source,
    inspections: first.inspections,
    book: { ...history.configuration.book, anchorIndex: first.anchorIndex },
    additionalStops: stopParticipants
      .slice(1)
      .map((participant) => (participant === 'server' ? server : browser)),
  })
  const definition = configuredDefinitionSchema.parse({
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    descriptor: history.descriptor,
  })
  for (const source of definition.descriptor.sources)
    await repository.track(source.path, source.text)
  const stops = configuredStops(definition.configuration)
  const listeners: Record<
    Participant,
    Map<string, (event: unknown) => void>
  > = { browser: new Map(), server: new Map() }
  const commands: { participant: Participant; method: string }[] = [],
    released: string[] = []
  const identities: Participant[] = [],
    launches: DebugSession['configuration'][] = [],
    // What the run asked of the editor beside each configuration of `launches`, in the same order: `undefined` for a start that named no options.
    launchOptions: (DebugSessionOptions | undefined)[] = []
  let run: ConfiguredBrowserRun,
    sequence = 0,
    breakpointNumber = 0,
    currentIndex = 0
  // The timer of a delayed server target start; a stopped server run starts no target later.
  let serverTargetTimer: NodeJS.Timeout | undefined
  let serverRunStopped = false
  let pausedLine = 1,
    pausedColumn = 1
  let pausedPath: string | undefined
  let heldBindingLookup: { wait: Promise<void>; entered(): void } | undefined
  // What the adapter reports as each participant's verified binding; the declaration may ask for another column.
  const boundAt: Record<Participant, { line: number; column: number }> = {
    browser: { line: 1, column: 1 },
    server: { line: 1, column: 1 },
  }
  // Where the adapter acknowledges a later registration as verified, given the position the editor requested it at; without it a registration stays pending.
  let acknowledgedAt:
      | ((requested: { line: number; column: number }) => {
          line: number
          column: number
        })
      | undefined,
    browserLineRunsOnInput = false,
    reboundPauseId = false
  // As VS Code 1.145.2 does right after the first stop that follows a re-registration (C94-L1): the editor answers nothing for a breakpoint the adapter verified; `removed` also takes the breakpoint out of the editor, as a learner's removal whose news has not reached the run yet.
  let editorForgetsBinding: 'kept' | 'removed' | undefined
  // The one-based column of a requested breakpoint whose registration request the adapter leaves unanswered.
  let unansweredColumn: number | undefined
  // Where the page's adapter alone verifies every registration, as js-debug binds a server stop's breakpoint in React's copy of the module somewhere else than the server does.
  let browserAnsweredAt: { line: number; column: number } | undefined
  // The page's registration replies a test keeps back, sent in order when it releases them; `undefined` while the page answers at once.
  let heldBrowserAnswers: (() => void)[] | undefined
  // The generated places each participant's adapter lists as break locations of its module; without them it cannot answer.
  const possibleBreakLocations: Partial<Record<Participant, GeneratedPlace[]>> =
    {}
  // Every range the run asked break locations for, in order, as it sent them.
  const breakLocationRequests: (BreakLocationRange & {
    participant: Participant
  })[] = []
  // The adapter's id of each editor breakpoint; every breakpoint has its own, as natively.
  const adapterIds = new Map<string, number>()
  const adapterId = (breakpoint: { id: string }): number => {
    const known = adapterIds.get(breakpoint.id)
    if (known !== undefined) return known
    const assigned = FIRST_ADAPTER_BREAKPOINT_ID + adapterIds.size
    adapterIds.set(breakpoint.id, assigned)
    return assigned
  }
  let inputResolve = (): void => {},
    heldResponse: (() => void) | undefined,
    holdResponse = false
  // Event controls for a test that sends the adapter's own pauses between the declared ones.
  // The click reaches no declared stop, as an action whose first stop's line does not run in time.
  let firstPauseHeld = false
  let nextPauseHeld = false,
    inputHeld = false,
    sourceBoundWaitExpired = false
  // A held wait for an accepted stop's own pause does not end after 3 s of real time.
  const sourceBoundWait = createSourceBoundWaitHold()
  // Every bounded wait the run entered, by its description, in order.
  const enteredWaits: string[] = []
  // The bounded waits the run is inside now, by their descriptions; a wait leaves the list when it ends, however it ends.
  const waitsInProgress: string[] = []
  // Every wait the harness answered itself instead of handing it to the real wait, by its description.
  const substitutedWaits: string[] = []
  // The run's timers under a manual clock: each fires only when the test advances the clock to its time.
  const manualClock = createManualClock()
  // Where each participant's declared pause is reported in the generated module; 0:0 maps to the declared 1:1.
  const pausedAt: Record<
    Participant,
    { lineNumber: number; columnNumber: number }
  > = {
    browser: { lineNumber: 0, columnNumber: 0 },
    server: { lineNumber: 0, columnNumber: 0 },
  }
  let revokeDuringDom = false,
    afterReadyBeforeInput = false,
    afterReadyAfterInput = true,
    afterReadCount = 0,
    afterReadBeforeInputCount = 0
  // The failure a test makes the run's place naming throw, as a sealed map that cannot be read would.
  let pausePlaceFailure: string | undefined
  // A browser pause the page makes before the server's continue is requested: delivered when the run asks the browser channel for earlier events, otherwise with that continue request.
  let earlyBrowserPause: 'pending' | 'sent' | undefined
  // How many pauses of the page at a server stop's breakpoint, in its stub of the server module, the adapter has reported and nobody resumed yet; each of the next browser continues resumes only one of them.
  let stubPausesAwaitingResume = 0
  // How the browser's adapter answers the run's next resume of such a pause: at once, at once while the page does not go on, only once the test releases it, or with a refusal. That resume uses the answer up, and the one after it is answered at once again.
  let stubResume: 'answered' | 'unresumed' | 'refused' | Promise<void> =
    'answered'
  // The editor breakpoints, by participant session, that the adapter sent `changed` news about: the editor keeps no column of such news for a breakpoint that has none of its own.
  const breakpointsWithNews: Record<Participant, Set<string>> = {
    browser: new Set(),
    server: new Set(),
  }
  // Where a participant's adapter verifies its breakpoints by news right after it answered their registration as unverified.
  const verifiedByNewsAt: Partial<
    Record<Participant, { line: number; column: number }>
  > = {}
  // Where the server's adapter reports its breakpoints verified while the run reads the after conditions before the input, once.
  let newsDuringDomCheck: { line: number; column: number } | undefined
  // The adapter's next answer to a break location request, kept back until released.
  let heldBreakLocationAnswer: Promise<void> | undefined,
    releaseBreakLocationAnswer = (): void => {}
  // The failure a participant's channel answers the run's next read of its earlier pauses with, once.
  let earlierPauseReadFailure:
    { participant: Participant; message: string } | undefined
  if (!('action' in definition.configuration))
    throw new Error('The harness runs the single-action configurations.')
  const afterExpression = configuredDomExpression(
    definition.configuration.action.after,
  )
  // The text the runtime holds for further scripts of a participant's module, by script id ({@link announceModuleInAnotherLayer}); a script without an entry is the sealed module.
  const instanceSources = new Map<string, string>()
  // Every `Debugger.getScriptSource` the run sent, in order, and the reads a test keeps unanswered until it releases them ({@link holdScriptSourceRead}).
  const scriptSourceReads: { participant: Participant; scriptId: string }[] = []
  const heldScriptSourceReads = new Map<string, Promise<void>>()
  // The failure a read of one script's text ends with instead of an answer ({@link failScriptSourceRead}).
  const failedScriptSourceReads = new Map<string, string>()
  // The break locations a participant's adapter lists for one of its scripts instead of the participant's own list ({@link listPossibleBreakLocations}).
  const possibleBreakLocationsOfScript = new Map<string, GeneratedPlace[]>()
  let failedRegistration = false,
    badSource = false,
    unboundPause = false,
    foreignBinding = false
  const bundle = (name: Participant) => {
    const stop =
      stops.find((stop) => stop.participant === name) ??
      (name === 'browser' ? browser : server)
    const source = definition.descriptor.sources.find(
      (source) => source.path === stop.source.path,
    )!
    const sourcePath = join(repository.directory, source.path)
    return {
      sourcePath,
      source: source.text,
      javascript: options.fixture?.[name]?.javascript ?? source.text,
      sourceMap: JSON.stringify({
        version: 3,
        sources: options.otherOriginal?.[name]
          ? [sourcePath, `${sourcePath}.other.ts`]
          : [sourcePath],
        sourcesContent: options.otherOriginal?.[name]
          ? [source.text, 'other();']
          : [source.text],
        names: [],
        mappings: options.mappings?.[name] ?? 'AAAA',
      }),
      mapSource: sourcePath,
      scriptUrl: `webpack-internal:///(${name === 'server' ? 'action-browser' : 'app-pages-browser'})/./${source.path}`,
      chunkPath: join(repository.directory, '.next/dev/chunk.js'),
      chunkHash: '0'.repeat(64),
    }
  }
  type Breakpoint = {
    id: string
    location: {
      uri: { fsPath: string }
      range: { start: { line: number; character: number } }
    }
  }
  const breakpoints: Breakpoint[] = []
  const root: DebugSession = {
    id: 'browser-root',
    type: 'pwa-chrome',
    name: 'root',
    workspaceFolder: undefined,
    configuration: { type: 'pwa-chrome', name: '', request: 'launch' },
    customRequest: async () => undefined,
    getDebugProtocolBreakpoint: async () => undefined,
  }
  const session = (name: Participant): DebugSession => ({
    ...root,
    id: `${name}-session`,
    type: name === 'server' ? 'pwa-node' : 'pwa-chrome',
    parentSession: name === 'browser' ? root : serverRoot,
    configuration: { ...root.configuration },
    customRequest: async (command, args) => {
      commands.push({ participant: name, method: command })
      if (command === 'requestCDPProxy')
        return {
          host: '127.0.0.1',
          port: name === 'server' ? 1235 : 1234,
          path: `/${name}`,
        }
      if (command === 'stackTrace')
        return {
          stackFrames: [
            {
              id: 1,
              name: `${name}Step`,
              source: { path: pausedPath ?? bundle(name).sourcePath },
              line: pausedLine,
              column: pausedColumn,
            },
          ],
        }
      if (command === 'scopes')
        return { scopes: [{ name: 'Local', variablesReference: 10 }] }
      if (command === 'variables')
        return {
          variables: [
            {
              name: name === 'server' ? 'mode' : 'nextTheme',
              value: name === 'server' ? 'display' : 'dark',
              variablesReference: 0,
            },
          ],
        }
      // The run resumes the page's pause at a server stop's breakpoint: the adapter resumes it and no declared stop follows.
      if (command === 'continue' && stubPausesAwaitingResume > 0) {
        stubPausesAwaitingResume--
        // What a test configured is for this resume alone: the resume of the next such pause is answered at once again unless the test configures it too.
        const resumeOfThisPause = stubResume
        stubResume = 'answered'
        run.onRequest(sessions[name], {
          type: 'request',
          seq: ++sequence,
          command,
          arguments: args,
        })
        // The adapter refuses the resume, or answers it only after the test let it: the page stays paused meanwhile.
        if (resumeOfThisPause === 'refused')
          throw new Error('Thread is not paused')
        // The adapter answers and the page stays paused: no `continued` and no resume of the runtime follow.
        if (resumeOfThisPause === 'unresumed') return {}
        if (resumeOfThisPause !== 'answered') await resumeOfThisPause
        run.onEvent(sessions[name], {
          type: 'event',
          seq: ++sequence,
          event: 'continued',
          body: { threadId: 1 },
        })
        listeners[name].get('Debugger.resumed')?.({})
        return {}
      }
      if (command === 'continue') {
        // No round trip on the browser channel came first, so the earlier pause is read only now, after the continuation exists.
        if (earlyBrowserPause === 'pending') {
          earlyBrowserPause = 'sent'
          emitDeclaredPause('browser')
        }
        run.onRequest(sessions[name], {
          type: 'request',
          seq: ++sequence,
          command,
          arguments: args,
        })
        run.onEvent(sessions[name], {
          type: 'event',
          seq: ++sequence,
          event: 'continued',
          body: { threadId: 1 },
        })
        listeners[name].get('Debugger.resumed')?.({})
        currentIndex++
        const next = stops[currentIndex]
        // A held next pause or input is released by the test, after the events it sends in between; a hold covers one stop only.
        if (next && nextPauseHeld) nextPauseHeld = false
        else if (next) emitPause(next.participant)
        if (!next && !inputHeld) inputResolve()
        if (holdResponse)
          await new Promise<void>((resolve) => {
            heldResponse = resolve
          })
        return {}
      }
      throw new Error(`Unexpected native command: ${command}`)
    },
    getDebugProtocolBreakpoint: async (breakpoint) => {
      const held = heldBindingLookup
      if (held) {
        heldBindingLookup = undefined
        held.entered()
        await held.wait
      }
      if (editorForgetsBinding) {
        // Only the editor's mirror loses the binding; the adapter's reply and news stay with the run.
        if (editorForgetsBinding === 'removed') {
          const index = breakpoints.findIndex(
            (candidate) => candidate.id === breakpoint.id,
          )
          if (index >= 0) breakpoints.splice(index, 1)
        }
        return undefined
      }
      const current = breakpoints.find(
        (candidate) => candidate.id === breakpoint.id,
      )
      // As VS Code and Cursor do: a breakpoint at character 0 has no column of its own, and the editor drops the column of the adapter's `changed` news about such a breakpoint.
      const hasNews =
          current !== undefined && breakpointsWithNews[name].has(current.id),
        keepsColumn =
          current !== undefined &&
          (current.location.range.start.character > 0 || !hasNews)
      // An adapter that verifies its breakpoints by news after its reply has verified nothing before that news.
      const awaitsNews = Boolean(verifiedByNewsAt[name]) && !hasNews
      return current
        ? {
            id:
              adapterId(breakpoint) + (reboundPauseId ? REBOUND_ID_OFFSET : 0),
            verified: !unboundPause && !awaitsNews,
            line: boundAt[name].line,
            ...(keepsColumn ? { column: boundAt[name].column } : {}),
            source: {
              path: foreignBinding
                ? '/foreign/source.ts'
                : bundle(name).sourcePath,
            },
          }
        : undefined
    },
  })
  // js-debug's root of the server attach owns no target and never answers `requestCDPProxy`: its request stays open for good.
  const serverRootRequests: string[] = []
  const serverRoot: DebugSession = {
    ...root,
    id: 'server-root',
    type: 'pwa-node',
    parentSession: undefined,
    configuration: { ...root.configuration },
    customRequest: (command) => {
      serverRootRequests.push(command)
      return new Promise<never>(() => {})
    },
  }
  // Another Codebook run's server tree: a root named for that run, and a child that would verify if it were asked.
  const foreignRequests: string[] = []
  const foreignServerRoot: DebugSession = {
    ...serverRoot,
    id: 'foreign-server-root',
    configuration: { ...root.configuration, name: 'codebook server other-run' },
  }
  const foreignServerChild: DebugSession = {
    ...session('server'),
    id: 'foreign-server-child',
    parentSession: foreignServerRoot,
    configuration: { ...root.configuration, name: 'codebook server other-run' },
    customRequest: async (command) => {
      foreignRequests.push(command)
      return { host: '127.0.0.1', port: 1235, path: '/server' }
    },
  }
  const serverParent = session('server')
  const serverChild: DebugSession | undefined = options.duplicateServerSession
    ? {
        ...serverParent,
        id: 'server-child',
        parentSession: serverParent,
        configuration: { ...serverParent.configuration },
        ...(options.serverWorkerThread
          ? {
              getDebugProtocolBreakpoint: async (breakpoint: {
                id: string
              }) => ({
                id: adapterId(breakpoint),
                verified: false,
                line: boundAt.server.line,
                column: boundAt.server.column,
              }),
            }
          : {}),
      }
    : undefined
  const sessions: Record<Participant, DebugSession> = {
    browser: session('browser'),
    server:
      options.serverWorkerThread || !serverChild ? serverParent : serverChild,
  }
  const emitScript = (name: Participant) =>
    listeners[name].get('Debugger.scriptParsed')?.({
      scriptId: name,
      url: bundle(name).scriptUrl,
      executionContextId: 1,
    })
  const emitDeclaredPause = (name: Participant): void => {
    // Server code is first loaded by application input, never imported during preparation.
    emitScript(name)
    listeners[name].get('Debugger.paused')?.(
      debuggerPausedEvent({
        callFrameId: name,
        scriptId: name,
        ...pausedAt[name],
        hitBreakpoints: ['native'],
      }),
    )
  }
  /** The adapter ids the next `stopped` events name as hit breakpoints; none until a test sets them ({@link reportHitBreakpoints}). */
  let stoppedHitBreakpointIds: number[] | undefined
  const emitStopped = (name: Participant): void => {
    run.onEvent(sessions[name], {
      type: 'event',
      seq: ++sequence,
      event: 'stopped',
      body: {
        reason: 'breakpoint',
        threadId: 1,
        ...(stoppedHitBreakpointIds
          ? { hitBreakpointIds: stoppedHitBreakpointIds }
          : {}),
      },
    })
  }
  const emitPause = (name: Participant): void => {
    emitDeclaredPause(name)
    emitStopped(name)
  }
  /** Sends the adapter's DAP `breakpoint` event for every breakpoint in the editor: verified at this position, or on this line when the adapter names no column. The editor stand-in then answers a breakpoint requested at column 1 without a column ({@link breakpointsWithNews}). */
  const announceVerified = (
    name: Participant,
    line: number,
    column?: number,
  ): void => {
    for (const breakpoint of breakpoints) {
      breakpointsWithNews[name].add(breakpoint.id)
      run.onEvent(sessions[name], {
        type: 'event',
        seq: ++sequence,
        event: 'breakpoint',
        body: {
          reason: 'changed',
          breakpoint: {
            id: adapterId(breakpoint),
            verified: true,
            line,
            ...(column === undefined ? {} : { column }),
          },
        },
      })
    }
  }
  /** Answers what the page evaluates: its location, and the configured DOM conditions, of which the after conditions hold once the input was sent (or at once, when a test says so). */
  const pageEvaluation = (expression: string | undefined): unknown => {
    if (expression === 'location.href') return 'about:blank'
    if (expression === 'location.origin') return 'http://127.0.0.1:4321'
    if (expression === afterExpression)
      return {
        ready:
          afterReadyBeforeInput ||
          (afterReadyAfterInput &&
            Boolean(run.view().operation?.inputDispatched)),
      }
    return { ready: true, x: 12, y: 18 }
  }
  /** Gives a participant's inspected path its value at the pause: a type name for a type inspection, otherwise that participant's mode or theme. */
  const inspectedValue = (
    name: Participant,
    expression: string | undefined,
  ): string => {
    // A type inspection is evaluated through a call, so an undeclared name throws instead of answering 'undefined'.
    if (expression?.startsWith('((value) => typeof value)(')) return 'function'
    return name === 'server' ? 'display' : 'dark'
  }
  const proxy = (name: Participant) => ({
    name,
    closed: false,
    onClose: undefined as (() => void) | undefined,
    on(event: string, listener: (event: unknown) => void): void {
      listeners[name].set(event, listener)
    },
    async subscribe(): Promise<void> {},
    aggregateScreencastTelemetry(): void {},
    async leaveWorkerThreads(): Promise<void> {
      commands.push({ participant: name, method: 'NodeWorker.disable' })
    },
    close(): void {
      if (this.closed) return
      this.closed = true
      released.push(`${name} proxy`)
      inputResolve()
      heldResponse?.()
      releaseBreakLocationAnswer()
      this.onClose?.()
    },
    async request(
      method: string,
      sent?: {
        expression?: string
        type?: string
        scriptId?: string
        start?: ScriptPlace
        end?: ScriptPlace
      },
    ) {
      const parameters = commandAsWritten(sent)
      commands.push({ participant: name, method })
      if (
        name === 'server' &&
        (method.startsWith('Page.') || method.startsWith('Input.'))
      )
        throw new Error('Application input/video reached server proxy')
      if (
        method === 'Runtime.evaluate' &&
        revokeDuringDom &&
        parameters?.expression !== 'location.origin'
      ) {
        revokeDuringDom = false
        failedRegistration = true
        acknowledge(bundle('server').sourcePath)
      }
      // The run reads a participant's earlier pauses with one round trip: `Performance.getMetrics` on the page's channel, the evaluation of `undefined` on the server's.
      const readsEarlierPauses =
        name === 'browser'
          ? method === 'Performance.getMetrics'
          : method === 'Runtime.evaluate' &&
            parameters?.expression === 'undefined'
      // The round trip that reads a participant's earlier pauses fails once, as a channel that closed under it does.
      if (readsEarlierPauses && earlierPauseReadFailure?.participant === name) {
        const { message } = earlierPauseReadFailure
        earlierPauseReadFailure = undefined
        throw new Error(message)
      }
      // A round trip on the browser channel delivers the pause the page made before it.
      if (
        name === 'browser' &&
        readsEarlierPauses &&
        earlyBrowserPause === 'pending'
      ) {
        earlyBrowserPause = 'sent'
        emitDeclaredPause('browser')
      }
      // The run gives its page a size before the first navigation.
      if (method === 'Emulation.setDeviceMetricsOverride') return {}
      // Chrome answers an empty list while the page's `Performance` domain is not enabled.
      if (method === 'Performance.getMetrics') return { metrics: [] }
      // The server module loads while the page is read before the input: the adapter announces the module and verifies its pending breakpoints.
      if (
        method === 'Runtime.evaluate' &&
        parameters?.expression === afterExpression &&
        newsDuringDomCheck
      ) {
        const { line, column } = newsDuringDomCheck
        newsDuringDomCheck = undefined
        emitScript('server')
        announceVerified('server', line, column)
      }
      if (
        method === 'Runtime.evaluate' &&
        parameters?.expression === afterExpression &&
        run.view().operation?.inputDispatched
      )
        afterReadCount++
      else if (
        method === 'Runtime.evaluate' &&
        parameters?.expression === afterExpression
      )
        afterReadBeforeInputCount++
      if (method === 'Runtime.evaluate')
        return { result: { value: pageEvaluation(parameters?.expression) } }
      if (method === 'Page.navigate') {
        emitScript('browser')
        return {}
      }
      if (method === 'Debugger.getScriptSource') {
        const scriptId = parameters?.scriptId ?? ''
        scriptSourceReads.push({ participant: name, scriptId })
        await heldScriptSourceReads.get(`${name}:${scriptId}`)
        const failure = failedScriptSourceReads.get(`${name}:${scriptId}`)
        if (failure !== undefined) throw new Error(failure)
        return {
          scriptSource: badSource
            ? 'different module'
            : (instanceSources.get(scriptId) ?? bundle(name).javascript),
        }
      }
      if (method === 'Debugger.evaluateOnCallFrame')
        return {
          result: {
            value: inspectedValue(name, parameters?.expression),
          },
        }
      if (method === 'Page.captureScreenshot')
        return {
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRFEAAAAASUVORK5CYII=',
        }
      const listed =
        possibleBreakLocationsOfScript.get(
          `${name}:${parameters?.start?.scriptId}`,
        ) ?? possibleBreakLocations[name]
      if (
        method === 'Debugger.getPossibleBreakpoints' &&
        listed &&
        parameters?.start
      ) {
        // The locations carry the script the run asked about, as the debugger's answer does.
        const { range, answer } = answerBreakLocationRequest(
          listed,
          parameters.start.scriptId,
          {
            start: parameters.start,
            end: parameters.end,
          },
        )
        breakLocationRequests.push({ participant: name, ...range })
        const held = heldBreakLocationAnswer
        // A held answer keeps this one request open; later requests are answered at once.
        if (held) {
          heldBreakLocationAnswer = undefined
          await held
        }
        return answer
      }
      if (method === 'Input.dispatchMouseEvent') {
        if (parameters?.type === 'mousePressed') return {}
        const pending = new Promise<void>((resolve) => {
          inputResolve = resolve
        })
        // The click re-renders the component at once; the line pauses only where a breakpoint is installed for it at that moment.
        if (
          browserLineRunsOnInput &&
          breakpoints.some(
            (breakpoint) =>
              breakpoint.location.uri.fsPath === bundle('browser').sourcePath,
          )
        ) {
          // Order recorded in the installed trial: the adapter's stopped event, then the inspector's pause.
          run.onEvent(sessions.browser, {
            type: 'event',
            seq: ++sequence,
            event: 'stopped',
            body: { reason: 'breakpoint', threadId: 1 },
          })
          emitScript('browser')
          listeners.browser.get('Debugger.paused')?.(
            debuggerPausedEvent({
              callFrameId: 'browser',
              scriptId: 'browser',
              lineNumber: 0,
              columnNumber: 0,
              hitBreakpoints: ['native'],
            }),
          )
        }
        if (!firstPauseHeld) emitPause(stops[0]!.participant)
        return pending
      }
      throw new Error(`Unexpected inspector method: ${method}`)
    },
    /** The quiet path answers as the journaled one does; only the real Cdp differs in what it journals. */
    requestQuietly(
      method: string,
      parameters?: Record<string, unknown>,
      timeout?: number,
    ) {
      return (
        this as unknown as {
          request(m: string, p?: unknown, t?: number): Promise<unknown>
        }
      ).request(method, parameters, timeout)
    },
  })
  const proxies = { browser: proxy('browser'), server: proxy('server') }
  const parentServerProxy = proxy('server')
  let serverProxyConnections = 0
  const acknowledge = (sourcePath: string): void => {
    for (const name of ['browser', 'server'] as const) {
      // Editor breakpoints reach both the real server and its same-PID worker target.
      const targets = [
        sessions[name],
        ...(name === 'server' && options.serverWorkerThread && serverChild
          ? [serverChild]
          : []),
      ]
      for (const target of targets) {
        const selected = breakpoints.filter(
            (breakpoint) => breakpoint.location.uri.fsPath === sourcePath,
          ),
          requestSequence = ++sequence
        run.onRequest(target, {
          type: 'request',
          seq: requestSequence,
          command: 'setBreakpoints',
          arguments: {
            source: { path: sourcePath },
            breakpoints: selected.map((breakpoint) =>
              sourceBreakpointRequest(breakpoint.location.range.start),
            ),
          },
        })
        // A request the adapter never answers leaves the breakpoint without a current receipt.
        if (
          selected.some(
            (breakpoint) =>
              breakpoint.location.range.start.character + 1 ===
              unansweredColumn,
          )
        )
          continue
        const respond = (): void =>
          run.onResponse(target, {
            type: 'response',
            seq: ++sequence,
            command: 'setBreakpoints',
            request_seq: requestSequence,
            success: !failedRegistration,
            body: {
              breakpoints: selected.map((breakpoint) => ({
                id: adapterId(breakpoint),
                // The page's adapter answers at its own place when a test set one; a module that is already loaded is acknowledged as verified, at the position the adapter chose.
                ...(name === 'browser' && browserAnsweredAt
                  ? { verified: true, ...browserAnsweredAt }
                  : acknowledgedAt &&
                      !(options.serverWorkerThread && target === serverChild)
                    ? {
                        verified: true,
                        ...acknowledgedAt({
                          line: breakpoint.location.range.start.line + 1,
                          column: breakpoint.location.range.start.character + 1,
                        }),
                      }
                    : { verified: false }),
              })),
            },
          })
        // The adapter resolved the breakpoints after it answered: it verifies them by news.
        const answer = (): void => {
          respond()
          const news = verifiedByNewsAt[name]
          if (news) announceVerified(name, news.line, news.column)
        }
        // The page's reply and its news wait while a test holds the page's answers; every other reply is sent at once.
        if (name === 'browser' && heldBrowserAnswers) {
          heldBrowserAnswers.push(answer)
          continue
        }
        answer()
      }
    }
  }
  const vscode = {
    workspace: { textDocuments: [], getWorkspaceFolder: () => undefined },
    Uri: { file: (path: string) => ({ fsPath: path }) },
    Position: class {
      constructor(
        readonly line: number,
        readonly character: number,
      ) {}
    },
    Location: class {
      readonly range
      constructor(
        readonly uri: unknown,
        position: unknown,
      ) {
        this.range = { start: position }
      }
    },
    SourceBreakpoint: class {
      readonly id = `breakpoint-${++breakpointNumber}`
      constructor(readonly location: unknown) {}
    },
    debug: {
      breakpoints,
      addBreakpoints(added: Breakpoint[]): void {
        breakpoints.push(...added)
        queueMicrotask(() => {
          for (const breakpoint of added)
            acknowledge(breakpoint.location.uri.fsPath)
        })
      },
      removeBreakpoints(removed: Breakpoint[]): void {
        for (const breakpoint of removed) {
          const index = breakpoints.findIndex(
            (candidate) => candidate.id === breakpoint.id,
          )
          if (index >= 0) breakpoints.splice(index, 1)
        }
        queueMicrotask(() => {
          for (const breakpoint of removed)
            acknowledge(breakpoint.location.uri.fsPath)
        })
      },
      async startDebugging(
        _folder: unknown,
        config: DebugSession['configuration'],
        startOptions?: DebugSessionOptions,
      ) {
        launches.push(config)
        launchOptions.push(startOptions)
        Object.assign(serverRoot.configuration, config)
        Object.assign(serverParent.configuration, config)
        // js-debug announces its root first; the target sessions follow at once, or after the delay a test asks for.
        run.addSession(serverRoot)
        if (options.foreignServerRun) {
          run.addSession(foreignServerRoot)
          run.addSession(foreignServerChild)
        }
        const startTargets = (): void => {
          // A stop that came first leaves nothing to start.
          if (serverRunStopped) return
          run.addSession(serverParent)
          if (serverChild) run.addSession(serverChild)
        }
        if (options.serverTargetStartDelayMs)
          serverTargetTimer = setTimeout(
            startTargets,
            options.serverTargetStartDelayMs,
          )
        else startTargets()
        return true
      },
      async stopDebugging(selected: DebugSession): Promise<void> {
        released.push(selected.id)
        // Releasing the server run cancels a target start still waiting.
        if (selected === serverRoot || selected === serverParent) {
          serverRunStopped = true
          clearTimeout(serverTargetTimer)
        }
        run.terminated(selected)
        if (selected === root) run.terminated(sessions.browser)
        if (selected === foreignServerRoot) run.terminated(foreignServerChild)
        if (selected === serverRoot) {
          run.terminated(serverParent)
          if (serverChild) run.terminated(serverChild)
        }
        if (selected === serverParent && serverChild)
          run.terminated(serverChild)
      },
    },
  }
  const ownedBreakpoint = await loadModule<
    typeof OwnedRepositoryBreakpointModule
  >(resolve(__dirname, '../../ownedRepositoryBreakpoint.js'), { vscode })
  const module = await loadBrowserRun(
    {
      vscode,
      ...(options.runtimeConstants
        ? await loadConstantsWith(options.runtimeConstants)
        : {}),
      './ownedRepositoryBreakpoint': ownedBreakpoint,
      // A stand-in for the real `[::1]` forwarder: it binds no socket, so parallel test files never collide on the fixed port.
      './utils/startIpv6LoopbackForwarder': {
        startIpv6LoopbackForwarder: async () => ({
          close: async (): Promise<void> => undefined,
        }),
      },
      './runtimeSupport/cdp': {
        Cdp: {
          connect: async (url: string) => {
            if (!url.endsWith('/server')) return proxies.browser
            // Native adapters can expose the same worker through a parent and child session.
            return options.duplicateServerSession &&
              serverProxyConnections++ === 0
              ? parentServerProxy
              : proxies.server
          },
        },
      },
      './runtimeSupport/hostBrowser': {
        HostBrowser: class {
          async launch(config: DebugSession['configuration']): Promise<void> {
            // The other run's server tree has ended by the time this run's browser starts, so only the server discovery could have asked it.
            if (options.foreignServerRun) {
              run.terminated(foreignServerChild)
              run.terminated(foreignServerRoot)
            }
            Object.assign(root.configuration, config)
            run.addSession(root)
            run.addSession(sessions.browser)
          }
          async attachViewport(): Promise<void> {}
          async recordSavedBrowser(): Promise<void> {}
          setSecretFrameGate(): void {}
          async reveal(): Promise<void> {}
          resumeViewport(): void {}
          async endRecordingHistory(): Promise<void> {}
          async recordCapture(data: string, phase: string): Promise<'pass'> {
            const observer = recordingObserver()
            observer?.frame({
              data,
              phase,
              kind: 'phase',
              elapsedMs: observer.elapsedMs(),
            })
            return 'pass'
          }
          async drainAcquisitions(): Promise<void> {}
          async presentCapture(data: string) {
            return {
              epoch: 'test',
              id: 1,
              hash: sha256(Buffer.from(data, 'base64')),
            }
          }
          async close(): Promise<void> {
            released.push('browser')
          }
        },
      },
      './runtimeSupport/utils/waitUntil': {
        waitUntil: async <Value>(
          read: () => Value | Promise<Value>,
          description: string,
          timeoutMs?: number,
          signal?: AbortSignal,
        ) => {
          enteredWaits.push(description)
          waitsInProgress.push(description)
          try {
            // The capture bound is 3 s of real time; a test of its expiry looks once and then lets the real timeout contract end the wait.
            if (
              sourceBoundWaitExpired &&
              description === SOURCE_BOUND_PAUSE_WAIT_DESCRIPTION
            ) {
              substitutedWaits.push(description)
              signal?.throwIfAborted()
              const value = await read()
              signal?.throwIfAborted()
              if (value) return value
              return await waitUntil(read, description, 0, signal)
            }
            if (sourceBoundWait.holds(description)) {
              substitutedWaits.push(description)
              return await sourceBoundWait.wait(read, description, signal)
            }
            return await waitUntil(read, description, timeoutMs, signal)
          } finally {
            // The wait ended, with a value or a failure: it is no longer one a test can act inside.
            waitsInProgress.splice(waitsInProgress.indexOf(description), 1)
          }
        },
      },
      // A nested app's modules are named from the package: the run's root package gets the test's mapper (the adapter of this harness resolves a root package, as no packageRoot is declared).
      ...(options.nextPackage
        ? {
            './utils/resolveNextPackage': {
              ...resolveNextPackageModule,
              rootNextPackage: (repositoryRoot: string) => ({
                ...resolveNextPackageModule.rootNextPackage(repositoryRoot),
                ...options.nextPackage,
              }),
            },
          }
        : {}),
      './utils/pausePlace': {
        pausePlace: (...placeArguments: Parameters<typeof pausePlace>) => {
          if (pausePlaceFailure) throw new Error(pausePlaceFailure)
          return pausePlace(...placeArguments)
        },
      },
      './utils/readDevelopmentBundle': {
        readDevelopmentBundle: async (
          _workspace: string,
          _source: unknown,
          _signal: AbortSignal,
          _entry: string,
          execution: string,
        ) => ({
          bundle: bundle(execution === 'server-action' ? 'server' : 'browser'),
          discovery: {},
        }),
      },
      './utils/assertDevelopmentWorkspace': {
        assertDevelopmentWorkspace: async () => undefined,
      },
      './utils/readDeclaredDevelopmentPort': {
        readDeclaredDevelopmentPort: async () => ({
          port: 4321,
          source: 'the dev script in package.json',
        }),
      },
      './utils/assertDevelopmentPortFree': {
        assertDevelopmentPortFree: async () => undefined,
      },
      './utils/launchDevelopmentServer': {
        launchDevelopmentServer: (
          _workspace: string,
          _node: string,
          _log: unknown,
          inspect: boolean,
        ) => {
          if (!inspect) throw new Error('Server inspection not requested')
          return {
            ready: async () => 'http://127.0.0.1:4321',
            assertRunning: () => undefined,
            ownEnding: async () => undefined,
            inspectorEndpoint: async () => 'ws://127.0.0.1:1235/worker',
            verifyInspector: async (candidate: typeof proxies.server) => {
              identities.push(candidate.name)
              if (candidate.name !== 'server') throw new Error('Foreign worker')
              return {
                pid:
                  options.distinctServerWorker &&
                  candidate === parentServerProxy
                    ? 1236
                    : 1235,
                processGroup: 1234,
                workspace: repository.directory,
                isMainThread:
                  !options.serverWorkerThread ||
                  candidate === parentServerProxy,
                threadId:
                  options.serverWorkerThread && candidate !== parentServerProxy
                    ? 1
                    : 0,
              }
            },
            close: async (): Promise<void> => {
              released.push('application')
            },
          }
        },
      },
    },
    options.manualClock
      ? {
          setTimeout: manualClock.setTimeout,
          clearTimeout: manualClock.clearTimeout,
          // The run measures how long it held a pause on this clock.
          performance: { now: manualClock.now },
        }
      : {},
    {
      // Load the extracted Next adapter in the same context so its workspace, port, launch, and bundle reads share this harness's stubs.
      './nextDevWebpackAdapter': resolve(
        __dirname,
        '../../nextDevWebpackAdapter.js',
      ),
    },
  )
  run = owned = new module.ConfiguredBrowserRun({
    directory: join(repository.directory, '.runtime'),
    workspace: repository.directory,
    node: process.execPath,
    definition,
    host: {
      id: 'vscode',
      productVersion: 'test',
      apiVersion: 'test',
      commit: 'test',
      chrome: { binary: '/stand-in/chrome', version: '' },
    },
    assertWorkspace() {},
    revealSource: async () => {},
  })
  // The browser events of a page pause in its stub of the server module, shared by the three helpers that report one, so their payloads stay alike.
  const emitStubScriptParsed = (reactCopy = false): void => {
    const modulePath =
      options.nextPackage?.toPackageRelative(server.source.path) ??
      server.source.path
    listeners.browser.get('Debugger.scriptParsed')?.({
      scriptId: SERVER_MODULE_STUB_ID,
      // React's fabricated copy of a Server Component module, the form a page that gets source maps for server code shows in an owner stack.
      url: reactCopy
        ? `about://React/Server/webpack-internal:///(rsc)/./${modulePath}?107`
        : `webpack-internal:///(app-pages-browser)/./${modulePath}`,
      executionContextId: 1,
    })
  }
  const emitStubPaused = (place: {
    lineNumber: number
    columnNumber: number
    hitBreakpoints: string[]
  }): void => {
    listeners.browser.get('Debugger.paused')?.(
      debuggerPausedEvent({
        callFrameId: SERVER_MODULE_STUB_ID,
        scriptId: SERVER_MODULE_STUB_ID,
        ...place,
      }),
    )
  }
  const emitStubStopped = (hitBreakpointIds: number[]): void => {
    run.onEvent(sessions.browser, {
      type: 'event',
      seq: ++sequence,
      event: 'stopped',
      body: { reason: 'breakpoint', threadId: 1, hitBreakpointIds },
    })
  }
  return {
    ...repository,
    run,
    definition,
    commands,
    released,
    serverRootRequests,
    foreignRequests,
    identities,
    launches,
    launchOptions,
    breakpoints,
    sessions,
    proxies,
    parentServerProxy,
    emitPause,
    observeRecording(
      observer: () => ViewportRecordingObserver | undefined,
    ): void {
      recordingObserver = observer
    },
    revokeDuringDomCheck(): void {
      revokeDuringDom = true
    },
    satisfyAfterBeforeInput(): void {
      afterReadyBeforeInput = true
    },
    /** Makes the after conditions hold or not after the input, so a test can change the page's answer between two reads. */
    setAfterReady(value: boolean): void {
      afterReadyAfterInput = value
    },
    /** How many times the run read the after conditions after the input. */
    afterReads(): number {
      return afterReadCount
    },
    /** How many times the run read the after conditions before the input: once per read of the page at the input boundary. */
    afterReadsBeforeInput(): number {
      return afterReadBeforeInputCount
    },
    /** Makes naming a paused place throw this failure, as a sealed map that cannot be read would at a deadline. */
    failPausePlace(message: string): void {
      pausePlaceFailure = message
    },
    /** Lets the page pause on the browser stop's declared line before the server's continue is requested; the run reads that pause when it asks the browser channel for earlier events, or else with the continue request. */
    pauseBrowserBeforeContinueRequest(): void {
      earlyBrowserPause = 'pending'
    },
    /** Makes a participant's channel answer the run's next read of its earlier pauses (the round trip a continuation makes before it resumes) with this failure, once. @example harness.failEarlierPauseRead('browser', 'Inspector channel closed') */
    failEarlierPauseRead(participant: Participant, message: string): void {
      earlierPauseReadFailure = { participant, message }
    },
    failRegistration(): void {
      failedRegistration = true
    },
    changeExecutedSource(): void {
      badSource = true
    },
    leavePauseUnbound(): void {
      unboundPause = true
    },
    bindForeignSource(): void {
      foreignBinding = true
    },
    /** Sends the editor's breakpoint list of the server stop's source once more, as the editor does when any breakpoint of that file changes. @example harness.leaveRegistrationUnansweredAtColumn(1); harness.resendServerRegistration() */
    resendServerRegistration(): void {
      acknowledge(bundle('server').sourcePath)
    },
    revokeServerRegistration(): void {
      failedRegistration = true
      acknowledge(bundle('server').sourcePath)
    },
    holdContinueResponse(): void {
      holdResponse = true
    },
    releaseContinueResponse(): void {
      holdResponse = false
      heldResponse?.()
    },
    emitResume(name: Participant): void {
      listeners[name].get('Debugger.resumed')?.({})
    },
    /** Sends the adapter's DAP `continued` alone, as js-debug announces every resume of its thread, also of a pause it resumed by itself, on the channel of its `stopped` events; the runtime's own resume is {@link emitResume}. @example harness.emitContinued('browser') */
    emitContinued(name: Participant): void {
      run.onEvent(sessions[name], {
        type: 'event',
        seq: ++sequence,
        event: 'continued',
        body: { threadId: 1 },
      })
    },
    /** Tells whether the run has ever entered a bounded wait with this description; it stays true after that wait ended, so a test that acts while the run is inside a wait reads {@link waitInProgress} instead. @example harness.waitEntered(SOURCE_BOUND_PAUSE_WAIT_DESCRIPTION) */
    waitEntered(description: string): boolean {
      return enteredWaits.includes(description)
    },
    /** Tells whether the run is inside a bounded wait with this description now, so a test can act while that wait is open; a wait that ended is no longer reported, so waiting for the next one of the same name does not pass at once. @example await waitUntil(() => harness.waitInProgress(ADAPTER_PAUSE_RETIREMENT_WAIT_DESCRIPTION), 'the wait') */
    waitInProgress(description: string): boolean {
      return waitsInProgress.includes(description)
    },
    /** Tells whether the harness answered a wait with this description itself ({@link expireSourceBoundWait}, {@link holdSourceBoundWait}) instead of handing it to the real wait. @example harness.waitSubstituted(SOURCE_BOUND_PAUSE_WAIT_DESCRIPTION) */
    waitSubstituted(description: string): boolean {
      return substitutedWaits.includes(description)
    },
    /** Keeps the next continuation from announcing the declared stop it reaches (that one stop only), so a test can send other events first and then release the stop's two notifications in the order it needs. @example const next = harness.holdNextPause(); next.stopped(); next.paused() */
    holdNextPause() {
      nextPauseHeld = true
      return {
        /** Sends the held stop's DAP `stopped` alone. */
        stopped: (): void => emitStopped(stops[currentIndex]!.participant),
        /** Announces the held stop's module and sends its runtime pause alone. */
        paused: (): void => emitDeclaredPause(stops[currentIndex]!.participant),
      }
    },
    /** Keeps the click from pausing at the first declared stop, as a server action that is still compiling or a line the input does not reach. */
    holdFirstPause(): void {
      firstPauseHeld = true
    },
    /** Keeps the input acknowledgement back after the last continuation, so a test can send events while the after conditions are still open. */
    holdInput(): void {
      inputHeld = true
    },
    releaseInput(): void {
      inputHeld = false
      inputResolve()
    },
    /** Reports a participant's declared pauses at this generated position instead of 0:0, as a breakpoint the debugger bound elsewhere in the module does. */
    pauseAt(name: Participant, lineNumber: number, columnNumber: number): void {
      pausedAt[name] = { lineNumber, columnNumber }
    },
    /** Announces a further script of a participant, as the runtime does for every module it parses. */
    announceScript(name: Participant, scriptId: string, url: string): void {
      listeners[name].get('Debugger.scriptParsed')?.({
        scriptId,
        url,
        executionContextId: 1,
      })
    },
    /**
     * Announces a participant's stop module as another webpack layer parses it, as Next does for one source file imported by several layers: a script of its own whose generated code differs from the sealed one (an extra leading line shifts every generated line by one), with its own inline source map.
     * The address is the sealed one with its first layer group replaced by `layer`; a layer that gives the sealed address back is refused, so a test cannot announce the sealed script as an instance.
     * @param name - The participant whose runtime parses the script.
     * @param scriptId - The new script's id.
     * @param layer - The webpack layer in the script address, e.g. `middleware`; it replaces the first layer group of the sealed address, whatever it is.
     * @param mappings - The instance's own source map mappings; `;AAAA` puts the one statement on generated line 2 (zero-based line 1).
     * @param retainedOriginal - The original text the instance's map retains instead of the frozen source, as a map of another file would.
     * @param shape - How the script's text names itself: `modulePlaceholder` adds Next's non-identifying `//# sourceURL=[module]` line before the effective one; `sourceUrl` replaces the effective address (a text that names another address).
     * @example harness.announceModuleInAnotherLayer('server', 'middleware', 'middleware', ';AAAA', undefined, { modulePlaceholder: true })
     */
    announceModuleInAnotherLayer(
      name: Participant,
      scriptId: string,
      layer: string,
      mappings: string,
      retainedOriginal?: string,
      shape: {
        modulePlaceholder?: boolean
        sourceUrl?: string
        /** Announces the script at the sealed address itself, as a runtime parses a shared module again at a route's first compile; `layer` is then ignored. */
        sameAddress?: boolean
      } = {},
    ): void {
      const sealed = bundle(name),
        url = shape.sameAddress
          ? sealed.scriptUrl
          : sealed.scriptUrl.replace(/\([^)/]+\)/, `(${layer})`),
        map = {
          ...JSON.parse(sealed.sourceMap),
          mappings,
          ...(retainedOriginal === undefined
            ? {}
            : { sourcesContent: [retainedOriginal] }),
        }
      if (url === sealed.scriptUrl && !shape.sameAddress)
        throw new Error(
          `The layer ${layer} derives the sealed address ${url}; announce another layer`,
        )
      instanceSources.set(
        scriptId,
        `"use strict";\n${sealed.javascript}\n${shape.modulePlaceholder ? '//# sourceURL=[module]\n' : ''}//# sourceURL=${shape.sourceUrl ?? url}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`,
      )
      listeners[name].get('Debugger.scriptParsed')?.({
        scriptId,
        url,
        executionContextId: 1,
      })
    },
    /**
     * Announces a participant's stop module again at the sealed address under a new script id, as the runtime does for a shared server module at the first compile of another route: the generated code differs from the sealed script's by the extra leading line, with its own inline source map.
     * @example harness.announceModuleAgain('server', 'second', ';AAAA')
     */
    announceModuleAgain(
      name: Participant,
      scriptId: string,
      mappings: string,
      retainedOriginal?: string,
    ): void {
      this.announceModuleInAnotherLayer(
        name,
        scriptId,
        '',
        mappings,
        retainedOriginal,
        { sameAddress: true },
      )
    },
    /** Every `Debugger.getScriptSource` the run sent, in order, with the participant and script it asked about. */
    scriptSourceReads,
    /** Keeps the run's reads of one script's text unanswered until released, as a runtime that is slow or never answers does (a release never called is a read that never answers). @example const read = harness.holdScriptSourceRead('server', 'middleware'); read.release() */
    holdScriptSourceRead(
      name: Participant,
      scriptId: string,
    ): { release(): void } {
      let release = (): void => {}
      heldScriptSourceReads.set(
        `${name}:${scriptId}`,
        new Promise<void>((resolve) => {
          release = resolve
        }),
      )
      return { release }
    },
    /** Makes the runtime fail the run's read of one script's text with this message, as a runtime that cannot serve a script does. @example harness.failScriptSourceRead('server', 'middleware', 'No script with this id') */
    failScriptSourceRead(
      name: Participant,
      scriptId: string,
      message: string,
    ): void {
      failedScriptSourceReads.set(`${name}:${scriptId}`, message)
    },
    /** Changes the text the runtime holds for an announced instance, as a rebuild would after the run accepted the script. @example harness.changeScriptText('middleware') */
    changeScriptText(scriptId: string): void {
      instanceSources.set(
        scriptId,
        `${instanceSources.get(scriptId)}\n// edited after the run accepted the script`,
      )
    },
    /** Reports the debugger's pause at a breakpoint of a participant at a chosen generated place of a chosen script, then the adapter's `stopped` for it, as js-debug does for a breakpoint it set in that script. @example harness.pauseInScript('server', 'middleware', 1, 0) */
    pauseInScript(
      name: Participant,
      scriptId: string,
      lineNumber: number,
      columnNumber: number,
    ): void {
      listeners[name].get('Debugger.paused')?.(
        debuggerPausedEvent({
          callFrameId: name,
          scriptId,
          lineNumber,
          columnNumber,
          hitBreakpoints: ['native'],
        }),
      )
      emitStopped(name)
    },
    /** Reports a runtime pause with no debugger stop at a chosen generated place, as the debug adapter's own breakpoints and hooks arrive. */
    emitUnannouncedPause(
      name: Participant,
      place: {
        scriptId: string
        lineNumber: number
        columnNumber: number
        functionName: string
        hitBreakpoints: string[]
        /** `instrumentation` for the runtime's own source-map pause; a breakpoint pause otherwise. */
        reason?: string
      },
    ): void {
      listeners[name].get('Debugger.paused')?.(
        debuggerPausedEvent({ callFrameId: 'adapter-frame', ...place }),
      )
    },
    /**
     * Pauses the page at a server stop's breakpoint in its stub of the server module, as js-debug does when the editor sent that breakpoint to the browser session too and the stub's map holds its line: the runtime pause at the stub's first line, then the `stopped` whose breakpoint ids name the server breakpoint's id in the browser session. The run's next browser `continue` resumes only this pause.
     * @param serverBreakpoint - The server stop's editor breakpoint, whose adapter id the `stopped` names first.
     * @param otherHitIds - Adapter ids of further breakpoints the same pause hit (a breakpoint of the page's own at the same place), named after the server breakpoint's; none by default.
     * @example
     * harness.pauseBrowserAtServerBreakpoint(harness.breakpoints[0]!)        // hitBreakpointIds: [12]
     * harness.pauseBrowserAtServerBreakpoint(harness.breakpoints[0]!, [999]) // hitBreakpointIds: [12, 999]
     */
    pauseBrowserAtServerBreakpoint(
      serverBreakpoint: { id: string },
      otherHitIds: readonly number[] = [],
    ): void {
      stubPausesAwaitingResume++
      emitStubScriptParsed()
      emitStubPaused(SERVER_MODULE_STUB_START)
      emitStubStopped([adapterId(serverBreakpoint), ...otherHitIds])
    },
    /**
     * Pauses the page in React's copy of the server module (`about://React/Server/…`), as js-debug does when the editor sent a server stop's breakpoint to the browser session and the page holds a fake function for that Server Component: the runtime pause, then the `stopped` whose breakpoint ids name the server breakpoint's id in the browser session.
     * @param serverBreakpoint - The server stop's editor breakpoint, whose adapter id the `stopped` names first.
     * @param otherHitIds - Adapter ids of further breakpoints the same pause hit, named after the server breakpoint's; none by default.
     * @example harness.pauseBrowserInReactServerCopy(harness.breakpoints[0]!, [999])
     */
    pauseBrowserInReactServerCopy(
      serverBreakpoint: { id: string },
      otherHitIds: readonly number[] = [],
    ): void {
      stubPausesAwaitingResume++
      emitStubScriptParsed(true)
      emitStubPaused(SERVER_MODULE_STUB_START)
      emitStubStopped([adapterId(serverBreakpoint), ...otherHitIds])
    },
    /**
     * Pauses the page in its stub of the server module and keeps the adapter's `stopped` back: the runtime's pause is read now, and the `stopped` that names the server breakpoint only when the test calls `stopped`, as an adapter that first resolves which breakpoints were hit reports it.
     * @example const stub = harness.pauseBrowserInServerStub(harness.breakpoints[0]!); harness.advance(300); stub.stopped()
     */
    pauseBrowserInServerStub(serverBreakpoint: { id: string }): {
      stopped(): void
    } {
      stubPausesAwaitingResume++
      emitStubScriptParsed()
      emitStubPaused(SERVER_MODULE_STUB_START)
      return {
        stopped: (): void => {
          emitStubStopped([adapterId(serverBreakpoint)])
        },
      }
    },
    /**
     * Announces the page's pause at a server stop's breakpoint in the order the two channels were read natively: the adapter's `stopped`, which names the server breakpoint, first, and the runtime's pause only when the test calls `paused`.
     * @example const stub = harness.announceBrowserStopAtServerBreakpoint(harness.breakpoints[0]!); stub.paused()
     */
    announceBrowserStopAtServerBreakpoint(serverBreakpoint: { id: string }): {
      paused(): void
      pausedAtBreakpoint(lineNumber: number, columnNumber: number): void
    } {
      stubPausesAwaitingResume++
      emitStubScriptParsed()
      emitStubStopped([adapterId(serverBreakpoint)])
      return {
        paused: (): void => {
          emitStubPaused(SERVER_MODULE_STUB_START)
        },
        /** Sends the runtime's pause at the breakpoint itself, at this zero-based generated place of the stub, as the native journal shows it after the debugger's own pause at the module's first position (`paused`, which the debugger resumes itself): the breakpoint the debugger set in that script by its id. */
        pausedAtBreakpoint: (
          lineNumber: number,
          columnNumber: number,
        ): void => {
          emitStubPaused({
            lineNumber,
            columnNumber,
            hitBreakpoints: [`4:${lineNumber}:0:${SERVER_MODULE_STUB_ID}`],
          })
        },
      }
    },
    /** Makes the browser's adapter refuse the run's resume of the next page pause at a server stop's breakpoint, as an adapter whose thread is no longer paused does. @example harness.refuseStubResume() */
    refuseStubResume(): void {
      stubResume = 'refused'
    },
    /** Makes the browser's adapter answer the run's resume of the next page pause at a server stop's breakpoint while the page stays paused: the request succeeds and neither a `continued` nor a resume of the page's runtime follows. @example harness.answerStubResumeWithoutResuming() */
    answerStubResumeWithoutResuming(): void {
      stubResume = 'unresumed'
    },
    /** Keeps the browser adapter's answer to the run's resume of the next page pause at a server stop's breakpoint back until released, so a test can let time pass while the page is still paused. @example const resume = harness.holdStubResume(); harness.advance(300); resume.release() */
    holdStubResume(): { release(): void } {
      let release = (): void => {}
      stubResume = new Promise<void>((resolve) => {
        release = resolve
      })
      return { release }
    },
    /** Ends the wait for an accepted stop's own pause after one look, as its 3 s bound would. */
    expireSourceBoundWait(): void {
      sourceBoundWaitExpired = true
    },
    /** Keeps the run's wait for an accepted stop's own pause open instead of ending it after 3 s, so a test can tell a pause admitted at once from one adopted when that wait ends. @example harness.holdSourceBoundWait() */
    holdSourceBoundWait: sourceBoundWait.hold,
    // A changed native frame must not inherit a previously captured source pause.
    movePausedFrame(line: number, column = 1): void {
      pausedLine = line
      pausedColumn = column
    },
    /** Makes every declared stop's DAP `stopped` event list these adapter breakpoint ids in `hitBreakpointIds`, as js-debug does for a pause at a breakpoint; the first registered breakpoint's id is 12. @example harness.reportHitBreakpoints([12]) */
    reportHitBreakpoints(ids: number[]): void {
      stoppedHitBreakpointIds = ids
    },
    /** Reports the paused top frame in this file instead of the stop's own source. */
    movePausedFrameToFile(path: string): void {
      pausedPath = path
    },
    /** Keeps the adapter's next binding lookup unanswered until released, so a test can act while a paused stop's bound position is still unknown. @example const lookup = harness.holdBindingLookup(); await lookup.started; lookup.release() */
    holdBindingLookup() {
      let release = (): void => {},
        entered = (): void => {}
      const started = new Promise<void>((resolve) => {
          entered = resolve
        }),
        wait = new Promise<void>((resolve) => {
          release = resolve
        })
      heldBindingLookup = { wait, entered }
      return { started, release }
    },
    /** Reports a participant's verified binding at this position instead of 1:1. */
    bindAt(name: Participant, line: number, column: number): void {
      boundAt[name] = { line, column }
    },
    /** Sends the adapter's DAP `breakpoint` event for every breakpoint in the editor: verified at this position, as js-debug reports a pending breakpoint when its module loads; without a column the adapter names the line only. Afterwards the editor stand-in answers a breakpoint requested at column 1 without a column, as VS Code and Cursor do. */
    announceBreakpointVerified(
      name: Participant,
      line: number,
      column?: number,
    ): void {
      announceVerified(name, line, column)
    },
    /** Makes a participant's adapter verify its breakpoints by news at this position right after it answered their registration as unverified, as an adapter that resolves a breakpoint after its reply does; until that news the editor stand-in answers the binding as unverified. @example harness.verifyRegistrationsByNews('browser', 1, 3) */
    verifyRegistrationsByNews(
      name: Participant,
      line: number,
      column: number,
    ): void {
      verifiedByNewsAt[name] = { line, column }
    },
    /** Makes the server's adapter announce the server module and report its breakpoints verified at this position while the run reads the after conditions before the input, once: the news arrives between the page reads and the last receipt check. @example harness.announceServerBreakpointVerifiedDuringDomCheck(4, 1) */
    announceServerBreakpointVerifiedDuringDomCheck(
      line: number,
      column: number,
    ): void {
      newsDuringDomCheck = { line, column }
    },
    /** Keeps the adapter's next answer to a break location request back until released (or the connection closes), so a test can act while that judgement is still open; later requests are answered at once. @example const answer = harness.holdBreakLocationAnswer(); answer.release() */
    holdBreakLocationAnswer(): { release(): void } {
      heldBreakLocationAnswer = new Promise<void>((resolve) => {
        releaseBreakLocationAnswer = resolve
      })
      return { release: (): void => releaseBreakLocationAnswer() }
    },
    /** Acknowledges later registrations as verified at this position, as an adapter does for a module that is already loaded. */
    acknowledgeRegistrationsAt(line: number, column: number): void {
      acknowledgedAt = () => ({ line, column })
    },
    /** Acknowledges later registrations as verified where this debugger model binds the position the editor requested, so a second request can bind elsewhere than the first. @example harness.acknowledgeRegistrationsWith((requested) => requested.column === 7 ? { line: 2, column: 1 } : requested) */
    acknowledgeRegistrationsWith(
      bind: (requested: { line: number; column: number }) => {
        line: number
        column: number
      },
    ): void {
      acknowledgedAt = bind
    },
    /**
     * Keeps the page's adapter's replies to every later registration back until `answer` is called, as js-debug answers a registration only once it has set the breakpoint in every script of the page while the page can already pause at it (Cycle 0136, F2): until the reply the run knows no id of that breakpoint in the page.
     * A held reply sends its verification news ({@link verifyRegistrationsByNews}) when it is released; replies a test never releases are dropped with the harness on purpose (the bounded-hold test needs an answer that never comes).
     * @returns `answer`, which sends the held replies in order and lets later ones through at once.
     * @example
     * const answers = harness.holdBrowserAnswers()
     * await harness.run.prepare()
     * harness.pauseBrowserInReactServerCopy(harness.breakpoints[0]!)
     * answers.answer()
     */
    holdBrowserAnswers(): { answer(): void } {
      heldBrowserAnswers = []
      return {
        answer: (): void => {
          const held = heldBrowserAnswers ?? []
          heldBrowserAnswers = undefined
          for (const respond of held) respond()
        },
      }
    },
    /** Makes the page's adapter alone answer every later registration as verified at this place, as js-debug binds a server stop's breakpoint in React's copy of the module on another line than the server does; the stop's owner refuses that place for the page session, and the server's answer is unchanged (Cycle 0136, F2). @example harness.answerBrowserRegistrationsAt(40, 1) */
    answerBrowserRegistrationsAt(line: number, column: number): void {
      browserAnsweredAt = { line, column }
    },
    /** Leaves every registration request unanswered that holds a breakpoint requested at this one-based column, as an adapter that has not replied yet does. @example harness.leaveRegistrationUnansweredAtColumn(1) */
    leaveRegistrationUnansweredAtColumn(column: number): void {
      unansweredColumn = column
    },
    /** Makes a participant's adapter answer `Debugger.getPossibleBreakpoints` with these zero-based generated places, within the range the run asks for; with a script id only for that script (another layer's instance has its own places), otherwise for every script. @example harness.listPossibleBreakLocations('server', [{ lineNumber: 0, columnNumber: 0 }]) */
    listPossibleBreakLocations(
      name: Participant,
      locations: GeneratedPlace[],
      scriptId?: string,
    ): void {
      if (scriptId === undefined) possibleBreakLocations[name] = locations
      else possibleBreakLocationsOfScript.set(`${name}:${scriptId}`, locations)
    },
    /** Every `Debugger.getPossibleBreakpoints` range the run asked for, in order, as the run sent it. */
    breakLocationRequests,
    /** The adapter's id of an editor breakpoint, as its registration reply and its `breakpoint` events name it. */
    adapterId,
    /** Makes the click execute the browser stop's line before the first declared stop pauses. */
    runBrowserLineOnInput(): void {
      browserLineRunsOnInput = true
    },
    /** Reports the paused binding under another adapter id than the acknowledged registration. */
    rebindPauseId(): void {
      reboundPauseId = true
    },
    /** Makes the editor answer nothing for an owned breakpoint the adapter verified, as VS Code 1.145.2 does right after a stop (C94-L1); `removed` also takes the breakpoint out of the editor first, as a learner's removal. @example harness.forgetBindingInEditor('kept') */
    forgetBindingInEditor(mode: 'kept' | 'removed'): void {
      editorForgetsBinding = mode
    },
    /** Moves a manual clock forward and fires every run timer that is due by then; it does nothing for a run on real timers. @example harness.advance(20_000) */
    advance: manualClock.advance,
    /**
     * Pauses the page in one of its own scripts that no declared stop owns, then reports the adapter's `stopped` naming a breakpoint of the page's own (adapter id 999), as a pause nobody declared arrives.
     * @param scriptUrl - The address the page announces for the paused script.
     * @param place - The zero-based generated line and column of the pause.
     * @example harness.pauseBrowserInOwnScript('webpack-internal:///(app-pages-browser)/./app/view/search.tsx', 4, 2)
     */
    pauseBrowserInOwnScript(
      scriptUrl: string,
      place: { lineNumber: number; columnNumber: number },
    ): void {
      listeners.browser.get('Debugger.scriptParsed')?.({
        scriptId: 'page-own-script',
        url: scriptUrl,
        executionContextId: 1,
      })
      listeners.browser.get('Debugger.paused')?.(
        debuggerPausedEvent({
          callFrameId: 'page-own-script',
          scriptId: 'page-own-script',
          ...place,
          hitBreakpoints: ['page-own'],
        }),
      )
      run.onEvent(sessions.browser, {
        type: 'event',
        seq: ++sequence,
        event: 'stopped',
        body: { reason: 'breakpoint', threadId: 1, hitBreakpointIds: [999] },
      })
    },
    emitBrowserAdapterPause(): void {
      listeners.browser.get('Debugger.paused')?.(
        debuggerPausedEvent({
          callFrameId: 'adapter',
          scriptId: 'adapter-internal',
          lineNumber: 0,
          columnNumber: 0,
          hitBreakpoints: ['adapter-internal'],
        }),
      )
    },
  }
}
