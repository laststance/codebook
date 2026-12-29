import type { ConfiguredStudy } from '../configuredStudySchemas'
import {
  PAGE_NOT_DRAWN_STUDY_VERSION,
  PAGE_REQUESTS_NOT_RECORDED_SENTENCE,
  PAGE_REQUESTS_STUDY_VERSION,
} from '../constants'
import type { OneBasedLine } from '../domainTypes'

import {
  describePauseName,
  joinPauseName,
  type PauseAttribution,
  type PauseExecution,
  type PauseNameParts,
} from './describePauseName'
import type { PageRequestsFact } from './pageRequestsFact'
import { effectiveEvidenceFormatOf } from './studyFormatOfConfiguration'

/** The fields of a saved observation this projection reads; format 8 adds `execution` and the indexes, a format 7 study has none of them. */
type PauseFields = {
  participant?: unknown
  execution?: unknown
  attribution?: unknown
  scope?: unknown
  routeHandler?: unknown
  apiRoute?: unknown
  apiRequest?: unknown
  operationIndex?: unknown
  declaredIndex?: unknown
  executionIndex?: unknown
  source?: unknown
}

/** A declared stop as the study's configuration lists it. */
type ConfiguredStopPlace = {
  participant?: string
  source: { path: string; line: OneBasedLine }
}

/** One observation of a saved study with the name of its pause. */
type NamedPause<T> = {
  observation: T
  /** `undefined` for a browser pause, which keeps its own name. */
  name: PauseNameParts | undefined
  /** The repository path of the source it paused in; `undefined` when the configuration names no such stop. */
  sourcePath: string | undefined
}

const EXECUTIONS: readonly string[] = [
  'browser',
  'server-action',
  'server-render',
  'route-handler',
  'api-route',
  'proxy',
]
const ATTRIBUTIONS: readonly string[] = [
  'entry-load',
  'after-operation',
  'unconfirmed',
  'preparation',
]

/** Reads a number field of a loosely typed observation. @example numberOf(3) // => 3 */
function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** The line an observation paused on. @example lineOf({ source: { line: 4 } }) // => 4 */
function lineOf(fields: PauseFields): number | undefined {
  return numberOf((fields.source as { line?: unknown } | undefined)?.line)
}

/**
 * Finds the repository path of the stop an observation paused at, from the study's configuration.
 * A format 8 observation names its stop by `declaredIndex`; a format 7 one has none, and its position in the study is its declared position (a line match would confuse two stops on the same line of different files).
 * @param stops - The configuration's stops in declared order.
 * @param fields - The observation's fields.
 * @param position - The observation's position in the study as saved.
 * @returns The stop's path, or `undefined` when no stop matches.
 * @example pathOfStop([{ participant: 'server', source: { path: 'a.ts', line: 3 } }], { participant: 'server', source: { line: 3 } }, 0) // => 'a.ts'
 */
function pathOfStop(
  stops: readonly ConfiguredStopPlace[],
  fields: PauseFields,
  position: number,
): string | undefined {
  const declaredIndex = numberOf(fields.declaredIndex)
  // A format 7 study has no declaredIndex: there the observation's position is its declared position.
  return stops[declaredIndex ?? position]?.source.path
}

/**
 * Reads the request of a route-handler observation (format 13) from its loosely typed fields.
 * Called by {@link nameOf}; other observations carry none.
 * @param fields - The observation's fields.
 * @returns `{ routeHandler: { method, route } }` when both are strings, else an empty object.
 * @example routeHandlerOf({ routeHandler: { method: 'POST', route: '/api/items', path: '/api/items' } }) // => { routeHandler: { method: 'POST', route: '/api/items' } }
 */
function routeHandlerOf(fields: PauseFields): {
  routeHandler?: { method: string; route: string }
} {
  const request = fields.routeHandler as
    { method?: unknown; route?: unknown } | undefined
  return typeof request?.method === 'string' &&
    typeof request.route === 'string'
    ? { routeHandler: { method: request.method, route: request.route } }
    : {}
}

/**
 * Reads the request of an API-route observation (format 14) from its loosely typed fields.
 * Called by {@link nameOf}; other observations carry none.
 * @param fields - The observation's fields.
 * @returns `{ apiRoute: { method, route } }` when both are strings, else an empty object.
 * @example apiRouteOf({ apiRoute: { method: 'GET', route: '/api/items', path: '/api/items' } }) // => { apiRoute: { method: 'GET', route: '/api/items' } }
 */
function apiRouteOf(fields: PauseFields): {
  apiRoute?: { method: string; route: string }
} {
  const request = fields.apiRoute as
    { method?: unknown; route?: unknown } | undefined
  return typeof request?.method === 'string' &&
    typeof request.route === 'string'
    ? { apiRoute: { method: request.method, route: request.route } }
    : {}
}

/**
 * Reads the request fact of a format 19, 20 or 30 server observation from its loosely typed fields.
 * Called by {@link nameOf}; other observations carry none.
 * @param fields - The observation's fields.
 * @returns `{ apiRequest: { method, path, operation, basis } }` for an attributed fact, `{ apiRequest: {} }` for an unattributed one (with `basis` `timing` for one of the Vite dev server's process), else an empty object.
 * @example apiRequestOf({ apiRequest: { state: 'attributed', method: 'POST', path: '/api/x', operation: 6 } }) // => { apiRequest: { method: 'POST', path: '/api/x', operation: 6 } }
 */
function apiRequestOf(fields: PauseFields): {
  apiRequest?: {
    method?: string
    path?: string
    operation?: number
    basis?: string
  }
} {
  const fact = fields.apiRequest as
    | {
        state?: unknown
        method?: unknown
        path?: unknown
        operation?: unknown
        basis?: unknown
      }
    | undefined
  if (fact?.state === 'unattributed')
    return {
      apiRequest: fact.basis === 'timing' ? { basis: fact.basis } : {},
    }
  return fact?.state === 'attributed' &&
    typeof fact.method === 'string' &&
    typeof fact.path === 'string'
    ? {
        apiRequest: {
          method: fact.method,
          path: fact.path,
          operation: numberOf(fact.operation),
          ...(fact.basis === 'server-request' ? { basis: fact.basis } : {}),
        },
      }
    : {}
}

/**
 * Reads the saved attribution sentence of a format 19 API server observation.
 * Called by {@link StudyWorkspace} when it lists the Observed moments, so the replay shows which page request a stop was tied to.
 * @param observation - The observation as saved.
 * @returns `{ apiRequestSentence }` when the observation holds a non-empty sentence, else an empty object.
 * @example apiRequestSentenceOf({ apiRequest: { sentence: 'No request was waiting.' } }) // => { apiRequestSentence: 'No request was waiting.' }
 */
export function apiRequestSentenceOf(observation: object): {
  apiRequestSentence?: string
} {
  const sentence = (
    (observation as PauseFields).apiRequest as
      { sentence?: unknown } | undefined
  )?.sentence
  return typeof sentence === 'string' && sentence !== ''
    ? { apiRequestSentence: sentence }
    : {}
}

/**
 * Reads the sentence of the page requests Codebook had observed by one Observed moment of a saved study, for the Study pane's line under the selected moment.
 * Called by {@link StudyWorkspace} when it lists the Observed moments; only a format 26 or 27 study can hold the fact, so only there does a moment without it say so.
 * @param observation - The observation as saved.
 * @param study - The saved study (or its format number).
 * @returns
 * - `{ pageRequestsSentence: <the saved sentence> }` when the observation holds the fact, available or not
 * - `{ pageRequestsSentence: 'Page requests were not recorded at this moment.' }` for an observation without it in a format 26 or 27 study
 * - an empty object for a study of any other format, which never held the fact
 * @example pageRequestsNoteOf({ pageRequests: { available: false, basis: 'observed', sentence: 'Codebook could not observe …' } }, 26) // => { pageRequestsSentence: 'Codebook could not observe …' }
 * @example pageRequestsNoteOf({}, 26) // => { pageRequestsSentence: 'Page requests were not recorded at this moment.' }
 * @example pageRequestsNoteOf({}, 25) // => {}
 */
export function pageRequestsNoteOf(
  observation: { pageRequests?: PageRequestsFact },
  study:
    | number
    | Pick<ConfiguredStudy, 'version' | 'configuration' | 'observations'>,
): { pageRequestsSentence?: string } {
  if (observation.pageRequests)
    return { pageRequestsSentence: observation.pageRequests.sentence }
  const effectiveVersion =
    typeof study === 'number' ? study : effectiveEvidenceFormatOf(study)
  // A moment without the fact in a format 26 or 27 study (or format 28 layered over 26 or 27) was not recorded; an older study never kept the fact, so it says nothing.
  return effectiveVersion === PAGE_REQUESTS_STUDY_VERSION ||
    effectiveVersion === PAGE_NOT_DRAWN_STUDY_VERSION
    ? { pageRequestsSentence: PAGE_REQUESTS_NOT_RECORDED_SENTENCE }
    : {}
}

/** Names the pause of one observation. @example nameOf({ participant: 'server' }, stops) // the Server action name */
function nameOf(
  fields: PauseFields,
  stops: readonly ConfiguredStopPlace[],
  position: number,
): PauseNameParts | undefined {
  const execution = EXECUTIONS.includes(String(fields.execution))
    ? (fields.execution as PauseExecution)
    : undefined
  const attribution = ATTRIBUTIONS.includes(String(fields.attribution))
    ? (fields.attribution as PauseAttribution)
    : undefined
  const participant =
    fields.participant === 'server' || fields.participant === 'browser'
      ? fields.participant
      : undefined
  return describePauseName({
    participant,
    execution,
    attribution,
    ...(fields.scope === 'module' && { scope: 'module' as const }),
    ...routeHandlerOf(fields),
    ...apiRouteOf(fields),
    ...apiRequestOf(fields),
    operationIndex: numberOf(fields.operationIndex),
    path: pathOfStop(stops, fields, position) ?? 'unknown source',
    line: lineOf(fields) ?? 1,
  })
}

/**
 * Names every pause of a saved study and lists them in the order the run paused them.
 * Called by {@link StudyWorkspace} for the Observed moments and the selected-stop label of a replay (task 3a). A pause of one set (the same render) is listed in execution order, with its declared position added when that differs; a study without `executionIndex` keeps the saved order.
 * @param observations - The study's observations as saved.
 * @param stops - The study configuration's stops in declared order, for the path of each pause.
 * @returns The observations with their names, in execution order when every observation carries `executionIndex`.
 * @example
 * projectPauseNames([{ participant: 'server', execution: 'server-render', attribution: 'entry-load', declaredIndex: 0, executionIndex: 0, source: { line: 4 } }], stops)[0]?.name?.text // => 'Page load · Server render · app/page.tsx:4'
 */
export function projectPauseNames<T extends object>(
  observations: readonly T[],
  stops: readonly ConfiguredStopPlace[],
): NamedPause<T>[] {
  const executionIndexOf = (observation: T): number | undefined =>
    numberOf((observation as PauseFields).executionIndex)
  // Execution order needs every observation to say where the run paused it.
  const isOrdered = observations.every(
    (observation) => executionIndexOf(observation) !== undefined,
  )
  // Named by saved position first: that position is the declared position of a format 7 pause.
  const named = observations.map((observation, position) => ({
    observation,
    name: nameOf(observation, stops, position),
    sourcePath: pathOfStop(stops, observation, position),
  }))
  const ordered = isOrdered
    ? [...named].sort(
        (a, b) =>
          (executionIndexOf(a.observation) ?? 0) -
          (executionIndexOf(b.observation) ?? 0),
      )
    : named
  return withDeclaredPositions(ordered)
}

/**
 * Adds ` (declared <i>)` to a server-render pause whose place in its set's declared order differs from the place the run paused it in.
 * A set is the pauses of one render: the entry load, or the render after one operation.
 * @param named - The named pauses in execution order.
 * @returns The same pauses; one out of declared order carries `declared` and the longer text.
 * @example withDeclaredPositions(named)
 */
function withDeclaredPositions<T extends object>(
  named: NamedPause<T>[],
): NamedPause<T>[] {
  const sets = new Map<number, NamedPause<T>[]>()
  for (const pause of named) {
    // A module evaluation is a server render's set member too.
    if (
      pause.name?.kind !== 'Server render' &&
      pause.name?.kind !== 'Module evaluation'
    )
      continue
    const group =
      numberOf((pause.observation as PauseFields).operationIndex) ?? 0
    sets.set(group, [...(sets.get(group) ?? []), pause])
  }
  const declaredOf = (pause: NamedPause<T>): number =>
    numberOf((pause.observation as PauseFields).declaredIndex) ?? 0
  const declaredPositions = new Map<NamedPause<T>, number>()
  for (const set of sets.values()) {
    const byDeclared = [...set].sort((a, b) => declaredOf(a) - declaredOf(b))
    set.forEach((pause, executionPosition) => {
      const declaredPosition = byDeclared.indexOf(pause)
      // Only a pause with a declared index can be out of order.
      if (
        declaredPosition !== executionPosition &&
        numberOf((pause.observation as PauseFields).declaredIndex) !== undefined
      )
        declaredPositions.set(pause, declaredPosition + 1)
    })
  }
  return named.map((pause) => {
    const declared = declaredPositions.get(pause)
    if (!pause.name || declared === undefined) return pause
    const { text: _text, ...parts } = pause.name
    return {
      ...pause,
      name: { ...parts, declared, text: joinPauseName({ ...parts, declared }) },
    }
  })
}

/**
 * Says whether a saved study holds a server-render pause, which is when the replay shows the run-level first-execution note.
 * Called by {@link PlaybackController} for the replay state.
 * @param observations - The study's observations as saved.
 * @returns `true` when one observation has `execution: 'server-render'`.
 * @example hasServerRenderPause([{ execution: 'server-render' }]) // => true
 */
export function hasServerRenderPause(observations: readonly object[]): boolean {
  return observations.some(
    (observation) => (observation as PauseFields).execution === 'server-render',
  )
}
