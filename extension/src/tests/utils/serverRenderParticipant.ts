import { setTimeout as sleep } from 'node:timers/promises'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type { DebugSession } from 'vscode'

import type { ConfiguredBrowserRun } from '../../configuredBrowserRun'
import {
  GUARD_STORE_REQUEST_EXPRESSION,
  PAGES_REQUEST_SENDER_EXPRESSION,
  REQUEST_SENDER_EXPRESSION,
  SERVER_RENDER_ROUTE_EXPRESSION,
  TURBOPACK_STORE_EXPRESSION,
} from '../../constants'
import type { GuardedRequest } from '../../utils/guardHitVerdictOf'
import { isNextPagesRendererUrl } from '../../utils/isNextPagesRendererUrl'
import type { PagesPausedEvent } from '../../utils/parsePagesPausedEvent'
import type { RequestSender } from '../../utils/requestSenderOf'

import { debuggerPausedEvent } from './debuggerPausedEvent'
import { pagesPausedFixtureOf } from './pagesPausedFixture'
import { pagesRuntimeTextOf } from './pagesRuntimeText'

/** The adapter id of the first editor breakpoint the server session acknowledges; later ones count up from it. */
const FIRST_SERVER_ADAPTER_BREAKPOINT_ID = 40

/** The `variablesReference` of the local scope the participant answers; its members come from {@link createServerParticipant}'s `setScope`. */
const LOCAL_SCOPE_REFERENCE = 601
/** The first reference of an object member in a scripted scope. */
const FIRST_SCRIPTED_VARIABLE_REFERENCE = 700
/** The `variablesReference` of the module factory's closure at a module evaluation, which holds webpack's own arguments. */
const MODULE_FACTORY_SCOPE_REFERENCE = 602
/** The `variablesReference` of the global scope at a module evaluation. */
const GLOBAL_SCOPE_REFERENCE = 603

/** One variable of a DAP `variables` answer. */
/** A caller frame the scripted DAP stack reports under the stopped frame. */
export interface ScriptedCallerFrame {
  name: string
  /** The frame's file; the stop's own file when omitted. */
  path?: string
  line: number
  column: number
}

interface ScriptedVariable {
  name: string
  value: string
  type: string
  variablesReference: number
}

/** What the stand-in work store answers when the run reads the route of a paused frame. */
export type ServerRouteAnswer =
  | string
  /** The store is absent on the frame (`undefined`): an unreadable route. */
  | null
  /** The adapter never answers the route read (until the run ends). */
  | 'no-answer'
  /** The `evaluate` request fails with this message. */
  | { error: string }
  /** The answer comes after this many milliseconds, then reads as the route. */
  | { route: string; afterMs: number }

/**
 * The stack of a Pages server hit, built from an E0b payload that js-debug's proxy forwarded (`fixtures/next-pages-paused`): the fixture's frames and async chain stand for Next's renderer, the hit's own place for the stop's line.
 * Synchronous frames carry an empty `url`, as the proxy sends them; the script addresses come from `Debugger.scriptParsed`, which the participant sends for the fixture's scripts the first time a hit names them.
 */
export interface PagesHitScript {
  /** The recorded payload: `get-server-side-props-before-await`, `get-server-side-props-after-await`, `get-static-props-after-await` or `get-static-props-helper-after-await`. */
  fixture: string
  /** Puts the hit's own frame before the fixture's synchronous frames (a helper or a handler that the data function calls) instead of in place of the first one (the data function itself). */
  prepend?: boolean
  /** What `pathname` evaluates to on the renderer's `renderToHTMLImpl` frame: a route, or `null` for an evaluation that throws (an unreadable page). The route `/` by default. */
  pathname?: string | null
  /** Changes the event before it is sent: drop frames, cut the async chain, replace the script address of a frame. */
  edit?: (event: PagesPausedEvent, scriptUrls: Record<string, string>) => void
  /** The answers of `Debugger.getStackTrace` by stack trace id: a `Runtime.StackTrace`, or `'fail'` for a rejected read. */
  stackTraces?: Record<string, object | 'fail'>
  /** The fixture scripts the proxy never announces (parsed before the debugger attached, as the readiness request's compile does): `'all'`, or their ids. Their texts can still be read: the renderer's is the vendored runtime, a webpack module's ends with its `sourceURL` comment, a file loaded by Node's own loader has none. */
  unannounced?: 'all' | readonly string[]
  /** The text `Debugger.getScriptSource` answers for a fixture script, by id, in place of the default above: a page module that declares its data function, or a renderer whose call sites Next changed. */
  scriptTexts?: Readonly<Record<string, string>>
}

/**
 * Gives the text a fixture script the proxy never announced answers: a webpack module (`webpack-internal:///…`, `(pages-dir-node)/…`) is evaluated with its address in a closing `sourceURL` comment, a file Node's own loader read (`file:///…`) has none.
 * @param url - The script's address in the recorded payload.
 * @returns A stand-in module text.
 * @example
 * unannouncedModuleTextOf('(pages-dir-node)/./pages/index.js').endsWith('\n//# sourceURL=(pages-dir-node)/./pages/index.js') // => true
 * unannouncedModuleTextOf('file:///app/node_modules/next/dist/server/base-server.js').includes('sourceURL') // => false
 */
function unannouncedModuleTextOf(url: string): string {
  const body = '/* module parsed before the debugger attached */'
  return url.startsWith('file:') ? body : `${body}\n//# sourceURL=${url}`
}

/** One hit of an armed server breakpoint, as the spike's logs show it. */
export interface ServerHit {
  /** A Pages data-function hit: the stack the hit pauses with ({@link PagesHitScript}). Without it the pause has the one frame of the stop. */
  pages?: PagesHitScript
  /** The script the top frame is in; a script not announced yet is announced at the sealed address. Default `server`. */
  scriptId?: string
  /** The generated place of the pause (zero-based); default 0:0, which the harness's default map sends to source 1:1. */
  generated?: { line: number; column: number }
  /** The source line and column the DAP stack frame reports (one-based); default 1:1. `path` names its file; default the file of the first armed stop. */
  source?: { line: number; column: number; path?: string }
  /** What the work store answers on this frame; default the participant's default route. */
  route?: ServerRouteAnswer
  /**
   * The script was parsed before the run subscribed, as in a saved-session run whose warm-up load renders the entry route before the debugger attaches: it is never announced by `Debugger.scriptParsed`, and `Debugger.getScriptSource` answers the sealed text ending with `//# sourceURL=<url>`.
   * `url` defaults to the sealed address; `scriptText` replaces the sealed text (before the comment).
   */
  unannounced?: { url?: string; scriptText?: string; reactCopy?: number }
  /**
   * The pause stands in a function of the module (`call`) or in the module's own top-level code while Next evaluates it for the first time (`evaluation`): the recorded stack of E2 has the module script's anonymous top frame, the module factory named like the script's address, then `__webpack_require__`.
   * Without it the pause has the one frame of the stop.
   */
  stack?:
    | 'call'
    | 'evaluation'
    | 'route-handler'
    | 'route-handler-after-await'
    | 'route-handler-after-timer'
    | 'route-handler-after-many-awaits'
    | 'timer-of-route-handler'
    | 'api-route'
    | 'api-route-after-await'
  /**
   * With `stack: 'api-route'` or `'api-route-after-await'` (Cycle 0088, E1 and E1b: Next 16.2.2, `next dev --webpack`): what the handler frame's local scope holds. Before the handler's first `await` the synchronous frames are the handler (`__WEBPACK_DEFAULT_EXPORT__`), `apiResolver` (`pages-api.runtime.dev.js`, resolved by script id: synchronous frames carry no URL) and `processTicksAndRejections`; after it the handler alone, with `apiResolver` heading the first async segment. The local scope holds `req` (`IncomingMessage` with own data properties `url` and `method`, `query` and `body`), `res` (`ServerResponse`), `add` and `clear`.
   * `shape` changes what the scope holds: `plain` (default), `renamed` (the parameter is `request`), `destructured` (no request object), `two-requests` (two `IncomingMessage` locals) or `accessor-url` (`url` is a getter).
   */
  apiRequest?: {
    method: string
    url: string
    shape?:
      'plain' | 'renamed' | 'destructured' | 'two-requests' | 'accessor-url'
  }
  /**
   * With `stack: 'route-handler'`, `'route-handler-after-await'` or `'route-handler-after-timer'`: the handler frame's function name (default `POST`). The raw CDP stacks E2 recorded (Cycle 0087, Next 16.2, `next dev --webpack`): before the handler's first `await`, the handler frame in the route file, then `run` (the async context) and `do` (Next's route module); after it, the handler frame and `processTicksAndRejections`, with `run` and `do` at the head of the `asyncStackTrace`. A debugger's display names them `AsyncLocalStorage.run` and `AppRouteRouteModule.do`, as E1 recorded through DAP; an alias (`export { handle as POST }`) runs a function named `handle`. After an awaited timer (E3, Cycle 0087, the same Next, `await new Promise((resolve) => setTimeout(resolve, 500))`) the handler frame stands alone, the async stack's first segment holds only `processTicksAndRejections` and `run` and `do` lead the segment before it.
   */
  handlerName?: string
  /** The reason both channels report for the pause (default `breakpoint` for the DAP `stopped`, `other` for the CDP pause), such as `exception`. */
  stopReason?: string
  /** What Next's own store of the request answers on this frame, for a pause in the project's proxy; nothing by default. */
  guarded?: GuardedRequest
  /**
   * A pause of a Turbopack run: the functions below the paused one, and what Next's own stores say (`request render /orders`). The frames that still run carry no address, as V8 sends them, and their scripts are announced; with `isAfterAwait` they stand on the async stack instead, with their addresses.
   */
  next?: {
    /** The name of the paused function itself; none by default. */
    paused?: string
    callers: readonly {
      functionName: string
      url: string
      /** Where the frame stands, for one in a script of the run; of every other one only the function counts. */
      at?: { scriptId: string; line: number; column: number }
    }[]
    isAfterAwait?: boolean
    /** The function goes on behind so many awaits that no caller is left: as many stacks as js-debug keeps, all its own. */
    isCallerLost?: boolean
    store?: string
  }
  /** Who sent the request that the server answers there, as Next's store tells it; `other`, the page, by default, and `null` for a frame outside any request. */
  sender?: RequestSender | null
  /** The runtime's own ids of the breakpoints at the place; `native` by default. */
  runtimeBreakpoints?: string[]
  /** The name of Next's script that calls an API route; webpack's by default. */
  resolver?: 'pages-api-turbo'
  /** The editor breakpoints (by their id in the harness) the DAP `stopped` names in `hitBreakpointIds`, as the adapter does for a breakpoint hit; none are named by default. */
  hitBreakpoints?: readonly string[]
}

/** Which of the two channels of a pause arrives first (`both` sends the CDP pause and then the DAP `stopped`). */
export type ServerHitOrder = 'cdp-first' | 'dap-first' | 'cdp-only' | 'dap-only'

/** What {@link createServerParticipant} needs from the harness around it. */
export interface ServerParticipantParts {
  /** The run the participant's events go to; read when an event is sent, because the run is created after the participant. */
  run(): ConfiguredBrowserRun
  /** The absolute path of the sealed source, which the DAP frames and breakpoints name. */
  sourcePath: string
  /** The sealed module's generated text, which `Debugger.getScriptSource` answers for a script without a text of its own. */
  javascript: string
  /** The address the sealed module is announced under. */
  scriptUrl: string
  /** The sealed module's source map as JSON, which a further instance of the module carries with its own mappings. */
  sourceMap: string
  /** The workspace the verified inspector reports. */
  workspace: string
  /** The route the work store answers on a frame whose hit names none; `null` for an unreadable route. */
  defaultRoute: string | null
  /** The debugger's value for an expression evaluated on the paused call frame (the same answer the page's channel gives). */
  evaluateOnCallFrame(expression: string | undefined): unknown
  /** The editor's breakpoints, shared with the harness (the participant acknowledges the ones in its source). */
  breakpoints: {
    id: string
    location: {
      uri?: { fsPath: string }
      range: { start: { line: number; character: number } }
    }
  }[]
  /** Records a release, for the harness's list of released resources. */
  released(name: string): void
}

/**
 * Builds the scripted Node participant of a version 3 run that declares server stops: its debug session, its inspector channel and the controls a test uses to send the hits, announcements and resumes the spike's logs show.
 *
 * Why it exists: `configuredRuntimeHarness` models the page only; a server stop needs an inspector endpoint, a `pwa-node` session, a second CDP channel and DAP answers, which this module scripts once for every server-render test. It is created by `configuredRuntimeHarness` when its options name `serverRuntime`, and a test reads it as `harness.server`.
 * @param parts - The harness pieces the participant shares.
 * @returns The session and channel the harness wires into the run, the breakpoint hooks, and the test API in `api`.
 * @example
 * const participant = createServerParticipant(parts)
 * participant.api.hit({ route: '/reception' }) // CDP pause, then DAP stopped, for the latest armed breakpoint
 */
export function createServerParticipant(parts: ServerParticipantParts) {
  const listeners = new Map<string, (event: unknown) => void>()
  let sequence = 1_000
  let hitNumber = 0
  /** The script texts and addresses the participant announced, by script id. */
  const announced = new Map<string, string>()
  const scriptTexts = new Map<string, string>()
  const heldScriptReads = new Map<string, Promise<void>>()
  /** The scripts whose next text read fails, as a transient `Debugger.getScriptSource` error does. */
  const failingScriptReads = new Map<string, string | undefined>()
  const routes = new Map<number, ServerRouteAnswer>()
  const frames = new Map<number, NonNullable<ServerHit['source']>>()
  const guardedRequests = new Map<number, GuardedRequest>()
  /** What Next's stores answer in a Turbopack run, by hit. */
  const nextStores = new Map<number, string>()
  /** Who sent the request of each hit, and the hits at which the run asked for it. */
  const senders = new Map<number, RequestSender | null>()
  const senderReads: number[] = []
  /** The breakpoints the run set through the inspector and did not take away, by the runtime's id. */
  const runtimeBreakpoints = new Set<string>()
  /** The hits that stand in the module's own top-level code (`stack: 'evaluation'`); their top frame answers the module-evaluation scope chain. */
  const evaluationHits = new Set<number>()
  /** The hits that stand in a route handler (`stack: 'route-handler'`), with the handler frame's name; their top frame answers E1's recorded scope chain. */
  const routeHandlerHits = new Map<number, string>()
  /** The answers of `Runtime.getProperties` by remote object id: the handler frame's local scope and the request object of an API-route hit. */
  const objectProperties = new Map<string, object[]>()
  let currentHit = 0
  let currentStopReason = 'breakpoint'
  let currentHitBreakpointIds: number[] | undefined
  const adapterIds = new Map<string, number>()
  const adapterId = (breakpoint: { id: string }): number => {
    const known = adapterIds.get(breakpoint.id)
    if (known !== undefined) return known
    const assigned = FIRST_SERVER_ADAPTER_BREAKPOINT_ID + adapterIds.size
    adapterIds.set(breakpoint.id, assigned)
    return assigned
  }
  /** The file an editor breakpoint was placed in: the run names the real path of the stop file when it places a provisional breakpoint, the sealed bundle's path otherwise. */
  const pathOfBreakpoint = (breakpoint: {
    location: { uri?: { fsPath: string } }
  }): string => breakpoint.location.uri?.fsPath ?? parts.sourcePath
  /** The file the debugger reports for the paused frame: the owned breakpoint's file. */
  let lastOwnedPath = parts.sourcePath
  const pausedFramePath = (): string => {
    const owned = parts.breakpoints.find((breakpoint) =>
      breakpoint.id.startsWith('owned-breakpoint'),
    )
    // A removal request names the file of the breakpoint that was just removed.
    if (owned) lastOwnedPath = pathOfBreakpoint(owned)
    return lastOwnedPath
  }
  /** Every DAP command the run sent the server session, in order. */
  const commands: string[] = []
  /** Every `continue` the run sent the server session, in order, with the number of the hit it resumed. */
  const continues: { hit: number }[] = []
  /** Every route read (`evaluate` of the frozen expression) the run made, with the hit it asked about. */
  const routeReads: number[] = []
  let continueBehavior:
    | { kind: 'refuse'; message: string }
    | { kind: 'hold'; released: Promise<void> }
    | { kind: 'hold-answer'; released: Promise<void> }
    | { kind: 'no-events' }
    | { kind: 'late-resumed' }
    | undefined
  let breakpointsAcknowledged = 0
  let closed = false
  /** How often the run asked the process for an answer only to know that every earlier event of it has arrived. */
  let eventFlushes = 0
  /** Holds the answer of the next `stackTrace` until released, as an adapter that is slow to read a stack. */
  let heldStackAnswer: Promise<void> | undefined
  /** The name the DAP stack frame of a hit reports; `serverStep` unless a test sets another. */
  let frameName = 'serverStep'
  /** Caller frames the DAP stack reports under the stopped frame; none unless a test sets some. */
  let callerFrames: ScriptedCallerFrame[] = []
  /** The variables the DAP `variables` request answers by reference, when a test scripted the scope; the default scope (`nextTheme`) otherwise. */
  const scriptedVariables = new Map<number, ScriptedVariable[]>()
  let nextVariableReference = FIRST_SCRIPTED_VARIABLE_REFERENCE
  /** Every method the run sent through the server's inspector proxy, in order. */
  const inspectorMethods: string[] = []
  /** The methods of {@link inspectorMethods} sent with `request`, which the real channel journals as `cdp.sent` and `cdp.response`; a `requestQuietly` send is not listed. */
  const journaledInspectorMethods: string[] = []
  /** The script id of every `Debugger.getScriptSource` the run sent through the proxy, in order, also a read still held or one that fails. */
  const scriptReads: string[] = []
  /** What `pathname` evaluates to on a Pages hit's `renderToHTMLImpl` frame, by call frame id (`null`: an evaluation that throws). */
  const pagesPathnames = new Map<string, string | null>()
  /** The answers of `Debugger.getStackTrace`, by stack trace id. */
  const stackTraces = new Map<string, object | 'fail'>()

  // js-debug's root of the server attach owns no target and never answers `requestCDPProxy`: its request stays open for good.
  const rootSession: DebugSession = {
    id: 'server-root',
    type: 'pwa-node',
    name: 'server root',
    workspaceFolder: undefined,
    parentSession: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    customRequest: () => new Promise<never>(() => {}),
    getDebugProtocolBreakpoint: async () => undefined,
  }
  const session: DebugSession = {
    id: 'server-session',
    parentSession: rootSession,
    type: 'pwa-node',
    name: 'server',
    workspaceFolder: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    customRequest: async (command, arguments_) => {
      commands.push(command)
      if (command === 'requestCDPProxy')
        return { host: '127.0.0.1', port: 1235, path: '/server' }
      if (command === 'stackTrace') {
        const held = heldStackAnswer
        heldStackAnswer = undefined
        await held
        const frame = frames.get(currentHit) ?? { line: 1, column: 1 }
        return {
          stackFrames: [
            {
              id: currentHit,
              name: routeHandlerHits.get(currentHit) ?? frameName,
              source: { path: frame.path ?? pausedFramePath() },
              line: frame.line,
              column: frame.column,
            },
            ...callerFrames.map((caller, index) => ({
              id: currentHit * 1000 + index + 1,
              name: caller.name,
              source: { path: caller.path ?? parts.sourcePath },
              line: caller.line,
              column: caller.column,
            })),
          ],
        }
      }
      if (command === 'scopes') {
        const frameId = (arguments_ as { frameId?: number }).frameId
        // A pause in the module's own top-level code answers js-debug's chain for Next's eval-wrapped module (E2): the module's Eval scope without a hint, the factory's closure, the expensive global scope.
        if (frameId !== undefined && evaluationHits.has(frameId))
          return {
            scopes: [
              {
                name: 'Eval',
                variablesReference: LOCAL_SCOPE_REFERENCE,
                expensive: false,
              },
              {
                name: `Closure (${parts.scriptUrl.replace('webpack-internal:///', '')})`,
                presentationHint: 'arguments',
                variablesReference: MODULE_FACTORY_SCOPE_REFERENCE,
                expensive: false,
              },
              {
                name: 'Global',
                variablesReference: GLOBAL_SCOPE_REFERENCE,
                expensive: true,
              },
            ],
          }
        // A pause in a route handler answers the chain E1 recorded: the handler's locals, four closures and the expensive global scope.
        if (frameId !== undefined && routeHandlerHits.has(frameId))
          return {
            scopes: [
              {
                name: `Local: ${routeHandlerHits.get(frameId)}`,
                presentationHint: 'locals',
                variablesReference: LOCAL_SCOPE_REFERENCE,
                expensive: false,
              },
              {
                name: 'Closure',
                presentationHint: 'arguments',
                variablesReference: MODULE_FACTORY_SCOPE_REFERENCE,
                expensive: false,
              },
              {
                name: `Closure (${parts.scriptUrl.replace('webpack-internal:///', '')})`,
                presentationHint: 'arguments',
                variablesReference: MODULE_FACTORY_SCOPE_REFERENCE,
                expensive: false,
              },
              {
                name: 'Closure',
                presentationHint: 'arguments',
                variablesReference: MODULE_FACTORY_SCOPE_REFERENCE,
                expensive: false,
              },
              {
                name: 'Closure',
                presentationHint: 'arguments',
                variablesReference: MODULE_FACTORY_SCOPE_REFERENCE,
                expensive: false,
              },
              {
                name: 'Global',
                variablesReference: GLOBAL_SCOPE_REFERENCE,
                expensive: true,
              },
            ],
          }
        return {
          scopes: [
            { name: 'Local', variablesReference: LOCAL_SCOPE_REFERENCE },
          ],
        }
      }
      if (command === 'variables') {
        const reference = (arguments_ as { variablesReference?: number })
          .variablesReference
        // The enclosing scopes of a module evaluation hold what a capture must never copy: webpack's arguments and the process.
        if (reference === MODULE_FACTORY_SCOPE_REFERENCE)
          return {
            variables: [
              {
                name: '__webpack_require__',
                value: 'ƒ __webpack_require__(moduleId)',
                type: 'function',
                variablesReference: 0,
              },
            ],
          }
        if (reference === GLOBAL_SCOPE_REFERENCE)
          return {
            variables: [
              {
                name: 'process',
                value: 'process {version: v24.22.1}',
                type: 'object',
                variablesReference: 0,
              },
            ],
          }
        const scripted = scriptedVariables.get(reference ?? -1)
        if (scripted) return { variables: scripted }
        return {
          variables: [
            {
              name: 'nextTheme',
              value: 'dark',
              type: 'string',
              variablesReference: 0,
            },
          ],
        }
      }
      if (command === 'evaluate') {
        const request = arguments_ as { expression?: string; frameId?: number }
        if (request.expression === TURBOPACK_STORE_EXPRESSION) {
          const store = nextStores.get(request.frameId ?? currentHit)
          return { result: store === undefined ? 'undefined' : `'${store}'` }
        }
        if (
          request.expression === REQUEST_SENDER_EXPRESSION ||
          request.expression === PAGES_REQUEST_SENDER_EXPRESSION
        ) {
          const asked = request.frameId ?? currentHit
          senderReads.push(asked)
          const sender = senders.get(asked)
          return { result: sender === null ? 'undefined' : `'${sender}'` }
        }
        if (request.expression !== SERVER_RENDER_ROUTE_EXPRESSION)
          throw new Error(`Unexpected server evaluate: ${request.expression}`)
        const hit = request.frameId ?? currentHit
        routeReads.push(hit)
        // A per-hit `null` is an unreadable route; only an unset hit takes the default.
        return answerRoute(
          routes.has(hit) ? routes.get(hit)! : parts.defaultRoute,
        )
      }
      if (command === 'continue') return answerContinue(arguments_)
      throw new Error(`Unexpected server DAP command: ${command}`)
    },
    getDebugProtocolBreakpoint: async (breakpoint) => {
      const current = parts.breakpoints.find(
        (candidate) => candidate.id === breakpoint.id,
      )
      if (!current) return undefined
      return {
        id: adapterId(breakpoint),
        verified: true,
        line: current.location.range.start.line + 1,
        column: current.location.range.start.character + 1,
        source: { path: pathOfBreakpoint(current) },
      }
    },
  }

  /** Words the stand-in work store's answer to the frozen route expression the way the adapter prints it: a string result quoted, an absent store as `undefined`. */
  const answerRoute = async (
    answer: ServerRouteAnswer,
  ): Promise<{ result: string }> => {
    if (answer === 'no-answer') return new Promise<never>(() => {})
    if (answer !== null && typeof answer === 'object') {
      if ('error' in answer) throw new Error(answer.error)
      await sleep(answer.afterMs)
      return { result: `'${answer.route}'` }
    }
    return { result: answer === null ? 'undefined' : `'${answer}'` }
  }

  const answerContinue = async (arguments_: unknown): Promise<object> => {
    const run = parts.run()
    continues.push({ hit: currentHit })
    run.onRequest(session, {
      type: 'request',
      seq: ++sequence,
      command: 'continue',
      arguments: arguments_,
    })
    const behavior = continueBehavior
    continueBehavior = undefined
    if (behavior?.kind === 'refuse') throw new Error(behavior.message)
    if (behavior?.kind === 'hold') await behavior.released
    if (behavior?.kind !== 'no-events') {
      run.onEvent(session, {
        type: 'event',
        seq: ++sequence,
        event: 'continued',
        body: { threadId: 1 },
      })
      if (behavior?.kind !== 'late-resumed')
        listeners.get('Debugger.resumed')?.({})
    }
    // The process runs on while the adapter's answer is still on its way.
    if (behavior?.kind === 'hold-answer') await behavior.released
    return {}
  }

  const proxy = {
    name: 'server',
    closed: false,
    onClose: undefined as (() => void) | undefined,
    on(event: string, listener: (event: unknown) => void): void {
      listeners.set(event, listener)
    },
    async subscribe(): Promise<void> {},
    aggregateScreencastTelemetry(): void {},
    async leaveWorkerThreads(): Promise<void> {},
    close(): void {
      if (this.closed) return
      this.closed = true
      closed = true
      parts.released('server proxy')
      this.onClose?.()
    },
    /** Sends a request the real channel journals (`cdp.sent`, `cdp.response`). */
    async request(
      method: string,
      parameters?: {
        expression?: string
        scriptId?: string
        callFrameId?: string
        stackTraceId?: { id: string }
        objectId?: string
        ownProperties?: boolean
      },
    ) {
      journaledInspectorMethods.push(method)
      return this.answer(method, parameters)
    },
    /** Answers a request of either path as the server's inspector does. */
    async answer(
      method: string,
      parameters?: {
        expression?: string
        scriptId?: string
        callFrameId?: string
        stackTraceId?: { id: string }
        objectId?: string
        ownProperties?: boolean
        urlRegex?: string
        breakpointId?: string
      },
    ) {
      inspectorMethods.push(method)
      if (method === 'Debugger.setBreakpointByUrl') {
        const breakpointId = `2:0:0:${parameters?.urlRegex}`
        runtimeBreakpoints.add(breakpointId)
        return { breakpointId, locations: [] }
      }
      if (method === 'Debugger.removeBreakpoint') {
        runtimeBreakpoints.delete(parameters?.breakpointId ?? '')
        return {}
      }
      if (method === 'Runtime.evaluate') {
        if (parameters?.expression === '0') eventFlushes++
        return { result: { value: undefined } }
      }
      if (method === 'Runtime.getProperties') {
        const objectId = parameters?.objectId
        const properties = objectProperties.get(objectId ?? '')
        if (!properties) throw new Error('Cannot find object with id')
        return { result: properties }
      }
      if (method === 'Debugger.getStackTrace') {
        const answer = stackTraces.get(parameters?.stackTraceId?.id ?? '')
        if (answer === undefined || answer === 'fail')
          throw new Error('Unknown stack trace id')
        return { stackTrace: answer }
      }
      if (method === 'Debugger.getScriptSource') {
        const scriptId = parameters?.scriptId ?? ''
        scriptReads.push(scriptId)
        await heldScriptReads.get(scriptId)
        if (failingScriptReads.has(scriptId)) {
          const detail = failingScriptReads.get(scriptId)
          failingScriptReads.delete(scriptId)
          throw new Error(
            detail ?? `Debugger.getScriptSource: No script for id: ${scriptId}`,
          )
        }
        return { scriptSource: scriptTexts.get(scriptId) ?? parts.javascript }
      }
      if (
        method === 'Debugger.evaluateOnCallFrame' &&
        parameters?.expression === 'pathname' &&
        parameters.callFrameId !== undefined &&
        pagesPathnames.has(parameters.callFrameId)
      ) {
        const pathname = pagesPathnames.get(parameters.callFrameId)
        return pathname === null
          ? {
              result: { type: 'undefined' },
              exceptionDetails: {
                exceptionId: 2,
                text: 'pathname is not defined',
                lineNumber: 0,
                columnNumber: 0,
              },
            }
          : { result: { type: 'string', value: pathname } }
      }
      if (parameters?.expression === GUARD_STORE_REQUEST_EXPRESSION)
        return { result: { value: guardedRequests.get(currentHit) } }
      if (method === 'Debugger.evaluateOnCallFrame') {
        try {
          return {
            result: {
              value: parts.evaluateOnCallFrame(parameters?.expression),
            },
          }
        } catch (error) {
          // A local the frame does not hold (an optional inspection) is an exception of the evaluation, as natively; a name not in scope is V8's ReferenceError.
          const isReferenceError =
            typeof error === 'object' &&
            error !== null &&
            'name' in error &&
            error.name === 'ReferenceError'
          return {
            result: { type: 'undefined' },
            exceptionDetails: {
              exceptionId: 1,
              text: 'Unavailable test local',
              lineNumber: 0,
              columnNumber: 0,
              ...(isReferenceError && 'message' in error
                ? {
                    exception: {
                      type: 'object' as const,
                      subtype: 'error' as const,
                      className: 'ReferenceError',
                      description: `ReferenceError: ${String(error.message)}`,
                    },
                  }
                : {}),
            },
          }
        }
      }
      throw new Error(`Unexpected server inspector method: ${method}`)
    },
    requestQuietly(
      method: string,
      parameters?: Record<string, unknown>,
    ): Promise<unknown> {
      return this.answer(method, parameters)
    },
  }

  /** Sends `Debugger.scriptParsed` for a script, once per id and address. */
  const announce = (
    scriptId: string,
    url = parts.scriptUrl,
    hash?: string,
  ): void => {
    announced.set(scriptId, url)
    listeners.get('Debugger.scriptParsed')?.({
      scriptId,
      url,
      executionContextId: 1,
      ...(hash === undefined ? {} : { hash }),
    })
  }

  const pauseCdp = (hit: ServerHit = {}): number => {
    const scriptId = hit.scriptId ?? 'server'
    if (hit.unannounced) {
      // Parsed before the subscription: only the text is known, never an announcement.
      const url =
        hit.unannounced.url ??
        (hit.unannounced.reactCopy === undefined
          ? parts.scriptUrl
          : `about://React/Server/${parts.scriptUrl}?${hit.unannounced.reactCopy}`)
      const text = hit.unannounced.scriptText
      // The sealed text of a run that sets `serverModuleSourceUrl` already ends with its comment; another address replaces it.
      const base = (text ?? parts.javascript).replace(
        /\n\/\/# sourceURL=[^\n]*$/,
        '',
      )
      const hasOwnAddress =
        hit.unannounced.url === undefined &&
        hit.unannounced.reactCopy === undefined
      scriptTexts.set(
        scriptId,
        hasOwnAddress && (text ?? parts.javascript).includes('sourceURL=')
          ? (text ?? parts.javascript)
          : `${base}\n//# sourceURL=${url}`,
      )
    } else if (!announced.has(scriptId)) announce(scriptId)
    currentHit = ++hitNumber
    if (hit.stack === 'evaluation') evaluationHits.add(currentHit)
    const isRouteHandlerStack =
      hit.stack === 'route-handler' ||
      hit.stack === 'route-handler-after-await' ||
      hit.stack === 'route-handler-after-timer' ||
      hit.stack === 'route-handler-after-many-awaits' ||
      hit.stack === 'timer-of-route-handler'
    const isApiRouteStack =
      hit.stack === 'api-route' || hit.stack === 'api-route-after-await'
    if (isRouteHandlerStack)
      routeHandlerHits.set(currentHit, hit.handlerName ?? 'POST')
    if (isApiRouteStack)
      routeHandlerHits.set(
        currentHit,
        hit.handlerName ?? '__WEBPACK_DEFAULT_EXPORT__',
      )
    currentStopReason = hit.stopReason ?? 'breakpoint'
    currentHitBreakpointIds = hit.hitBreakpoints?.map((id) => adapterId({ id }))
    routes.set(
      currentHit,
      hit.route === undefined ? parts.defaultRoute : hit.route,
    )
    senders.set(currentHit, hit.sender === undefined ? 'other' : hit.sender)
    frames.set(currentHit, hit.source ?? { line: 1, column: 1 })
    if (hit.guarded) guardedRequests.set(currentHit, hit.guarded)
    const own = debuggerPausedEvent({
      callFrameId: `server-frame-${currentHit}`,
      scriptId,
      lineNumber: hit.generated?.line ?? 0,
      columnNumber: hit.generated?.column ?? 0,
      hitBreakpoints: hit.runtimeBreakpoints ?? ['native'],
      ...(hit.stopReason === undefined ? {} : { reason: hit.stopReason }),
      ...(hit.stack === undefined
        ? {}
        : {
            functionName:
              hit.stack === 'call'
                ? 'serverStep'
                : isRouteHandlerStack
                  ? (hit.handlerName ?? 'POST')
                  : isApiRouteStack
                    ? (hit.handlerName ?? '__WEBPACK_DEFAULT_EXPORT__')
                    : '',
          }),
    })
    if (hit.next) addNextCallers(hit.next, own)
    if (hit.stack === 'route-handler') {
      const nextFrame = (functionName: string, id: number) => ({
        callFrameId: `server-next-${currentHit}-${id}`,
        functionName,
        location: { scriptId: 'server-chunk', lineNumber: 10, columnNumber: 0 },
      })
      // The handler, then the async context and Next's route module that called it, by their raw CDP names (E2).
      own.callFrames.push(nextFrame('run', 1), nextFrame('do', 2))
    }
    if (isApiRouteStack) addApiRouteStack(hit, own)
    if (hit.stack === 'route-handler-after-await') {
      // Resumed after an await: Node's continuation frame below the handler, Next's caller at the head of the async stack (E2).
      own.callFrames.push({
        callFrameId: `server-next-${currentHit}-1`,
        functionName: 'processTicksAndRejections',
        location: { scriptId: 'server-node', lineNumber: 103, columnNumber: 0 },
      })
      Object.assign(own, {
        asyncStackTrace: {
          description: 'await',
          callFrames: [
            {
              functionName: 'run',
              scriptId: 'server-node-context',
              url: 'node:internal/async_local_storage/async_context_frame',
              lineNumber: 60,
              columnNumber: 0,
            },
            {
              functionName: 'do',
              scriptId: 'server-app-route',
              url: 'file:///repo/node_modules/next/dist/compiled/next-server/app-route.runtime.dev.js',
              lineNumber: 4,
              columnNumber: 0,
            },
          ],
        },
      })
    }
    if (hit.stack === 'route-handler-after-many-awaits') {
      Object.assign(own, {
        asyncStackTrace: ownStacks(hit.handlerName ?? 'POST', scriptId),
      })
    }
    if (hit.stack === 'timer-of-route-handler') {
      // Node's own list of timers calls the function, and the first asynchronous stack says so.
      own.callFrames.push({
        callFrameId: `server-next-${currentHit}-1`,
        functionName: 'listOnTimeout',
        location: { scriptId: 'server-node', lineNumber: 580, columnNumber: 0 },
      })
      Object.assign(own, {
        asyncStackTrace: {
          ...ownStacks(hit.handlerName ?? 'POST', scriptId),
          description: 'Timeout',
        },
      })
    }
    if (hit.stack === 'route-handler-after-timer') {
      // Resumed after an awaited timer: the handler alone, a first async segment of Node's continuation only, Next's caller in the segment before it (E3).
      Object.assign(own, {
        asyncStackTrace: {
          description: 'await',
          callFrames: [
            {
              functionName: 'processTicksAndRejections',
              scriptId: 'server-node',
              url: 'node:internal/process/task_queues',
              lineNumber: 104,
              columnNumber: 0,
            },
          ],
          parent: {
            description: 'await',
            callFrames: [
              {
                functionName: 'run',
                scriptId: 'server-node-context',
                url: 'node:internal/async_local_storage/async_context_frame',
                lineNumber: 60,
                columnNumber: 0,
              },
              {
                functionName: 'do',
                scriptId: 'server-app-route',
                url: 'file:///repo/node_modules/next/dist/compiled/next-server/app-route.runtime.dev.js',
                lineNumber: 4,
                columnNumber: 0,
              },
            ],
          },
        },
      })
    }
    if (hit.stack === 'evaluation') {
      const address = announced.get(scriptId) ?? parts.scriptUrl
      const factoryName = address.replace(/^about:\/\/React\/Server\//, '')
      const chunkFrame = (functionName: string, id: number) => ({
        callFrameId: `server-chunk-${currentHit}-${id}`,
        functionName,
        location: { scriptId: 'server-chunk', lineNumber: 10, columnNumber: 0 },
      })
      own.callFrames.push(
        chunkFrame(factoryName.replace('webpack-internal:///', ''), 1),
        chunkFrame('__webpack_require__', 2),
      )
    }
    listeners.get('Debugger.paused')?.(
      hit.pages ? pagesEventOf(hit.pages, own, currentHit) : own,
    )
    return currentHit
  }

  /** Puts Next's functions below the paused one in a Turbopack run, and keeps what its stores say of the hit. */
  /** Writes as many asynchronous stacks as js-debug keeps, all of a function's own loop: whoever called it fell off the end. */
  const ownStacks = (
    functionName: string,
    scriptId: string,
    left = 32,
  ): object => ({
    description: 'await',
    callFrames: [
      {
        functionName,
        scriptId,
        url: announced.get(scriptId) ?? '',
        lineNumber: 0,
        columnNumber: 0,
      },
      {
        functionName: 'processTicksAndRejections',
        scriptId: 'server-node',
        url: 'node:internal/process/task_queues',
        lineNumber: 104,
        columnNumber: 0,
      },
    ],
    ...(left > 1 && { parent: ownStacks(functionName, scriptId, left - 1) }),
  })
  const addNextCallers = (
    {
      paused,
      callers,
      isAfterAwait,
      isCallerLost,
      store,
    }: NonNullable<ServerHit['next']>,
    own: ReturnType<typeof debuggerPausedEvent>,
  ): void => {
    if (paused !== undefined)
      Object.assign(own.callFrames[0]!, { functionName: paused })
    if (store !== undefined) nextStores.set(currentHit, store)
    const frames = callers.map(({ functionName, url, at }) => ({
      functionName,
      scriptId: at?.scriptId ?? `next:${url}`,
      url,
      lineNumber: at?.line ?? 10,
      columnNumber: at?.column ?? 0,
    }))
    if (isCallerLost) {
      const { functionName, location } = own.callFrames[0]!
      Object.assign(own, {
        asyncStackTrace: ownStacks(functionName ?? '', location.scriptId),
      })
      return
    }
    if (isAfterAwait) {
      Object.assign(own, {
        asyncStackTrace: { description: 'await', callFrames: frames },
      })
      return
    }
    for (const [
      index,
      { functionName, scriptId, url, lineNumber, columnNumber },
    ] of frames.entries()) {
      if (!announced.has(scriptId)) announce(scriptId, url)
      own.callFrames.push({
        callFrameId: `server-next-${currentHit}-${index}`,
        functionName,
        location: { scriptId, lineNumber, columnNumber },
      })
    }
  }

  /**
   * Gives an API-route hit E1's recorded frames, async segments and local scope: the handler frame carries a local scope whose `Runtime.getProperties` answer holds `req` and `res`.
   * @param hit - The hit (`stack` `api-route` or `api-route-after-await`, and `apiRequest`).
   * @param own - The paused event of the hit's own frame, which is extended in place.
   * @example addApiRouteStack({ stack: 'api-route' }, own)
   */
  const addApiRouteStack = (
    hit: ServerHit,
    own: ReturnType<typeof debuggerPausedEvent>,
  ): void => {
    const resolverUrl = `file:///repo/node_modules/next/dist/compiled/next-server/${hit.resolver ?? 'pages-api'}.runtime.dev.js`
    if (!announced.has('server-api-resolver'))
      announce('server-api-resolver', resolverUrl)
    const nodeFrame = {
      functionName: 'processTicksAndRejections',
      scriptId: 'server-node',
      url: 'node:internal/process/task_queues',
      lineNumber: 103,
      columnNumber: 0,
    }
    if (hit.stack === 'api-route')
      // Before the handler's first await: the handler, `apiResolver` and Node's microtask frame (E1).
      own.callFrames.push(
        {
          callFrameId: `server-next-${currentHit}-1`,
          functionName: 'apiResolver',
          location: {
            scriptId: 'server-api-resolver',
            lineNumber: 270,
            columnNumber: 0,
          },
        },
        {
          callFrameId: `server-next-${currentHit}-2`,
          functionName: 'processTicksAndRejections',
          location: {
            scriptId: 'server-node',
            lineNumber: 103,
            columnNumber: 0,
          },
        },
      )
    else
      // After the await the handler stands alone; `apiResolver` heads the first async segment, `runApi` and `handleApiRequest` come later (E1).
      Object.assign(own, {
        asyncStackTrace: {
          description: 'await',
          callFrames: [
            {
              functionName: 'apiResolver',
              scriptId: 'server-api-resolver',
              url: resolverUrl,
              lineNumber: 270,
              columnNumber: 0,
            },
            nodeFrame,
          ],
          parent: {
            description: 'await',
            callFrames: [
              {
                functionName: 'runApi',
                scriptId: 'server-next-server',
                url: 'file:///repo/node_modules/next/dist/server/next-server.js',
                lineNumber: 10,
                columnNumber: 0,
              },
              {
                functionName: 'handleApiRequest',
                scriptId: 'server-next-server',
                url: 'file:///repo/node_modules/next/dist/server/next-server.js',
                lineNumber: 20,
                columnNumber: 0,
              },
            ],
          },
        },
      })
    const request = hit.apiRequest ?? { method: 'GET', url: '/api/items' }
    const shape = request.shape ?? 'plain'
    const dataProperty = (name: string, type: string, value: unknown) => ({
      name,
      value: { type, value },
      configurable: true,
      enumerable: true,
      isOwn: true,
    })
    const requestObject = (id: string) => ({
      type: 'object',
      className: 'IncomingMessage',
      objectId: id,
    })
    const requestId = `req-${currentHit}`
    const locals: object[] =
      shape === 'destructured'
        ? [
            dataProperty('method', 'string', request.method),
            dataProperty('url', 'string', request.url),
          ]
        : [
            {
              name: shape === 'renamed' ? 'request' : 'req',
              value: requestObject(requestId),
              configurable: true,
              enumerable: true,
              isOwn: true,
            },
            {
              name: 'res',
              value: {
                type: 'object',
                className: 'ServerResponse',
                objectId: `res-${currentHit}`,
              },
              configurable: true,
              enumerable: true,
              isOwn: true,
            },
            {
              name: 'add',
              value: { type: 'undefined' },
              configurable: true,
              enumerable: true,
              isOwn: true,
            },
            {
              name: 'clear',
              value: { type: 'string', value: '1' },
              configurable: true,
              enumerable: true,
              isOwn: true,
            },
          ]
    if (shape === 'two-requests')
      locals.push({
        name: 'original',
        value: requestObject(`req-other-${currentHit}`),
        configurable: true,
        enumerable: true,
        isOwn: true,
      })
    objectProperties.set(`scope-${currentHit}`, locals)
    const urlProperty =
      shape === 'accessor-url'
        ? {
            name: 'url',
            get: { type: 'function', objectId: `getter-${currentHit}` },
            configurable: true,
            enumerable: true,
            isOwn: true,
          }
        : dataProperty('url', 'string', request.url)
    const requestProperties = [
      urlProperty,
      dataProperty('method', 'string', request.method),
      {
        name: 'query',
        value: { type: 'object', objectId: `query-${currentHit}` },
        configurable: true,
        enumerable: true,
        isOwn: true,
      },
      dataProperty('body', 'string', ''),
    ]
    objectProperties.set(requestId, requestProperties)
    objectProperties.set(`req-other-${currentHit}`, requestProperties)
    Object.assign(own.callFrames[0]!, {
      scopeChain: [
        {
          type: 'local',
          object: { type: 'object', objectId: `scope-${currentHit}` },
        },
        { type: 'global', object: { type: 'object', objectId: 'global' } },
      ],
    })
  }

  /**
   * Builds the paused event of a Pages data-function hit from an E0b payload: the hit's own frame in place of the data function's frame (or before the fixture's frames), the fixture's other frames and async chain, and the scripts they name announced.
   * @param script - The fixture and its edits.
   * @param own - The event of the hit's own frame.
   * @param hitNumber - The hit's number, which keeps call frame ids apart.
   * @returns The `Debugger.paused` params the proxy forwards: synchronous frames with an empty `url`.
   */
  const pagesEventOf = (
    script: PagesHitScript,
    own: ReturnType<typeof debuggerPausedEvent>,
    hitNumber: number,
  ) => {
    const fixture = pagesPausedFixtureOf(script.fixture)
    const scriptUrls = { ...fixture.scriptUrls }
    const event = fixture.event
    const ownFrame = own.callFrames[0]!
    const fixtureFrames = event.callFrames.map((frame) => ({
      ...frame,
      callFrameId: `${hitNumber}-${frame.callFrameId}`,
    }))
    event.callFrames = [
      { ...ownFrame, functionName: '', url: '' },
      ...fixtureFrames.slice(script.prepend ? 0 : 1),
    ]
    script.edit?.(event, scriptUrls)
    // The scripts the stack names are announced once, the renderer's with its text.
    for (const [scriptId, url] of Object.entries(scriptUrls)) {
      if (announced.has(scriptId)) continue
      const isUnannounced =
        script.unannounced === 'all' || script.unannounced?.includes(scriptId)
      const text =
        script.scriptTexts?.[scriptId] ??
        (isNextPagesRendererUrl(url)
          ? pagesRuntimeTextOf(
              fixture.nextVersion === '16.4.4' ? '16.4.4' : '16.1.4',
            )
          : isUnannounced
            ? unannouncedModuleTextOf(url)
            : undefined)
      if (text !== undefined) scriptTexts.set(scriptId, text)
      if (!isUnannounced) announce(scriptId, url)
    }
    // `pathname` is a parameter of the renderer's `renderToHTMLImpl`, the frame that holds the traced call.
    for (const frame of event.callFrames)
      if (frame.functionName === 'renderToHTMLImpl' && frame.callFrameId)
        pagesPathnames.set(frame.callFrameId, script.pathname ?? '/')
    for (const [id, trace] of Object.entries(script.stackTraces ?? {}))
      stackTraces.set(id, trace)
    return {
      ...own,
      callFrames: event.callFrames,
      ...(event.asyncStackTrace
        ? { asyncStackTrace: event.asyncStackTrace }
        : {}),
      ...(event.asyncStackTraceId
        ? { asyncStackTraceId: event.asyncStackTraceId }
        : {}),
    }
  }

  /** The bodies of the `stopped` events as the editor gets them: copied once the run's tracker has read each. */
  const stoppedBodies: DebugProtocol.StoppedEvent['body'][] = []

  const stopDap = (): void => {
    const body: DebugProtocol.StoppedEvent['body'] = {
      reason: currentStopReason,
      threadId: 1,
      ...(currentHitBreakpointIds
        ? { hitBreakpointIds: currentHitBreakpointIds }
        : {}),
    }
    parts.run().onEvent(session, {
      type: 'event',
      seq: ++sequence,
      event: 'stopped',
      body,
    })
    stoppedBodies.push({ ...body })
  }

  /** The requested source lines whose registration the adapter verifies in its answer; every other registration stays pending. */
  let verifiedRegistrationLines: number[] = []

  /** The line the adapter answers for a registration requested on another one, by the requested line: it moves such a breakpoint. */
  const movedRegistrationLines = new Map<number, number>()

  /** A hit the adapter sends right after it answers a registration while an earlier declared stop is registered already ({@link api.hitWhileStopsArm}); none until a test sets one. */
  let hitWhileArming: ServerHit | undefined

  /** Counts the run's `breakpoint.registered` entries, which only a declared stop's registration journals (the preparation window's provisional answers journal none). @example registeredStops() // 1 once the first declared stop was registered */
  const registeredStops = (): number =>
    parts
      .run()
      .view()
      .events.filter((event) => event.type === 'breakpoint.registered').length

  /** Sends the breakpoint registrations the editor holds for the sealed source to the server session, as the adapter acknowledges them (pending until the pause). */
  const acknowledgeBreakpoints = (changedPath?: string): void => {
    const run = parts.run()
    const verifiedLines = verifiedRegistrationLines
    const selected = parts.breakpoints
    const requestSequence = ++sequence
    run.onRequest(session, {
      type: 'request',
      seq: requestSequence,
      command: 'setBreakpoints',
      arguments: {
        // The file of the breakpoint just added or removed, even when a stop of another file is already armed.
        source: { path: changedPath ?? pausedFramePath() },
        breakpoints: selected.map((breakpoint) => ({
          line: breakpoint.location.range.start.line + 1,
          column: breakpoint.location.range.start.character + 1,
        })),
      },
    })
    breakpointsAcknowledged++
    // Only an answer that arms a later stop, after an earlier declared stop was registered, carries the test's hit; the preparation window's provisional answers come before any.
    const isArmingLaterStop = Boolean(hitWhileArming) && registeredStops() > 0
    run.onResponse(session, {
      type: 'response',
      seq: ++sequence,
      command: 'setBreakpoints',
      request_seq: requestSequence,
      success: true,
      body: {
        breakpoints: selected.map((breakpoint) => {
          const line = breakpoint.location.range.start.line + 1
          const movedLine = movedRegistrationLines.get(line)
          if (movedLine !== undefined)
            return {
              id: adapterId(breakpoint),
              verified: true,
              line: movedLine,
              column: 1,
            }
          // A registration on a line the test chose is verified at once; every other one stays pending until its pause.
          return verifiedLines.includes(line)
            ? {
                id: adapterId(breakpoint),
                verified: true,
                line,
                column: breakpoint.location.range.start.character + 1,
              }
            : { id: adapterId(breakpoint), verified: false }
        }),
      },
    })
    // A render already under way reaches the first stop while the run still arms the others: the test's hit follows this answer, before the run takes its next step.
    const pendingHit = hitWhileArming
    if (pendingHit && isArmingLaterStop) {
      hitWhileArming = undefined
      pauseCdp(pendingHit)
      stopDap()
    }
  }

  const api = {
    /** The debug session the run sees as the server's. */
    session,
    /** The address the sealed module is announced under. */
    sealedUrl: parts.scriptUrl,
    /**
     * Announces a script as the debugger does when Next parses a module: the sealed address by default, any other address for a re-parsed instance or React's copy.
     * @example harness.server.announceScript('3794')
     */
    announceScript: announce,
    /** Lists the files the editor's breakpoints stand in, as the run added them. @example harness.server.breakpointPaths() // ['/repo/src/server/notes.ts'] */
    breakpointPaths: (): string[] => parts.breakpoints.map(pathOfBreakpoint),
    /**
     * Announces one of React's fabricated copies of the sealed module (`about://React/Server/<sealed address>?<n>`).
     * @example harness.server.announceReactCopy('3670', 107)
     */
    announceReactCopy(scriptId: string, copy: number): void {
      announce(scriptId, `about://React/Server/${parts.scriptUrl}?${copy}`)
    },
    /**
     * Announces the sealed module again under a new script id, at the sealed address or in another webpack layer (`rsc`, `action-browser`), as Next parses a shared module for another route or layer: an extra leading line shifts the generated code by one line, and the instance carries its own inline source map.
     * @param scriptId - The new script's id.
     * @param layer - The layer in the address; omitted for the sealed address itself.
     * @param mappings - The instance's own mappings; `;AAAA` puts the one statement on generated line 2, so a hit there is `generated: { line: 1, column: 0 }`.
     * @example harness.server.announceInstance('5036', 'rsc')
     */
    announceInstance(
      scriptId: string,
      layer?: string,
      mappings = ';AAAA',
    ): void {
      const url = layer
        ? parts.scriptUrl.replace(/\([^)/]+\)/, `(${layer})`)
        : parts.scriptUrl
      const map = { ...JSON.parse(parts.sourceMap), mappings }
      scriptTexts.set(
        scriptId,
        `"use strict";\n${parts.javascript}\n//# sourceURL=${url}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`,
      )
      announce(scriptId, url)
    },
    /**
     * Builds the text of an instance of the sealed module that carries its own inline source map, for {@link ServerHit.unannounced}.
     * @param mappings - The instance's own mappings.
     * @param url - The address in the text's `sourceURL` comment.
     * @param changedOriginal - Puts another original text in the map, as a module whose source changed.
     * @example harness.server.instanceText(';AAAA', 'webpack-internal:///(rsc)/./app/page.tsx', true)
     */
    instanceText(
      mappings: string,
      url: string,
      changedOriginal = false,
    ): string {
      const map = { ...JSON.parse(parts.sourceMap), mappings }
      if (changedOriginal) map.sourcesContent = ['var nextTheme = "light";\n']
      const generated = parts.javascript.replace(
        /\n\/\/# sourceURL=[^\n]*$/,
        '',
      )
      return `"use strict";\n${generated}\n//# sourceURL=${url}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`
    },
    /** Gives a script its own generated text, as a re-parsed instance with other code has. */
    setScriptText(scriptId: string, text: string): void {
      scriptTexts.set(scriptId, text)
    },
    /** Gives a script the sealed module's text again, as the same module read after another script text was set for it. */
    resetScriptText(scriptId: string): void {
      scriptTexts.delete(scriptId)
    },
    /** Makes the run's next read of a script's text fail, as a transient `Debugger.getScriptSource` error; the read after it answers. */
    failNextScriptRead(scriptId: string, message?: string): void {
      failingScriptReads.set(scriptId, message)
    },
    /** Keeps the run's read of a script's text open until the returned function is called. */
    holdScriptRead(scriptId: string): () => void {
      let release = (): void => {}
      heldScriptReads.set(
        scriptId,
        new Promise<void>((resolve) => {
          release = resolve
        }),
      )
      return release
    },
    /**
     * Sends one hit of the armed breakpoint: the CDP pause and the DAP `stopped`, in the order given (default CDP first, as the spike's logs mostly show).
     * @returns The number of the hit, which `continues` and `routeReads` name.
     * @example harness.server.hit({ scriptId: '5036', route: '/reception/bookings' })
     */
    hit(hit: ServerHit = {}, order: ServerHitOrder = 'cdp-first'): number {
      // The adapter's `stopped` names the breakpoint it hit, also when it arrives before the inspector's pause.
      if (hit.hitBreakpoints && order.startsWith('dap'))
        currentHitBreakpointIds = hit.hitBreakpoints.map((id) =>
          adapterId({ id }),
        )
      if (order === 'dap-only') {
        stopDap()
        return currentHit
      }
      if (order === 'dap-first') stopDap()
      const number = pauseCdp(hit)
      if (order === 'cdp-first') stopDap()
      return number
    },
    /**
     * Sends this hit right after the adapter answers the registration of a later declared stop, once an earlier one is registered: a render already under way reaches the first stop while the run still arms the others, before the entry navigation (Cycle 0136 native check: the warmed reception page re-rendered while three entry-render stops were armed). The preparation window's provisional answers come before any declared stop is registered and do not send it.
     * @param hit - The hit to send, as for {@link hit} in its default order (the CDP pause, then the DAP `stopped`).
     * @example harness.server!.hitWhileStopsArm({ route: '/reception' })
     */
    hitWhileStopsArm(hit: ServerHit = {}): void {
      hitWhileArming = hit
    },
    /** Sends only the CDP pause of a hit (its DAP `stopped` comes later through {@link stopDap}). */
    pauseCdp,
    /** Sends only the DAP `stopped`. */
    stopDap,
    /** Sends the CDP `Debugger.resumed` alone, as the adapter does for a pause it resumed itself. */
    emitResumed(): void {
      listeners.get('Debugger.resumed')?.({})
    },
    /** Sends the DAP `continued` alone. */
    emitContinued(): void {
      parts.run().onEvent(session, {
        type: 'event',
        seq: ++sequence,
        event: 'continued',
        body: { threadId: 1 },
      })
    },
    /** Makes the adapter refuse the next resume with this message (`Thread is not paused`). */
    refuseNextContinue(message = 'Thread is not paused'): void {
      continueBehavior = { kind: 'refuse', message }
    },
    /** Keeps the next resume's answer back until the returned function is called; the `continued` events follow it. */
    holdNextContinue(): () => void {
      let release = (): void => {}
      continueBehavior = {
        kind: 'hold',
        released: new Promise<void>((resolve) => {
          release = resolve
        }),
      }
      return release
    },
    /** Sends the `continued` and `resumed` events of the next resume at once but keeps the adapter's answer back until the returned function is called, so the process can hit again before the continue is acknowledged. */
    holdNextContinueAnswer(): () => void {
      let release = (): void => {}
      continueBehavior = {
        kind: 'hold-answer',
        released: new Promise<void>((resolve) => {
          release = resolve
        }),
      }
      return release
    },
    /** Gives how often the run asked the process whether its earlier events had arrived, the last step of removing a breakpoint. @example harness.server.eventFlushes() // 1 once a given-up stop's breakpoint is gone */
    eventFlushes: (): number => eventFlushes,
    /** Keeps the answer of the next `stackTrace` back until the returned function is called, as an adapter that is slow to read a stack. */
    holdNextStackTrace(): () => void {
      let release = (): void => {}
      heldStackAnswer = new Promise<void>((resolve) => {
        release = resolve
      })
      return release
    },
    /** Leaves the inspector's `Debugger.resumed` of the next resume out, as when that channel is behind the adapter's; {@link emitResumed} sends it later. */
    delayNextInspectorResume(): void {
      continueBehavior = { kind: 'late-resumed' }
    },
    /** Makes the adapter answer the next resume without sending `continued` or `Debugger.resumed`, as a resume that did not happen. */
    answerNextContinueWithoutEvents(): void {
      continueBehavior = { kind: 'no-events' }
    },
    /** Sets the route the work store answers on every later hit that names none (`null` for an unreadable route). */
    setDefaultRoute(route: string | null): void {
      parts.defaultRoute = route
    },
    /**
     * Makes the adapter verify, in its next answers, the registrations requested on these source lines; every other registration stays pending until its pause.
     * @example harness.server.verifyRegistrationsOnLines([1])
     */
    verifyRegistrationsOnLines(lines: number[]): void {
      verifiedRegistrationLines = lines
    },
    /**
     * Makes the adapter answer a registration requested on one source line as verified on another line.
     * @example harness.server.moveRegistration(2, 9)
     */
    moveRegistration(requestedLine: number, answeredLine: number): void {
      movedRegistrationLines.set(requestedLine, answeredLine)
    },
    /**
     * Scripts the locals the debugger shows at the next hits: the members of the local scope, an object or array expanding into its own members, as js-debug answers `variables` (a string value is quoted).
     * @example harness.server.setScope({ count: 3, req: { headers: { cookie: 'sid=abc' } } })
     */
    setScope(values: Record<string, unknown>): void {
      scriptedVariables.clear()
      nextVariableReference = FIRST_SCRIPTED_VARIABLE_REFERENCE
      const describe = (name: string, value: unknown): ScriptedVariable => {
        if (value !== null && typeof value === 'object') {
          const reference = nextVariableReference++
          scriptedVariables.set(
            reference,
            Object.entries(value).map(([member, memberValue]) =>
              describe(member, memberValue),
            ),
          )
          return {
            name,
            value: Array.isArray(value) ? `Array(${value.length})` : 'Object',
            type: 'object',
            variablesReference: reference,
          }
        }
        return {
          name,
          value: typeof value === 'string' ? `'${value}'` : String(value),
          type: typeof value,
          variablesReference: 0,
        }
      }
      scriptedVariables.set(
        LOCAL_SCOPE_REFERENCE,
        Object.entries(values).map(([name, value]) => describe(name, value)),
      )
    },
    /** Sets the name the DAP stack frame of the next hits reports (`getServerSideProps`). @example harness.server.setFrameName('getServerSideProps') */
    setFrameName(name: string): void {
      frameName = name
    },
    /** Sets the caller frames the DAP stack reports under the stopped frame of the next hits; a frame without `path` is in the stop's own file. @example harness.server.setCallerFrames([{ name: 'caller', line: 9, column: 1 }]) */
    setCallerFrames(callers: ScriptedCallerFrame[]): void {
      callerFrames = callers
    },
    /** Every DAP command the run sent the server session, in order. */
    commands,
    /** Every method the run sent through the server's inspector proxy, in order: the Pages verdict sends read-only `Debugger` commands only. */
    inspectorMethods,
    /** The methods the run sent with the journaled `request` path, in order; the real channel writes a `cdp.sent` and a `cdp.response` entry for each one, and none for a successful `requestQuietly`. */
    journaledInspectorMethods,
    /** The script id of every text read (`Debugger.getScriptSource`) the run sent, in order, a read that is still held included. @example harness.server!.scriptReads.filter((id) => id.startsWith('extra-')) */
    scriptReads,
    /** Every resume the run sent the server session, with the hit it resumed. */
    continues,
    /** The hit each route read asked about, in order. */
    routeReads,
    /** The hits at which the run asked whose request the server answers. */
    senderReads,
    /** How many `setBreakpoints` registrations the participant acknowledged. */
    breakpointsAcknowledged: (): number => breakpointsAcknowledged,
    /** The id this session's adapter gives an editor breakpoint, as a `stopped` event's `hitBreakpointIds` names it. @example harness.server.adapterIdOf('owned-breakpoint') // 41 */
    adapterIdOf: (breakpointId: string): number =>
      adapterId({ id: breakpointId }),
    /** The `stopped` events as the editor got them. @example harness.server.stoppedBodies()[0]?.preserveFocusHint // true: the editor opens no file */
    stoppedBodies: () => stoppedBodies,
    /** The breakpoints the run holds in the runtime itself, by their ids there. @example harness.server.runtimeBreakpoints() // ['2:0:0:/\\.next/dev/server/chunks/.*\\.js$'] */
    runtimeBreakpoints: (): string[] => [...runtimeBreakpoints],
    /** Whether the run closed the server's inspector channel. */
    isClosed: (): boolean => closed,
  }

  return {
    session,
    rootSession,
    proxy,
    api,
    acknowledgeBreakpoints,
    /** The inspector endpoint and identity check the stand-in server application offers. */
    application: {
      inspectorEndpoint: async (): Promise<string> =>
        'ws://127.0.0.1:1235/worker',
      verifyInspector: async () => ({
        pid: 1235,
        processGroup: 1234,
        workspace: parts.workspace,
        isMainThread: true,
        threadId: 0,
      }),
    },
  }
}
