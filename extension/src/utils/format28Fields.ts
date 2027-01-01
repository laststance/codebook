import type {
  ConfiguredCitedFact,
  ConfiguredFactValue,
  ConfiguredObservation,
  ConfiguredStudy,
} from '../configuredStudySchemas'
import {
  CAPTURE_HASH_WITHHELD_TEXT,
  DEV_SERVER_STUDY_VERSION,
  LARAVEL_STUDY_VERSION,
  REDACTED_CITATION_STUDY_VERSION,
  REDACTION_MASK,
  REPOSITORY_INSPECTION_LIMIT,
  TYPED_TEXT_STUDY_VERSION,
  UNMET_DECLARATION_STUDY_VERSION,
  VIEWPORT_STUDY_VERSION,
  VITE_SERVER_STUDY_VERSION,
} from '../constants'
import type { RecordingContext } from '../recordingSchemas'

import { isExactSecretScalar } from './isExactSecretScalar'
import { isSeveralPagesFormat } from './isSeveralPagesFormat'
import { maskLearnerSecretText } from './maskLearnerSecretText'

/** Minimal inspection declaration shape shared by config v1, v2 and v3 stops. */
export interface DeclaredInspectionSpec {
  readonly mode: string
  readonly path: string
}

/** Matches a snapshot-scoped inspection reference `inspection:<index>`. */
const INSPECTION_INDEX_PATTERN = /^inspection:(0|[1-9]\d*)$/

/**
 * Parses a snapshot-scoped `inspection:<index>` key into its zero-based inspection index.
 * @param key - Candidate key from an observation or `codebook_explain` call.
 * @returns The zero-based index when valid and below {@link REPOSITORY_INSPECTION_LIMIT}, else `undefined`.
 * @example
 * parseInspectionIndexRef('inspection:0') // => 0
 * parseInspectionIndexRef('value:amount') // => undefined
 */
export function parseInspectionIndexRef(key: string): number | undefined {
  const match = INSPECTION_INDEX_PATTERN.exec(key)
  if (!match) return undefined
  const index = Number(match[1])
  return index < REPOSITORY_INSPECTION_LIMIT ? index : undefined
}

/** Formats the canonical `<mode>:<path>` key of a declared stop inspection. */
export function canonicalInspectionKey(
  inspection: DeclaredInspectionSpec,
): string {
  return `${inspection.mode}:${inspection.path}`
}

/**
 * Says whether a study format may hold the learner-secret redaction fields: format 28, and formats 29 (`devServer`), 30 (a stop in the Vite dev server's process), 31 (an unmet declaration), 32 (a text typed key by key), 33 (a page of a Laravel application), 34 and 35 (several pages) and 36 (a declared page size), which keep every field of the format the study takes without their rank.
 * Called wherever a reader or the writer asks whether indexed citations, withheld methods and hash-withheld captures are allowed.
 * @param studyVersion - The study's saved format.
 * @returns `true` for 28 to 36.
 * @example mayHoldFormat28Fields(29) // => true
 */
export function mayHoldFormat28Fields(studyVersion: number): boolean {
  return (
    studyVersion === REDACTED_CITATION_STUDY_VERSION ||
    studyVersion === DEV_SERVER_STUDY_VERSION ||
    studyVersion === VITE_SERVER_STUDY_VERSION ||
    studyVersion === UNMET_DECLARATION_STUDY_VERSION ||
    studyVersion === TYPED_TEXT_STUDY_VERSION ||
    studyVersion === LARAVEL_STUDY_VERSION ||
    isSeveralPagesFormat(studyVersion) ||
    studyVersion === VIEWPORT_STUDY_VERSION
  )
}

/** Says whether a saved capture entry is a Format 28 hash-withheld receipt. */
export function isCaptureHashWithheld(
  studyVersion: number,
  capture: ConfiguredStudy['captures'][number],
): boolean {
  return (
    mayHoldFormat28Fields(studyVersion) &&
    capture.status === 'absent' &&
    'hashRedacted' in capture &&
    capture.hashRedacted === true
  )
}

/** Collects every HTTP method string stored on an observation's request facts. */
function observationHttpMethods(observation: ConfiguredObservation): string[] {
  const methods: string[] = []
  if (observation.apiRequest?.state === 'attributed')
    methods.push(observation.apiRequest.method)
  if (observation.pageRequests?.available)
    for (const request of observation.pageRequests.requests)
      methods.push(request.method)
  if (observation.routeHandler) methods.push(observation.routeHandler.method)
  if (observation.apiRoute) methods.push(observation.apiRoute.method)
  return methods
}

/** Says whether an observation holds any withheld HTTP method (`[masked]`) introduced in Format 28. */
function observationHasWithheldMethod(
  observation: ConfiguredObservation,
): boolean {
  return observationHttpMethods(observation).includes(REDACTION_MASK)
}

/** Says whether an observation holds any Format 28 field (indexed citation, indexed key, redacted `type:` value, or withheld HTTP method). */
function observationHasFormat28Fields(
  observation: ConfiguredObservation,
): boolean {
  if (
    observation.interpretations.some((interpretation) =>
      interpretation.facts.some((fact) => 'redacted' in fact),
    )
  )
    return true
  if (
    Object.keys(observation.values).some(
      (key) => parseInspectionIndexRef(key) !== undefined,
    ) ||
    observation.unavailableValues.some(
      (entry) => parseInspectionIndexRef(entry.path) !== undefined,
    )
  )
    return true
  if (
    Object.entries(observation.values).some(
      ([key, value]) => value === REDACTION_MASK && key.startsWith('type:'),
    )
  )
    return true
  return observationHasWithheldMethod(observation)
}

/**
 * Says whether a study (and optional captures/phases) holds any field that belongs exclusively to Format 28.
 * @param study - The study or compact context study.
 * @param captures - Optional saved captures when checking a full archive.
 * @param phases - Optional recording-context phases when checking a context.
 * @returns `true` if at least one Format 28 field is present.
 * @example hasFormat28Fields(study, study.captures) // => true when any citation is redacted
 */
export function hasFormat28Fields(
  study: Pick<ConfiguredStudy, 'observations' | 'learningSummary'>,
  captures?: readonly ConfiguredStudy['captures'][number][],
  phases?: readonly RecordingContext['phases'][number][],
): boolean {
  if (
    study.observations.some((observation) =>
      observationHasFormat28Fields(observation),
    )
  )
    return true
  if (
    captures?.some(
      (capture) => 'hashRedacted' in capture && capture.hashRedacted === true,
    )
  )
    return true
  if (phases?.some((phase) => phase.hashRedacted === true)) return true
  return Boolean(
    study.learningSummary?.content.steps.some(
      (step) => step.reference && 'captureHashRedacted' in step.reference,
    ),
  )
}

/**
 * Enforces Format 28 field rules on a full archive: Format 28 fields are forbidden below version 28, a Format 28 archive holds at least one Format 28 field (or a revised `learningSummary` after an earlier `captureHashRedacted` summary kept Format 28 monotonically), and `hashRedacted: true` is valid only on an `absent` capture with {@link CAPTURE_HASH_WITHHELD_TEXT}.
 * Called by {@link decodeConfiguredStudy}.
 * @param study - The full decoded configured study.
 * @throws When Format 28 fields appear in another format, a summary-less Format 28 archive holds none, or `hashRedacted` appears on a non-`absent` capture.
 * @example assertArchiveFormat28Fields(study)
 */
export function assertArchiveFormat28Fields(study: ConfiguredStudy): void {
  if (
    study.captures.some(
      (capture) =>
        'hashRedacted' in capture &&
        capture.hashRedacted === true &&
        (capture.status !== 'absent' ||
          capture.reason !== CAPTURE_HASH_WITHHELD_TEXT),
    )
  )
    throw new Error(
      'Only an absent capture with the hash-withheld reason may carry hashRedacted.',
    )
  const holdsFormat28 = hasFormat28Fields(study, study.captures)
  // Formats 29 to 32 may hold the fields or none.
  if (
    study.version !== REDACTED_CITATION_STUDY_VERSION &&
    mayHoldFormat28Fields(study.version)
  )
    return
  if (study.version !== REDACTED_CITATION_STUDY_VERSION) {
    if (holdsFormat28)
      throw new Error(
        'Only a study of format 28 keeps redacted citations, indexed keys, withheld methods or redacted capture hashes.',
      )
    return
  }
  // A Format 28 study whose sole Format 28 field was a `captureHashRedacted` learning summary stays Format 28 monotonically if a later explanation revises `learningSummary`.
  if (!holdsFormat28 && study.learningSummary === undefined)
    throw new Error(
      'A study of format 28 holds at least one format 28 redaction field.',
    )
}

/** Validates Format 28 invariants on a recording context: forbids Format 28 fields below 28, requires at least one Format 28 field (or revised `learningSummary`) on Format 28, and ensures every `hashRedacted: true` phase holds no hash, timestamps, `failedMs`, or altered reason. */
export function assertRecordingContextFormat28Fields(
  study: Pick<ConfiguredStudy, 'version' | 'observations' | 'learningSummary'>,
  phases: readonly RecordingContext['phases'][number][],
): void {
  assertNoFormat28FieldsBelow28(study, phases)
  for (const phase of phases) {
    if (phase.hashRedacted !== true) continue
    if (
      phase.hash !== undefined ||
      phase.pixelsMs !== undefined ||
      phase.pauseVerifiedMs !== undefined ||
      phase.rendererConfirmedMs !== undefined ||
      phase.failedMs !== undefined ||
      phase.reason !== CAPTURE_HASH_WITHHELD_TEXT
    )
      throw new Error(
        'Hash-redacted recording phase cannot retain hash, timestamps, or altered reason.',
      )
  }
  if (
    study.version === REDACTED_CITATION_STUDY_VERSION &&
    !hasFormat28Fields(study, undefined, phases) &&
    study.learningSummary === undefined
  )
    throw new Error(
      'A study of format 28 holds at least one format 28 redaction field.',
    )
}

/**
 * Enforces that no Format 28 field appears on a study or context whose version is below 28.
 * Called by {@link validateConfiguredStudyEvidence} and {@link validateRecordingContext} when `captures` is absent.
 * @param study - The study without captures.
 * @param phases - Optional recording-context phases.
 * @throws When a study below Format 28 contains a Format 28 field.
 * @example assertNoFormat28FieldsBelow28(context.study, context.phases)
 */
export function assertNoFormat28FieldsBelow28(
  study: Pick<ConfiguredStudy, 'version' | 'observations' | 'learningSummary'>,
  phases?: readonly RecordingContext['phases'][number][],
): void {
  if (mayHoldFormat28Fields(study.version)) return
  if (hasFormat28Fields(study, undefined, phases))
    throw new Error(
      'Only a study of format 28 keeps redacted citations, indexed keys, withheld methods or redacted capture hashes.',
    )
}

/**
 * Resolves a single observation key (`value:<path>`, `type:<path>`, or Format 28 `inspection:<index>`) to its canonical `<mode>:<path>` key.
 * Called by {@link resolveObservationInspections}, and by {@link maskSavedContext} for the path an inspection was read from.
 * @param key - The stored key.
 * @param stopInspections - Declared inspections of the observation's stop.
 * @param allowIndexed - Whether Format 28 indexed keys are permitted.
 * @returns The canonical key, or `undefined` when an indexed key is disallowed or out of range.
 * @example resolveObservationKey('inspection:0', [{ mode: 'value', path: 'token' }], true) // => 'value:token'
 */
export function resolveObservationKey(
  key: string,
  stopInspections: readonly DeclaredInspectionSpec[],
  allowIndexed: boolean,
): string | undefined {
  const index = parseInspectionIndexRef(key)
  if (index === undefined) return key
  if (!allowIndexed) return undefined
  const inspection = stopInspections[index]
  return inspection ? canonicalInspectionKey(inspection) : undefined
}

/**
 * Resolves all `values` and `unavailableValues` entries of one observation into canonical keys, rejecting duplicate aliases and out-of-range indices.
 * Called by {@link validateConfiguredStudyEvidence}.
 * @param observation - The saved observation.
 * @param stopInspections - Declared inspections of the observation's stop.
 * @param allowIndexed - Whether Format 28 `inspection:<index>` keys are permitted.
 * @returns Maps of canonical keys to captured values and unavailable reasons.
 * @throws When any key is out of range, disallowed, or duplicates another entry for the same inspection.
 * @example resolveObservationInspections(observation, stop.inspections, study.version === 28)
 */
export function resolveObservationInspections(
  observation: ConfiguredObservation,
  stopInspections: readonly DeclaredInspectionSpec[],
  allowIndexed: boolean,
): {
  resolvedValues: Map<string, ConfiguredFactValue>
  resolvedUnavailable: Map<string, string>
} {
  const resolvedValues = new Map<string, ConfiguredFactValue>()
  for (const [key, value] of Object.entries(observation.values)) {
    const canonical = resolveObservationKey(key, stopInspections, allowIndexed)
    if (!canonical || resolvedValues.has(canonical))
      throw new Error(
        'Configured captured facts differ from declared inspections.',
      )
    resolvedValues.set(canonical, value)
  }
  const resolvedUnavailable = new Map<string, string>()
  for (const entry of observation.unavailableValues) {
    const canonical = resolveObservationKey(
      entry.path,
      stopInspections,
      allowIndexed,
    )
    if (!canonical || resolvedUnavailable.has(canonical))
      throw new Error(
        'Configured captured facts differ from declared inspections.',
      )
    resolvedUnavailable.set(canonical, entry.reason)
  }
  return { resolvedValues, resolvedUnavailable }
}

/**
 * Resolves one cited fact of a saved interpretation to its canonical key and validates it against the observation's resolved captured facts.
 * Called by {@link validateConfiguredStudyEvidence}.
 * @param fact - An ordinary `{ path, value }` or Format 28 `{ inspectionIndex, redacted: true }` citation.
 * @param stopInspections - Declared inspections of the observation's stop.
 * @param resolvedValues - Canonical captured values map of the observation.
 * @param allowRedacted - Whether Format 28 redacted citations are permitted.
 * @returns The canonical key cited by `fact`.
 * @throws When the citation is out of range, disallowed, uncaptured, or mismatches the stored value.
 * @example resolveCitedFact(fact, stop.inspections, resolvedValues, true)
 */
export function resolveCitedFact(
  fact: ConfiguredCitedFact,
  stopInspections: readonly DeclaredInspectionSpec[],
  resolvedValues: ReadonlyMap<string, ConfiguredFactValue>,
  allowRedacted: boolean,
): string {
  if ('redacted' in fact) {
    if (!allowRedacted)
      throw new Error(
        'Only a study of format 28 keeps redacted citations, indexed keys, withheld methods or redacted capture hashes.',
      )
    const inspection = stopInspections[fact.inspectionIndex]
    const canonical = inspection
      ? canonicalInspectionKey(inspection)
      : undefined
    if (!canonical || !resolvedValues.has(canonical))
      throw new Error(
        'Configured interpretation facts differ from its observation.',
      )
    return canonical
  }
  if (
    !resolvedValues.has(fact.path) ||
    JSON.stringify(resolvedValues.get(fact.path)) !== JSON.stringify(fact.value)
  )
    throw new Error(
      'Configured interpretation facts differ from its observation.',
    )
  return fact.path
}

/** Says whether a captured fact's value itself collides with any active learner secret. */
function factValueCollidesWithSecrets(
  path: string,
  value: ConfiguredFactValue,
  secrets: ReadonlySet<string>,
): boolean {
  if (value === null) return false
  if (typeof value === 'object')
    return maskLearnerSecretText(value.type, secrets) !== value.type
  if (path.startsWith('type:'))
    return (
      value === REDACTION_MASK ||
      (typeof value === 'string' &&
        maskLearnerSecretText(value, secrets) !== value)
    )
  if (typeof value === 'string')
    return (
      value !== REDACTION_MASK &&
      maskLearnerSecretText(value, secrets) !== value
    )
  return isExactSecretScalar(value, secrets)
}

/**
 * Turns one captured explanation fact into its durable saved form: `{ path, value }` when safe, or a Format 28 `{ inspectionIndex, redacted: true }` reference when its path, `type:` result, `{ type }` marker or value collides with an active learner secret.
 * Why it exists: rewriting a cited fact's path or value inline causes `validateConfiguredStudyEvidence` to fail when a secret is entered after an observation was captured or persisted; citing the stop's declared inspection by index avoids repeating the secret while staying resolvable against the stop. Called by {@link captureStudy}.
 * @param fact - The live captured fact `{ path, value }`.
 * @param stopInspections - Declared inspections of the snapshot's stop.
 * @param secrets - Active learner secrets at the checkpoint.
 * @returns Either `{ path, value }` unchanged or `{ inspectionIndex, redacted: true }`.
 * @example
 * savedInterpretationFactOf({ path: 'value:secretVar', value: 'alpha' }, [{ mode: 'value', path: 'secretVar' }], new Set(['alpha']))
 * // => { inspectionIndex: 0, redacted: true }
 */
export function savedInterpretationFactOf(
  fact: { path: string; value: ConfiguredFactValue },
  stopInspections: readonly DeclaredInspectionSpec[],
  secrets: ReadonlySet<string>,
): ConfiguredCitedFact {
  const inspectionIndex = stopInspections.findIndex(
    (inspection) => canonicalInspectionKey(inspection) === fact.path,
  )
  const pathCollides =
    secrets.size > 0 && maskLearnerSecretText(fact.path, secrets) !== fact.path
  const valueCollides =
    secrets.size > 0 &&
    factValueCollidesWithSecrets(fact.path, fact.value, secrets)
  if (inspectionIndex >= 0 && (pathCollides || valueCollides))
    return { inspectionIndex, redacted: true }
  return { path: fact.path, value: fact.value }
}
