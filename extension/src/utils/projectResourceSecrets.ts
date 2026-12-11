import type {
  ConfiguredCitedFact,
  ConfiguredFactValue,
} from '../configuredStudySchemas'
import { REDACTION_MASK } from '../constants'
import { StudyError } from '../errors'
import type { LearningSummary } from '../learningSummarySchemas'
import type { ResourceContent } from '../resources'

import { expandLearnerSecretForms } from './expandLearnerSecretForms'
import {
  canonicalInspectionKey,
  parseInspectionIndexRef,
  savedInterpretationFactOf,
  type DeclaredInspectionSpec,
} from './format28Fields'
import { hasUnmaskedLearnerSecret } from './hasNewlyKnownSecretInObservation'
import { isExactSecretScalar } from './isExactSecretScalar'
import { maskLearnerSecretData } from './maskLearnerSecretData'
import { maskLearnerSecretJsonText } from './maskLearnerSecretJsonText'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { maskRunSecrets } from './maskRunSecrets'

/** Says whether a dynamic inspection key is safe to expose under `secrets` without disclosing an active learner secret (closed-set `inspection:<index>` slot keys carry no learner text). */
function isSafeDynamicInspectionKey(
  key: string,
  secrets: ReadonlySet<string>,
): boolean {
  if (secrets.size === 0) return true
  if (parseInspectionIndexRef(key) !== undefined) return true
  return !hasUnmaskedLearnerSecret(key, secrets)
}

/** Projects a dynamic inspection key to `inspection:<index>` when colliding with `secrets` and `rekey` is enabled, or refuses with `EVIDENCE_UNAVAILABLE`. */
function projectDynamicInspectionKey(
  key: string,
  stopInspections: readonly DeclaredInspectionSpec[],
  secrets: ReadonlySet<string>,
  rekey: boolean,
): string {
  if (isSafeDynamicInspectionKey(key, secrets)) return key
  if (rekey) {
    const index = stopInspections.findIndex(
      (inspection) => canonicalInspectionKey(inspection) === key,
    )
    if (index >= 0) return `inspection:${index}`
  }
  throw new StudyError(
    'EVIDENCE_UNAVAILABLE',
    'A recorded inspection key matches an active learner secret and cannot be served safely.',
  )
}

/** Projects a string fact value (whole-value replacement for `type:`, single-pass masking otherwise when requested). */
function projectStringResourceFact(
  value: string,
  isTypeMode: boolean,
  secrets: ReadonlySet<string>,
  maskStrings: boolean,
): string {
  if (isTypeMode)
    return hasUnmaskedLearnerSecret(value, secrets) ? REDACTION_MASK : value
  return maskStrings ? maskLearnerSecretText(value, secrets) : value
}

/** Projects one captured fact value against `secrets` in a single pass, handling exact secret scalars, `{ type }` markers, `type:` values, and optionally string values. */
function projectResourceFactValue(
  value: ConfiguredFactValue,
  isTypeMode: boolean,
  secrets: ReadonlySet<string>,
  maskStrings: boolean,
): ConfiguredFactValue {
  if (secrets.size === 0 || value === null) return value
  if (typeof value === 'string')
    return projectStringResourceFact(value, isTypeMode, secrets, maskStrings)
  if (typeof value === 'object')
    return hasUnmaskedLearnerSecret(value.type, secrets)
      ? REDACTION_MASK
      : value
  return isExactSecretScalar(value, secrets) ? REDACTION_MASK : value
}

/** Projects an observation's `values` record and optional `unavailableValues` list against `secrets` in one pass. */
export function projectResourceObservationFields<
  Unavailable extends { path: string; reason: string },
>(options: {
  values: Record<string, ConfiguredFactValue>
  unavailableValues?: readonly Unavailable[]
  stopInspections: readonly DeclaredInspectionSpec[]
  secrets: ReadonlySet<string>
  rekey: boolean
  maskStrings: boolean
}): {
  values: Record<string, ConfiguredFactValue>
  unavailableValues?: Unavailable[]
} {
  const {
    values,
    unavailableValues,
    stopInspections,
    secrets,
    rekey,
    maskStrings,
  } = options
  if (secrets.size === 0)
    return {
      values,
      ...(unavailableValues !== undefined
        ? { unavailableValues: [...unavailableValues] }
        : {}),
    }
  const projectedValues: Record<string, ConfiguredFactValue> = {}
  for (const [rawKey, rawValue] of Object.entries(values)) {
    const index = parseInspectionIndexRef(rawKey)
    const isTypeMode =
      rawKey.startsWith('type:') ||
      (index !== undefined && stopInspections[index]?.mode === 'type')
    const key = projectDynamicInspectionKey(
      rawKey,
      stopInspections,
      secrets,
      rekey,
    )
    projectedValues[key] = projectResourceFactValue(
      rawValue,
      isTypeMode,
      secrets,
      maskStrings,
    )
  }
  const projectedUnavailable = unavailableValues?.map((entry) => ({
    ...entry,
    path: projectDynamicInspectionKey(
      entry.path,
      stopInspections,
      secrets,
      rekey,
    ),
    reason: maskStrings
      ? maskLearnerSecretText(entry.reason, secrets)
      : entry.reason,
  }))
  return {
    values: projectedValues,
    ...(projectedUnavailable !== undefined
      ? { unavailableValues: projectedUnavailable }
      : {}),
  }
}

/** Projects saved interpretation facts (`{ path, value }` or Format 28 `{ inspectionIndex, redacted: true }`) for `/learning` or `/context`. */
export function projectSavedCitedFactsForResource(
  facts: readonly ConfiguredCitedFact[],
  stopInspections: readonly DeclaredInspectionSpec[],
  secrets: ReadonlySet<string>,
  options: { rekey: boolean; maskStrings: boolean },
): ConfiguredCitedFact[] {
  if (secrets.size === 0) return [...facts]
  return facts.map((fact) => {
    if ('redacted' in fact) return fact
    if (options.rekey) {
      const saved = savedInterpretationFactOf(fact, stopInspections, secrets)
      if ('redacted' in saved) return saved
    }
    const path = projectDynamicInspectionKey(
      fact.path,
      stopInspections,
      secrets,
      false,
    )
    const value = projectResourceFactValue(
      fact.value,
      path.startsWith('type:'),
      secrets,
      options.maskStrings,
    )
    return { path, value }
  })
}

/** Projects live `Explanation.capturedFacts` entries (`{ path, value }`) against `secrets`, re-keying colliding paths to `inspection:<index>` and masking exact secret scalars, `{ type }` markers, and string values in one pass. */
function projectLiveExplanationFactsForResource(
  facts: readonly { path: string; value: ConfiguredFactValue }[],
  stopInspections: readonly DeclaredInspectionSpec[],
  secrets: ReadonlySet<string>,
  maskStrings = true,
): { path: string; value: ConfiguredFactValue }[] {
  if (secrets.size === 0) return [...facts]
  return facts.map((fact) => ({
    path: projectDynamicInspectionKey(
      fact.path,
      stopInspections,
      secrets,
      true,
    ),
    value: projectResourceFactValue(
      fact.value,
      fact.path.startsWith('type:'),
      secrets,
      maskStrings,
    ),
  }))
}

/**
 * Projects a live {@link Explanation} in one pass for either disk storage (`agent-explanation-<id>.json`) or MCP `explanations/<id>` responses.
 * Why it exists: keeps exact numeric/boolean secret scalars, `{ type }` markers, colliding inspection keys, and colliding terminal `captureHash` values redacted without double-masking `[masked]` tokens. Called by {@link StudyService.explain} and {@link readResource}.
 * @param explanation - Live explanation object.
 * @param stopInspections - Declared inspections of the explained snapshot's stop.
 * @param secrets - Active window-wide learner secrets.
 * @returns The single-pass projected explanation ready for serialization with `masked: true`.
 */
export function projectLiveExplanationForOutput<
  ExplanationShape extends {
    capturedFacts: { path: string; value: ConfiguredFactValue }[]
    learningSummary?: LearningSummary
  },
>(
  explanation: ExplanationShape,
  stopInspections: readonly DeclaredInspectionSpec[],
  secrets: ReadonlySet<string>,
): ExplanationShape {
  if (secrets.size === 0) return explanation
  const { capturedFacts, learningSummary, ...rest } = explanation
  const projectedSummary = projectLearningSummaryTerminalRefs(
    learningSummary,
    secrets,
  )
  const maskedRest = maskLearnerSecretData(rest, secrets)
  const maskedSummary =
    projectedSummary !== undefined
      ? maskLearnerSecretData(projectedSummary, secrets)
      : undefined
  return {
    ...maskedRest,
    ...(maskedSummary !== undefined ? { learningSummary: maskedSummary } : {}),
    capturedFacts: projectLiveExplanationFactsForResource(
      capturedFacts,
      stopInspections,
      secrets,
      true,
    ),
  } as ExplanationShape
}

/** Refuses an unpaged pre-masked resource URI if the full URI itself equals an active learner secret. */
export function assertSafeUnpagedResourceUri(
  uri: string,
  secrets: ReadonlySet<string>,
): void {
  if (secrets.size > 0 && secrets.has(uri))
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      'A resource URI matches an active learner secret and cannot be served safely.',
    )
}

/** Projects a learning summary's terminal step references so any `captureHash` colliding with `secrets` is emitted as `captureHashRedacted: true` before `protocol.ts`'s `GENERATED_VALUE_KEYS` skips `reference` whole. */
export function projectLearningSummaryTerminalRefs(
  summary: LearningSummary,
  secrets: ReadonlySet<string>,
): LearningSummary
export function projectLearningSummaryTerminalRefs(
  summary: LearningSummary | undefined,
  secrets: ReadonlySet<string>,
): LearningSummary | undefined
export function projectLearningSummaryTerminalRefs(
  summary: LearningSummary | undefined,
  secrets: ReadonlySet<string>,
): LearningSummary | undefined {
  if (!summary || secrets.size === 0) return summary
  return {
    ...summary,
    steps: summary.steps.map((step) => {
      const reference = step.reference
      if (
        !reference ||
        !('captureHash' in reference) ||
        !hasUnmaskedLearnerSecret(reference.captureHash, secrets)
      )
        return step
      return {
        ...step,
        reference: {
          kind: 'terminal' as const,
          configurationHash: reference.configurationHash,
          captureHashRedacted: true as const,
        },
      }
    }),
  }
}

/** Masks every string leaf in a JSON-like value in one single pass without exempting identifier-shaped keys (used for `/learning` so pre-pagination masking matches `main`'s content-string privacy bar). */
export function maskAllStringsInValue<T>(
  value: T,
  secrets: ReadonlySet<string>,
): T {
  if (secrets.size === 0 || value === undefined) return value
  const forms = expandLearnerSecretForms(secrets, true)
  const walk = (entry: unknown): unknown => {
    if (typeof entry === 'string') return maskRunSecrets(entry, forms)
    if (Array.isArray(entry)) return entry.map(walk)
    if (entry !== null && typeof entry === 'object')
      return Object.fromEntries(
        Object.entries(entry).map(([key, item]) => [key, walk(item)]),
      )
    return entry
  }
  return walk(JSON.parse(JSON.stringify(value))) as T
}

/**
 * Verifies that ONLY the non-prose routing and pagination fields of a paged JSON resource (`{ ok, uri, mimeType, sourceUri, contentHash, encoding, nextUri }`) are unaffected by `maskLearnerSecretJsonText`, refusing with `EVIDENCE_UNAVAILABLE` if any routing field collides with an active secret.
 * Why it exists: `reading` prose is already finalized once before pagination (so secrets like `'content'` and `'mask'` never trip on `[masked]`), while routing/pagination metadata must still be verified independently before marking the response `masked: true`. Called by {@link readMaskedJsonPage}.
 * @param resource - Paged JSON resource returned by {@link readJsonPage}.
 * @param secrets - Frozen learner secrets used to mask the page.
 * @throws {@link StudyError} (`EVIDENCE_UNAVAILABLE`) if any routing/pagination field would be modified by `maskLearnerSecretJsonText`.
 */
export function assertSafeRoutingEnvelope(
  resource: Extract<ResourceContent, { text: string }>,
  secrets: ReadonlySet<string>,
): void {
  if (secrets.size === 0) return
  const envelope = JSON.parse(resource.text) as {
    sourceUri?: unknown
    contentHash?: unknown
    encoding?: unknown
    nextUri?: unknown
  }
  const routing = {
    ok: true,
    uri: resource.uri,
    mimeType: resource.mimeType,
    sourceUri: envelope.sourceUri,
    contentHash: envelope.contentHash,
    encoding: envelope.encoding,
    ...(envelope.nextUri !== undefined ? { nextUri: envelope.nextUri } : {}),
  }
  const serialized = JSON.stringify(routing)
  if (maskLearnerSecretJsonText(serialized, secrets) !== serialized)
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      'A paged resource routing field matches an active learner secret and cannot be served safely.',
    )
}
