import { isDeepStrictEqual } from 'node:util'

import {
  configuredObservationSchema,
  type ConfiguredCitedFact,
  type ConfiguredFactValue,
  type ConfiguredObservation,
  type ConfiguredOperationRecord,
  type ConfiguredStudy,
} from '../configuredStudySchemas'
import {
  CAPTURE_HASH_WITHHELD_TEXT,
  IMAGE_CAPTURE_PENDING_TEXT,
  MAX_UI_TEXT_CHARS,
  NO_CONFIRMED_IMAGE_TEXT,
  OPERATIONS_CONFIG_VERSION,
  REDACTED_CITATION_STUDY_VERSION,
  UNMET_DECLARATION_STUDY_VERSION,
  REDACTION_MASK,
  REPOSITORY_BROWSER_ACTION,
  REPOSITORY_BROWSER_PROFILE,
} from '../constants'
import type { InstanceId, RunId, WorkspaceKey } from '../domainTypes'
import { EvidenceIntegrityError, StudyError } from '../errors'
import type { LibraryRunFacts } from '../libraryRunFactsSchema'
import type { RecordingContext } from '../recordingSchemas'
import { readResource } from '../resources'
import type { RetainedStudy } from '../retainedStudySchemas'
import type { StopNotReached } from '../runtime'
import type { RecordedEvent } from '../runtimeSupport/evidence'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { Explanation, StudyRecord, StudyService } from '../service'
import type { LiveStudy } from '../studyModel'

import { withCanonicalPackageRoot } from './canonicalDefinition'
import { declaredOperationsOf } from './declaredOperationsOf'
import { declaredStopOfSnapshot } from './declaredStopOfSnapshot'
import { declaresLaravelPage } from './declaresLaravelPage'
import { namesPages } from './declaresSeveralPages'
import { decodeRetainedStudy } from './decodeRetainedStudy'
import { describeStudy } from './describeStudy'
import {
  hasFormat28Fields,
  savedInterpretationFactOf,
  type DeclaredInspectionSpec,
} from './format28Fields'
import { formatMaskedBoundedText } from './formatMaskedBoundedText'
import { hasUnmaskedLearnerSecret } from './hasNewlyKnownSecretInObservation'
import { isHiddenFurther } from './isHiddenFurther'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { maskLearningSummaryText } from './maskLearningSummaryText'
import { observationOfFormat } from './observationOfFormat'
import { projectSavedOperations } from './projectSavedOperations'
import {
  projectPath,
  projectUnpersistedObservation,
} from './projectUnpersistedObservation'
import { redactPreparedConfiguration } from './redactPreparedConfiguration'
import {
  isSaveDefaultImageSentence,
  savedImageReasonOf,
} from './savedImageReasonOf'
import { savedPageRequestsOf } from './savedPageRequestsOf'
import {
  studyFormatOfEvidence,
  studyRulesVersionOf,
  usesServerRenderEvidence,
} from './studyFormatOfConfiguration'
import { studyHoldsLibraryFacts } from './studyHoldsLibraryFacts'
import { holdsUnmetDeclarations } from './unmetDeclarations'

/** One unprojected observation captured from live snapshot state before secret projection against disk state. */
interface RawCapturedObservation {
  baseObservation: ConfiguredObservation
  snapshotValues: Record<string, ConfiguredFactValue>
  stopInspections: readonly DeclaredInspectionSpec[]
  operationTitle?: string
  explanations: readonly Explanation[]
}

/** One unprojected capture entry read from committed resources before secret projection. */
type RawCapturedImage =
  | {
      phase: ConfiguredStudy['captures'][number]['phase']
      snapshotId?: string
      status: 'captured'
      base64: string
      hash: string
    }
  | {
      phase: ConfiguredStudy['captures'][number]['phase']
      snapshotId?: string
      status: 'failed' | 'pending' | 'absent'
      rawReason: string
    }

/** Immutable raw checkpoint payload captured from a live run so {@link projectCapturedStudy} can deterministically project it under the storage lock and retry on secret epoch drift. */
export interface CapturedStudyRaw {
  readonly id: string
  readonly instanceId: InstanceId
  readonly runId: RunId
  readonly profile: typeof REPOSITORY_BROWSER_PROFILE
  readonly workspaceKey: WorkspaceKey
  readonly createdAt: string
  readonly state: LiveStudy['state']
  readonly terminal: boolean
  readonly finalOutcome: LiveStudy['finalOutcome']
  readonly materialSignature: string
  readonly rawReason?: string
  readonly canonicalConfiguration: ConfiguredStudy['configuration']
  readonly configurationHash: string
  readonly descriptor: ConfiguredStudy['descriptor']
  readonly viteVersion?: string
  readonly expoVersion?: string
  readonly library?: LibraryRunFacts
  readonly firstExecutionObserved?: boolean
  readonly operation: ConfiguredStudy['operation']
  readonly operations?: ConfiguredStudy['operations']
  readonly stopsNotReached?: ConfiguredStudy['stopsNotReached']
  readonly resultPage?: string
  readonly observations: readonly RawCapturedObservation[]
  readonly captures: readonly RawCapturedImage[]
  readonly summaryExplanation?: Explanation
  readonly eventsSnapshot: readonly RecordedEvent[]
}

/** Options controlling authoritative disk-backed projection in {@link captureStudy} and {@link projectCapturedStudy}. */
interface CaptureStudyOptions {
  /** Authoritative prior archive read from disk under the storage lock. */
  priorArchive?: RetainedStudy
  /** Authoritative prior recording-context phases read from disk under the storage lock so already-frozen hashes stay paired with captures. */
  priorContextPhases?: readonly RecordingContext['phases'][number][]
  /** Frozen secret snapshot for this projection attempt. */
  secrets?: ReadonlySet<string>
  /** Immutable structural events captured synchronously with the checkpoint. */
  eventsSnapshot?: readonly RecordedEvent[]
  /** Already-captured raw payload to re-project without re-reading live state. */
  capturedRaw?: CapturedStudyRaw
  /** Optional observer invoked with the captured raw payload before projection, keeping `captureStudy` test mocks intact. */
  onCapturedRaw?: (raw: CapturedStudyRaw) => void
}

/**
 * The facts of a declared library that no run ever prepared: `package` holds the declared folder until a name is known.
 * Called by {@link projectCapturedStudy} when a format 16, 17 or 18 study is saved without runtime library facts.
 */
function pendingLibraryFacts(
  configuration: unknown,
): LibraryRunFacts | undefined {
  const packageRoot = (
    configuration as { library?: { packageRoot?: string } } | undefined
  )?.library?.packageRoot
  if (packageRoot === undefined) return undefined
  return {
    package: packageRoot,
    packageRoot,
    prepared: false,
    observation: 'pending',
  }
}

/** Looks up the declared title of an attributed `apiRequest`'s operation from the canonical configuration. */
function operationTitleOf(
  configuration: ConfiguredStudy['configuration'],
  observation: ConfiguredObservation,
): string | undefined {
  if (
    configuration.version !== OPERATIONS_CONFIG_VERSION ||
    observation.apiRequest?.state !== 'attributed'
  )
    return undefined
  return declaredOperationsOf(configuration)[
    observation.apiRequest.operation - 1
  ]?.title
}

/** Verifies every cited fact of a live explanation against the live snapshot's values before projecting it to disk. */
function buildSavedInterpretation(
  explanation: Explanation,
  snapshotValues: Record<string, ConfiguredFactValue>,
  stopInspections: readonly DeclaredInspectionSpec[],
  secrets: ReadonlySet<string>,
): ConfiguredObservation['interpretations'][number] {
  const facts: ConfiguredCitedFact[] = explanation.capturedFacts.map((fact) => {
    if (
      !(fact.path in snapshotValues) ||
      !isDeepStrictEqual(snapshotValues[fact.path], fact.value)
    )
      throw new Error(
        'Configured interpretation facts differ from live snapshot values.',
      )
    return savedInterpretationFactOf(fact, stopInspections, secrets)
  })
  return {
    id: explanation.id,
    text: formatMaskedBoundedText(
      explanation.agentInterpretation,
      secrets,
      MAX_UI_TEXT_CHARS,
    ),
    createdAt: explanation.createdAt,
    facts,
  }
}

/** Says whether a previously persisted capture is terminal and must stay immutable across later checkpoints. */
function isTerminalPersistedCapture(
  capture: ConfiguredStudy['captures'][number],
): boolean {
  if (capture.status === 'captured' || capture.status === 'failed') return true
  if (capture.status !== 'absent') return false
  return (
    ('hashRedacted' in capture && capture.hashRedacted === true) ||
    !isSaveDefaultImageSentence(capture.reason)
  )
}

/** Says whether `priorContextPhases` already persisted the exact `hash` for `(phase, snapshotId)` on disk (matching `snapshotId === undefined` only for the first capture of each phase, matching {@link buildRecordingContext}). */
function isCaptureHashFrozenInPriorContext(
  priorContextPhases: readonly RecordingContext['phases'][number][] | undefined,
  phase: ConfiguredStudy['captures'][number]['phase'],
  snapshotId: string | undefined,
  hash: string,
  allowUndefinedSnapshotFallback: boolean,
): boolean {
  return Boolean(
    priorContextPhases?.some(
      (entry) =>
        entry.phase === phase &&
        entry.hash === hash &&
        (entry.snapshotId === snapshotId ||
          (allowUndefinedSnapshotFallback && entry.snapshotId === undefined)),
    ),
  )
}

/** Projects one capture entry, preserving terminal persisted captures verbatim (and hashes already frozen in `priorContextPhases`) and withholding newly entering secret hashes as Format 28 `hashRedacted: true`. */
function projectCaptureEntry(
  rawCapture: RawCapturedImage,
  priorCaptures: readonly ConfiguredStudy['captures'][number][],
  secrets: ReadonlySet<string>,
  priorContextPhases?: readonly RecordingContext['phases'][number][],
  allowUndefinedSnapshotFallback = false,
): ConfiguredStudy['captures'][number] {
  const prior = priorCaptures.find(
    (entry) =>
      entry.phase === rawCapture.phase &&
      entry.snapshotId === rawCapture.snapshotId,
  )
  if (prior && isTerminalPersistedCapture(prior)) return prior
  const identity =
    rawCapture.snapshotId !== undefined
      ? { phase: rawCapture.phase, snapshotId: rawCapture.snapshotId }
      : { phase: rawCapture.phase }
  if (rawCapture.status === 'captured') {
    const collides =
      secrets.size > 0 && hasUnmaskedLearnerSecret(rawCapture.hash, secrets)
    const alreadyInContext =
      collides &&
      isCaptureHashFrozenInPriorContext(
        priorContextPhases,
        rawCapture.phase,
        rawCapture.snapshotId,
        rawCapture.hash,
        allowUndefinedSnapshotFallback,
      )
    if (collides && !alreadyInContext) {
      return {
        ...identity,
        status: 'absent',
        hashRedacted: true,
        reason: CAPTURE_HASH_WITHHELD_TEXT,
      }
    }
    return {
      ...identity,
      status: 'captured',
      base64: rawCapture.base64,
      hash: rawCapture.hash,
    }
  }
  return {
    ...identity,
    status: rawCapture.status,
    reason: savedImageReasonOf(
      rawCapture.rawReason,
      (text) =>
        formatMaskedBoundedText(text, secrets, MAX_UI_TEXT_CHARS) ||
        REDACTION_MASK,
    ),
  }
}

/**
 * Hides in a saved pause of a Laravel page what the run learned after that save: the token a script held before its request said that it is one.
 * Every other run keeps a saved pause as it is. The names under which the values stand stay here too, since the source shows them. A pause that would change by more than what is hidden stays as it was: a save that is refused would lose what comes after it.
 * Called by {@link projectObservationEntry}.
 * @param persisted - The pause as the kept checkpoint holds it.
 * @param rawObs - The same pause in the run, with its stop's inspections.
 * @param secrets - Every secret known at this checkpoint.
 * @returns The pause to save.
 */
function withLaterSecretsHidden(
  persisted: ConfiguredObservation,
  { stopInspections, operationTitle }: RawCapturedObservation,
  secrets: ReadonlySet<string>,
): ConfiguredObservation {
  const hiddenBy = (
    inspections: readonly DeclaredInspectionSpec[],
  ): ConfiguredObservation =>
    projectUnpersistedObservation(
      persisted,
      inspections,
      secrets,
      operationTitle,
    )
  // Without the stop's inspections no name is replaced by its place among them.
  const { values, unavailableValues } = hiddenBy([])
  const hidden = { ...hiddenBy(stopInspections), values, unavailableValues }
  return isHiddenFurther(persisted, hidden) ? hidden : persisted
}

/** Projects one observation: preserving already-persisted observations verbatim (appending only new explanations; of a Laravel page with later secrets hidden, {@link withLaterSecretsHidden}) and projecting unpersisted ones via {@link projectUnpersistedObservation}. A persisted one saved in a format without `declaredIndex` gets it back from the run, because a later checkpoint can move the study to format 31, which names the stop of every observation; {@link observationOfFormat} drops it again for every other format. */
function projectObservationEntry(
  rawObs: RawCapturedObservation,
  priorObservations: readonly ConfiguredObservation[],
  secrets: ReadonlySet<string>,
  isOfLaravelPage: boolean,
): ConfiguredObservation {
  const saved = priorObservations.find(
    (entry) => entry.id === rawObs.baseObservation.id,
  )
  if (saved) {
    const persisted = isOfLaravelPage
      ? withLaterSecretsHidden(saved, rawObs, secrets)
      : saved
    const { declaredIndex } = rawObs.baseObservation
    const prior =
      persisted.declaredIndex === undefined && declaredIndex !== undefined
        ? { ...persisted, declaredIndex }
        : persisted
    const persistedIds = new Set(prior.interpretations.map((item) => item.id))
    const appended = rawObs.explanations
      .filter((explanation) => !persistedIds.has(explanation.id))
      .map((explanation) =>
        buildSavedInterpretation(
          explanation,
          rawObs.snapshotValues,
          rawObs.stopInspections,
          secrets,
        ),
      )
    return appended.length === 0
      ? prior
      : { ...prior, interpretations: [...prior.interpretations, ...appended] }
  }
  const interpretations = rawObs.explanations.map((explanation) =>
    buildSavedInterpretation(
      explanation,
      rawObs.snapshotValues,
      rawObs.stopInspections,
      secrets,
    ),
  )
  return projectUnpersistedObservation(
    { ...rawObs.baseObservation, interpretations },
    rawObs.stopInspections,
    secrets,
    rawObs.operationTitle,
  )
}

/** Projects the saved learning summary: freezing matching `explanationId` verbatim, otherwise masking prose and redacting colliding terminal `captureHash` references. */
function projectSummaryEntry(
  summaryExplanation: Explanation | undefined,
  priorSummary: ConfiguredStudy['learningSummary'],
  projectedCaptures: readonly ConfiguredStudy['captures'][number][],
  secrets: ReadonlySet<string>,
): ConfiguredStudy['learningSummary'] {
  if (!summaryExplanation?.learningSummary) return undefined
  // Freeze only when the persisted summary has the same `explanationId`; a newer summary explanation replaces via first-write masking.
  if (priorSummary?.explanationId === summaryExplanation.id) return priorSummary
  const afterHashWithheld = projectedCaptures.some(
    (capture) =>
      capture.phase === 'after' &&
      capture.status === 'absent' &&
      'hashRedacted' in capture &&
      capture.hashRedacted === true,
  )
  const masked = maskLearningSummaryText(
    summaryExplanation.learningSummary,
    (text) => maskLearnerSecretText(text, secrets),
  )
  const steps = masked.steps.map((step) => {
    const reference = step.reference
    if (!reference || !('captureHash' in reference)) return step
    const hashCollides =
      afterHashWithheld ||
      (secrets.size > 0 &&
        hasUnmaskedLearnerSecret(reference.captureHash, secrets))
    if (!hashCollides) return step
    return {
      ...step,
      reference: {
        kind: 'terminal' as const,
        configurationHash: reference.configurationHash,
        captureHashRedacted: true as const,
      },
    }
  })
  return {
    content: { ...masked, steps },
    explanationId: summaryExplanation.id,
    createdAt: summaryExplanation.createdAt,
  }
}

/** Reads one committed MCP resource while discarding transient unavailability caused by concurrent state transitions. */
async function readCommittedResource(
  service: StudyService,
  record: StudyRecord,
  signature: string,
  uri: string,
): Promise<Awaited<ReturnType<typeof readResource>> | undefined> {
  try {
    return await readResource(service, uri)
  } catch (error) {
    if (
      error instanceof StudyError &&
      !(error instanceof EvidenceIntegrityError) &&
      error.code === 'EVIDENCE_UNAVAILABLE' &&
      service.state(record).materialSignature !== signature
    )
      return undefined
    throw error
  }
}

/** Finds the committed receipt event for `snapshotId` in `eventsSnapshot`. */
function findSnapshotCommittedEvent(
  eventsSnapshot: readonly RecordedEvent[],
  snapshotId: string,
): RecordedEvent | undefined {
  return eventsSnapshot.find(
    (event) =>
      event.type === 'snapshot.committed' &&
      typeof event.detail === 'object' &&
      event.detail !== null &&
      (event.detail as { snapshotId?: unknown }).snapshotId === snapshotId,
  )
}

/** Verifies that a snapshot's committed receipt time and source text agree with its committed resource. */
function assertCommittedSnapshotIntegrity(
  snapshot: ReturnType<StudyService['snapshot']>,
  sourceText: string,
  committed: RecordedEvent | undefined,
): void {
  if (!committed) throw new Error('The snapshot has no committed receipt time.')
  if (
    sourceText !== snapshot.source.text ||
    committed.elapsedMs !== snapshot.elapsedMs ||
    committed.wallTime !== snapshot.capturedAt
  )
    throw new Error(
      'Configured snapshot differs from its committed source/receipt.',
    )
}

/** Reads and validates one committed snapshot and its explanations into raw checkpoint form, returning `undefined` on live drift. */
async function captureOneRawObservation(options: {
  service: StudyService
  record: StudyRecord
  signature: string
  snapshotUri: string
  runtime: ReturnType<NonNullable<StudyRecord['runtime']>['view']> | undefined
  eventsSnapshot: readonly RecordedEvent[]
  canonicalConfiguration: ConfiguredStudy['configuration']
  explanationsSnapshot: readonly Explanation[]
}): Promise<RawCapturedObservation | 'skip' | undefined> {
  const {
    service,
    record,
    signature,
    snapshotUri,
    runtime,
    eventsSnapshot,
    canonicalConfiguration,
    explanationsSnapshot,
  } = options
  const snapshot = service.snapshot(record, snapshotUri)
  const source = await readCommittedResource(
    service,
    record,
    signature,
    `${snapshotUri}/source/typescript`,
  )
  if (source === undefined) return undefined
  if (!('text' in source))
    throw new Error('Captured TypeScript is unavailable.')
  const committed = findSnapshotCommittedEvent(eventsSnapshot, snapshot.id)
  if (!committed) throw new Error('The snapshot has no committed receipt time.')
  if (snapshot.actionId !== REPOSITORY_BROWSER_ACTION) return 'skip'
  assertCommittedSnapshotIntegrity(snapshot, source.text, committed)
  const {
    preparationRequest: _preparationRequest,
    pageRequests: _pageRequests,
    ...saved
  } = snapshot
  const baseObservation = configuredObservationSchema.parse({
    ...saved,
    ...savedPageRequestsOf(snapshot, record.runtime),
    snapshotUri,
    interpretations: [],
  })
  const stopInspections =
    declaredStopOfSnapshot(
      canonicalConfiguration,
      runtime?.snapshots ?? [],
      snapshot.id,
    )?.stop.inspections ?? []
  return {
    baseObservation,
    snapshotValues: { ...snapshot.values },
    stopInspections,
    operationTitle: operationTitleOf(canonicalConfiguration, baseObservation),
    explanations: explanationsSnapshot.filter(
      (value) => value.snapshotUri === snapshotUri,
    ),
  }
}

/** Captures raw committed observations and their explanations for one checkpoint signature. */
async function captureRawObservations(options: {
  service: StudyService
  record: StudyRecord
  signature: string
  stateObservations: LiveStudy['observations']
  runtime: ReturnType<NonNullable<StudyRecord['runtime']>['view']> | undefined
  eventsSnapshot: readonly RecordedEvent[]
  canonicalConfiguration: ConfiguredStudy['configuration']
  explanationsSnapshot: readonly Explanation[]
}): Promise<RawCapturedObservation[] | undefined> {
  const observations: RawCapturedObservation[] = []
  for (const reference of options.stateObservations) {
    const captured = await captureOneRawObservation({
      service: options.service,
      record: options.record,
      signature: options.signature,
      snapshotUri: reference.snapshotUri,
      runtime: options.runtime,
      eventsSnapshot: options.eventsSnapshot,
      canonicalConfiguration: options.canonicalConfiguration,
      explanationsSnapshot: options.explanationsSnapshot,
    })
    if (captured === undefined) return undefined
    if (captured !== 'skip') observations.push(captured)
  }
  return observations
}

/** Enumerates paused-phase capture references from live snapshot captures when available. */
function pausedCaptureReferences(
  service: StudyService,
  record: StudyRecord,
  phase: ConfiguredStudy['captures'][number]['phase'],
  current: LiveStudy['captures'][number] | undefined,
  runtime: NonNullable<ReturnType<NonNullable<StudyRecord['runtime']>['view']>>,
) {
  if (!runtime.snapshots.length)
    return [
      {
        phase,
        snapshotId: undefined,
        status: current ? 'pending' : 'absent',
        error: current?.error,
        uri: undefined,
      },
    ]
  return runtime.snapshots
    .filter((snapshot) => snapshot.capturePhase === phase)
    .map((snapshot) => ({
      phase,
      snapshotId: snapshot.id,
      ...runtime.snapshotCaptures![snapshot.id]!,
      uri: service.uri(
        record.id,
        `snapshots/${encodeURIComponent(snapshot.id)}/image`,
      ),
    }))
}

/** Enumerates the capture references belonging to one capture phase of a live run. */
function captureReferencesForPhase(
  service: StudyService,
  record: StudyRecord,
  phase: ConfiguredStudy['captures'][number]['phase'],
  current: LiveStudy['captures'][number] | undefined,
  runtime: ReturnType<NonNullable<StudyRecord['runtime']>['view']> | undefined,
) {
  if (phase.startsWith('paused-') && runtime?.snapshotCaptures !== undefined)
    return pausedCaptureReferences(service, record, phase, current, runtime)
  return [
    {
      phase,
      snapshotId: undefined,
      status: current?.status ?? 'absent',
      error: current?.error,
      uri: current?.uri,
    },
  ]
}

/** Builds a raw non-captured (`failed`, `pending`, or `absent`) capture entry. */
function nonCapturedRawImage(
  capture: ReturnType<typeof captureReferencesForPhase>[number],
): RawCapturedImage {
  const status =
    capture.status === 'failed'
      ? 'failed'
      : capture.status === 'pending'
        ? 'pending'
        : 'absent'
  const fallbackReason =
    status === 'pending' ? IMAGE_CAPTURE_PENDING_TEXT : NO_CONFIRMED_IMAGE_TEXT
  return {
    phase: capture.phase,
    ...(capture.snapshotId !== undefined
      ? { snapshotId: capture.snapshotId }
      : {}),
    status,
    rawReason: capture.error ?? fallbackReason,
  }
}

/** Reads one capture reference into its unprojected archive form, returning `undefined` when live state drifted. */
async function captureOneRawImage(
  service: StudyService,
  record: StudyRecord,
  signature: string,
  capture: ReturnType<typeof captureReferencesForPhase>[number],
): Promise<RawCapturedImage | undefined> {
  if (capture.status !== 'captured') return nonCapturedRawImage(capture)
  if (!capture.uri)
    throw new Error('Confirmed image has no canonical resource.')
  const image = await readCommittedResource(
    service,
    record,
    signature,
    capture.uri,
  )
  if (image === undefined) return undefined
  if (!('blob' in image)) throw new Error('Captured image is unavailable.')
  return {
    phase: capture.phase,
    ...(capture.snapshotId !== undefined
      ? { snapshotId: capture.snapshotId }
      : {}),
    status: 'captured',
    base64: image.blob,
    hash: sha256(Buffer.from(image.blob, 'base64')),
  }
}

/** Captures raw committed image blobs and non-captured reasons for all declared phases of one checkpoint signature. */
async function captureRawCaptures(options: {
  service: StudyService
  record: StudyRecord
  signature: string
  stateCaptures: LiveStudy['captures']
  runtime: ReturnType<NonNullable<StudyRecord['runtime']>['view']> | undefined
}): Promise<RawCapturedImage[] | undefined> {
  const { service, record, signature, stateCaptures, runtime } = options
  if (record.profile !== REPOSITORY_BROWSER_PROFILE || !record.definition)
    return []
  const descriptor = describeStudy({
    ...record,
    descriptor: record.definition.descriptor,
  })
  const captures: RawCapturedImage[] = []
  for (const phase of descriptor.capturePhases) {
    const current = stateCaptures.find((value) => value.phase === phase)
    const references = captureReferencesForPhase(
      service,
      record,
      phase,
      current,
      runtime,
    )
    for (const capture of references) {
      const entry = await captureOneRawImage(
        service,
        record,
        signature,
        capture,
      )
      if (entry === undefined) return undefined
      captures.push(entry)
    }
  }
  return captures
}

/** Extracts optional bundler version and library fields from a repository-browser runtime view. */
function optionalBrowserMetadata(
  runtime: ReturnType<NonNullable<StudyRecord['runtime']>['view']> | undefined,
) {
  if (runtime?.profile !== REPOSITORY_BROWSER_PROFILE)
    return { operation: undefined }
  return {
    ...(runtime.viteVersion ? { viteVersion: runtime.viteVersion } : {}),
    ...(runtime.expoVersion ? { expoVersion: runtime.expoVersion } : {}),
    ...(runtime.library ? { library: runtime.library } : {}),
    operation: runtime.operation,
  }
}

/** Extracts optional browser-runtime metadata and projected operations from the live runtime view and immutable event snapshot. */
function optionalRuntimeFields(
  runtime: ReturnType<NonNullable<StudyRecord['runtime']>['view']> | undefined,
  eventsSnapshot: readonly RecordedEvent[],
) {
  return {
    ...optionalBrowserMetadata(runtime),
    ...(runtime?.firstExecutionObserved === false
      ? { firstExecutionObserved: false }
      : {}),
    ...(runtime?.operations?.length
      ? {
          operations: projectSavedOperations(
            runtime.operations,
            eventsSnapshot,
          ),
        }
      : {}),
    stopsNotReached: savedStopsNotReached(runtime?.stopsNotReached),
    resultPage: runtime?.resultPage,
  }
}

/**
 * Gives why a run failed, was not cleaned up, or is partial, for {@link captureStudyRaw}.
 * @param state - The run resource's state.
 * @returns The first of them in this order; `undefined` for a run that lacks nothing.
 * @example runReasonOf({ ...state, unmetDeclarations: ['Declared stop …'] }) // => 'Declared stop …'
 */
function runReasonOf(
  state: Pick<
    LiveStudy,
    'terminalReason' | 'cleanupError' | 'unmetDeclarations'
  >,
): string | undefined {
  return (
    state.terminalReason ??
    state.cleanupError?.message ??
    state.unmetDeclarations?.join(' ')
  )
}

/**
 * Gives the stops a run did not reach as a study keeps them, called by {@link captureStudyRaw}; the live facts of a server stop stay out.
 * @param stops - The run view's list.
 * @returns Each stop's index and reason; `undefined` for a run that reached every stop, whose study then has no such field.
 * @example savedStopsNotReached([{ declaredIndex: 3, afterOperation: 3, stop: 'src/item-row.tsx:8', reason: '…' }]) // => [{ declaredIndex: 3, reason: '…' }]
 */
function savedStopsNotReached(
  stops: readonly StopNotReached[] | undefined,
): ConfiguredStudy['stopsNotReached'] {
  return stops?.length
    ? stops.map(({ declaredIndex, reason }) => ({ declaredIndex, reason }))
    : undefined
}

/** Snapshots the live runtime's in-memory structural events (falling back to regular view events when absent). */
function snapshotRuntimeEvents(
  runtime: StudyRecord['runtime'],
  runtimeView:
    ReturnType<NonNullable<StudyRecord['runtime']>['view']> | undefined,
): readonly RecordedEvent[] {
  const source = runtime?.structuralEvents?.() ?? runtimeView?.events
  return source ? [...source] : []
}

/** Builds the canonical sealed configuration and immutable event list for one live checkpoint capture. */
function prepareRawCaptureInputs(
  record: Extract<StudyRecord, { profile: typeof REPOSITORY_BROWSER_PROFILE }>,
  runtimeView:
    ReturnType<NonNullable<StudyRecord['runtime']>['view']> | undefined,
  eventsSnapshotOverride?: readonly RecordedEvent[],
) {
  const eventsSnapshot =
    eventsSnapshotOverride ?? snapshotRuntimeEvents(record.runtime, runtimeView)
  record.canonicalTextStates ??= [...(runtimeView?.preparedTextStates ?? [])]
  const canonicalConfiguration = withCanonicalPackageRoot(
    redactPreparedConfiguration(
      record.configuration,
      record.canonicalTextStates,
      'canonical',
    ),
    runtimeView?.nextPackageRoot,
  )
  return { eventsSnapshot, canonicalConfiguration }
}

/** Captures raw committed study resources for one checkpoint signature without projecting secrets or mutating disk. */
export async function captureStudyRaw(
  service: StudyService,
  record: StudyRecord,
  workspaceKey: WorkspaceKey,
  eventsSnapshotOverride?: readonly RecordedEvent[],
): Promise<CapturedStudyRaw | undefined> {
  if (record.profile !== REPOSITORY_BROWSER_PROFILE) return undefined
  const state = service.state(record)
  const signature = state.materialSignature
  const runtime = record.runtime?.view()
  const { eventsSnapshot, canonicalConfiguration } = prepareRawCaptureInputs(
    record,
    runtime,
    eventsSnapshotOverride,
  )
  const explanationsSnapshot = [...record.explanations.values()]
  const observations = await captureRawObservations({
    service,
    record,
    signature,
    stateObservations: state.observations,
    runtime,
    eventsSnapshot,
    canonicalConfiguration,
    explanationsSnapshot,
  })
  if (observations === undefined) return undefined
  const captures = await captureRawCaptures({
    service,
    record,
    signature,
    stateCaptures: state.captures,
    runtime,
  })
  if (captures === undefined) return undefined
  if (service.state(record).materialSignature !== signature) return undefined
  return {
    id: `${service.instanceId}_${record.id}`,
    instanceId: service.instanceId,
    runId: record.id,
    profile: record.profile,
    workspaceKey,
    createdAt: state.createdAt,
    state: state.state,
    terminal: record.stopped || state.resourcesReleased,
    finalOutcome: state.finalOutcome,
    materialSignature: signature,
    rawReason: runReasonOf(state),
    canonicalConfiguration,
    configurationHash: sha256(JSON.stringify(canonicalConfiguration)),
    descriptor: record.definition?.descriptor,
    ...optionalRuntimeFields(runtime, eventsSnapshot),
    observations,
    captures,
    summaryExplanation: explanationsSnapshot
      .filter((value) => value.learningSummary)
      .at(-1),
    eventsSnapshot,
  }
}

/** Resolves the terminal/status reason, preserving an already-persisted reason when the study is already terminal or carries the exact same cryptographic `materialSignature` (which hashes `terminalReason` and `cleanupError`), or masking a fresh one. */
function resolvedStudyReason(
  rawReason: string | undefined,
  materialSignature: string,
  priorArchive: RetainedStudy | undefined,
  secrets: ReadonlySet<string>,
): string | undefined {
  if (
    priorArchive?.reason !== undefined &&
    (priorArchive.terminal ||
      priorArchive.materialSignature === materialSignature)
  )
    return priorArchive.reason
  if (!rawReason) return undefined
  return (
    formatMaskedBoundedText(rawReason, secrets, MAX_UI_TEXT_CHARS) || undefined
  )
}

/** Computes optional library and server-render evidence flags without emitting explicit `undefined` keys. */
function optionalStudyEvidenceFlags(
  raw: CapturedStudyRaw,
  studyVersion: RetainedStudy['version'],
  rulesVersion: number,
) {
  const holdsLibrary = studyHoldsLibraryFacts(
    rulesVersion,
    raw.canonicalConfiguration,
  )
  const hasServerRenderEvidence = usesServerRenderEvidence({
    version: studyVersion,
    configuration: raw.canonicalConfiguration,
  })
  return {
    ...(holdsLibrary
      ? {
          library:
            raw.library ?? pendingLibraryFacts(raw.canonicalConfiguration),
        }
      : {}),
    ...(hasServerRenderEvidence && raw.firstExecutionObserved === false
      ? { firstExecutionObserved: false as const }
      : {}),
  }
}

/** Computes the optional study-level metadata fields without emitting explicit `undefined` keys. */
function optionalStudyFields(
  raw: CapturedStudyRaw,
  studyVersion: RetainedStudy['version'],
  rulesVersion: number,
  priorArchive: RetainedStudy | undefined,
  learningSummary: ConfiguredStudy['learningSummary'],
  secrets: ReadonlySet<string>,
) {
  const reason = resolvedStudyReason(
    raw.rawReason,
    raw.materialSignature,
    priorArchive,
    secrets,
  )
  return {
    ...(raw.viteVersion ? { viteVersion: raw.viteVersion } : {}),
    ...(raw.expoVersion ? { expoVersion: raw.expoVersion } : {}),
    ...optionalStudyEvidenceFlags(raw, studyVersion, rulesVersion),
    ...(reason !== undefined ? { reason } : {}),
    ...(learningSummary !== undefined ? { learningSummary } : {}),
  }
}

/**
 * Gives the page an operation's input was sent to as this checkpoint saves it, for {@link projectCapturedStudy}.
 * A page that an earlier checkpoint saved stays as it was, also when a secret known since then stands in it: a saved study is never rewritten.
 * @param operation - The operation of the run.
 * @param saved - The same operation in the kept checkpoint, if there is one.
 * @param secrets - Every secret known at this checkpoint.
 * @returns `{ page }`; an empty object while the input was not sent.
 * @example savedPageOf({ ...operation, page: '/reset/hunter2' }, undefined, new Set(['hunter2'])) // => { page: '/[masked]' }
 */
function savedPageOf(
  operation: Pick<ConfiguredOperationRecord, 'page'>,
  saved: Pick<ConfiguredOperationRecord, 'page'> | undefined,
  secrets: ReadonlySet<string>,
): Pick<ConfiguredOperationRecord, 'page'> {
  if (saved?.page !== undefined) return { page: saved.page }
  return operation.page === undefined
    ? {}
    : { page: projectPath(operation.page, secrets) }
}

/**
 * Gives the redirects of an operation's visit as this checkpoint saves them, for {@link projectCapturedStudy}: hidden as {@link savedPageOf} does, and those of an earlier checkpoint as they were saved.
 * @param operation - The operation of the run.
 * @param saved - The same operation in the kept checkpoint, if there is one.
 * @param secrets - Every secret known at this checkpoint.
 * @returns `{ redirects }`; an empty object for a visit that was answered where it went.
 * @example savedRedirectsOf({ redirects: [{ status: 307, to: '/reset/hunter2' }] }, undefined, new Set(['hunter2'])) // => { redirects: [{ status: 307, to: '/[masked]' }] }
 */
function savedRedirectsOf(
  operation: Pick<ConfiguredOperationRecord, 'redirects'>,
  saved: Pick<ConfiguredOperationRecord, 'redirects'> | undefined,
  secrets: ReadonlySet<string>,
): Pick<ConfiguredOperationRecord, 'redirects'> {
  const kept = saved?.redirects ?? []
  const added = (operation.redirects ?? [])
    .slice(kept.length)
    .map(({ status, from, to }) => ({
      status,
      ...(from !== undefined && { from: projectPath(from, secrets) }),
      ...(to !== undefined && { to: projectPath(to, secrets) }),
    }))
  const redirects = [...kept, ...added]
  return redirects.length === 0 ? {} : { redirects }
}

/**
 * Gives the page of the result as this checkpoint saves it, for {@link projectCapturedStudy}: hidden and kept as {@link savedPageOf} does.
 * @returns `{ resultPage }`; an empty object before the result, and for a run that names no pages.
 * @example savedResultPageOf({ canonicalConfiguration, resultPage: '/orders' }, undefined, new Set()) // => { resultPage: '/orders' }
 */
function savedResultPageOf(
  raw: Pick<CapturedStudyRaw, 'canonicalConfiguration' | 'resultPage'>,
  priorArchive: RetainedStudy | undefined,
  secrets: ReadonlySet<string>,
): { resultPage?: string } {
  if (!namesPages(raw.canonicalConfiguration)) return {}
  const { page } = savedPageOf(
    { page: raw.resultPage },
    { page: priorArchive?.resultPage },
    secrets,
  )
  return page === undefined ? {} : { resultPage: page }
}

/**
 * Deterministically projects a {@link CapturedStudyRaw} snapshot against authoritative disk `priorArchive` and frozen `secrets`.
 * Why it exists: keeps persisted observations, explanations, capture reasons, and same-`explanationId` summaries immutable while masking newly entering entries and upgrading to Format 28 when needed.
 * @param raw - Captured live checkpoint inputs.
 * @param workspaceKey - Workspace hash.
 * @param options - Authoritative prior archive and frozen secrets snapshot.
 * @returns Validated {@link RetainedStudy} ready for atomic commit.
 */
export function projectCapturedStudy(
  raw: CapturedStudyRaw,
  workspaceKey: WorkspaceKey,
  options: Pick<
    CaptureStudyOptions,
    'priorArchive' | 'priorContextPhases' | 'secrets'
  > = {},
): RetainedStudy {
  const secrets = options.secrets ?? new Set<string>()
  const priorArchive = options.priorArchive
  const seenCapturePhases = new Set<
    ConfiguredStudy['captures'][number]['phase']
  >()
  const captures = raw.captures.map((entry) => {
    const allowUndefinedFallback = !seenCapturePhases.has(entry.phase)
    seenCapturePhases.add(entry.phase)
    return projectCaptureEntry(
      entry,
      priorArchive?.captures ?? [],
      secrets,
      options.priorContextPhases,
      allowUndefinedFallback,
    )
  })
  const isOfLaravelPage = declaresLaravelPage(raw.canonicalConfiguration)
  const observations = raw.observations.map((entry) =>
    projectObservationEntry(
      entry,
      priorArchive?.observations ?? [],
      secrets,
      isOfLaravelPage,
    ),
  )
  const learningSummary = projectSummaryEntry(
    raw.summaryExplanation,
    // Worded again from the explanation, so a secret known since then is hidden in it, too.
    isOfLaravelPage ? undefined : priorArchive?.learningSummary,
    captures,
    secrets,
  )
  // Keep Format 28 monotonically when a prior Format 28 study replaces its `captureHashRedacted` learning summary with a newer summary.
  const holdsFormat28 =
    hasFormat28Fields({ observations, learningSummary }, captures) ||
    priorArchive?.version === REDACTED_CITATION_STUDY_VERSION
  // Codebook's own reasons can quote a declared selector or text, so a learner secret is masked in them as in every saved text.
  const maskedReason = (reason: string): string =>
    formatMaskedBoundedText(reason, secrets, MAX_UI_TEXT_CHARS) ||
    REDACTION_MASK
  const unmet = {
    ...(raw.operations
      ? {
          operations: raw.operations.map(
            ({ page, redirects, ...operation }, position) => ({
              ...operation,
              // Only the study of a run that names pages has a place for them.
              ...(namesPages(raw.canonicalConfiguration)
                ? {
                    ...savedPageOf(
                      { page },
                      priorArchive?.operations?.[position],
                      secrets,
                    ),
                    ...savedRedirectsOf(
                      { redirects },
                      priorArchive?.operations?.[position],
                      secrets,
                    ),
                  }
                : {}),
              ...(operation.afterNotMet === undefined
                ? {}
                : { afterNotMet: maskedReason(operation.afterNotMet) }),
              ...(operation.correctedSelector === undefined
                ? {}
                : {
                    correctedSelector: maskedReason(
                      operation.correctedSelector,
                    ),
                  }),
            }),
          ),
        }
      : {}),
    ...(raw.stopsNotReached
      ? {
          stopsNotReached: raw.stopsNotReached.map((stop) => ({
            ...stop,
            reason: maskedReason(stop.reason),
          })),
        }
      : {}),
  }
  const studyVersion = studyFormatOfEvidence(
    raw.canonicalConfiguration,
    observations,
    holdsFormat28,
    // Kept once taken: a later summary may no longer cite what moved the study to it, and a corrected selector that was refused too is taken back.
    priorArchive?.version === UNMET_DECLARATION_STUDY_VERSION ||
      holdsUnmetDeclarations({
        configuration: raw.canonicalConfiguration,
        finalOutcome: raw.finalOutcome,
        observations,
        learningSummary,
        ...unmet,
      }),
  )
  const rulesVersion = studyRulesVersionOf({
    version: studyVersion,
    configuration: raw.canonicalConfiguration,
  })
  const nowIso = new Date().toISOString()
  const savedAt =
    priorArchive && priorArchive.savedAt > nowIso
      ? priorArchive.savedAt
      : nowIso
  return decodeRetainedStudy(
    {
      version: studyVersion,
      configuration: raw.canonicalConfiguration,
      configurationHash: raw.configurationHash,
      descriptor: raw.descriptor,
      operation: raw.operation,
      workspaceKey,
      id: raw.id,
      instanceId: raw.instanceId,
      runId: raw.runId,
      profile: raw.profile,
      createdAt: raw.createdAt,
      savedAt,
      state: raw.state,
      terminal: raw.terminal,
      finalOutcome: raw.finalOutcome,
      materialSignature: raw.materialSignature,
      ...optionalStudyFields(
        raw,
        studyVersion,
        rulesVersion,
        priorArchive,
        learningSummary,
        secrets,
      ),
      ...unmet,
      ...savedResultPageOf(raw, priorArchive, secrets),
      observations: observations.map((observation) =>
        observationOfFormat(observation, {
          version: studyVersion,
          configuration: raw.canonicalConfiguration,
        }),
      ),
      captures,
      links: [],
    },
    workspaceKey,
  )
}

/** Copies only committed canonical evidence for {@link StudyWorkspace}; a changed read is discarded. @example await captureStudy(service, record, workspaceKey) */
export async function captureStudy(
  service: StudyService,
  record: StudyRecord,
  workspaceKey: WorkspaceKey,
  options: CaptureStudyOptions = {},
): Promise<RetainedStudy | undefined> {
  const raw =
    options.capturedRaw ??
    (await captureStudyRaw(
      service,
      record,
      workspaceKey,
      options.eventsSnapshot,
    ))
  if (!raw) return undefined
  options.onCapturedRaw?.(raw)
  const secrets = options.secrets ?? service.snapshotLearnerSecrets().secrets
  return projectCapturedStudy(raw, workspaceKey, {
    priorArchive: options.priorArchive,
    secrets,
  })
}
