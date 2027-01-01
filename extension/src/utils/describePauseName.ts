import type { OneBasedLine, OperationNumber, Participant } from '../domainTypes'

/** The kinds of code a recorded pause can be in; `browser` keeps its own names, every other one is a server participant's. */
export type PauseExecution =
  | 'browser'
  | 'server-action'
  | 'server-render'
  | 'route-handler'
  | 'api-route'
  | 'proxy'
/** The kinds of server code. */
type ServerPauseExecution = Exclude<PauseExecution, 'browser'>

/** How a server-render pause is tied to the operations of its run (Design decision D13); `after-operation` means "observed after", never "caused by". */
export type PauseAttribution =
  'entry-load' | 'after-operation' | 'unconfirmed' | 'preparation'

/** What {@link describePauseName} reads from one recorded pause. */
type PauseNameInput = {
  /** The pause's participant; a format 7 study has no `execution`, so a `server` participant reads as a server action. */
  participant?: Participant
  execution?: PauseExecution
  attribution?: PauseAttribution
  /** `module` for a pause inside a module's evaluation (format 12). */
  scope?: 'module'
  /** The request a route-handler pause was observed for (format 13): its HTTP method and the route pattern from the file path. */
  routeHandler?: { method: string; route: string }
  /** The request a Pages API route pause was observed for (format 14): its HTTP method and the route pattern from the file path. */
  apiRoute?: { method: string; route: string }
  /**
   * The page request an API server pause was tied to (format 19): present on every pause of the app's own API; `method`, `path` (no query) and `operation` are set only when exactly one request was attributed, an unattributed pause carries an empty object.
   */
  apiRequest?: {
    method?: string
    path?: string
    operation?: number
    /** `server-request` for a pause in the Vite dev server's own process (format 30), which is no API of the app's own; `timing` for one there that no request of the page could be tied to. */
    basis?: string
  }
  /** 1-based operation the pause was observed after; absent or 0 for the entry load. */
  operationIndex?: OperationNumber
  /** Repository path of the paused source file. */
  path: string
  /** The line the pause is on. */
  line: OneBasedLine
}

/** A pause name in the pieces the replay lays out by priority when space is short: state first, then the name, then the path (D034). */
export type PauseNameParts = {
  /** `Page load`, `Preparation` or `After operation <k>`; absent for a server action that follows no operation. */
  state?: string
  /** `Server render`, `Server action`, `API handler <method> <path>` or `Server code <method> <path>`. */
  kind:
    | 'Server render'
    | 'Module evaluation'
    | 'Server action'
    | `Route handler ${string}`
    | `API route ${string}`
    | 'API handler'
    | `API handler ${string}`
    | 'Server code'
    | `Server code ${string}`
    | 'Proxy'
    | 'Middleware'
    | 'Proxy or middleware'
  path: string
  line: OneBasedLine
  /** `route not confirmed` for an `unconfirmed` attribution (`request not confirmed` in the project's proxy), `matched by time only` for server code of a Vite app that no request could be tied to; never colour alone. */
  attribution?: string
  /** 1-based position in the set's declared order, present only when it differs from the order the run paused them. */
  declared?: number
  /** The whole name as one string: the accessible name and the text of a plain label. */
  text: string
}

const ROUTE_NOT_CONFIRMED = 'route not confirmed'
/** The words of a pause in the project's proxy whose request nobody could tell from another one. */
const REQUEST_NOT_CONFIRMED = 'request not confirmed'
/** The words of a pause in the Vite dev server's process that no request of the page could be tied to. */
const KNOWN_BY_TIME = 'matched by time only'

/**
 * Joins the pieces of a pause name into its one-string form, with the declared-order note when the pause has one.
 * Called by {@link describePauseName} and again by {@link projectPauseNames} once the set order is known.
 * @param parts - The pieces; `text` is not read.
 * @returns `<state> · <kind> · <path:line> · <attribution> (declared <i>)`, each missing piece left out.
 * @example joinPauseName({ kind: 'Server action', path: 'a.ts', line: 3 }) // => 'Server action · a.ts:3'
 */
export function joinPauseName(parts: Omit<PauseNameParts, 'text'>): string {
  const base = [parts.state, parts.kind, `${parts.path}:${parts.line}`]
    .filter(Boolean)
    .join(' · ')
  const withAttribution = parts.attribution
    ? `${base} · ${parts.attribution}`
    : base
  return parts.declared === undefined
    ? withAttribution
    : `${withAttribution} (declared ${parts.declared})`
}

/**
 * Picks the kind word of a pause that carries a page request: the app's own API (format 19), or code the Vite dev server runs in its own process (format 30), which is never named as the app's API.
 * Called by {@link kindOfPause}.
 * @example
 * kindOfRequestPause({ method: 'POST', path: '/api/notes', basis: 'server-request' }) // => 'Server code POST /api/notes'
 * kindOfRequestPause({}) // => 'API handler'
 */
function kindOfRequestPause(
  apiRequest: NonNullable<PauseNameInput['apiRequest']>,
): PauseNameParts['kind'] {
  const { basis, method, path } = apiRequest
  if (basis === 'timing') return 'Server code'
  const request = [method, path].filter(Boolean).join(' ')
  if (basis === 'server-request') return `Server code ${request}`
  return request ? `API handler ${request}` : 'API handler'
}

/**
 * Names the file every request passes before its page as the project calls it; a file that it imports can serve either name.
 * Called by {@link kindOfPause}.
 * @example guardKindOf('apps/web/src/middleware.ts') // => 'Middleware'
 */
function guardKindOf(path: string): PauseNameParts['kind'] {
  // A file such as `proxy.config.ts` is another one; a project's own page extension reads `middleware.page.ts`.
  const name = /(?:^|\/)(proxy|middleware)(?:\.page)?\.[^./]+$/.exec(path)?.[1]
  if (name === 'proxy') return 'Proxy'
  return name === 'middleware' ? 'Middleware' : 'Proxy or middleware'
}

/** Names the request a handler answers by its method and route. Called by {@link kindOfPause}. @example requestNameOf({ method: 'POST', route: '/api/items' }) // => 'POST /api/items' */
const requestNameOf = (
  request: { method: string; route: string } | undefined,
): string => (request ? `${request.method} ${request.route}` : '')

/**
 * Picks the kind word of a server pause: a module-evaluation pause reads `Module evaluation` in place of `Server render`, because the code that ran is a module's top level, not the render.
 * Called by {@link describePauseName}.
 * @param execution - The pause's server execution.
 * @param input - The recorded pause's fields: `scope` `module` reads Module evaluation, `routeHandler` names a route handler's request, `apiRoute` an API route's.
 * @returns The kind word.
 * @example
 * kindOfPause('server-render', { scope: 'module', path: 'a.ts', line: 1 }) // => 'Module evaluation'
 * kindOfPause('route-handler', { routeHandler: { method: 'POST', route: '/api/items' }, path: 'a.ts', line: 1 }) // => 'Route handler POST /api/items'
 * kindOfPause('api-route', { apiRoute: { method: 'GET', route: '/api/items' }, path: 'a.ts', line: 1 }) // => 'API route GET /api/items'
 */
function kindOfPause(
  execution: ServerPauseExecution,
  input: PauseNameInput,
): PauseNameParts['kind'] {
  // A pause that carries a request is named by it, or plainly when none was tied to it: never `Server action`.
  if (execution === 'server-action')
    return input.apiRequest
      ? kindOfRequestPause(input.apiRequest)
      : 'Server action'
  // A route handler is named by its request, never as a render: `Route handler POST /api/items`.
  if (execution === 'route-handler')
    return `Route handler ${requestNameOf(input.routeHandler)}`
  // A Pages API route is named by its request too, never as a route handler or a render: `API route GET /api/items`.
  if (execution === 'api-route')
    return `API route ${requestNameOf(input.apiRoute)}`
  if (input.scope === 'module') return 'Module evaluation'
  return execution === 'proxy' ? guardKindOf(input.path) : 'Server render'
}

/** What runs as a page loads without an operation before it. */
const NAMED_BY_LOAD: ReadonlySet<ServerPauseExecution> = new Set([
  'server-render',
  'proxy',
])

/**
 * Picks the state word of a server pause: `After operation <k>`, `Preparation` for Codebook's own request (the learner's page load had not happened yet), `Page load` for a render or the proxy, none for a server action that follows no operation.
 * Called by {@link describePauseName}.
 * @param execution - The pause's server execution.
 * @param input - The recorded pause's fields.
 * @returns The state word, or `undefined` when there is none.
 * @example stateOfPause('server-render', { attribution: 'preparation', path: 'a.ts', line: 1 }) // => 'Preparation'
 */
function stateOfPause(
  execution: ServerPauseExecution,
  input: PauseNameInput,
): string | undefined {
  // An attributed API handler pause reads the operation its request was sent after.
  const apiOperation = input.apiRequest?.operation
  if (apiOperation !== undefined && apiOperation >= 1)
    return `After operation ${apiOperation}`
  // `Operation 0` never appears: an entry-load pause (no operation, or 0) reads Page load.
  if (input.operationIndex !== undefined && input.operationIndex >= 1)
    return `After operation ${input.operationIndex}`
  if (!NAMED_BY_LOAD.has(execution)) return undefined
  return input.attribution === 'preparation' ? 'Preparation' : 'Page load'
}

/** Words what a pause's name does not claim; `undefined` when its attribution is plain. @example attributionWordsOf({ attribution: 'unconfirmed', path: 'a.ts', line: 1 }) // => 'route not confirmed' */
function attributionWordsOf(input: PauseNameInput): string | undefined {
  if (input.attribution === 'unconfirmed')
    return input.execution === 'proxy'
      ? REQUEST_NOT_CONFIRMED
      : ROUTE_NOT_CONFIRMED
  return input.apiRequest?.basis === 'timing' ? KNOWN_BY_TIME : undefined
}

/**
 * Words one server pause for the replay's selected-stop label, its Observed moments and their accessible names (task 3a).
 * Called by {@link projectPauseNames} for every observation of a saved study; a browser pause keeps today's name and gets none here.
 * @param input - The recorded pause's fields.
 * @returns The name in pieces, or `undefined` for a browser pause.
 * @example
 * describePauseName({ execution: 'server-render', attribution: 'entry-load', path: 'app/page.tsx', line: 12 })?.text
 * // => 'Page load · Server render · app/page.tsx:12'
 * describePauseName({ execution: 'server-render', attribution: 'unconfirmed', operationIndex: 2, path: 'a.ts', line: 3 })?.text
 * // => 'After operation 2 · Server render · a.ts:3 · route not confirmed'
 * describePauseName({ execution: 'server-render', attribution: 'preparation', scope: 'module', path: 'db/index.ts', line: 12 })?.text
 * // => 'Preparation · Module evaluation · db/index.ts:12'
 * describePauseName({ execution: 'route-handler', attribution: 'after-operation', operationIndex: 2, routeHandler: { method: 'POST', route: '/api/items' }, path: 'app/api/items/route.ts', line: 25 })?.text
 * // => 'After operation 2 · Route handler POST /api/items · app/api/items/route.ts:25'
 * describePauseName({ execution: 'api-route', attribution: 'after-operation', operationIndex: 1, apiRoute: { method: 'GET', route: '/api/items' }, path: 'src/pages/api/items.ts', line: 12 })?.text
 * // => 'After operation 1 · API route GET /api/items · src/pages/api/items.ts:12'
 * describePauseName({ execution: 'server-action', apiRequest: { method: 'POST', path: '/api/orders', operation: 6 }, path: 'apps/api/src/orders.ts', line: 31 })?.text
 * // => 'After operation 6 · API handler POST /api/orders · apps/api/src/orders.ts:31'
 * describePauseName({ execution: 'proxy', attribution: 'after-operation', operationIndex: 1, path: 'proxy.ts', line: 9 })?.text
 * // => 'After operation 1 · Proxy · proxy.ts:9'
 */
export function describePauseName(
  input: PauseNameInput,
): PauseNameParts | undefined {
  // A pause without `execution` comes from a format 7 study, where a server participant's pause is a server action.
  const execution =
    input.execution ??
    (input.participant === 'server' ? 'server-action' : 'browser')
  if (execution === 'browser') return undefined
  const kind = kindOfPause(execution, input)
  const state = stateOfPause(execution, input)
  const attribution = attributionWordsOf(input)
  const parts = {
    ...(state && { state }),
    kind,
    path: input.path,
    line: input.line,
    ...(attribution && { attribution }),
  } satisfies Omit<PauseNameParts, 'text'>
  return { ...parts, text: joinPauseName(parts) }
}
