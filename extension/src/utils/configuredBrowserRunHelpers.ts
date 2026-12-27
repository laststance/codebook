import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'
import { z } from 'zod'

import type { ApiSealCode } from '../apiSealRefusals'
import type { apiServerDeclarationSchema } from '../apiServerDeclarationSchema'
import type { ApiRequestFact } from '../configuredStudySchemas'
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
import type { configuredStops } from './configuredStops'
import type { createBundleVerifier } from './createBundleVerifier'
import type { HoldAwareTimeout } from './createHoldAwareTimeout'
import type { RenderRunMessageInput } from './describeRenderRunMessage'
import type { GeneratedPosition } from './isGeneratedPositionBefore'
import type { FrameDocument } from './isSameFrameDocument'
import type { launchDevelopmentServer } from './launchDevelopmentServer'
import type { FrozenLibraryBuild } from './libraryBuildStop'
import type { LoadedModuleName } from './moduleLoadedInOtherCase'
import type { PagesDataFunctionHitVerdict } from './pagesDataFunctionHitVerdictOf'
import type { DevelopmentServerLayer } from './readDevelopmentBundle'
import type { RouteHandlerResumeReason } from './routeHandlerHitVerdictOf'
import type { RouteHandlerKind } from './routeHandlerProfile'
import type { SfcStopRegion } from './runtimeComponentScriptRange'
import type { ServerRenderHitVerdict } from './serverRenderHitVerdictOf'
import type { MappedPositionsScan } from './sourceMapMappedPositions'

/** The state of the entry-load phase. */
export type EntryLoadState = {
  done: { promise: Promise<void>; resolve: () => void }
  finishing: boolean
  loaderId: string | undefined
  startedAtMs: number
  pausedStops: string[]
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
  verifier: ReturnType<typeof createBundleVerifier>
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

/** The verdict for a hit of an armed API stop that came before its operation's input was dispatched. */
export type ApiBeforeInputVerdict = {
  action: 'resume'
  event: 'breakpoint.api-before-input'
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
  'readiness' | 'warm-load' | 'route-handler' | 'api-server' | 'vite-server'

/** Tells whether a server pause belongs to one of Codebook's own requests, not to the learner's operation. @example isPreparationOrigin('vite-server') // => false */
export function isPreparationOrigin(
  origin: SealedPauseOrigin,
): origin is 'readiness' | 'warm-load' {
  return origin === 'readiness' || origin === 'warm-load'
}

/** What the handling of a page pause at a server stop's breakpoint reads of that stop, whether it has paused already or still waits for its request. */
export type ServerStopPlace = Pick<PreparedStop, 'participant' | 'source'> &
  Partial<Pick<PreparedStop, 'library'>> & { declaredIndex: StopIndex }

/** A declared stop whose breakpoint the editor sets in the page's session too: a prepared stop, or one that still waits in the Vite dev server's process. The breakpoint is the same one before and after the stop paused, so it tells the stop. */
export type PageBreakpointStop = ServerStopPlace &
  Pick<PreparedStop, 'breakpoint'>

/** What a run keeps per stop (server or browser) in a workspace library, frozen before any process starts. */
export type LibraryFreeze = {
  frozen: FrozenLibraryBuild
  sourceText: string
  realRoot: string
  participants: Set<'browser' | 'server'>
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
  stop: ReturnType<typeof configuredStops>[number]
  index: number
  breakpoint: OwnedRepositoryBreakpoint
  sourcePath: string
  sourceText: string
  packageRelative: string
  requestedLine: number
  prepared?: PreparedStop
}

/** One server stop in an App Router route handler or Pages API route. */
export type RouteHandlerStop = {
  kind: RouteHandlerKind
  stop: ReturnType<typeof configuredStops>[number]
  index: number
  route: string
  operationIndex: OperationNumber
  sourcePath: string
  sourceText: string
  packageRelative: string
  requestedLine: number
  breakpoint?: OwnedRepositoryBreakpoint
  claimedRequest?: string
  prepared?: PreparedStop
  resumed: Map<RouteHandlerResumeReason, number>
}

/** The preparation window of a Next run with an entry-render server stop. */
export type PreparationWindow = {
  request: 'readiness' | 'warm-load'
  provisional: ProvisionalStop[]
  timeout: HoldAwareTimeout
  heldAtMs?: number
  heldDuringRequest: boolean
}

export type PreparedStop = ReturnType<typeof configuredStops>[number] & {
  preparationRequest?: 'readiness' | 'warm-load'
  routeHandler?: { method: string; route: string; path: string }
  apiRoute?: { method: string; route: string; path: string }
  apiRequest?: ApiRequestFact
  library?: LibraryStopState
  /** Set for `.svelte` and `.vue` browser stops: bounds placement, declaration scans, incomplete-map fallbacks, break locations, and pause acceptance to the declared SFC block. */
  sfcRegion?: SfcStopRegion
  /** Pre-split physical lines of `bundle.source`, retained for SFC-aware fallback and declaration checks without re-splitting per line. */
  sourceLines?: readonly string[]
  declaredIndex: StopIndex
  bundle: BundleSource
  verifier: ReturnType<typeof createBundleVerifier>
  script?: Protocol.Debugger.ScriptParsedEvent
  /** The name the page loaded the file under when it differs from the file's own in letter case; the stop is sealed and watched under it. */
  loadedAs?: LoadedModuleName
  instances: Map<string, StopInstance>
  unusableInstances: Map<string, { url: string; reason: string }>
  sealedLayer?: DevelopmentServerLayer
  breakpoint?: OwnedRepositoryBreakpoint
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
    expectedStop: PreparedStop | undefined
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
  scriptUrls: Map<string, string>
  runtimePaused?: boolean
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
  const observed = {
    attribution: 'after-operation' as const,
    operationIndex: group,
  }
  if (stop.routeHandler)
    return { ...observed, routeHandler: { ...stop.routeHandler } }
  return stop.apiRoute ? { ...observed, apiRoute: { ...stop.apiRoute } } : {}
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
): Pick<RenderRunMessageInput, 'routeHandler' | 'apiRoute' | 'apiRequest'> {
  if (held?.apiRequest) return { apiRequest: held.apiRequest }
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
export function sourceTermsOf(stop: PreparedStop): {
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
export function sourceLineOf(stop: PreparedStop, line: OneBasedLine): number {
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
