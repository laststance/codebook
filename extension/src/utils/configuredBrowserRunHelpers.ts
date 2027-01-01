import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'
import { z } from 'zod'

import type { ApiSealCode } from '../apiSealRefusals'
import type { apiServerDeclarationSchema } from '../apiServerDeclarationSchema'
import type { ApiRequestFact, ObservedPage } from '../configuredStudySchemas'
import {
  REPOSITORY_CONDITION_LIMIT,
  REPOSITORY_PATH_LIMIT_CHARS,
} from '../constants'
import type {
  CdpScriptId,
  OneBasedColumn,
  OneBasedLine,
  OperationNumber,
  StopIndex,
} from '../domainTypes'
import type { OwnedRepositoryBreakpoint } from '../ownedRepositoryBreakpoint'
import type { BundleSource } from '../repositoryBundle'
import {
  configuredDomFailureSchema,
  configuredTextReadingsSchema,
} from '../repositoryConfigSchemas'
import type { ConfiguredRuntimeSnapshot, Participant } from '../runtime'
import type { Cdp } from '../runtimeSupport/cdp'
import type { PauseGate, PauseIdentity } from '../runtimeSupport/pauseGate'

import { afterOperationOf } from './afterOperationOf'
import type { ConfiguredStop } from './configuredStops'
import type { BundleVerifier } from './createBundleVerifier'
import type { HoldAwareTimeout } from './createHoldAwareTimeout'
import type { RenderRunMessageInput } from './describeRenderRunMessage'
import type { NextRouterName } from './findNextRouteFolder'
import type { GeneratedPosition } from './isGeneratedPositionBefore'
import { isPhpObservedSource } from './isPhpObservedSource'
import type { FrameDocument } from './isSameFrameDocument'
import type { launchDevelopmentServer } from './launchDevelopmentServer'
import type { FrozenLibraryBuild } from './libraryBuildStop'
import type { LoadedModuleName } from './moduleLoadedInOtherCase'
import type { PagesDataFunctionHitVerdict } from './pagesDataFunctionHitVerdictOf'
import type { PageStopResumeReason } from './pageStopHitVerdictOf'
import type { DevelopmentServerLayer } from './readDevelopmentBundle'
import type { RouteHandlerResumeReason } from './routeHandlerHitVerdictOf'
import type { RouteHandlerKind } from './routeHandlerProfile'
import type { SfcStopRegion } from './runtimeComponentScriptRange'
import type { ServerRenderHitVerdict } from './serverRenderHitVerdictOf'
import type { MappedPositionsScan } from './sourceMapMappedPositions'
import type { UnprovenReason } from './unprovenHitWords'

/** The state of the entry-load phase. */
export type EntryLoadState = {
  done: { promise: Promise<void>; resolve: () => void }
  finishing: boolean
  loaderId: string | undefined
  startedAtMs: number
  pausedStops: string[]
  /** When a look first found the page loaded, since the load began or the last stop was continued. */
  loadedAtMs?: number
  /** When the last stop of this load was continued: what came next has its time from there. */
  continuedAtMs?: number
  /** When the run last went on without a stop that was not reached. */
  passedAtMs?: number
  /** When the wait for the stops of the page began, once none on the server was left. */
  completedAtMs?: number
  readInFlight?: boolean
  timer?: ReturnType<typeof setInterval>
}

/** The run's real entry load as `Page.navigate` asked for it; `document` is set once the answer arrives and names the document the navigation committed. */
export type EntryNavigation = { document?: FrameDocument }

/** What the run noted when it first received an event. */
export type EventReceipt = {
  order: number
  wallMs: number
  mainFrameDocument: FrameDocument | undefined
  entryNavigation: EntryNavigation | undefined
}

/** Where a server stop's paint read runs: the main frame's document when the server paused, and an isolated world made in it before the stop's image was requested. */
export type PaintReadWorld = {
  document: FrameDocument
  contextId: number
}

/** One script a runtime parsed for a declared stop's module: the sealed one, or the same module loaded for another webpack layer. */
export type StopModule = {
  bundle: BundleSource
  verifier: BundleVerifier
  script?: Protocol.Debugger.ScriptParsedEvent
  coexisting?: true
}

/** An accepted instance of a declared stop's module for another webpack layer: its own bundle and map, and the column its map puts the stop's bound statement at. */
export type StopInstance = StopModule & {
  script: Protocol.Debugger.ScriptParsedEvent
  boundColumn?: {
    line: OneBasedLine
    column: OneBasedColumn
    instanceColumn: number
  }
}

/** What a hit of an armed server stop means: App Router's verdict or a Pages data-function verdict. */
export type ServerHitVerdict =
  ServerRenderHitVerdict | PagesDataFunctionHitVerdict

/** The verdicts the run resumes a hit by. */
export type ResumeHitVerdict = Extract<ServerHitVerdict, { action: 'resume' }>

/** The verdict for a pause in the server's copy of a browser library stop's module (`breakpoint.browser-library-copy`): resumed and journaled, never counted. */
export type BrowserLibraryCopyVerdict = {
  action: 'resume'
  event: 'breakpoint.browser-library-copy'
}

/** The verdict for a pause in the server's copy of a client component that holds a browser stop of the entry load (`breakpoint.server-copy-resumed`). */
export type EntryBrowserServerCopyVerdict = {
  action: 'resume'
  event: 'breakpoint.server-copy-resumed'
  file: string
  line: OneBasedLine
}

/** The verdict for a hit of a provisional breakpoint that is no module evaluation. */
export type PreparationHitVerdict = {
  action: 'resume'
  event: 'breakpoint.preparation-hit-resumed'
}

/** The verdict for a hit of a route-handler stop that is not the learner's request. */
export type RouteHandlerHitResumeVerdict = {
  action: 'resume'
  event: 'breakpoint.route-handler-resumed'
  reason: RouteHandlerResumeReason
  declaredIndex: StopIndex
}

/** The verdict for a hit of a later page's stop that is not the learner's. */
export type PageStopHitResumeVerdict = {
  action: 'resume'
  event: 'breakpoint.page-stop-resumed'
  reason: PageStopResumeReason
  declaredIndex: StopIndex
}

/** The verdict for the page's pause at the first line of a module in which stops wait: it goes on once they are placed. */
export type ModuleStartResumeVerdict = {
  action: 'resume'
  event: 'breakpoint.module-start'
  declaredIndexes: StopIndex[]
}

/** The verdict for a hit of an armed API stop that came before its operation's input was dispatched. */
export type ApiBeforeInputVerdict = {
  action: 'resume'
  event: 'breakpoint.api-before-input'
  declaredIndex: StopIndex
}

/** The verdict for a hit of a stop that was armed with its operation and came before the input of that operation was sent. */
export type BeforeOperationVerdict = {
  action: 'resume'
  event: 'breakpoint.before-operation'
  declaredIndex: StopIndex
}

/** The verdict for a server pause in a server library stop's file that is nobody's stop. */
export type LibraryCopyVerdict = {
  action: 'resume'
  event: 'breakpoint.library-copy'
  scriptUrl: string
}

/** The `Network` events that end a request, which drops it from the outstanding page requests. */
export const PAGE_REQUEST_END_EVENTS = [
  'Network.responseReceived',
  'Network.loadingFailed',
  'Network.loadingFinished',
] as const

/** A route file that declares the Edge runtime, which Codebook's Node debugger cannot pause. */
export const EDGE_RUNTIME_DECLARATION =
  /(?:^|[;{}])[ \t]*export\s+const\s+runtime\s*(?::[^=\n]+)?=\s*(['"])edge\1/m

/** Which request led to the server pause a stop is sealed at: one of Codebook's own before the operations, or one of the learner's operation, in a route handler, the app's own API or the Vite dev server's process. */
export type SealedPauseOrigin =
  | 'readiness'
  | 'warm-load'
  | 'route-handler'
  | 'api-server'
  | 'vite-server'
  | 'page'

/** Tells whether a server pause belongs to one of Codebook's own requests, not to the learner's operation. @example isPreparationOrigin('vite-server') // => false */
export function isPreparationOrigin(
  origin: SealedPauseOrigin,
): origin is 'readiness' | 'warm-load' {
  return origin === 'readiness' || origin === 'warm-load'
}

/** What the handling of a page pause at a server stop's breakpoint reads of that stop, whether it has paused already or still waits for its request. */
export type ServerStopPlace = Pick<PreparedStop, 'participant' | 'source'> &
  Partial<Pick<ModuleStop, 'library'>> & { declaredIndex: StopIndex }

/** A declared stop whose breakpoint the editor sets in the page's session too: a prepared stop, or one that still waits in the Vite dev server's process. The breakpoint is the same one before and after the stop paused, so it tells the stop. */
export type PageBreakpointStop = ServerStopPlace &
  Pick<ModuleStop, 'breakpoint'>

/** What a run keeps per stop (server or browser) in a workspace library, frozen before any process starts. */
export type LibraryFreeze = {
  frozen: FrozenLibraryBuild
  sourceText: string
  realRoot: string
  participants: Set<Participant>
  appBrowser?: {
    appResolvedPaths: Readonly<Record<string, readonly string[]>>
    sourceRealPath: string
  }
}

/** The library part of a prepared stop: the stop is run in built terms (the sealed bundle is the built file), and these fields translate back to the library source. */
export type LibraryStopState = LibraryFreeze & {
  builtPath: string
  builtLine: number
  declared: { line: OneBasedLine; column: OneBasedColumn }
  runtimePath: string
}

/** One server stop of the preparation window: its provisional native breakpoint and the declared source it was placed from. */
export type ProvisionalStop = {
  stop: ConfiguredStop
  index: StopIndex
  breakpoint: OwnedRepositoryBreakpoint
  sourcePath: string
  sourceText: string
  packageRelative: string
  requestedLine: number
  prepared?: PreparedStop
}

/** What every server stop has that waits for a request of the page: its declaration, the operation the request follows, the declared file, and the stop itself once it paused. */
type WaitingRequestStop = {
  stop: ConfiguredStop
  index: StopIndex
  route: string
  operationIndex: OperationNumber
  sourcePath: string
  sourceText: string
  packageRelative: string
  requestedLine: number
  claimedRequest?: string
  prepared?: PreparedStop
}

/** One server stop in JavaScript that js-debug arms by source in its operation's turn: an App Router route handler, a Pages API route, the app's own API, or the Vite dev server's process. */
export type RouteHandlerStop = WaitingRequestStop & {
  kind: Exclude<RouteHandlerKind, 'php-request'>
  breakpoint?: OwnedRepositoryBreakpoint
  resumed: Map<RouteHandlerResumeReason, number>
  /** Of the hits that were let go on as `unclassified` in a run on Turbopack, why nothing proves what ran. */
  unproven: Map<UnprovenReason, number>
}

/** One stop in the PHP that serves a request of the page. PHP's debugger holds its breakpoint from the start and tells the hits that ran on, so nothing is armed at an operation and nothing is counted here. */
export type PhpRequestStop = WaitingRequestStop & {
  kind: 'php-request'
  breakpoint: StopMark
}

/** One stop in the code of a page the run comes to later: in the page itself, or in the server code Next runs for it. It is armed by file and line in its operation's turn, as a route handler is, and judged by the page it belongs to. */
export type PageStop = WaitingRequestStop & {
  kind: 'page'
  /** The declared page: a path, or a route pattern. */
  page: string
  /** Whether the stop stands in the project's proxy or middleware, which runs for the request of the page and before any code of it. */
  isGuard: boolean
  router: NextRouterName
  /** Whether the files of the application do not say which router answers the entry path, as behind a rewrite, so that `router` is not known before Next answered. */
  isOpen: boolean
  /** The file's path as Next names the module: from the application's folder. */
  modulePath: string
  breakpoint?: OwnedRepositoryBreakpoint
  /** Every id a debugger gave the breakpoint, by session: kept past its removal, since a hit can be on its way while the breakpoint goes. */
  ownIds: Map<string, Set<number>>
  /** Set once the run goes on without the stop: `leaving` while its breakpoint can still stop the program, which is let go on then, `gone` once the removal was confirmed. */
  givenUp?: 'leaving' | 'gone'
  resumed: Map<PageStopResumeReason, number>
  /** Of the hits that were let go on, those of which nothing proves what ran, by the reason. */
  unproven: Map<UnprovenReason, number>
  /** Whether the declaration names no page, so that the stop waits for the one that answers the entry path: `page` and `route` are known once it answered. */
  isOfEntryPage: boolean
}

/** What a hit of a {@link PageStop} was found to be, kept on the stop that was sealed from it. */
export type PageStopPause = {
  page: ObservedPage
  isGuard: boolean
  router: NextRouterName
  classified: Extract<ServerHitVerdict, { action: 'pause' }>
  /** What the server ran, where the judgement tells it and not the script's address. */
  execution?: 'server-render' | 'server-action' | 'proxy'
  /** Set where the line ran as its own file was loaded, once and for no page. */
  scope?: 'module'
  /** Set where that happened in a request of Codebook's own, before the page was asked for. */
  preparationRequest?: PreparationWindow['request']
}

/** A pause the runtime reported and nobody decided on yet. */
export type HeldPause = NonNullable<
  DebugParticipant['copyPause' | 'unannouncedPause']
>

/** A stop that waits for what an operation leads to: a request of the page, whatever language answers it, or a page of its own. */
export type HandlerStop = RouteHandlerStop | PhpRequestStop | PageStop

/** The preparation window of a Next run with an entry-render server stop. */
export type PreparationWindow = {
  request: 'readiness' | 'warm-load'
  provisional: ProvisionalStop[]
  timeout: HoldAwareTimeout
  heldAtMs?: number
  heldDuringRequest: boolean
}

/** What every prepared stop has, whatever runs its code: its declaration, its place in the declared list and, at a pause in a server, the page's request that code served. */
type DeclaredStop = ConfiguredStop & {
  declaredIndex: StopIndex
  apiRequest?: ApiRequestFact
}

/** A prepared stop in a module, of the page or of JavaScript on the server: the run sealed the module it lies in, and js-debug pauses it in the script the runtime parsed for that module. */
export type ModuleStop = DeclaredStop & {
  preparationRequest?: 'readiness' | 'warm-load'
  /** Set for a stop of a later page: which page its pause belongs to, judged before it was sealed. */
  laterPage?: PageStopPause
  routeHandler?: { method: string; route: string; path: string }
  apiRoute?: { method: string; route: string; path: string }
  library?: LibraryStopState
  /** Set for `.svelte` and `.vue` browser stops: bounds placement, declaration scans, incomplete-map fallbacks, break locations, and pause acceptance to the declared SFC block. */
  sfcRegion?: SfcStopRegion
  /** Pre-split physical lines of `bundle.source`, retained for SFC-aware fallback and declaration checks without re-splitting per line. */
  sourceLines?: readonly string[]
  bundle: BundleSource
  verifier: BundleVerifier
  script?: Protocol.Debugger.ScriptParsedEvent
  /** The name the page loaded the file under when it differs from the file's own in letter case; the stop is sealed and watched under it. */
  loadedAs?: LoadedModuleName
  instances: Map<CdpScriptId, StopInstance>
  unusableInstances: Map<CdpScriptId, { url: string; reason: string }>
  sealedLayer?: DevelopmentServerLayer
  breakpoint?: OwnedRepositoryBreakpoint
  /** The place of the stop at whose Continue this one was armed, for a stop that could not be armed with its operation: the page had not loaded its file, or another stop had its place. Nothing is known of its line before that. */
  armedAtContinueOf?: string
  scan: MappedPositionsScan
  armed: { line: OneBasedLine; column: OneBasedColumn }
  earliestRequestLine: number
  firstRequest?: { line: OneBasedLine; column: OneBasedColumn }
  bound?: { line: OneBasedLine; column: OneBasedColumn }
  acceptsBoundLine: (line: OneBasedLine) => boolean
  bindingRefusal: (line: OneBasedLine) => string | undefined
  judgedBinding?: {
    line: OneBasedLine
    column: OneBasedColumn
    generated?: GeneratedPosition
    scriptId?: CdpScriptId
  }
}

/** All a run keeps of the breakpoint of a PHP stop: whether PHP still pauses there. PHP's debugger owns the breakpoint itself. */
export type StopMark = {
  readonly retired: boolean
  /** From now on every request runs over the line. */
  retire(): void
}

/** A prepared stop in the PHP that serves a request of the page. PHP runs the declared file itself, so there is no bundle, no map, no script and no place a debugger could move the stop to. */
export type PhpStop = DeclaredStop & {
  /** Tells the stop from one in a module ({@link isPhpStop}). */
  language: 'php'
  /** The declared file, equal to the accepted hash. */
  sourceText: string
  breakpoint: StopMark
}

/** One declared stop, ready to pause. What runs its code decides which of the two it is, and every step that reads a module, a map or a script asks first. */
export type PreparedStop = ModuleStop | PhpStop

/**
 * Tells whether a prepared stop lies in PHP.
 * Called wherever the run goes on to a stop's module, map, script or breakpoint of js-debug.
 * @param stop - A prepared stop.
 * @returns `true` for a stop of a `laravel-dev` run's PHP, `false` for a stop in a module.
 * @example isPhpStop(stop) ? stop.sourceText : stop.bundle.source
 */
export function isPhpStop(stop: PreparedStop): stop is PhpStop {
  return 'language' in stop
}

/**
 * Keeps the stops that lie in a module, for a look at scripts, maps or js-debug's breakpoints, which a PHP stop has none of.
 * @param stops - Prepared stops in any order.
 * @returns The stops in a module, in the same order.
 * @example moduleStopsOf(this.stops).some((stop) => stop.script === undefined)
 */
export function moduleStopsOf(stops: readonly PreparedStop[]): ModuleStop[] {
  return stops.filter((stop): stop is ModuleStop => !isPhpStop(stop))
}

/**
 * Gives a stop to a step that only a stop in a module can answer: undefined where there is none, and where it lies in PHP.
 * @param stop - The stop, or undefined past the last one.
 * @returns The stop in a module.
 * @example asModuleStop(this.stops[this.stopIndex])?.script
 */
export function asModuleStop(
  stop: PreparedStop | undefined,
): ModuleStop | undefined {
  return stop === undefined || isPhpStop(stop) ? undefined : stop
}

/**
 * Gives the stop of a pause that js-debug announced. PHP's pauses never take this way: PHP's own debugger reads them.
 * @param stop - The stop at the run's position.
 * @returns The stop in a module.
 * @throws When there is none, or it lies in PHP: a pause was led to a stop it cannot belong to.
 * @example requireModuleStop(this.stops[this.stopIndex]).bundle.sourcePath
 */
export function requireModuleStop(stop: PreparedStop | undefined): ModuleStop {
  const inModule = asModuleStop(stop)
  if (!inModule) throw new Error('No declared stop in a module is due here')
  return inModule
}

/** The wait `completeOperation` is in, which decides how the run's deadline words its failure. */
export type OperationWait = 'pauses' | 'after' | 'run-after'

/** What a server stop's registration says when a deadline expires. */
export type RegistrationStatus =
  | { status: 'pending' | 'bound' | 'unknown' }
  | {
      status: 'refused'
      reason: string
      movedTo?: { line: OneBasedLine; column: OneBasedColumn }
    }

export type DebugParticipant = {
  gate: PauseGate
  selected?: vscode.DebugSession
  cdp?: Cdp
  stopped?: {
    event: Protocol.Debugger.PausedEvent
    generation?: number
    adopted?: true
  }
  hitBreakpointIds?: readonly number[]
  unannouncedPause?: {
    event: Protocol.Debugger.PausedEvent
    /** The stops the pause could belong to when it came; none for one that came before their turn. */
    expectedStops: readonly ModuleStop[]
    heldAtMs: number
    journaled: boolean
    resumedByRun?: ServerStopPlace
    classifying?: { idleBoundPassed: boolean }
  }
  discovering?: { event: Protocol.Debugger.PausedEvent; done: Promise<void> }
  discoveredScriptIds?: Set<string>
  copyPause?: {
    event: Protocol.Debugger.PausedEvent
    journaled: boolean
    timer?: ReturnType<typeof setTimeout>
    handedToAdmission?: true
  }
  instrumentationPaused?: boolean
  deferredRefresh?: PauseIdentity
  scriptUrls: Map<CdpScriptId, string>
  runtimePaused?: boolean
  /** Since when it stands paused, on the clock of the waits for the server ({@link ServerAnswerWait}). */
  pausedSinceMs?: number
  /** Whether its last pause came while another site stood: such a pause, and its end, are nobody's of the run. */
  isPausedElsewhere?: boolean
  pauseObservedAtMs?: number
  pauseJournaled?: boolean
  refresh?: {
    pause: PauseIdentity
    stopped: NonNullable<DebugParticipant['stopped']>
    stage: 'awaiting-stop' | 'validating'
  }
  expectedResumeRequests: number
}

/** A server debug session whose native proxy was verified to inspect the launched worker. */
export type ServerMatch = {
  session: vscode.DebugSession
  cdp: Cdp
  identity: Awaited<
    ReturnType<ReturnType<typeof launchDevelopmentServer>['verifyInspector']>
  >
}

/** The parsed `apiServer` declaration of a run. */
export type ApiServerDeclaration = z.infer<typeof apiServerDeclarationSchema>

/** The seal-failure code of an API stop, per adapter that can run `apiServer` (D30). */
export const API_SEAL_CODE_OF_ADAPTER: ReadonlyMap<string, ApiSealCode> =
  new Map([
    ['vite-dev', 'VITE_SEAL_FAILED'],
    ['expo-web-dev', 'EXPO_WEB_SEAL_FAILED'],
  ])

/** The Node process the run's server participant attaches to. */
export type ServerAttachTarget = {
  endpoint: (signal: AbortSignal) => Promise<string>
  cwd: string
  verify: (cdp: Cdp, signal: AbortSignal) => Promise<ServerMatch['identity']>
  sourceMapPathOverrides?: () => Record<string, string>
  resolveSourceMapLocations?: () => string[]
}

export type Continuation = {
  participant: Participant
  pause: PauseIdentity
  response: boolean
  dap: boolean
  cdp: boolean
  afterStarted: boolean
}

export const scrollResultSchema = z.object({ scrolled: z.boolean() })
export const domResultSchema = z.object({
  ready: z.boolean(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  failure: configuredDomFailureSchema.optional(),
  textReadings: configuredTextReadingsSchema.optional(),
  // The `visible` conditions that held on a control the page draws with opacity 0, by index.
  transparentConditions: z
    .array(z.number().int().nonnegative())
    .max(REPOSITORY_CONDITION_LIMIT)
    .optional(),
  // The conditions compared with what a form field holds now, by index.
  liveConditions: z
    .array(z.number().int().nonnegative())
    .max(REPOSITORY_CONDITION_LIMIT)
    .optional(),
})
export const bindingReceiptSchema = z.object({
  id: z.number().int().optional(),
  verified: z.boolean().optional(),
  line: z.number().int().optional(),
  column: z.number().int().optional(),
  source: z
    .object({ path: z.string().max(REPOSITORY_PATH_LIMIT_CHARS).optional() })
    .optional(),
})
/** A verified adapter breakpoint that names its whole position; anything less cannot say where the breakpoint is. An editor's answer may lack the column and is read with {@link verifiedLineSchema}; {@link ConfiguredBrowserRun} names a browser binding it completed by this schema's type. */
export const verifiedPlaceSchema = z.object({
  verified: z.literal(true),
  line: z.number().int(),
  column: z.number().int(),
})
/**
 * A verified adapter breakpoint as an editor answers it for `vscode.DebugSession.getDebugProtocolBreakpoint`: always its line, its column only when the editor kept it.
 * VS Code and Cursor remove the column from the adapter's `changed` news about a breakpoint that has no column of its own, and a breakpoint the extension API adds at character 0 has none: every stop requested at column 1 is answered without a column once the adapter sent news about it. {@link ConfiguredBrowserRun} reads a binding with this schema and takes the missing column from the adapter's own report (`OwnedRepositoryBreakpoint.reportedPlace`).
 * @example
 * verifiedLineSchema.safeParse({ id: 0, verified: true, line: 32 }).success // => true
 */
export const verifiedLineSchema = verifiedPlaceSchema.extend({
  column: z.number().int().optional(),
})
export const pausedServerBindingSchema = verifiedLineSchema.extend({
  id: z.number().int(),
  source: z.object({ path: z.string().optional() }).optional(),
})

/** A waiting stop whose breakpoint js-debug holds, in the page or in a server. */
export type BreakpointStop = RouteHandlerStop | PageStop

/**
 * Keeps the waiting stops that js-debug holds a breakpoint for, for the steps that treat all of them alike: the debugger's news and the clean-up.
 * @param stops - The waiting stops of a run.
 * @returns Those in JavaScript, in the same order.
 * @example breakpointStopsOf(this.routeHandlerStops).flatMap(({ breakpoint }) => breakpoint ?? [])
 */
export function breakpointStopsOf(
  stops: readonly HandlerStop[],
): BreakpointStop[] {
  return stops.filter(
    (entry): entry is BreakpointStop => entry.kind !== 'php-request',
  )
}

/**
 * Keeps the waiting stops in a server's request handlers that js-debug arms, for every step that asks a breakpoint of its own about them.
 * @param stops - The waiting stops of a run.
 * @returns Those in JavaScript, in the same order; PHP's debugger answers for its own, and {@link PageStops} for those of a page.
 * @example handlersInModulesOf(this.routeHandlerStops).some((entry) => entry.breakpoint === undefined)
 */
export function handlersInModulesOf(
  stops: readonly HandlerStop[],
): RouteHandlerStop[] {
  return stops.filter(
    (entry): entry is RouteHandlerStop =>
      entry.kind !== 'php-request' && entry.kind !== 'page',
  )
}

/** Gives the fields of a route-handler or API-route pause. */
export function requestPauseFieldsOf(
  stop: PreparedStop,
  group: number | undefined,
): Pick<
  ConfiguredRuntimeSnapshot,
  'attribution' | 'operationIndex' | 'routeHandler' | 'apiRoute' | 'apiRequest'
> {
  if (group === undefined) return {}
  if (stop.apiRequest) return { apiRequest: stop.apiRequest }
  if (isPhpStop(stop)) return {}
  const observed = {
    attribution: 'after-operation' as const,
    operationIndex: group,
  }
  if (stop.routeHandler)
    return { ...observed, routeHandler: { ...stop.routeHandler } }
  return stop.apiRoute ? { ...observed, apiRoute: { ...stop.apiRoute } } : {}
}

/**
 * Gives what is known of the request that a paused server serves, for the page that the pause belongs to.
 * Called by {@link ConfiguredBrowserRun} for the snapshot of a stop that names no page.
 * @param stop - The stop that paused.
 * @param execution - What ran at the pause.
 * @returns
 * - The path of the request, for a request handler and for server code that a request could be tied to
 * - No path for the server's other code, which draws a page
 * - `undefined` for a stop in the page, for an action, which runs for the page whose form sent it, and where nobody could tell the request
 * @example serverRequestOf({ participant: 'server', routeHandler: { method: 'GET', route: '/api/items', path: '/api/items' } }, 'route-handler') // => { servedPath: '/api/items' }
 */
export function serverRequestOf(
  stop: Pick<
    ModuleStop,
    'participant' | 'routeHandler' | 'apiRoute' | 'apiRequest'
  >,
  execution: ConfiguredRuntimeSnapshot['execution'],
): { servedPath?: string } | undefined {
  if (stop.participant === 'browser') return undefined
  const { routeHandler, apiRoute, apiRequest } = stop
  if (apiRequest)
    return apiRequest.state === 'attributed'
      ? { servedPath: apiRequest.path }
      : undefined
  // Asked last: server code of a Vite app reads as an action, too, and its request is known.
  if (execution === 'server-action') return undefined
  const servedPath = routeHandler?.path ?? apiRoute?.path
  return servedPath === undefined ? {} : { servedPath }
}

/** Gives the label of a browser pause at the entry load. */
export function entryLoadAttributionOf(
  stop: PreparedStop,
): Pick<ConfiguredRuntimeSnapshot, 'attribution'> {
  return stop.participant === 'browser' && afterOperationOf(stop) === 0
    ? { attribution: 'entry-load' }
    : {}
}

/** Gives the run message's input for a held route-handler or API-route pause. */
export function heldRequestPauseOf(
  held: ConfiguredRuntimeSnapshot | undefined,
): Pick<
  RenderRunMessageInput,
  'routeHandler' | 'apiRoute' | 'apiRequest' | 'isInPhp'
> {
  if (held?.apiRequest)
    return {
      apiRequest: held.apiRequest,
      ...(isPhpObservedSource(held.source) ? { isInPhp: true } : {}),
    }
  if (held?.operationIndex === undefined) return {}
  const operationIndex = held.operationIndex
  if (held.execution === 'api-route' && held.apiRoute)
    return { apiRoute: { ...held.apiRoute, operationIndex } }
  return held.execution === 'route-handler' && held.routeHandler
    ? { routeHandler: { ...held.routeHandler, operationIndex } }
    : {}
}

/** Keys a stop's library freeze by its declared place. */
export function libraryFreezeKey(source: {
  path: string
  line: OneBasedLine
  column: OneBasedColumn
}): string {
  return `${source.path}:${source.line}:${source.column}`
}

/** Gives the line a prepared stop was declared on, in the terms of the file it names. */
export function declaredLineOf(
  stop: Pick<ServerStopPlace, 'library' | 'source'>,
): number {
  return stop.library ? stop.library.declared.line : stop.source.line
}

/** Gives the declared and the armed place of a prepared stop in the terms of the file its `source.path` names. */
export function sourceTermsOf(stop: ModuleStop): {
  declared: { line: OneBasedLine; column: OneBasedColumn }
  armed: { line: OneBasedLine; column: OneBasedColumn }
} {
  const { library } = stop
  if (!library) return { declared: stop.source, armed: stop.armed }
  const armed =
    library.frozen.toSource(
      library.builtPath,
      stop.armed.line,
      stop.armed.column,
    ) ??
    (stop.armed.line === library.builtLine
      ? {
          line: library.frozen.armedSourceLine,
          column: library.declared.column,
        }
      : library.declared)
  return { declared: library.declared, armed }
}

/** Gives the source line of a built line of a library stop for an agent-facing text; any other stop's line is already a source line. */
export function sourceLineOf(stop: ModuleStop, line: OneBasedLine): number {
  const { library } = stop
  if (!library) return line
  return (
    library.frozen.toSource(library.builtPath, line, undefined)?.line ??
    library.declared.line
  )
}

/** Tells whether a refusal code is the seal failure of an API stop on either adapter. */
export function isApiSealCode(code: string): code is ApiSealCode {
  return [...API_SEAL_CODE_OF_ADAPTER.values()].some(
    (sealCode) => sealCode === code,
  )
}
