import {
  pageRequestsFactSchema,
  type ConfiguredFactValue,
  type ConfiguredObservation,
  type ObservedPage,
} from '../configuredStudySchemas'
import {
  MAX_UI_TEXT_CHARS,
  PAGE_REQUESTS_SENTENCE_LIMIT_CHARS,
  REDACTION_MASK,
  REFERENCE_LENGTH_LIMIT,
  REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  REPOSITORY_LITERAL_LIMIT_CHARS,
} from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import { describeApiRequestSentence } from './describeApiRequestSentence'
import { describePageRequests } from './describePageRequests'
import {
  canonicalInspectionKey,
  savedInterpretationFactOf,
  type DeclaredInspectionSpec,
} from './format28Fields'
import { formatMaskedBoundedText } from './formatMaskedBoundedText'
import { isExactSecretScalar } from './isExactSecretScalar'
import { isPhpObservedSource } from './isPhpObservedSource'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { maskSavedDebugSnapshot } from './maskSavedDebugSnapshot'
import { withScriptUrlMasked } from './withScriptUrlMasked'

/** Masks a key colliding with `secrets` into its snapshot-scoped `inspection:<index>` alias when declared on the stop. */
function projectObservationKey(
  key: string,
  stopInspections: readonly DeclaredInspectionSpec[],
  secrets: ReadonlySet<string>,
): { key: string; isTypeMode: boolean } {
  const isTypeMode = key.startsWith('type:')
  if (maskLearnerSecretText(key, secrets) === key) return { key, isTypeMode }
  const index = stopInspections.findIndex(
    (inspection) => canonicalInspectionKey(inspection) === key,
  )
  if (index < 0) return { key, isTypeMode }
  const alias = `inspection:${index}`
  return {
    key: alias,
    isTypeMode: stopInspections[index]?.mode === 'type',
  }
}

/** Projects one captured string fact value (`type:` whole-value replacement or length-bounded string masking). */
function projectStringFactValue(
  value: string,
  isTypeMode: boolean,
  secrets: ReadonlySet<string>,
): string {
  // `type:` inspection results use whole-value replacement whenever any substring matches a secret.
  if (isTypeMode)
    return maskLearnerSecretText(value, secrets) !== value
      ? REDACTION_MASK
      : value
  const masked = maskLearnerSecretText(value, secrets)
  return masked.length > REPOSITORY_LITERAL_LIMIT_CHARS
    ? REDACTION_MASK
    : masked
}

/** Projects one captured fact value against active learner secrets while enforcing stored schema bounds. */
function projectFactValue(
  value: ConfiguredFactValue,
  isTypeMode: boolean,
  secrets: ReadonlySet<string>,
): ConfiguredFactValue {
  if (value === null) return null
  if (typeof value === 'string')
    return projectStringFactValue(value, isTypeMode, secrets)
  if (typeof value === 'object')
    return maskLearnerSecretText(value.type, secrets) !== value.type
      ? REDACTION_MASK
      : value
  return isExactSecretScalar(value, secrets) ? REDACTION_MASK : value
}

/** Masks an optional debugger text field within the replay debugger text limit. */
function projectDebugText(
  text: string | undefined,
  secrets: ReadonlySet<string>,
): string | undefined {
  return text === undefined
    ? undefined
    : formatMaskedBoundedText(text, secrets, REPLAY_DEBUG_TEXT_LIMIT_CHARS)
}

/** Remasks every runtime-observed text field of an unpersisted debugger snapshot while keeping sealed `frame.source` intact. */
function projectDebuggerSnapshot(
  snapshot: ReplayDebugSnapshot,
  secrets: ReadonlySet<string>,
): ReplayDebugSnapshot {
  return {
    ...maskSavedDebugSnapshot(snapshot, (text) =>
      maskLearnerSecretText(text, secrets),
    ),
    frames: snapshot.frames.map((frame) => ({
      ...frame,
      name: formatMaskedBoundedText(
        frame.name,
        secrets,
        REPLAY_DEBUG_TEXT_LIMIT_CHARS,
      ),
      ...(frame.sourceUnavailable !== undefined && {
        sourceUnavailable: projectDebugText(frame.sourceUnavailable, secrets),
      }),
      ...(frame.recordedLocation !== undefined && {
        recordedLocation: {
          name: formatMaskedBoundedText(
            frame.recordedLocation.name,
            secrets,
            REPLAY_DEBUG_TEXT_LIMIT_CHARS,
          ),
          ...(frame.recordedLocation.path !== undefined && {
            path: projectDebugText(frame.recordedLocation.path, secrets),
          }),
        },
      }),
      scopes: frame.scopes.map((scope) => ({
        ...scope,
        name: formatMaskedBoundedText(
          scope.name,
          secrets,
          REPLAY_DEBUG_TEXT_LIMIT_CHARS,
        ),
        ...(scope.unavailable !== undefined && {
          unavailable: projectDebugText(scope.unavailable, secrets),
        }),
      })),
      ...(frame.unavailable !== undefined && {
        unavailable: projectDebugText(frame.unavailable, secrets),
      }),
    })),
    limitations: snapshot.limitations.map((line) =>
      formatMaskedBoundedText(line, secrets, REPLAY_DEBUG_TEXT_LIMIT_CHARS),
    ),
  }
}

/** Projects an HTTP method token to `[masked]` when any substring collides with an active secret. */
function projectMethod(method: string, secrets: ReadonlySet<string>): string {
  return maskLearnerSecretText(method, secrets) !== method
    ? REDACTION_MASK
    : method
}

/**
 * Projects the path of a request or of a page to `/[masked]` when any substring collides with an active secret.
 * Called for each path of an observation, and by {@link projectCapturedStudy} for the page of an operation.
 * @param path - The path as the run kept it.
 * @param secrets - Every secret known at this checkpoint.
 * @returns The path itself, or `/[masked]`.
 * @example projectPath('/reset/hunter2', new Set(['hunter2'])) // => '/[masked]'
 */
export function projectPath(
  path: string,
  secrets: ReadonlySet<string>,
): string {
  return maskLearnerSecretText(path, secrets) !== path ? '/[masked]' : path
}

/** Projects the path of the page a pause belongs to; its route pattern comes from the names of the application's files, as that of a route handler. @example projectPage({ path: '/reset/hunter2', basis: 'address' }, new Set(['hunter2'])) // => { path: '/[masked]', basis: 'address' } */
const projectPage = (
  page: ObservedPage,
  secrets: ReadonlySet<string>,
): ObservedPage =>
  page.path === undefined
    ? page
    : { ...page, path: projectPath(page.path, secrets) }

/** Tells which server a request was read in, for a sentence that is worded anew. */
const serverOf = ({
  source,
}: Pick<ConfiguredObservation, 'source'>): 'vite' | 'php' =>
  isPhpObservedSource(source) ? 'php' : 'vite'

/** Projects `apiRequest` method/path/sentence and regenerates its sentence when method or path changed, always masking the stored sentence against active secrets; a pause in PHP keeps the words for PHP. */
function projectApiRequest(
  fact: ConfiguredObservation['apiRequest'],
  operationTitle: string | undefined,
  secrets: ReadonlySet<string>,
  server: 'vite' | 'php',
): ConfiguredObservation['apiRequest'] {
  if (!fact || fact.state !== 'attributed') return fact
  const method = projectMethod(fact.method, secrets)
  const path = projectPath(fact.path, secrets)
  const rawSentence =
    method === fact.method && path === fact.path
      ? fact.sentence
      : describeApiRequestSentence({
          state: 'attributed',
          method,
          path,
          operation: fact.operation,
          title: operationTitle ?? '',
          basis: fact.basis,
          server,
          ...(fact.proxyPath !== undefined
            ? { proxyPath: fact.proxyPath }
            : {}),
        })
  const sentence = formatMaskedBoundedText(
    rawSentence,
    secrets,
    MAX_UI_TEXT_CHARS,
  )
  if (
    method === fact.method &&
    path === fact.path &&
    sentence === fact.sentence
  )
    return fact
  return { ...fact, method, path, sentence }
}

/** Projects `pageRequests` entries and regenerates the sentence; drops the auxiliary fact only if its projected form no longer satisfies schema bounds. */
function projectPageRequests(
  fact: ConfiguredObservation['pageRequests'],
  secrets: ReadonlySet<string>,
): ConfiguredObservation['pageRequests'] {
  if (!fact) return undefined
  if (!fact.available) {
    const sentence = formatMaskedBoundedText(
      fact.sentence,
      secrets,
      PAGE_REQUESTS_SENTENCE_LIMIT_CHARS,
    )
    const candidate = { ...fact, sentence }
    return pageRequestsFactSchema.safeParse(candidate).success
      ? candidate
      : undefined
  }
  let changed = false
  const requests = fact.requests.map((request) => {
    const method = projectMethod(request.method, secrets)
    const path = projectPath(request.path, secrets)
    if (method !== request.method || path !== request.path) changed = true
    return { ...request, method, path }
  })
  if (!changed) return fact
  const sentence = describePageRequests({
    available: true,
    sinceOperation: fact.sinceOperation,
    requests,
    omitted: fact.omitted,
    settled: fact.settled,
  })
  const candidate = { ...fact, requests, sentence }
  return pageRequestsFactSchema.safeParse(candidate).success
    ? candidate
    : undefined
}

/**
 * Projects an unpersisted observation against active learner secrets before its first write to disk: re-keying colliding inspection keys to `inspection:<index>`, whole-value `[masked]` for colliding `type:` facts, `{ type }` markers, and overflowing `value:*` strings, safe bounded masking on text fields, and withholding colliding HTTP methods (`[masked]`) and paths (`/[masked]`) with regenerated sentences.
 * Why it exists: an observation captured before a later secret was entered, yet not persisted to disk before that secret arrived, must never emit the secret on its first write while preserving valid Format 28 schema invariants. Called by {@link captureStudy}.
 * @param observation - Unpersisted observation built from live snapshot evidence.
 * @param stopInspections - Declared inspections of the observation's stop.
 * @param secrets - Active learner secrets at the checkpoint.
 * @param operationTitle - Optional title of the attributed operation for regenerating `apiRequest.sentence`.
 * @returns The projected observation safe for first write.
 * @example projectUnpersistedObservation(observation, stop.inspections, new Set(['hunter2']))
 */
export function projectUnpersistedObservation(
  observation: ConfiguredObservation,
  stopInspections: readonly DeclaredInspectionSpec[],
  secrets: ReadonlySet<string>,
  operationTitle?: string,
): ConfiguredObservation {
  if (secrets.size === 0) return observation
  const values: Record<string, ConfiguredFactValue> = {}
  for (const [rawKey, rawValue] of Object.entries(observation.values)) {
    const { key, isTypeMode } = projectObservationKey(
      rawKey,
      stopInspections,
      secrets,
    )
    values[key] = projectFactValue(rawValue, isTypeMode, secrets)
  }
  const unavailableValues = observation.unavailableValues.map((entry) => ({
    path: projectObservationKey(entry.path, stopInspections, secrets).key,
    reason:
      formatMaskedBoundedText(entry.reason, secrets, MAX_UI_TEXT_CHARS) ||
      REDACTION_MASK,
  }))
  const routeHandler = observation.routeHandler && {
    ...observation.routeHandler,
    method: projectMethod(observation.routeHandler.method, secrets),
    path: projectPath(observation.routeHandler.path, secrets),
  }
  const apiRoute = observation.apiRoute && {
    ...observation.apiRoute,
    method: projectMethod(observation.apiRoute.method, secrets),
    path: projectPath(observation.apiRoute.path, secrets),
  }
  const apiRequest = projectApiRequest(
    observation.apiRequest,
    operationTitle,
    secrets,
    serverOf(observation),
  )
  const pageRequests = projectPageRequests(observation.pageRequests, secrets)
  const interpretations = observation.interpretations.map((interpretation) => ({
    ...interpretation,
    text: formatMaskedBoundedText(
      interpretation.text,
      secrets,
      MAX_UI_TEXT_CHARS,
    ),
    facts: interpretation.facts.map((fact) =>
      'redacted' in fact
        ? fact
        : savedInterpretationFactOf(fact, stopInspections, secrets),
    ),
  }))
  const { pageRequests: _droppedPageRequests, ...base } = observation
  return {
    ...base,
    source: withScriptUrlMasked(
      observation.source,
      (scriptUrl) =>
        formatMaskedBoundedText(scriptUrl, secrets, REFERENCE_LENGTH_LIMIT) ||
        REDACTION_MASK,
    ),
    values,
    unavailableValues,
    ...(observation.debugger !== undefined && {
      debugger: projectDebuggerSnapshot(observation.debugger, secrets),
    }),
    ...(routeHandler !== undefined && { routeHandler }),
    ...(apiRoute !== undefined && { apiRoute }),
    ...(apiRequest !== undefined && { apiRequest }),
    ...(pageRequests !== undefined && { pageRequests }),
    ...(observation.page !== undefined && {
      page: projectPage(observation.page, secrets),
    }),
    interpretations,
  }
}
