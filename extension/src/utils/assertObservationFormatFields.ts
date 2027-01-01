import type { ConfiguredStudy } from '../configuredStudySchemas'
import {
  API_ROUTE_STUDY_VERSION,
  EXPO_WEB_API_SERVER_STUDY_VERSION,
  VITE_API_SERVER_STUDY_VERSION,
  MODULE_EVALUATION_STUDY_VERSION,
  NEXT_LIBRARY_STUDY_VERSION,
  OPERATIONS_CONFIG_VERSION,
  ENTRY_BROWSER_STUDY_VERSION,
  HOLD_STUDY_VERSION,
  LARAVEL_STUDY_VERSION,
  PAGE_NOT_DRAWN_STUDY_VERSION,
  PAGE_REQUESTS_STUDY_VERSION,
  PRESS_STUDY_VERSION,
  REVERSE_PROXY_STUDY_VERSION,
  ROUTE_HANDLER_STUDY_VERSION,
} from '../constants'

import { afterOperationOf } from './afterOperationOf'
import type { ConfiguredStop } from './configuredStops'
import { declaresLaravelPage } from './declaresLaravelPage'
import { declaresViteServerStop } from './declaresViteServerStop'
import { isPhpObservedSource } from './isPhpObservedSource'
import { isRepositoryPathInFolder } from './isRepositoryPathInFolder'
import { mayHoldUnmetDeclarations } from './mayHoldUnmetDeclarations'
import {
  baseStudyFormatOf,
  effectiveEvidenceFormatOf,
  isApiRouteObservation,
  isApiServerStudyFormat,
  isModuleEvaluationObservation,
  isRouteHandlerObservation,
  studyRulesVersionOf,
  usesServerRenderEvidence,
} from './studyFormatOfConfiguration'

type Observation = ConfiguredStudy['observations'][number]

/** The observation fields that came with format 8 and later formats; {@link assertObservationFormatFields} finds none of them in a study of format 7 or earlier. */
const EXECUTION_FIELDS = [
  'scope',
  'apiRequest',
  'routeHandler',
  'apiRoute',
  'execution',
  'attribution',
  'operationIndex',
  'executionIndex',
] as const satisfies readonly (keyof Observation)[]

/**
 * Checks one format 8 observation against its declared stop: the three required fields, the execution that fits the stop's participant, and the attribution fields that only a server render carries.
 * @param observation - The observation.
 * @param position - Its position in the study, which is the order the run paused it.
 * @param stops - The declared stops.
 * @param seenStops - The declared indexes earlier observations used; this call adds its own.
 * @throws When a field is missing or contradicts the stop, or a stop is observed twice.
 * @example assertFormat8Observation(observation, 0, stops, new Set())
 */
function assertFormat8Observation(
  observation: Observation,
  position: number,
  stops: ConfiguredStop[],
  seenStops: Set<number>,
): void {
  const { declaredIndex, executionIndex, execution } = observation
  if (
    declaredIndex === undefined ||
    executionIndex === undefined ||
    execution === undefined
  )
    throw new Error(
      'Configured observation of format 8 lacks execution, declaredIndex or executionIndex.',
    )
  const stop = stops[declaredIndex]
  if (observation.routeHandler !== undefined && execution !== 'route-handler')
    throw new Error('Only a route-handler observation has a routeHandler.')
  if (observation.apiRoute !== undefined && execution !== 'api-route')
    throw new Error('Only an API-route observation has an apiRoute.')
  if (!stop || seenStops.has(declaredIndex))
    throw new Error(
      'Configured observation names a stop that is not declared or already observed.',
    )
  seenStops.add(declaredIndex)
  if (executionIndex !== position)
    throw new Error('Configured observation executionIndex is out of order.')
  if ((execution === 'browser') !== (stop.participant === 'browser'))
    throw new Error('Configured observation execution differs from its stop.')
  const group = afterOperationOf(stop) ?? 1
  const assertOfRequest = REQUEST_OBSERVATION_RULES[execution]
  if (assertOfRequest) assertOfRequest(observation, group)
  // A browser stop at the entry load (format 25) is the one browser pause with an attribution: the page load, with no operation and no scope.
  else if (isEntryBrowserObservation(observation, group))
    assertEntryBrowserObservation(observation)
  else assertAttributionFitsGroup(observation, group)
}

/** The rules of the observations whose code answers a request, by what ran. */
const REQUEST_OBSERVATION_RULES: Partial<
  Record<
    NonNullable<Observation['execution']>,
    (observation: Observation, group: number) => void
  >
> = {
  proxy: assertGuardObservation,
  'route-handler': assertRouteHandlerObservation,
  'api-route': assertApiRouteObservation,
}

/**
 * Checks a route-handler observation (format 13) against the group of its stop: it is observed after operation k >= 1 (a route handler runs for a request an operation sent, never for the page load), names its request in `routeHandler`, and has no module scope.
 * @param observation - The observation, whose `execution` is `route-handler`.
 * @param group - The stop's `afterOperation`.
 * @throws When the attribution, the operation index, `routeHandler` or `scope` contradicts that.
 * @example assertRouteHandlerObservation({ execution: 'route-handler', attribution: 'after-operation', operationIndex: 2, routeHandler }, 2)
 */
function assertRouteHandlerObservation(
  observation: Observation,
  group: number,
): void {
  const { attribution, operationIndex, routeHandler, scope } = observation
  if (attribution !== 'after-operation' || group === 0)
    throw new Error(
      'A route-handler observation is attributed after an operation.',
    )
  if (operationIndex !== group)
    throw new Error(
      'Configured observation operationIndex differs from its stop.',
    )
  if (routeHandler === undefined || scope !== undefined)
    throw new Error(
      'A route-handler observation needs a routeHandler and has no scope.',
    )
}

/** Checks one of the first page, which belongs to no operation. Called by {@link assertGuardObservation}. @throws When it names one, or its attribution does. */
function assertGuardObservationAtEntry({
  attribution,
  operationIndex,
}: Observation): void {
  if (
    operationIndex !== undefined ||
    attribution === undefined ||
    attribution === 'after-operation'
  )
    throw new Error(
      'A proxy observation of the first page is attributed to its load, or unconfirmed, and has no operationIndex.',
    )
}

/**
 * Checks an observation in the project's proxy or middleware (format 35) against the group of its stop: it serves a visit that operation k >= 1 led to, so it is attributed after that operation, or unconfirmed, and has no module scope. At the load of the first page it belongs to no operation, and a line that runs as the file is loaded has a module scope.
 * That only a run that names pages has one, {@link assertGuardedVisitFields} checks.
 * @param observation - The observation, whose `execution` is `proxy`.
 * @param group - The stop's `afterOperation`.
 * @throws When the attribution, the operation index or `scope` contradicts that.
 * @example assertGuardObservation({ execution: 'proxy', attribution: 'after-operation', operationIndex: 1 }, 1)
 */
function assertGuardObservation(observation: Observation, group: number): void {
  if (group === 0) return assertGuardObservationAtEntry(observation)
  const { attribution, operationIndex, scope } = observation
  if (
    operationIndex !== group ||
    (attribution !== 'after-operation' && attribution !== 'unconfirmed') ||
    scope !== undefined
  )
    throw new Error(
      'A proxy observation is attributed after the operation of its stop, or unconfirmed, and has no scope.',
    )
}

/**
 * Checks an API-route observation (format 14) against the group of its stop: it is observed after operation k >= 1 (a Pages API route runs for a request an operation sent, never for the page load), names its request in `apiRoute` and no `routeHandler`, and has no module scope.
 * @param observation - The observation, whose `execution` is `api-route`.
 * @param group - The stop's `afterOperation`.
 * @throws When the attribution, the operation index, `apiRoute`, `routeHandler` or `scope` contradicts that.
 * @example assertApiRouteObservation({ execution: 'api-route', attribution: 'after-operation', operationIndex: 2, apiRoute }, 2)
 */
function assertApiRouteObservation(
  observation: Observation,
  group: number,
): void {
  const { attribution, operationIndex, apiRoute, routeHandler, scope } =
    observation
  if (attribution !== 'after-operation' || group === 0)
    throw new Error(
      'An API-route observation is attributed after an operation.',
    )
  if (operationIndex !== group)
    throw new Error(
      'Configured observation operationIndex differs from its stop.',
    )
  if (
    apiRoute === undefined ||
    routeHandler !== undefined ||
    scope !== undefined
  )
    throw new Error(
      'An API-route observation needs an apiRoute and has no routeHandler or scope.',
    )
}

/**
 * Says whether an observation is a browser pause at a stop declared `afterOperation: 0`, the entry load of a format 25 study.
 * Called by {@link assertFormat8Observation}.
 * @param observation - The observation.
 * @param group - The stop's `afterOperation`.
 * @returns `true` for a browser observation of group 0.
 * @example isEntryBrowserObservation({ execution: 'browser' }, 0) // => true
 */
function isEntryBrowserObservation(
  observation: Observation,
  group: number,
): boolean {
  return observation.execution === 'browser' && group === 0
}

/**
 * Checks a browser observation of a stop at the entry load (format 25): it is attributed `entry-load` and has no operation index and no module scope.
 * Called by {@link assertFormat8Observation}.
 * @param observation - The observation, whose `execution` is `browser` and whose stop is declared `afterOperation: 0`.
 * @throws When the attribution is not `entry-load`, or an operation index or a scope is present.
 * @example assertEntryBrowserObservation({ execution: 'browser', attribution: 'entry-load' })
 */
function assertEntryBrowserObservation(observation: Observation): void {
  if (
    observation.attribution !== 'entry-load' ||
    observation.operationIndex !== undefined ||
    observation.scope !== undefined
  )
    throw new Error(
      'An entry-load browser observation is attributed entry-load and has no operationIndex or scope.',
    )
}

/**
 * Ties a format 8 observation's execution and attribution to the group of its stop: an entry-render stop (`afterOperation: 0`) is a page-load render, so only it reads `entry-load` and it carries no operation; a later stop's render is attributed to its own operation.
 * @param observation - The observation, whose `execution`, `declaredIndex` and `executionIndex` exist.
 * @param group - The stop's `afterOperation`.
 * @throws When the execution, the attribution or the operation index contradicts the group.
 * @example assertAttributionFitsGroup({ execution: 'server-render', attribution: 'entry-load' }, 0)
 */
function assertAttributionFitsGroup(
  observation: Observation,
  group: number,
): void {
  const { attribution, operationIndex, execution, scope } = observation
  if (attribution !== undefined && execution !== 'server-render')
    throw new Error('Only a server render observation has an attribution.')
  if (scope !== undefined && execution !== 'server-render')
    throw new Error('Only a server render observation has a scope.')
  if (execution !== 'server-render') {
    if (group === 0)
      throw new Error('Configured entry-render observation is not a render.')
    if (operationIndex !== undefined)
      throw new Error(
        'Configured observation operationIndex belongs to a server render only.',
      )
    return
  }
  if (attribution === undefined)
    throw new Error('A server render observation needs an attribution.')
  // Codebook's own preparation request runs before any operation, so only an entry-render stop can pause in it.
  if (
    (attribution === 'entry-load' || attribution === 'preparation') !==
      (group === 0) &&
    attribution !== 'unconfirmed'
  )
    throw new Error('Configured observation attribution differs from its stop.')
  // The operation is the stop's own; a page-load render has none.
  if (operationIndex !== (group === 0 ? undefined : group))
    throw new Error(
      'Configured observation operationIndex differs from its stop.',
    )
}

/**
 * Checks the `apiRequest` fact of a format 19, 20, 30 or 33 study (and its absence everywhere else): every server observation of a format 30 study carries one read inside the server ({@link assertViteServerObservation}), and every one of a format 33 study one read inside PHP ({@link assertLaravelObservation}); every server observation of a format 19 or 20 study carries one matched by time, whose operation equals its stop's `afterOperation`, and whose source lies inside `apiServer.packageRoot`; a browser observation, and any observation of another format, carries none.
 * Called by {@link assertObservationFormatFields} for the studies that follow the format 8 rules.
 * @param study - The saved study, without its images.
 * @param stops - The declared stops as {@link configuredStops} gives them.
 * @throws When `apiRequest` sits where its format or participant does not keep it, is missing, names another operation than its stop's, the source lies outside the API folder, or the fields only one of formats 19 and 20 keeps are wrong.
 * @example assertApiRequestFacts(study, configuredStops(study.configuration))
 */
function assertApiRequestFacts(
  study: Omit<ConfiguredStudy, 'captures'>,
  stops: ConfiguredStop[],
): void {
  // A format 21 study keeps the apiRequest rules of the format its configuration takes without the press.
  const rulesVersion = studyRulesVersionOf(study)
  const assertServed = servedRequestRuleOf(study.configuration)
  const keepsApiRequest =
    isApiServerStudyFormat(rulesVersion) || assertServed !== undefined
  const apiServer =
    study.configuration.version === OPERATIONS_CONFIG_VERSION
      ? study.configuration.apiServer
      : undefined
  for (const observation of study.observations) {
    if (!keepsApiRequest && observation.apiRequest !== undefined)
      throw new Error(
        'Only a study of format 19, 20, 30 or 33 keeps an apiRequest.',
      )
    assertServed?.(observation, stops)
    assertRequestNumber(observation, assertServed === assertLaravelObservation)
    if (rulesVersion === EXPO_WEB_API_SERVER_STUDY_VERSION)
      assertFormat19Observation(observation, stops, apiServer)
    if (rulesVersion === VITE_API_SERVER_STUDY_VERSION)
      assertFormat20Observation(observation, stops, apiServer)
  }
}

/** Refuses a numbered request in a study of an earlier format, and one of PHP without its number: a figure would take two requests for one run of the program. Called by {@link assertApiRequestFacts}. */
function assertRequestNumber(
  { apiRequest }: Observation,
  isServedByPhp: boolean,
): void {
  if (apiRequest?.state !== 'attributed') return
  if ((apiRequest.requestNumber !== undefined) !== isServedByPhp)
    throw new Error(
      'An apiRequest says the number of its request in a study of format 33, and in no other one.',
    )
}

/** Chooses the rule for a study whose request was read inside the server that paused: the Vite dev server's own process (format 30) or PHP (format 33); `undefined` for every other study. Called by {@link assertApiRequestFacts}. */
function servedRequestRuleOf(
  configuration: ConfiguredStudy['configuration'],
): typeof assertViteServerObservation | undefined {
  if (declaresLaravelPage(configuration)) return assertLaravelObservation
  if (declaresViteServerStop(configuration)) return assertViteServerObservation
  return undefined
}

/** The request fact of a server observation. */
type RequestFact = NonNullable<Observation['apiRequest']>

/** Tells whether a fact names the request the paused code served, sent after the stop's own operation, with no field of an API run. @example isServedRequestOf({ state: 'attributed', basis: 'server-request', operation: 2, … }, 2) // => true */
function isServedRequestOf(
  fact: RequestFact,
  operation: number | undefined,
): boolean {
  return (
    fact.state === 'attributed' &&
    fact.basis === 'server-request' &&
    fact.operation === operation &&
    fact.route === undefined &&
    fact.proxyPath === undefined
  )
}

/** Tells whether a fact says that only the time ties a pause in the Vite dev server's process to its operation. @example isKnownByTimeOnly({ state: 'unattributed', reason: 'none', count: 0, basis: 'timing', … }) // => true */
function isKnownByTimeOnly(fact: RequestFact): boolean {
  return (
    fact.state === 'unattributed' &&
    fact.basis === 'timing' &&
    fact.watched === undefined
  )
}

/** Refuses a fact of an API run that says more than its match by time. @throws When its `basis` is one of the Vite dev server's process. @example assertMatchedByTime(fact, 19) */
function assertMatchedByTime(fact: RequestFact, format: number): void {
  const expected = fact.state === 'attributed' ? 'time-window' : undefined
  if (fact.basis !== expected)
    throw new Error(
      `A format ${format} apiRequest is matched by time, not read in the server.`,
    )
}

/**
 * Checks one observation of a format 30 study: a server observation carries the page request its code served, read inside the Vite dev server (`basis` `server-request`) and sent after the stop's own operation, or says that only the time ties it to that operation (`basis` `timing`), with none of the fields of an API run; a browser observation carries none.
 * Called by {@link assertApiRequestFacts}.
 * @param observation - The observation.
 * @param stops - The declared stops as {@link configuredStops} gives them.
 * @throws When the fact is missing, misplaced, matched by time, names another operation than its stop's, or carries a field of format 20.
 * @example assertViteServerObservation(observation, configuredStops(study.configuration))
 */
function assertViteServerObservation(
  observation: Observation,
  stops: ConfiguredStop[],
): void {
  const { apiRequest } = observation
  if (observation.participant === 'browser') {
    if (apiRequest !== undefined)
      throw new Error('A browser observation has no apiRequest.')
    return
  }
  const operation = afterOperationOf(
    stops[observation.declaredIndex ?? -1] ?? {},
  )
  const isTold =
    apiRequest !== undefined &&
    (isServedRequestOf(apiRequest, operation) || isKnownByTimeOnly(apiRequest))
  if (!isTold)
    throw new Error(
      "A format 30 server observation needs the page request it served, read in the server after its stop's operation, or says that only the time ties it to that operation.",
    )
}

/**
 * Checks one observation of a format 33 study: a pause in PHP stands in the cited file itself, with no module beside it, and carries the page request that this PHP served, read inside PHP (`basis` `server-request`) and sent after the stop's own operation; a pause of the page has neither.
 * There is no pause that only the time ties to an operation: PHP that serves no request of the page never stops.
 * Called by {@link assertApiRequestFacts}.
 * @param observation - The observation.
 * @param stops - The declared stops as {@link configuredStops} gives them.
 * @throws When a server observation holds a module's source or names no request of its stop's operation, or a browser observation holds a PHP source or a request.
 * @example assertLaravelObservation(observation, configuredStops(study.configuration))
 */
function assertLaravelObservation(
  observation: Observation,
  stops: ConfiguredStop[],
): void {
  const { apiRequest, participant, source } = observation
  if (isPhpObservedSource(source) !== (participant === 'server'))
    throw new Error(
      'In a study of format 33 every server observation pauses in PHP, and no browser observation does.',
    )
  if (participant === 'browser') {
    if (apiRequest !== undefined)
      throw new Error('A browser observation has no apiRequest.')
    return
  }
  const operation = afterOperationOf(
    stops[observation.declaredIndex ?? -1] ?? {},
  )
  if (apiRequest === undefined || !isServedRequestOf(apiRequest, operation))
    throw new Error(
      "A format 33 server observation needs the page request that PHP served, read in PHP and sent after its stop's operation.",
    )
}

/**
 * Checks the part of an `apiRequest` fact every format that keeps one shares: a browser observation carries no `apiRequest`; a server observation carries one whose operation is its stop's own, and its stop lies inside `apiServer.packageRoot`.
 * Called by {@link assertFormat19Observation} and {@link assertFormat20Observation}, so the two formats cannot drift apart.
 * @param observation - The observation.
 * @param stops - The declared stops as {@link configuredStops} gives them.
 * @param apiServer - The configuration's `apiServer` declaration, if any.
 * @param format - The study format number, used in the refusal sentences.
 * @returns The server observation's fact, or `undefined` for a browser observation.
 * @throws When the fact is missing, misplaced, names another operation than its stop's, or the stop lies outside the API folder.
 * @example assertApiRequestFactShape(observation, stops, { packageRoot: 'apps/api' }, 19)
 */
function assertApiRequestFactShape(
  observation: Observation,
  stops: ConfiguredStop[],
  apiServer: { packageRoot: string } | undefined,
  format: number,
): NonNullable<Observation['apiRequest']> | undefined {
  const { apiRequest } = observation
  if (observation.participant === 'browser') {
    if (apiRequest !== undefined)
      throw new Error('A browser observation has no apiRequest.')
    return undefined
  }
  const stop = stops[observation.declaredIndex ?? -1]
  if (apiRequest === undefined || apiServer === undefined)
    throw new Error(
      `A format ${format} server observation needs an apiRequest.`,
    )
  assertMatchedByTime(apiRequest, format)
  // The fact names the operation whose request reached the API, which is the stop's own.
  if (
    apiRequest.state === 'attributed' &&
    apiRequest.operation !== afterOperationOf(stop ?? {})
  )
    throw new Error('Configured apiRequest operation differs from its stop.')
  // The stop's file is the observation's source: the observation is matched to its stop by declaredIndex.
  if (
    stop === undefined ||
    !isRepositoryPathInFolder(apiServer.packageRoot, stop.source.path)
  )
    throw new Error(
      `A format ${format} server observation lies outside apiServer.packageRoot.`,
    )
  return apiRequest
}

/**
 * Checks one observation of a format 19 study: the shared shape of {@link assertApiRequestFactShape}, and none of the `route`, `proxyPath` and `watched` fields that only format 20 keeps.
 * Called by {@link assertApiRequestFacts}.
 * @param observation - The observation.
 * @param stops - The declared stops as {@link configuredStops} gives them.
 * @param apiServer - The configuration's `apiServer` declaration, if any.
 * @throws When the fact is missing, misplaced, names another operation than its stop's, the stop lies outside the API folder, or a format 20 field is present.
 * @example assertFormat19Observation(observation, stops, { packageRoot: 'apps/api', entry: 'src/server.ts', port: 4100 })
 */
function assertFormat19Observation(
  observation: Observation,
  stops: ConfiguredStop[],
  apiServer: { packageRoot: string } | undefined,
): void {
  const apiRequest = assertApiRequestFactShape(
    observation,
    stops,
    apiServer,
    EXPO_WEB_API_SERVER_STUDY_VERSION,
  )
  // Expo's facts stay byte-identical to Cycle 0099: the proxy fields belong to format 20.
  if (
    apiRequest !== undefined &&
    ('route' in apiRequest ||
      'proxyPath' in apiRequest ||
      'watched' in apiRequest)
  )
    throw new Error(
      'A format 19 apiRequest has no route, proxyPath or watched; only format 20 keeps them.',
    )
}

/**
 * Checks one observation of a format 20 study: the shared shape of {@link assertApiRequestFactShape}, and the proxy fields of a `vite-dev` run. An attributed fact names its `route`; `proxyPath` is present exactly when the route is `dev-server-proxy` and then is one of the declared `apiServer.proxyPaths` (membership only: the stored path is masked and may not continue an unmasked prefix); an unattributed fact names what it `watched`.
 * Called by {@link assertApiRequestFacts}.
 * @param observation - The observation.
 * @param stops - The declared stops as {@link configuredStops} gives them.
 * @param apiServer - The configuration's `apiServer` declaration, if any.
 * @throws When the shared shape fails or a proxy field is missing, misplaced or not a declared prefix.
 * @example assertFormat20Observation(observation, stops, { packageRoot: 'server', proxyPaths: ['/api'] })
 */
function assertFormat20Observation(
  observation: Observation,
  stops: ConfiguredStop[],
  apiServer: { packageRoot: string; proxyPaths?: string[] } | undefined,
): void {
  const apiRequest = assertApiRequestFactShape(
    observation,
    stops,
    apiServer,
    VITE_API_SERVER_STUDY_VERSION,
  )
  if (apiRequest === undefined) return
  // An unattributed fact says which ports and prefixes it watched.
  if (apiRequest.state === 'unattributed') {
    if (apiRequest.watched === undefined)
      throw new Error('A format 20 unattributed apiRequest needs watched.')
    return
  }
  if (apiRequest.route === undefined)
    throw new Error('A format 20 attributed apiRequest needs a route.')
  // `proxyPath` belongs to the proxy route alone.
  if (
    (apiRequest.route === 'dev-server-proxy') !==
    (apiRequest.proxyPath !== undefined)
  )
    throw new Error(
      'A format 20 apiRequest has a proxyPath exactly when its route is dev-server-proxy.',
    )
  // Membership only: the stored path is masked, so it need not continue an unmasked prefix.
  if (
    apiRequest.proxyPath !== undefined &&
    !(apiServer?.proxyPaths ?? []).includes(apiRequest.proxyPath)
  )
    throw new Error(
      'A format 20 apiRequest proxyPath is not one of apiServer.proxyPaths.',
    )
}

/**
 * Pairs format 26 with the `pageRequests` fact: only a format 26 study keeps the fact, and a format 26 study is written only for a study in which at least one observation holds it.
 * Called by {@link assertObservationFormatFields}, before the rules of the study's base format, which format 26 keeps.
 * @param study - The saved study, without its images.
 * @throws When an observation of another format holds `pageRequests`, or a format 26 study holds none.
 * @example assertPageRequestsFormat({ ...study, version: 25, observations: [{ ...observation, pageRequests: fact }] }) // throws 'Only a study of format 26 keeps pageRequests.'
 */
function assertPageRequestsFormat(
  study: Omit<ConfiguredStudy, 'captures'>,
): void {
  const effectiveVersion = effectiveEvidenceFormatOf(study)
  const holdsPageRequests = study.observations.some(
    (observation) => observation.pageRequests !== undefined,
  )
  // Format 27 keeps the fields of the format the study takes without `pageDrawn`, which is 26 when a pause holds the fact; format 28 resolves through effectiveEvidenceFormatOf.
  if (effectiveVersion === PAGE_NOT_DRAWN_STUDY_VERSION) return
  if (holdsPageRequests === (effectiveVersion === PAGE_REQUESTS_STUDY_VERSION))
    return
  throw new Error(
    holdsPageRequests
      ? 'Only a study of format 26 keeps pageRequests.'
      : 'A study of format 26 holds a pageRequests fact.',
  )
}

/**
 * Pairs format 27 (and format 28 layered over 27) with `pageDrawn: false`: only a format 27/28 study keeps the field, only on a server observation, and a format 27 study is written only for a study in which at least one observation holds it.
 * Called by {@link assertObservationFormatFields}, before the rules of the study's base format, which formats 27 and 28 keep.
 * @param study - The saved study, without its images.
 * @throws When an observation of another format, or a browser observation, holds `pageDrawn`, or a format 27 study holds none.
 * @example assertPageDrawnFormat({ ...study, version: 26, observations: [{ ...serverObservation, pageDrawn: false }] }) // throws 'Only a study of format 27 keeps pageDrawn.'
 */
function assertPageDrawnFormat(study: Omit<ConfiguredStudy, 'captures'>): void {
  const effectiveVersion = effectiveEvidenceFormatOf(study)
  const undrawn = study.observations.filter(
    (observation) => observation.pageDrawn === false,
  )
  if (
    undrawn.some(
      (observation) =>
        observation.participant !== 'server' ||
        observation.capturePhase !== 'paused-server',
    )
  )
    throw new Error('Only a server observation keeps pageDrawn.')
  if (
    undrawn.length > 0 ===
    (effectiveVersion === PAGE_NOT_DRAWN_STUDY_VERSION)
  )
    return
  throw new Error(
    undrawn.length > 0
      ? 'Only a study of format 27 keeps pageDrawn.'
      : 'A study of format 27 holds a pageDrawn field.',
  )
}

/**
 * Checks the fields that exist in one study format only: format 8 observations carry `execution`, `declaredIndex` and `executionIndex` (and the study may say `firstExecutionObserved: false`), format 7 and earlier carry none of them, so a format 7 study stays the strict 0.2.72.0 shape; `pageRequests` exists in format 26 only, which keeps the rules of its base format.
 * Called by {@link validateConfiguredStudyEvidence} before it matches observations to stops.
 * @param study - The saved study, without its images.
 * @param stops - The declared stops as {@link configuredStops} gives them.
 * @throws When format 7 or earlier carries a format 8 field, a format 8 observation breaks the rules of {@link assertFormat8Observation}, or `pageRequests` and format 26 do not go together.
 * @example assertObservationFormatFields(study, configuredStops(study.configuration))
 */
export function assertObservationFormatFields(
  study: Omit<ConfiguredStudy, 'captures'>,
  stops: ConfiguredStop[],
): void {
  assertPageRequestsFormat(study)
  assertPageDrawnFormat(study)
  if (!usesServerRenderEvidence(study)) {
    // Formats 31 and 32 name the stop of every observation (assertUnmetDeclarations asks for it).
    const mayNameStops = mayHoldUnmetDeclarations(study.version)
    const hasNewField =
      study.firstExecutionObserved !== undefined ||
      (!mayNameStops &&
        study.observations.some(
          ({ declaredIndex }) => declaredIndex !== undefined,
        )) ||
      study.observations.some((observation) =>
        EXECUTION_FIELDS.some((field) => observation[field] !== undefined),
      )
    if (hasNewField)
      throw new Error('Only a study of format 8 keeps execution fields.')
    return
  }
  assertFormatHoldsItsFields(study)
  assertApiRequestFacts(study, stops)
  const seenStops = new Set<number>()
  for (const [position, observation] of study.observations.entries())
    assertFormat8Observation(observation, position, stops, seenStops)
}

/**
 * Says whether a format holds the fields of formats 12 to 14 itself, so the observation fields move it to no other format.
 * Called by {@link assertFormatHoldsItsFields} with the study's base format ({@link baseStudyFormatOf}), so a format 26 study holds those fields exactly as its base format does.
 * @param version - The study's base format: its saved format, or a format 26 study's base format.
 * @returns `true` for formats 18 to 20, the compatibility formats 21, 22, 24 and 25, and format 33.
 * @example holdsEveryFieldItself(25) // => true
 */
function holdsEveryFieldItself(version: number): boolean {
  return (
    version === NEXT_LIBRARY_STUDY_VERSION ||
    version === PRESS_STUDY_VERSION ||
    version === REVERSE_PROXY_STUDY_VERSION ||
    version === HOLD_STUDY_VERSION ||
    version === ENTRY_BROWSER_STUDY_VERSION ||
    version === LARAVEL_STUDY_VERSION ||
    isApiServerStudyFormat(version)
  )
}

/**
 * Pairs a format 12, 13 or 14 study with the fields only it keeps (a format 18, 19 or 20 study, which may hold any of them, is exempt): format 12 is written only for a study that holds a module-evaluation or preparation observation, format 13 only for one that holds a route-handler observation (and keeps format 12's fields too), format 14 only for one that holds an API-route observation (and keeps the fields of 12 and 13). A format 26 study is paired by its base format.
 * Called by {@link assertObservationFormatFields}.
 * @param study - The saved study, without its images; it follows the format 8 rules.
 * @throws When a field sits in a format that does not keep it, or a format holds none of its fields.
 * @example assertFormatHoldsItsFields(study)
 */
function assertFormatHoldsItsFields(
  study: Omit<ConfiguredStudy, 'captures'>,
): void {
  // Format 26 keeps the fields of its base format, which its observations decide.
  const version = baseStudyFormatOf(study)
  const holdsModuleEvaluation = study.observations.some(
    isModuleEvaluationObservation,
  )
  const holdsRouteHandler = study.observations.some(isRouteHandlerObservation)
  const holdsApiRoute = study.observations.some(isApiRouteObservation)
  // Format 18 (`next-dev-webpack` with `library`) holds the fields of formats 12 to 14 itself and moves to none of them, so it may hold any of them or none.
  // Formats 21 (a press) and 22 (a reverse proxy) hold those fields themselves, like formats 18 to 20: the observation fields do not move them to another format.
  if (holdsEveryFieldItself(version)) return
  // The scope and the preparation attribution belong to formats 12 to 14.
  if (
    holdsModuleEvaluation &&
    version !== MODULE_EVALUATION_STUDY_VERSION &&
    version !== ROUTE_HANDLER_STUDY_VERSION &&
    version !== API_ROUTE_STUDY_VERSION
  )
    throw new Error(
      'Only a study of format 12 keeps a module scope or a preparation attribution.',
    )
  if (version === MODULE_EVALUATION_STUDY_VERSION && !holdsModuleEvaluation)
    throw new Error(
      'A study of format 12 holds a module-evaluation or preparation observation.',
    )
  // An API-route observation makes the study format 14, and format 14 is written only for one that holds it.
  if (holdsApiRoute !== (version === API_ROUTE_STUDY_VERSION))
    throw new Error(
      holdsApiRoute
        ? 'Only a study of format 14 keeps an API-route observation.'
        : 'A study of format 14 holds an API-route observation.',
    )
  // A route-handler observation makes the study format 13 (or 14 beside an API-route one); format 13 is written only for a study that holds one and none of the API route.
  if (
    holdsRouteHandler &&
    version !== ROUTE_HANDLER_STUDY_VERSION &&
    version !== API_ROUTE_STUDY_VERSION
  )
    throw new Error(
      'Only a study of format 13 keeps a route-handler observation.',
    )
  if (
    version === ROUTE_HANDLER_STUDY_VERSION &&
    (!holdsRouteHandler || holdsApiRoute)
  )
    throw new Error('A study of format 13 holds a route-handler observation.')
}
