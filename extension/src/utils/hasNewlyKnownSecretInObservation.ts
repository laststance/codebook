import type {
  ConfiguredCitedFact,
  ConfiguredFactValue,
  ConfiguredObservation,
  ConfiguredStudy,
} from '../configuredStudySchemas'
import { REDACTION_MASK } from '../constants'

import { expandLearnerSecretForms } from './expandLearnerSecretForms'
import { parseInspectionIndexRef } from './format28Fields'
import { isExactSecretScalar } from './isExactSecretScalar'
import { findMaskTokenSpans, isInsideMaskToken } from './maskRunSecrets'
import {
  isRunImageSentence,
  isSaveDefaultImageSentence,
} from './savedImageReasonOf'

/**
 * Says whether `text` contains any unmasked occurrence of an active learner secret (ignoring secret substrings wholly enclosed inside an existing `[masked]` token, e.g., secret `'mask'` inside `'[masked]'`).
 * Why it exists: first-write privacy guards must catch every real secret leak without false-positiving on `[masked]` itself when the learner typed `'mask'` or `'masked'`. Called by {@link hasNewlyKnownSecretInObservation} and {@link RecordingStore}.
 * @param text - Candidate persisted text.
 * @param secrets - Active learner secrets.
 * @returns `true` if any expanded secret form appears outside a `[masked]` token.
 * @example
 * hasUnmaskedLearnerSecret('token [masked]', new Set(['mask'])) // => false
 * hasUnmaskedLearnerSecret('token mask', new Set(['mask'])) // => true
 */
export function hasUnmaskedLearnerSecret(
  text: string,
  secrets: ReadonlySet<string>,
): boolean {
  if (secrets.size === 0 || text === '') return false
  const forms = expandLearnerSecretForms(secrets, true)
  const tokens = findMaskTokenSpans(text)
  for (const form of forms) {
    if (form === '' || form === REDACTION_MASK) continue
    let from = 0
    while (from <= text.length - form.length) {
      const start = text.indexOf(form, from)
      if (start < 0) break
      const end = start + form.length
      if (!isInsideMaskToken(start, end, tokens)) return true
      from = start + 1
    }
  }
  return false
}

/** Says whether a fact value (string, scalar, or `{ type }` marker) holds an unmasked learner secret. */
function hasSecretFactValue(
  value: ConfiguredFactValue,
  secrets: ReadonlySet<string>,
): boolean {
  if (value === null) return false
  if (typeof value === 'string') return hasUnmaskedLearnerSecret(value, secrets)
  if (typeof value === 'number' || typeof value === 'boolean')
    return isExactSecretScalar(value, secrets)
  return hasUnmaskedLearnerSecret(value.type, secrets)
}

/** Says whether a cited fact entry holds an unmasked learner secret in its path or value. */
function hasSecretCitedFact(
  fact: ConfiguredCitedFact,
  secrets: ReadonlySet<string>,
): boolean {
  if ('redacted' in fact) return false
  return (
    hasUnmaskedLearnerSecret(fact.path, secrets) ||
    hasSecretFactValue(fact.value, secrets)
  )
}

/** The pages a study names besides those of its pauses. */
type SavedPages = Pick<Partial<ConfiguredStudy>, 'operations' | 'resultPage'>

/** Says whether an optional text field holds an unmasked learner secret. */
function hasSecretOptionalText(
  text: string | undefined,
  secrets: ReadonlySet<string>,
): boolean {
  return text !== undefined && hasUnmaskedLearnerSecret(text, secrets)
}

/** Says whether a newly entering saved interpretation holds an unmasked learner secret in its prose or cited facts. */
function hasNewlyKnownSecretInInterpretation(
  interpretation: ConfiguredObservation['interpretations'][number],
  secrets: ReadonlySet<string>,
): boolean {
  if (secrets.size === 0) return false
  return (
    hasUnmaskedLearnerSecret(interpretation.text, secrets) ||
    interpretation.facts.some((fact) => hasSecretCitedFact(fact, secrets))
  )
}

/** Says whether a newly entering or replaced saved learning summary holds an unmasked learner secret in its prose or `captureHash`. */
function hasNewlyKnownSecretInLearningSummary(
  summary: NonNullable<ConfiguredStudy['learningSummary']>,
  secrets: ReadonlySet<string>,
): boolean {
  if (secrets.size === 0) return false
  const { content } = summary
  if (
    hasUnmaskedLearnerSecret(content.question, secrets) ||
    hasUnmaskedLearnerSecret(content.title, secrets) ||
    hasUnmaskedLearnerSecret(content.summary, secrets)
  )
    return true
  if (
    content.participants.some((participant) =>
      hasUnmaskedLearnerSecret(participant.label, secrets),
    )
  )
    return true
  return content.steps.some(
    (step) =>
      hasUnmaskedLearnerSecret(step.label, secrets) ||
      hasUnmaskedLearnerSecret(step.explanation, secrets) ||
      (step.reference !== undefined &&
        'captureHash' in step.reference &&
        hasUnmaskedLearnerSecret(step.reference.captureHash, secrets)),
  )
}

/** Says whether a newly entering debugger snapshot holds an unmasked learner secret in its runtime text fields (excluding sealed pre-run `frame.source`). */
function hasSecretInDebugger(
  snapshot: NonNullable<ConfiguredObservation['debugger']>,
  secrets: ReadonlySet<string>,
): boolean {
  const frameHasSecret = snapshot.frames.some(
    (frame) =>
      hasUnmaskedLearnerSecret(frame.name, secrets) ||
      hasSecretOptionalText(frame.sourceUnavailable, secrets) ||
      hasSecretOptionalText(frame.recordedLocation?.name, secrets) ||
      hasSecretOptionalText(frame.recordedLocation?.path, secrets) ||
      hasSecretOptionalText(frame.unavailable, secrets) ||
      frame.scopes.some(
        (scope) =>
          hasUnmaskedLearnerSecret(scope.name, secrets) ||
          hasSecretOptionalText(scope.unavailable, secrets),
      ),
  )
  if (frameHasSecret) return true
  const variableHasSecret = snapshot.variables.some(
    (variable) =>
      hasUnmaskedLearnerSecret(variable.name, secrets) ||
      hasUnmaskedLearnerSecret(variable.value, secrets) ||
      hasSecretOptionalText(variable.type, secrets) ||
      hasSecretOptionalText(variable.unavailable, secrets),
  )
  return (
    variableHasSecret ||
    snapshot.limitations.some((line) => hasUnmaskedLearnerSecret(line, secrets))
  )
}

/** Says whether the path of a request or of a page holds an unmasked learner secret; `/[masked]` stands for a hidden one. @example hasSecretPath('/[masked]', new Set(['mask'])) // => false */
const hasSecretPath = (
  path: string | undefined,
  secrets: ReadonlySet<string>,
): boolean => path !== '/[masked]' && hasSecretOptionalText(path, secrets)

/** Says whether a `{ method, path }` request record holds an unmasked learner secret. */
function hasSecretMethodPath(
  entry: { method: string; path: string } | undefined,
  secrets: ReadonlySet<string>,
): boolean {
  if (!entry) return false
  return (
    hasUnmaskedLearnerSecret(entry.method, secrets) ||
    hasSecretPath(entry.path, secrets)
  )
}

/** Says whether runtime-observed request facts on an unpersisted observation, or the path of its page, hold an unmasked learner secret. */
function hasSecretInRequestFacts(
  observation: ConfiguredObservation,
  secrets: ReadonlySet<string>,
): boolean {
  if (
    observation.pageRequests &&
    !observation.pageRequests.available &&
    hasUnmaskedLearnerSecret(observation.pageRequests.sentence, secrets)
  )
    return true
  const attributed =
    observation.apiRequest?.state === 'attributed'
      ? observation.apiRequest
      : undefined
  if (attributed && hasUnmaskedLearnerSecret(attributed.sentence, secrets))
    return true
  if (hasSecretPath(observation.page?.path, secrets)) return true
  const pageRequests = observation.pageRequests?.available
    ? observation.pageRequests.requests
    : []
  return [
    observation.routeHandler,
    observation.apiRoute,
    attributed,
    ...pageRequests,
  ].some((entry) => hasSecretMethodPath(entry, secrets))
}

/**
 * Checks whether a newly entering (unpersisted) observation holds any active learner secret in its runtime-observed fields (values, keys, unavailable reasons, `source.scriptUrl`, debugger text, request facts, and interpretations), excluding sealed pre-run `study.configuration` and `source.text` constants.
 * Called by first-write privacy guards before staging/committing a checkpoint.
 * @param observation - An observation entering persistent storage for the first time.
 * @param secrets - Active learner secrets at the checkpoint.
 * @returns `true` if any runtime-observed field holds an unmasked learner secret.
 * @example hasNewlyKnownSecretInObservation(observation, new Set(['hunter2'])) // => false after projection
 */
/** Says whether an observation inspection key leaks an active secret (closed-set `inspection:<index>` slot keys carry no learner text and never collide). */
function hasSecretInspectionKey(
  key: string,
  secrets: ReadonlySet<string>,
): boolean {
  if (parseInspectionIndexRef(key) !== undefined) return false
  return hasUnmaskedLearnerSecret(key, secrets)
}

/** Says whether the address of the paused script holds an active secret; a PHP file has none. Called by {@link hasNewlyKnownSecretInObservation}. */
function hasSecretScriptUrl(
  { source: { scriptUrl } }: ConfiguredObservation,
  secrets: ReadonlySet<string>,
): boolean {
  return scriptUrl !== undefined && hasUnmaskedLearnerSecret(scriptUrl, secrets)
}

function hasNewlyKnownSecretInObservation(
  observation: ConfiguredObservation,
  secrets: ReadonlySet<string>,
): boolean {
  if (secrets.size === 0) return false
  if (
    Object.entries(observation.values).some(
      ([key, value]) =>
        hasSecretInspectionKey(key, secrets) ||
        hasSecretFactValue(value, secrets),
    )
  )
    return true
  if (
    observation.unavailableValues.some(
      (entry) =>
        hasSecretInspectionKey(entry.path, secrets) ||
        hasUnmaskedLearnerSecret(entry.reason, secrets),
    )
  )
    return true
  if (hasSecretScriptUrl(observation, secrets)) return true
  if (
    observation.debugger &&
    hasSecretInDebugger(observation.debugger, secrets)
  )
    return true
  if (hasSecretInRequestFacts(observation, secrets)) return true
  return observation.interpretations.some((interpretation) =>
    hasNewlyKnownSecretInInterpretation(interpretation, secrets),
  )
}

/**
 * Scans newly entering observations, newly entering explanations on already-persisted observations, and newly entering/replaced learning summaries for any unmasked active learner secret.
 * Shared by archive and recording-context first-write privacy guards so both enforce the exact same boundary.
 * @param observations - Candidate observations in the new checkpoint.
 * @param priorObservations - Previously persisted observations from disk, if any.
 * @param learningSummary - Candidate learning summary, if any.
 * @param priorLearningSummary - Previously persisted learning summary from disk, if any.
 * @param secrets - Active learner secrets at the checkpoint.
 * @returns A descriptive refusal message if a leak is detected, else `undefined`.
 */
export function findFirstWriteStudySecretLeak(
  observations: readonly ConfiguredObservation[],
  priorObservations: readonly ConfiguredObservation[],
  learningSummary: ConfiguredStudy['learningSummary'],
  priorLearningSummary: ConfiguredStudy['learningSummary'],
  secrets: ReadonlySet<string>,
): string | undefined {
  if (secrets.size === 0) return undefined
  const priorById = new Map(priorObservations.map((obs) => [obs.id, obs]))
  for (const observation of observations) {
    const prior = priorById.get(observation.id)
    if (!prior) {
      if (hasNewlyKnownSecretInObservation(observation, secrets))
        return 'Newly entering observation holds an active learner secret.'
      continue
    }
    const priorInterpIds = new Set(prior.interpretations.map((i) => i.id))
    const hasNewInterpSecret = observation.interpretations.some(
      (interpretation) =>
        !priorInterpIds.has(interpretation.id) &&
        hasNewlyKnownSecretInInterpretation(interpretation, secrets),
    )
    if (hasNewInterpSecret)
      return 'Newly entering explanation holds an active learner secret.'
  }
  if (
    learningSummary &&
    priorLearningSummary?.explanationId !== learningSummary.explanationId &&
    hasNewlyKnownSecretInLearningSummary(learningSummary, secrets)
  )
    return 'Newly entering learning summary holds an active learner secret.'
  return undefined
}

/**
 * Says whether a page that this save names for the first time, of an operation, of a redirect or of the result, holds an unmasked learner secret; the page of a pause is judged with its observation.
 * Called by {@link commitStudyCheckpoint} right before the first write.
 * @param archive - The study about to be written.
 * @param priorArchive - The study written before, whose pages stay as they are.
 * @param secrets - Active learner secrets.
 * @example hasNewlyKnownSecretInPages({ resultPage: '/reset/hunter2' }, undefined, new Set(['hunter2'])) // => true
 */
export function hasNewlyKnownSecretInPages(
  { operations = [], resultPage }: SavedPages,
  priorArchive: SavedPages | undefined,
  secrets: ReadonlySet<string>,
): boolean {
  const pages = [resultPage, ...operations.map(({ page }) => page)]
  const priorPages = [
    priorArchive?.resultPage,
    ...(priorArchive?.operations ?? []).map(({ page }) => page),
  ]
  // The redirects that an earlier save holds stay as they are, too.
  const addedRedirects = operations.flatMap(({ redirects = [] }, index) =>
    redirects.slice(priorArchive?.operations?.[index]?.redirects?.length ?? 0),
  )
  return (
    pages.some(
      (page, index) =>
        page !== priorPages[index] && hasSecretOptionalText(page, secrets),
    ) ||
    addedRedirects
      .flatMap(({ from, to }) => [from, to])
      .some((path) => hasSecretOptionalText(path, secrets))
  )
}

/** Says whether a newly entering free-text image/phase reason (outside closed-set Codebook sentences) holds an unmasked active learner secret. */
export function hasNewlyKnownSecretInFreeTextReason(
  reason: string | undefined,
  secrets: ReadonlySet<string>,
): boolean {
  if (secrets.size === 0 || reason === undefined) return false
  return (
    !isRunImageSentence(reason) &&
    !isSaveDefaultImageSentence(reason) &&
    hasUnmaskedLearnerSecret(reason, secrets)
  )
}

/** Says whether a newly entering study-level `reason` (different from `priorReason`) holds an unmasked active learner secret. */
export function hasNewlyKnownSecretInStudyReason(
  reason: string | undefined,
  priorReason: string | undefined,
  secrets: ReadonlySet<string>,
): boolean {
  if (secrets.size === 0 || reason === undefined || reason === priorReason)
    return false
  return hasUnmaskedLearnerSecret(reason, secrets)
}

/** Says whether a newly entering capture entry holds an unmasked learner secret in its hash or free-text reason. */
export function hasNewlyKnownSecretInCapture(
  capture: ConfiguredStudy['captures'][number],
  secrets: ReadonlySet<string>,
): boolean {
  if (secrets.size === 0) return false
  if (capture.status === 'captured')
    return hasUnmaskedLearnerSecret(capture.hash, secrets)
  return hasNewlyKnownSecretInFreeTextReason(capture.reason, secrets)
}
