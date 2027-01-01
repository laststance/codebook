import { NEXT_SCRIPT } from '../constants'

import { isAsyncChainCut } from './isAsyncChainCut'
import { isCallerLost } from './isCallerLost'
import { APP_ROUTE_CALLER, PAGES_API_CALLER } from './routeHandlerStackOf'
import type { TurbopackStore } from './turbopackStoreOf'

/** The part of a paused frame that is read. */
interface PausedFrame {
  functionName?: string
  /** The address of the frame's script; a frame without one is nobody's proof. */
  url?: string
}

/** The frames that led to a pause across an `await`, as `Debugger.paused` gives them. */
interface PausedAsyncStack {
  description?: string
  callFrames: readonly PausedFrame[]
  parent?: PausedAsyncStack
}

/** A pause in the server of a Turbopack run. */
interface TurbopackServerPause {
  /** The layer of the module that paused, in Turbopack's words ({@link TurbopackModule}). */
  turbopackLayer: string
  /** The paused stack, top first. */
  callFrames: readonly PausedFrame[]
  asyncStackTrace?: PausedAsyncStack
  /** What Next's stores say; `undefined` when they were not read or are empty. */
  store: TurbopackStore | undefined
}

/** What ran in the server, as the saved study names it. */
type ServerExecution = 'server-render' | 'server-action' | 'route-handler'

/**
 * Why a pause in the server is none of the three. The list is closed: whoever words it for the learner has a sentence for each.
 * - `module-loading`: the line runs once, as the module is loaded, not for a request
 * - `caller-unknown`: none of Next's callers stands below it, so it may be middleware, a timer or an event, whatever Next's stores say there
 * - `not-for-a-request`: Next runs it for work of its own, such as a cache or a check of the page
 * - `phase-differs`: Next's caller and its store name two kinds, such as code that runs after the answer
 * - `layer-differs`: the module was compiled for another kind
 */
export type UnknownExecutionReason =
  | 'module-loading'
  | 'caller-unknown'
  | 'not-for-a-request'
  | 'phase-differs'
  | 'layer-differs'

/** A function of Next's or Turbopack's below the learner's code, and what it proves. */
interface KnownCaller {
  functions: readonly string[]
  script: RegExp
  /** What it calls the code for; absent for the function that loads a module. */
  runs?: {
    execution: ServerExecution
    phase: string
    layers: readonly string[]
  }
}

/** The callers, as measured with Next 16.5.3 and 15.5.9 in development, whose runtime keeps its functions' names. */
const CALLERS: readonly KnownCaller[] = [
  {
    // From Next 16 on, Turbopack gives the function that holds a module's code this name; what it calls stands above it.
    functions: ['module evaluation'],
    script: /[\\/]server[\\/]chunks[\\/]/,
  },
  {
    // In every version this function of its runtime runs that code, at the module's first import.
    functions: ['instantiateModule'],
    script: /(?:\[|%5B)turbopack(?:\]|%5D)_runtime\.js$/i,
  },
  {
    // React calls a component for the page's data. Next calls `generateMetadata` while React draws, so the same frame stands below it, across an `await` (measured with 16.5.3). Below the drawing of the HTML stand other names, which nobody asks for: a stop in a component belongs to the page.
    functions: ['renderFunctionComponent'],
    script: NEXT_SCRIPT,
    runs: {
      execution: 'server-render',
      phase: 'render',
      layers: ['app-rsc', 'app-ssr'],
    },
  },
  {
    functions: ['executeActionAndPrepareForRender'],
    script: NEXT_SCRIPT,
    runs: {
      execution: 'server-action',
      phase: 'action',
      layers: ['app-rsc'],
    },
  },
  {
    // Next begins a route handler in the phase `action` too.
    functions: APP_ROUTE_CALLER.methods,
    script: APP_ROUTE_CALLER.script,
    runs: {
      execution: 'route-handler',
      phase: 'action',
      layers: ['app-route'],
    },
  },
  {
    // An API route of the Pages Router is called without a store of Next's, whose phase could say so.
    functions: PAGES_API_CALLER.methods,
    script: PAGES_API_CALLER.script,
    runs: { execution: 'route-handler', phase: 'action', layers: ['api'] },
  },
]

/** Lists the frames of a pause, the nearest first, across every `await`. */
function* framesOf({
  callFrames,
  asyncStackTrace,
}: TurbopackServerPause): Generator<PausedFrame> {
  yield* callFrames
  for (let stack = asyncStackTrace; stack; stack = stack.parent)
    yield* stack.callFrames
}

/** Finds the caller that a frame is; a debugger can write the class in front of a method. */
function callerOf({ functionName, url }: PausedFrame): KnownCaller | undefined {
  const method = functionName?.split('.').at(-1)
  return CALLERS.find(
    ({ functions, script }) =>
      method !== undefined &&
      functions.includes(method) &&
      url !== undefined &&
      script.test(url),
  )
}

/** Finds the first caller of Next's or Turbopack's below the learner's code. */
function nearestCallerOf(pause: TurbopackServerPause): KnownCaller | undefined {
  for (const frame of framesOf(pause)) {
    const caller = callerOf(frame)
    if (caller) return caller
  }
  return undefined
}

/** What Next calls the learner's code for. */
type NextRun = NonNullable<KnownCaller['runs']>

/** Finds what Next's phase and the module's layer say together where the caller is lost: behind awaits ({@link isCallerLost}; measured with Next 15.5.9 to 16.6 canary), or with stacks that the runtime threw away ({@link isAsyncChainCut}). Called by {@link executionOfTurbopackServerPause}. */
const runOfLostCaller = ({
  store,
  turbopackLayer,
}: TurbopackServerPause): NextRun | undefined =>
  CALLERS.map(({ runs }) => runs).find(
    (runs) =>
      runs?.phase === store?.phase &&
      runs?.layers.includes(turbopackLayer) === true,
  )

/** Says what Next's caller, its stores and the module's layer do not agree on. */
function disagreementOf(
  { phase, layers }: NextRun,
  store: TurbopackStore | undefined,
  turbopackLayer: string,
): UnknownExecutionReason | undefined {
  if (store && store.phase !== phase) return 'phase-differs'
  return layers.includes(turbopackLayer) ? undefined : 'layer-differs'
}

/**
 * Says what ran at a pause in the server of a Turbopack run: a render, a Server Action or a route handler.
 *
 * Why it exists: webpack compiles each of them into a layer of its own, and Turbopack does not: Server Actions run from the layer of the Server Components, and Next's store calls a route handler an `action`. A helper that all three call is told only by who called it. So the nearest known caller below the learner's code decides, across every `await`, and Next's store and the module's layer have to agree with it. Where the caller is lost behind many awaits, the store and the layer decide; where the store did not answer, the caller and the layer do, and the route stays open. Where the runtime threw the stacks away, they decide too, but a timer that the page started reads the same there, so nobody can confirm it; a route handler, whose pause has no word for that, stays unknown.
 * Called at each pause in the server of a Turbopack run, once {@link bundleOfTurbopackChunk} has proven its file.
 * @param pause - The module's layer, the paused stack, and what Next's stores say.
 * @returns What ran and for which route, `undefined` for a route that Next did not tell, and whether only the store says so; or the reason why it is not known.
 * @example
 * executionOfTurbopackServerPause({ turbopackLayer: 'app-rsc', callFrames, asyncStackTrace, store: { type: 'request', phase: 'action', route: '/orders/new' } })
 * // => { kind: 'execution', execution: 'server-action', route: '/orders/new' }
 */
export function executionOfTurbopackServerPause(pause: TurbopackServerPause):
  | {
      kind: 'execution'
      execution: ServerExecution
      route: string | undefined
      isUnconfirmed: boolean
    }
  | { kind: 'unknown'; reason: UnknownExecutionReason } {
  const { store, turbopackLayer } = pause
  const caller = nearestCallerOf(pause)
  if (caller && !caller.runs)
    return { kind: 'unknown', reason: 'module-loading' }
  if (store && store.type !== 'request')
    return { kind: 'unknown', reason: 'not-for-a-request' }
  const isLost = !caller && isCallerLost(pause.asyncStackTrace)
  const isUnconfirmed = !caller && !isLost && isAsyncChainCut(pause)
  const runs = isLost || isUnconfirmed ? runOfLostCaller(pause) : caller?.runs
  if (!runs || (isUnconfirmed && runs.execution === 'route-handler'))
    return { kind: 'unknown', reason: 'caller-unknown' }
  const reason = disagreementOf(runs, store, turbopackLayer)
  return reason === undefined
    ? {
        kind: 'execution',
        execution: runs.execution,
        route: store?.route,
        isUnconfirmed,
      }
    : { kind: 'unknown', reason }
}
