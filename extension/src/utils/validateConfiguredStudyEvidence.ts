import type {
  ConfiguredObservation,
  ConfiguredStudy,
} from '../configuredStudySchemas'
import {
  ENTRY_LOAD_OPERATION_KEY,
  DEV_SERVER_STUDY_VERSION,
  OPERATIONS_CONFIG_VERSION,
  RECORDED_LOCATION_STUDY_VERSION,
  REDACTION_MASK,
  REPOSITORY_CAPTURED_TYPES,
  VITE_SERVER_STUDY_VERSION,
} from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { afterOperationOf } from './afterOperationOf'
import { assertConfiguredDescriptor } from './assertConfiguredDescriptor'
import { assertObservationFormatFields } from './assertObservationFormatFields'
import { assertTypedCharacters } from './assertTypedCharacters'
import { configuredStops } from './configuredStops'
import { declaredOperationsOf } from './declaredOperationsOf'
import { declaresDevServer } from './declaresDevServer'
import { declaresViteServerStop } from './declaresViteServerStop'
import {
  assertNoFormat28FieldsBelow28,
  mayHoldFormat28Fields,
  resolveCitedFact,
  resolveObservationInspections,
} from './format28Fields'
import { hasObservedOperationResult } from './hasObservedOperationResult'
import { isCrossRuntimeStudy } from './isCrossRuntimeStudy'
import { isResultReferable } from './isResultReferable'
import { isSavedBindingReceiptAtStop } from './isSavedBindingReceiptAtStop'
import { isSavedSourceAtStop } from './isSavedSourceAtStop'
import { legacyStudyFormatOfConfiguration } from './legacyStudyFormatOfConfiguration'
import { mayHoldUnmetDeclarations } from './mayHoldUnmetDeclarations'
import { stopOfObservation } from './stopOfObservation'
import {
  baseStudyFormatOf,
  isOperationsStudyFormat,
  isReadableStudyFormatOfConfiguration,
  studyRulesVersionOf,
  usesServerRenderEvidence,
} from './studyFormatOfConfiguration'
import { studyHoldsLibraryFacts } from './studyHoldsLibraryFacts'
import { assertUnmetDeclarations } from './unmetDeclarations'
import { validateOperationRecords } from './validateOperationRecords'

/** Says whether a captured value for a `type:` inspection is an allowed JS type string (or Format 28 `[masked]`). */
function isValidCapturedTypeValue(
  capturedValue: ConfiguredObservation['values'][string] | undefined,
  allowFormat28: boolean,
): boolean {
  if (allowFormat28 && capturedValue === REDACTION_MASK) return true
  return REPOSITORY_CAPTURED_TYPES.some((type) => type === capturedValue)
}

/** Validates one declared stop inspection against its resolved captured/unavailable observation maps. */
function assertDeclaredInspectionResult(
  inspection: ReturnType<typeof configuredStops>[number]['inspections'][number],
  values: ReadonlyMap<string, ConfiguredObservation['values'][string]>,
  unavailable: ReadonlyMap<string, string>,
  allowFormat28: boolean,
  requiresFacts: boolean,
): void {
  const path = `${inspection.mode}:${inspection.path}`
  if (values.has(path) === unavailable.has(path))
    throw new Error(
      'Configured inspection must have one captured or unavailable result.',
    )
  if (
    inspection.mode === 'type' &&
    values.has(path) &&
    !isValidCapturedTypeValue(values.get(path), allowFormat28)
  )
    throw new Error('Configured type inspection is not a captured type string.')
  // Partial source/value evidence remains readable, but it cannot qualify continuation or completed execution.
  if (inspection.required && unavailable.has(path) && requiresFacts)
    throw new Error(
      'Configured completed or continued observation lacks a required fact.',
    )
}

/** Validates captured and unavailable facts of one observation against its declared stop inspections. */
function assertObservationFacts(
  study: Omit<ConfiguredStudy, 'captures'>,
  observation: ConfiguredObservation,
  stop: ReturnType<typeof configuredStops>[number],
  index: number,
  continuedIndex: number,
): Map<string, ConfiguredObservation['values'][string]> {
  const allowFormat28 = mayHoldFormat28Fields(study.version)
  const { resolvedValues: values, resolvedUnavailable: unavailable } =
    resolveObservationInspections(observation, stop.inspections, allowFormat28)
  const declared = new Set(
    stop.inspections.map(
      (inspection) => `${inspection.mode}:${inspection.path}`,
    ),
  )
  const hasUnknownPath = [...values.keys(), ...unavailable.keys()].some(
    (path) => !declared.has(path),
  )
  if (hasUnknownPath || values.size + unavailable.size !== declared.size)
    throw new Error(
      'Configured captured facts differ from declared inspections.',
    )
  // Formats 31 and 32 keep a run that went on without a required value; its outcome is judged by assertUnmetDeclarations.
  const requiresFacts =
    !mayHoldUnmetDeclarations(study.version) &&
    (study.finalOutcome === 'demonstrated' ||
      Boolean(study.operation?.afterVerified) ||
      continuedIndex >= index)
  for (const inspection of stop.inspections)
    assertDeclaredInspectionResult(
      inspection,
      values,
      unavailable,
      allowFormat28,
      requiresFacts,
    )
  return values
}

/** Validates interpretation identities and cited facts of one observation against its resolved captured values. */
function assertObservationInterpretations(
  observation: ConfiguredObservation,
  stop: ReturnType<typeof configuredStops>[number],
  values: ReadonlyMap<string, ConfiguredObservation['values'][string]>,
  allowFormat28: boolean,
  seenInterpretationIds: Set<string>,
): void {
  for (const interpretation of observation.interpretations) {
    if (seenInterpretationIds.has(interpretation.id))
      throw new Error('Configured study repeats an interpretation identity.')
    seenInterpretationIds.add(interpretation.id)
    const seenFactPaths = new Set<string>()
    for (const fact of interpretation.facts) {
      const canonicalPath = resolveCitedFact(
        fact,
        stop.inspections,
        values,
        allowFormat28,
      )
      if (seenFactPaths.has(canonicalPath))
        throw new Error(
          'Configured interpretation facts differ from its observation.',
        )
      seenFactPaths.add(canonicalPath)
    }
  }
}

/** Validates captured facts, unavailable reasons and interpretations of one observation against its declared stop inspections. */
function assertObservationFactsAndInterpretations(
  study: Omit<ConfiguredStudy, 'captures'>,
  observation: ConfiguredObservation,
  stop: ReturnType<typeof configuredStops>[number],
  index: number,
  continuedIndex: number,
  seenInterpretationIds: Set<string>,
): void {
  const values = assertObservationFacts(
    study,
    observation,
    stop,
    index,
    continuedIndex,
  )
  assertObservationInterpretations(
    observation,
    stop,
    values,
    mayHoldFormat28Fields(study.version),
    seenInterpretationIds,
  )
}

/**
 * Refuses a study whose format and configuration do not belong together: format 30 is written exactly for a configuration with a stop in the Vite dev server's process, and format 29 exactly for every other one that declares `devServer`, whatever else the study holds.
 * Called by {@link validateConfiguredStudyEvidence}.
 * @throws When the study holds such a declaration under another format, or the format without the declaration.
 * @example assertFormatOfDeclaration(study) // throws for a format 29 study with a server stop of a Vite dev server
 */
function assertFormatOfDeclaration(
  study: Pick<ConfiguredStudy, 'version' | 'configuration'>,
): void {
  // Format 32 (a typed text) and format 31 (what a run went on without) win over both, whatever else the configuration declares.
  if (mayHoldUnmetDeclarations(study.version)) return
  const hasViteServerStop = declaresViteServerStop(study.configuration)
  if ((study.version === VITE_SERVER_STUDY_VERSION) !== hasViteServerStop)
    throw new Error(
      'Only a study of format 30 keeps a server stop of a Vite dev server.',
    )
  if (
    (study.version === DEV_SERVER_STUDY_VERSION) !==
    (declaresDevServer(study.configuration) && !hasViteServerStop)
  )
    throw new Error('Only a study of format 29 keeps a devServer.')
}

/** Validates sealed configured facts for archive and recording readers without requiring current files or granting runtime authority. @example validateConfiguredStudyEvidence(study, workspaceKey) // rejects altered source or pause */
export function validateConfiguredStudyEvidence(
  study: Omit<ConfiguredStudy, 'captures'>,
  workspaceKey: string,
): void {
  const configuration = study.configuration
  assertFormatOfDeclaration(study)
  assertTypedCharacters(study)
  // A new save is the current format of its kind: format 7 or 8 for a version 3 configuration (studyFormatOfConfiguration), the recorded-location format for versions 1 and 2; an older archive keeps the format its configuration implied when it was saved.
  // Formats 28 to 32 are judged by their base format; formats 28 and 31 hold any configuration version, formats 7 to 27, 29, 30 and 32 hold version 3 only.
  if (
    configuration.version === OPERATIONS_CONFIG_VERSION
      ? !isReadableStudyFormatOfConfiguration(
          baseStudyFormatOf(study),
          configuration,
        )
      : isOperationsStudyFormat(study.version) ||
        (baseStudyFormatOf(study) !== RECORDED_LOCATION_STUDY_VERSION &&
          study.version !== legacyStudyFormatOfConfiguration(configuration))
  )
    throw new Error('Configured archive and intent versions disagree.')
  assertNoFormat28FieldsBelow28(study)
  // Library facts exist exactly in a format 16, 17 or 18 study, whose configuration declares the library they describe.
  // Format 21 (a press) keeps the library facts exactly when the format of its configuration without the press does.
  const rulesVersion = studyRulesVersionOf(study)
  if (
    studyHoldsLibraryFacts(rulesVersion, configuration) !==
    (study.library !== undefined)
  )
    throw new Error('Configured library facts and study format disagree.')
  if (
    study.library !== undefined &&
    configuration.version === OPERATIONS_CONFIG_VERSION &&
    configuration.library?.packageRoot !== study.library.packageRoot
  )
    throw new Error('Configured library facts name another library folder.')
  if (
    study.workspaceKey !== workspaceKey ||
    study.id !== `${study.instanceId}_${study.runId}`
  )
    throw new Error('Configured study belongs to a different workspace or run.')
  if (sha256(JSON.stringify(configuration)) !== study.configurationHash)
    throw new Error('Configured study intent changed.')
  const descriptor = study.descriptor
  // Preparation failures remain representable without inventing a successfully bound article/source.
  if (
    !descriptor &&
    (study.observations.length ||
      study.operation ||
      study.finalOutcome === 'demonstrated')
  )
    throw new Error('Configured evidence has no bound descriptor.')
  if (descriptor) assertConfiguredDescriptor(configuration, descriptor)
  const stops = configuredStops(configuration)
  if (study.observations.length > stops.length)
    throw new Error('Configured observations exceed the declared stops.')
  // Format 8 matches observations to stops by `declaredIndex`; format 7 and earlier by position and carry no execution fields.
  assertObservationFormatFields(study, stops)
  assertUnmetDeclarations(study)
  // A version 3 study keeps one record per declared operation; every operation's pauses and result are checked against it.
  validateOperationRecords(study)
  const continuedIndex = study.observations.findIndex(
    (observation) =>
      JSON.stringify(observation.pause) ===
      JSON.stringify(study.operation?.continuedPause),
  )
  const sessionOwners = new Map<string, string>(),
    participantSessions = new Map<string, string>(),
    generations = new Map<string, number>(),
    seenInterpretationIds = new Set<string>()
  // A study of this format carries the receipt on every observation; one saved by 0.2.27 or older carries none (the legacy rule of isSavedBindingReceiptAtStop).
  const studyHasBindingReceipts = study.observations.some(
    (observation) => observation.source.binding !== undefined,
  )
  for (const [index, observation] of study.observations.entries()) {
    const stop = stopOfObservation(study.observations, stops, index)!,
      previous = study.observations[index - 1]
    if (
      observation.participant !== stop.participant ||
      observation.capturePhase !== `paused-${stop.participant}`
    )
      throw new Error(
        'Configured observation changed its declared participant or phase.',
      )
    const session = observation.pause.sessionId,
      participant = observation.participant
    if (
      (previous && previous.elapsedMs > observation.elapsedMs) ||
      (generations.get(session) ?? 0) >= observation.pause.generation
    )
      throw new Error(
        'Configured observations changed their ordered pause identities.',
      )
    if (
      (sessionOwners.has(session) &&
        sessionOwners.get(session) !== participant) ||
      (participantSessions.has(participant) &&
        participantSessions.get(participant) !== session)
    )
      throw new Error(
        'Configured participant changed its owned debugger session.',
      )
    sessionOwners.set(session, participant)
    participantSessions.set(participant, session)
    generations.set(session, observation.pause.generation)
    // A format 8 stop with `afterOperation: 0` pauses the entry load, before any operation is sent.
    const isEntryRenderStop =
      usesServerRenderEvidence(study) && afterOperationOf(stop) === 0
    if (!study.operation?.inputDispatched && !isEntryRenderStop)
      throw new Error('Configured observation has no dispatched operation.')
    if (
      observation.itemId !== descriptor?.itemId ||
      observation.id !==
        `${observation.pause.sessionId}:${observation.pause.generation}` ||
      observation.snapshotUri !==
        `codebook://${study.instanceId}/runs/${study.runId}/snapshots/${encodeURIComponent(observation.id)}`
    )
      throw new Error('Configured observation identity changed.')
    const source = descriptor.sources.find(
      (source) => source.path === stop.source.path,
    )
    if (
      !source ||
      observation.source.text !== source.text ||
      observation.source.hash !== source.hash ||
      // The debugger chooses the position: another column of the declared line, or a later line within the stop's citation. A position other than the declared one is kept only when the saved native top frame confirms it, which the debugger check below requires.
      !isSavedSourceAtStop(
        observation.source,
        Boolean(observation.debugger),
        stop.source,
        descriptor.anchors[stop.anchorIndex],
      ) ||
      // A moved position must still be a place of the cited text, as a declared one must: a column past its line's end names nothing.
      observation.source.column >
        (source.text.split(/\r\n|\r|\n/)[observation.source.line - 1]?.length ??
          -1) +
          1
    )
      throw new Error(
        'Configured observation source differs from its sealed definition.',
      )
    if (
      !isSavedBindingReceiptAtStop(
        observation.source,
        stop.source.line,
        studyHasBindingReceipts,
      )
    )
      throw new Error(
        'Configured observation binding receipt is missing or differs from its declared and observed lines.',
      )
    if (
      isCrossRuntimeStudy(study) &&
      study.finalOutcome === 'demonstrated' &&
      !observation.debugger
    )
      throw new Error(
        'Completed cross-runtime history lacks native debugger state.',
      )
    if (observation.debugger) {
      const top = observation.debugger.frames[0]
      if (
        !top?.source ||
        top.source.text !== source.text ||
        top.source.hash !== source.hash ||
        top.source.name !== stop.source.path ||
        top.line !== observation.source.line ||
        top.column !== observation.source.column
      )
        throw new Error(
          'Historical debugger differs from its verified source stop.',
        )
      for (const frame of observation.debugger.frames)
        if (frame.source && sha256(frame.source.text) !== frame.source.hash)
          throw new Error('Historical debugger source hash changed.')
    }
    assertObservationFactsAndInterpretations(
      study,
      observation,
      stop,
      index,
      continuedIndex,
      seenInterpretationIds,
    )
  }
  // Reloaded learning material cannot introduce links to a foreign run or changed captured source.
  if (study.learningSummary) {
    if (
      !study.observations.some((observation) =>
        observation.interpretations.some(
          (value) =>
            value.id === study.learningSummary!.explanationId &&
            value.createdAt === study.learningSummary!.createdAt,
        ),
      )
    )
      throw new Error('Learning summary has no committed explanation.')
    for (const step of study.learningSummary.content.steps) {
      const reference = step.reference
      if (!reference) continue
      if ('snapshotUri' in reference) {
        if (
          !study.observations.some(
            (observation) =>
              observation.snapshotUri === reference.snapshotUri &&
              observation.source.hash === reference.sourceHash,
          )
        )
          throw new Error('Learning summary source reference changed.')
        continue
      }
      if (
        step.evidence !== 'observed' ||
        reference.configurationHash !== study.configurationHash ||
        !isResultReferable(study) ||
        !hasObservedOperationResult(study.operation)
      )
        throw new Error(
          'Learning summary result lacks verified terminal evidence.',
        )
    }
  }
  const operation = study.operation,
    observation = study.observations.find(
      (value) =>
        JSON.stringify(value.pause) ===
        JSON.stringify(study.operation?.continuedPause),
    )
  if (operation?.inputAcknowledged && !operation.inputDispatched)
    throw new Error('Configured input acknowledgement precedes dispatch.')
  if (
    operation?.continuedPause &&
    (!observation ||
      JSON.stringify(operation.continuedPause) !==
        JSON.stringify(observation.pause))
  )
    throw new Error('Configured continuation differs from the captured pause.')
  // Only the synthetic record of a run that declares no operation stands without an acknowledged input: it dispatched none.
  const isEntryOnlyRecord =
    operation?.key === ENTRY_LOAD_OPERATION_KEY &&
    !operation.inputDispatched &&
    configuration.version === OPERATIONS_CONFIG_VERSION &&
    declaredOperationsOf(configuration).length === 0
  // A stop its operation did not reach owes no observation, and a run that reached none was never continued.
  const owedObservations = stops.length - (study.stopsNotReached?.length ?? 0)
  if (
    operation?.afterVerified &&
    ((!operation.inputAcknowledged && !isEntryOnlyRecord) ||
      (!operation.continuedPause && owedObservations > 0) ||
      study.observations.length !== owedObservations ||
      observation !== study.observations.at(-1))
  )
    throw new Error(
      'Configured after verification lacks confirmed input and continuation.',
    )
  if (
    study.finalOutcome === 'demonstrated' &&
    (!study.terminal ||
      !operation?.afterVerified ||
      study.observations.length !== stops.length)
  )
    throw new Error('Configured completed study is missing required evidence.')
}
