import type {
  ConfiguredDescriptor,
  ConfiguredObservation,
  ConfiguredStudy,
} from '../configuredStudySchemas'
import {
  ENTRY_LOAD_OPERATION_KEY,
  DEV_SERVER_STUDY_VERSION,
  LARAVEL_STUDY_VERSION,
  OPERATIONS_CONFIG_VERSION,
  RECORDED_LOCATION_STUDY_VERSION,
  REDACTION_MASK,
  REPOSITORY_CAPTURED_TYPES,
  VIEWPORT_STUDY_VERSION,
  VITE_SERVER_STUDY_VERSION,
} from '../constants'
import type { DebugSessionId, WorkspaceKey } from '../domainTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { afterOperationOf } from './afterOperationOf'
import { assertConfiguredDescriptor } from './assertConfiguredDescriptor'
import { assertGuardedVisitFields } from './assertGuardedVisitFields'
import { assertObservationFormatFields } from './assertObservationFormatFields'
import { assertObservedPages } from './assertObservedPages'
import { assertTypedCharacters } from './assertTypedCharacters'
import { type ConfiguredStop, configuredStops } from './configuredStops'
import { declaredOperationsOf } from './declaredOperationsOf'
import { declaresDevServer } from './declaresDevServer'
import { declaresLaravelPage } from './declaresLaravelPage'
import { declaresSeveralPages } from './declaresSeveralPages'
import { declaresViewport } from './declaresViewport'
import { declaresViteServerStop } from './declaresViteServerStop'
import {
  assertNoFormat28FieldsBelow28,
  mayHoldFormat28Fields,
  resolveCitedFact,
  resolveObservationInspections,
} from './format28Fields'
import { formatBesideViewport } from './formatBesideViewport'
import { hasObservedOperationResult } from './hasObservedOperationResult'
import { isCrossRuntimeStudy } from './isCrossRuntimeStudy'
import { isPhpObservedSource } from './isPhpObservedSource'
import { isResultReferable } from './isResultReferable'
import { isSavedBindingReceiptAtStop } from './isSavedBindingReceiptAtStop'
import { isSavedSourceAtStop } from './isSavedSourceAtStop'
import { isSeveralPagesFormat } from './isSeveralPagesFormat'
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

/** Says whether a captured value for a `type:` inspection is an allowed JS type string (or Format 28 `[masked]`); a pause in PHP names PHP's own types, the class of an object among them. */
function isValidCapturedTypeValue(
  capturedValue: ConfiguredObservation['values'][string] | undefined,
  { allowFormat28, isPhp }: CaptureRules,
): boolean {
  if (allowFormat28 && capturedValue === REDACTION_MASK) return true
  if (isPhp) return typeof capturedValue === 'string' && capturedValue !== ''
  return REPOSITORY_CAPTURED_TYPES.some((type) => type === capturedValue)
}

/** By which rules the captured facts of one observation are judged. */
type CaptureRules = {
  /** Whether the study may hold the redaction fields of format 28. */
  allowFormat28: boolean
  /** Whether the pause stands in PHP. */
  isPhp: boolean
}

/** Validates one declared stop inspection against its resolved captured/unavailable observation maps. */
function assertDeclaredInspectionResult(
  inspection: ConfiguredStop['inspections'][number],
  values: ReadonlyMap<string, ConfiguredObservation['values'][string]>,
  unavailable: ReadonlyMap<string, string>,
  rules: CaptureRules,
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
    !isValidCapturedTypeValue(values.get(path), rules)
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
  stop: ConfiguredStop,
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
      { allowFormat28, isPhp: isPhpObservedSource(observation.source) },
      requiresFacts,
    )
  return values
}

/** Validates interpretation identities and cited facts of one observation against its resolved captured values. */
function assertObservationInterpretations(
  observation: ConfiguredObservation,
  stop: ConfiguredStop,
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
  stop: ConfiguredStop,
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
 * Refuses a study whose format and configuration do not belong together: format 36 is written exactly for a configuration that declares the size of its page, beside which the other rules hold as without it ({@link formatBesideViewport}); format 33 is written exactly for a page of a Laravel application, whatever else the study holds; of the others format 30 is written exactly for a configuration with a stop in the Vite dev server's process, and format 29 exactly for every other one that declares `devServer`, whatever else the study holds.
 * Called by {@link validateConfiguredStudyEvidence}.
 * @throws When the study holds such a declaration under another format, or the format without the declaration.
 * @example assertFormatOfDeclaration(study) // throws for a format 29 study with a server stop of a Vite dev server
 */
function assertFormatOfDeclaration(
  study: Pick<ConfiguredStudy, 'version' | 'configuration'>,
): void {
  if (
    (study.version === VIEWPORT_STUDY_VERSION) !==
    declaresViewport(study.configuration)
  )
    throw new Error('Only a study of format 36 keeps a declared page size.')
  const version = formatBesideViewport(study)
  const isLaravelStudy = version === LARAVEL_STUDY_VERSION
  if (isLaravelStudy !== declaresLaravelPage(study.configuration))
    throw new Error('Only a study of format 33 keeps a laravel-dev run.')
  if (
    isSeveralPagesFormat(version) !== declaresSeveralPages(study.configuration)
  )
    throw new Error(
      'Only a study of format 34 or 35 keeps a run over several pages or with more than eight operations.',
    )
  // Format 32 (a typed text) and format 31 (what a run went on without) win over both, whatever else the configuration declares.
  if (mayHoldUnmetDeclarations(version)) return
  const hasViteServerStop = declaresViteServerStop(study.configuration)
  if ((version === VITE_SERVER_STUDY_VERSION) !== hasViteServerStop)
    throw new Error(
      'Only a study of format 30 keeps a server stop of a Vite dev server.',
    )
  if (
    (version === DEV_SERVER_STUDY_VERSION) !==
    (declaresDevServer(study.configuration) && !hasViteServerStop)
  )
    throw new Error('Only a study of format 29 keeps a devServer.')
}

/**
 * Refuses a study whose configuration version does not belong to its format; called by {@link validateConfiguredStudyEvidence}.
 * A new save is the current format of its kind: format 7 or 8 for a version 3 configuration (studyFormatOfConfiguration), the recorded-location format for versions 1 and 2; an older archive keeps the format its configuration implied when it was saved.
 * Formats 28 to 36 are judged by their base format; formats 28 and 31 hold any configuration version, formats 7 to 27, 29, 30 and 32 to 36 hold version 3 only.
 * @param study - The saved study.
 * @throws When no Codebook wrote this format for this configuration.
 * @example assertFormatOfConfiguration({ ...study, version: 7 }) // throws for a version 1 configuration
 */
function assertFormatOfConfiguration(
  study: Omit<ConfiguredStudy, 'captures'>,
): void {
  const { configuration } = study
  const baseFormat = baseStudyFormatOf(study)
  const isWrittenForConfiguration =
    configuration.version === OPERATIONS_CONFIG_VERSION
      ? isReadableStudyFormatOfConfiguration(baseFormat, configuration)
      : !isOperationsStudyFormat(study.version) &&
        (baseFormat === RECORDED_LOCATION_STUDY_VERSION ||
          study.version === legacyStudyFormatOfConfiguration(configuration))
  if (!isWrittenForConfiguration)
    throw new Error('Configured archive and intent versions disagree.')
}

/**
 * Refuses library facts without the library declaration they describe, and the other way round; called by {@link validateConfiguredStudyEvidence}.
 * Library facts exist exactly in a format 16, 17 or 18 study, whose configuration declares the library. Format 21 (a press) keeps them exactly when the format of its configuration without the press does.
 * @param study - The saved study.
 * @throws When the facts and the format disagree, or the facts name another library folder.
 * @example assertLibraryFacts({ ...study, library: undefined }) // throws 'Configured library facts and study format disagree.' for a format 16 study
 */
function assertLibraryFacts(study: Omit<ConfiguredStudy, 'captures'>): void {
  const { configuration, library } = study
  if (
    studyHoldsLibraryFacts(studyRulesVersionOf(study), configuration) !==
    (library !== undefined)
  )
    throw new Error('Configured library facts and study format disagree.')
  if (
    library !== undefined &&
    configuration.version === OPERATIONS_CONFIG_VERSION &&
    configuration.library?.packageRoot !== library.packageRoot
  )
    throw new Error('Configured library facts name another library folder.')
}

/**
 * The debugger sessions of a study while its pauses are read in order: each session belongs to one participant, and its pauses count upwards.
 * Created by {@link assertObservations} for one study.
 * @example new PauseSessions().accept(study.observations[0], undefined) // the first pause is always in order
 */
class PauseSessions {
  private readonly owners = new Map<DebugSessionId, string>()
  private readonly sessionOfParticipant = new Map<string, string>()
  private readonly generations = new Map<DebugSessionId, number>()

  /**
   * Takes the next pause of the study.
   * @param observation - The pause.
   * @param previous - The pause before it, of any participant.
   * @throws When it lies before an earlier one, or its participant or session changed.
   * @example sessions.accept(observation, observation) // throws 'Configured observations changed their ordered pause identities.'
   */
  accept(
    { participant, elapsedMs, pause }: ConfiguredObservation,
    previous: ConfiguredObservation | undefined,
  ): void {
    const { sessionId, generation } = pause
    if (
      (previous && previous.elapsedMs > elapsedMs) ||
      (this.generations.get(sessionId) ?? 0) >= generation
    )
      throw new Error(
        'Configured observations changed their ordered pause identities.',
      )
    // A session or a participant seen for the first time takes the other as its own.
    const owner = this.owners.get(sessionId) ?? participant,
      ownSession = this.sessionOfParticipant.get(participant) ?? sessionId
    if (owner !== participant || ownSession !== sessionId)
      throw new Error(
        'Configured participant changed its owned debugger session.',
      )
    this.owners.set(sessionId, participant)
    this.sessionOfParticipant.set(participant, sessionId)
    this.generations.set(sessionId, generation)
  }
}

/**
 * Refuses an observation that is not one of this run's own article and pause; called by {@link assertObservations}.
 * @param study - The saved study.
 * @param descriptor - Its bound article.
 * @param observation - The observation.
 * @throws When its learning item, its id or its address differ from what the run gave it.
 * @example assertObservationIdentity(study, descriptor, { ...observation, itemId: 'other' }) // throws 'Configured observation identity changed.'
 */
function assertObservationIdentity(
  study: Omit<ConfiguredStudy, 'captures'>,
  descriptor: ConfiguredDescriptor,
  observation: ConfiguredObservation,
): void {
  const { id, itemId, pause, snapshotUri } = observation
  if (
    itemId !== descriptor.itemId ||
    id !== `${pause.sessionId}:${pause.generation}` ||
    snapshotUri !==
      `codebook://${study.instanceId}/runs/${study.runId}/snapshots/${encodeURIComponent(id)}`
  )
    throw new Error('Configured observation identity changed.')
}

/**
 * Says whether a pause stands where its declared stop may pause. PHP pauses at the declared line itself, whose code it named before the run, and at no column; a module's stop can be moved by the debugger ({@link isSavedSourceAtStop}).
 * Called by {@link sealedSourceOf}.
 * @param observation - The pause.
 * @param stop - The declared stop it answers.
 * @param citation - The cited lines of the stop.
 * @returns `false` for a pause on another line of PHP, and for a module's place that nothing confirms.
 * @example isPlaceOfStop({ source: { language: 'php', line: 34, column: 1, … } }, { source: { line: 33, … }, … }, citation) // => false
 */
function isPlaceOfStop(
  { source, debugger: state }: ConfiguredObservation,
  stop: ConfiguredStop,
  citation: ConfiguredDescriptor['anchors'][number] | undefined,
): boolean {
  if (isPhpObservedSource(source))
    return source.line === stop.source.line && source.column === 1
  return isSavedSourceAtStop(source, Boolean(state), stop.source, citation)
}

/**
 * Gives the copied source a pause stands in, once the pause's own text and place are of it; called by {@link assertObservations}.
 * @param descriptor - The study's bound article.
 * @param observation - The pause.
 * @param stop - The declared stop it answers.
 * @returns The copied source of the stop's path.
 * @throws When the source is not copied, its text or hash differ, or the place is none the stop may have.
 * @example sealedSourceOf(descriptor, observation, stop).path // => 'src/theme.ts'
 */
function sealedSourceOf(
  descriptor: ConfiguredDescriptor,
  observation: ConfiguredObservation,
  stop: ConfiguredStop,
): ConfiguredDescriptor['sources'][number] {
  const source = descriptor.sources.find(
    ({ path }) => path === stop.source.path,
  )
  const pausedLine =
    source?.text.split(/\r\n|\r|\n/)[observation.source.line - 1]
  if (
    !source ||
    observation.source.text !== source.text ||
    observation.source.hash !== source.hash ||
    // The debugger chooses the position: another column of the declared line, or a later line within the stop's citation. A position other than the declared one is kept only when the saved native top frame confirms it, which the debugger check requires.
    !isPlaceOfStop(observation, stop, descriptor.anchors[stop.anchorIndex]) ||
    // A moved position must still be a place of the cited text, as a declared one must: a column past its line's end names nothing.
    pausedLine === undefined ||
    observation.source.column > pausedLine.length + 1
  )
    throw new Error(
      'Configured observation source differs from its sealed definition.',
    )
  return source
}

/**
 * Refuses a saved debugger state that was not taken at the pause it is saved with; called by {@link assertObservations}.
 * @param observation - The pause.
 * @param source - The copied source it stands in ({@link sealedSourceOf}).
 * @throws When the top frame names another source or place, or a frame's source text and hash disagree.
 * @example assertDebuggerAtPause({ ...observation, debugger: { ...state, frames: [] } }, source) // throws 'Historical debugger differs from its verified source stop.'
 */
function assertDebuggerAtPause(
  observation: ConfiguredObservation,
  source: ConfiguredDescriptor['sources'][number],
): void {
  if (!observation.debugger) return
  const { frames } = observation.debugger
  const top = frames[0]
  if (
    !top?.source ||
    top.source.text !== source.text ||
    top.source.hash !== source.hash ||
    top.source.name !== source.path ||
    top.line !== observation.source.line ||
    top.column !== observation.source.column
  )
    throw new Error(
      'Historical debugger differs from its verified source stop.',
    )
  for (const frame of frames)
    if (frame.source && sha256(frame.source.text) !== frame.source.hash)
      throw new Error('Historical debugger source hash changed.')
}

/**
 * Finds the observation whose pause the run's operation continued last; called by {@link assertObservations} and {@link assertOperationReceipts}.
 * @param study - The saved study.
 * @returns Its position; -1 when nothing was continued, or no observation has that pause.
 * @example continuedObservationIndexOf({ ...study, operation: undefined }) // => -1
 */
function continuedObservationIndexOf(
  study: Omit<ConfiguredStudy, 'captures'>,
): number {
  const continuedPause = JSON.stringify(study.operation?.continuedPause)
  return study.observations.findIndex(
    (observation) => JSON.stringify(observation.pause) === continuedPause,
  )
}

/**
 * Refuses a pause in PHP in a study of a format that has none; called by {@link assertObservations}.
 * @param study - The saved study.
 * @param observation - The pause.
 * @throws When a study of another format than 33 holds the source of a PHP pause.
 * @example assertSourceLanguage({ version: 32, configuration }, { source: { …, language: 'php' } }) // throws 'Only a study of format 33 keeps a PHP source.'
 */
function assertSourceLanguage(
  study: Pick<ConfiguredStudy, 'version' | 'configuration'>,
  { source }: Pick<ConfiguredObservation, 'source'>,
): void {
  if (
    isPhpObservedSource(source) &&
    formatBesideViewport(study) !== LARAVEL_STUDY_VERSION
  )
    throw new Error('Only a study of format 33 keeps a PHP source.')
}

/** Refuses a pause whose breakpoint receipt is missing or of another line; PHP runs the cited file itself, so no breakpoint was bound in a module and there is no receipt. Called by {@link assertObservations}. */
function assertBindingReceipt(
  { source }: ConfiguredObservation,
  stop: ConfiguredStop,
  studyHasBindingReceipts: boolean,
): void {
  if (isPhpObservedSource(source)) return
  if (
    !isSavedBindingReceiptAtStop(
      source,
      stop.source.line,
      studyHasBindingReceipts,
    )
  )
    throw new Error(
      'Configured observation binding receipt is missing or differs from its declared and observed lines.',
    )
}

/**
 * Refuses observations that are not the declared stops of this run, in the order it paused, each with its own source, debugger state, values and explanations; called by {@link validateConfiguredStudyEvidence}.
 * @param study - The saved study.
 * @param descriptor - Its bound article.
 * @param stops - The declared stops as {@link configuredStops} gives them.
 * @throws At the first observation that differs from its stop or from what the run could have captured.
 * @example assertObservations(study, descriptor, configuredStops(study.configuration))
 */
function assertObservations(
  study: Omit<ConfiguredStudy, 'captures'>,
  descriptor: ConfiguredDescriptor,
  stops: ConfiguredStop[],
): void {
  const continuedIndex = continuedObservationIndexOf(study)
  const sessions = new PauseSessions(),
    seenInterpretationIds = new Set<string>()
  // A study of this format carries the receipt on every observation; one saved by 0.2.27 or older carries none (the legacy rule of isSavedBindingReceiptAtStop).
  const studyHasBindingReceipts = study.observations.some(
    (observation) => observation.source.binding !== undefined,
  )
  // A completed study whose stops name their participants keeps the native state of every one.
  const needsDebugger =
    isCrossRuntimeStudy(study) && study.finalOutcome === 'demonstrated'
  for (const [index, observation] of study.observations.entries()) {
    const stop = stopOfObservation(study.observations, stops, index)!
    if (
      observation.participant !== stop.participant ||
      observation.capturePhase !== `paused-${stop.participant}`
    )
      throw new Error(
        'Configured observation changed its declared participant or phase.',
      )
    sessions.accept(observation, study.observations[index - 1])
    // A format 8 stop with `afterOperation: 0` pauses the entry load, before any operation is sent.
    const isEntryRenderStop =
      usesServerRenderEvidence(study) && afterOperationOf(stop) === 0
    if (!study.operation?.inputDispatched && !isEntryRenderStop)
      throw new Error('Configured observation has no dispatched operation.')
    assertObservationIdentity(study, descriptor, observation)
    assertSourceLanguage(study, observation)
    const source = sealedSourceOf(descriptor, observation, stop)
    assertBindingReceipt(observation, stop, studyHasBindingReceipts)
    if (needsDebugger && !observation.debugger)
      throw new Error(
        'Completed cross-runtime history lacks native debugger state.',
      )
    assertDebuggerAtPause(observation, source)
    assertObservationFactsAndInterpretations(
      study,
      observation,
      stop,
      index,
      continuedIndex,
      seenInterpretationIds,
    )
  }
}

/**
 * Refuses a learning summary that is no saved explanation of this run or cites what the study does not hold; called by {@link validateConfiguredStudyEvidence}. Reloaded learning material cannot introduce links to a foreign run or changed captured source.
 * @param study - The saved study.
 * @throws When no committed explanation carries it, a cited stop is absent or of another source, or a cited result was not verified.
 * @example assertLearningSummary({ ...study, observations: [] }) // throws 'Learning summary has no committed explanation.' for a study with a summary
 */
function assertLearningSummary(study: Omit<ConfiguredStudy, 'captures'>): void {
  const { learningSummary, observations } = study
  if (!learningSummary) return
  if (
    !observations.some(({ interpretations }) =>
      interpretations.some(
        ({ id, createdAt }) =>
          id === learningSummary.explanationId &&
          createdAt === learningSummary.createdAt,
      ),
    )
  )
    throw new Error('Learning summary has no committed explanation.')
  for (const { evidence, reference } of learningSummary.content.steps) {
    if (!reference) continue
    if ('snapshotUri' in reference) {
      if (
        !observations.some(
          ({ snapshotUri, source }) =>
            snapshotUri === reference.snapshotUri &&
            source.hash === reference.sourceHash,
        )
      )
        throw new Error('Learning summary source reference changed.')
      continue
    }
    if (
      evidence !== 'observed' ||
      reference.configurationHash !== study.configurationHash ||
      !isResultReferable(study) ||
      !hasObservedOperationResult(study.operation)
    )
      throw new Error(
        'Learning summary result lacks verified terminal evidence.',
      )
  }
}

/**
 * Refuses receipts of the run's operation that contradict each other or the captured pauses; called by {@link validateConfiguredStudyEvidence}.
 * @param study - The saved study.
 * @param stopCount - How many stops the run declared.
 * @throws When an acknowledgement has no dispatch, a continuation no captured pause, or a verified result no confirmed input and continuation.
 * @example assertOperationReceipts({ ...study, operation: { ...operation, inputDispatched: false } }, 1) // throws 'Configured input acknowledgement precedes dispatch.'
 */
function assertOperationReceipts(
  study: Omit<ConfiguredStudy, 'captures'>,
  stopCount: number,
): void {
  const { configuration, operation } = study
  if (!operation) return
  if (operation.inputAcknowledged && !operation.inputDispatched)
    throw new Error('Configured input acknowledgement precedes dispatch.')
  const continuedIndex = continuedObservationIndexOf(study)
  if (operation.continuedPause && continuedIndex < 0)
    throw new Error('Configured continuation differs from the captured pause.')
  if (!operation.afterVerified) return
  // Only the synthetic record of a run that declares no operation stands without an acknowledged input: it dispatched none.
  const isEntryOnlyRecord =
    operation.key === ENTRY_LOAD_OPERATION_KEY &&
    !operation.inputDispatched &&
    configuration.version === OPERATIONS_CONFIG_VERSION &&
    declaredOperationsOf(configuration).length === 0
  // A stop its operation did not reach owes no observation, and a run that reached none was never continued.
  const owedObservations = stopCount - (study.stopsNotReached?.length ?? 0)
  if (
    (!operation.inputAcknowledged && !isEntryOnlyRecord) ||
    (!operation.continuedPause && owedObservations > 0) ||
    study.observations.length !== owedObservations ||
    // The last captured stop is the one that was continued.
    continuedIndex !== study.observations.length - 1
  )
    throw new Error(
      'Configured after verification lacks confirmed input and continuation.',
    )
}

/** Validates sealed configured facts for archive and recording readers without requiring current files or granting runtime authority. @example validateConfiguredStudyEvidence(study, workspaceKey) // rejects altered source or pause */
export function validateConfiguredStudyEvidence(
  study: Omit<ConfiguredStudy, 'captures'>,
  workspaceKey: WorkspaceKey,
): void {
  const { configuration, descriptor } = study
  assertFormatOfDeclaration(study)
  assertTypedCharacters(study)
  assertObservedPages(study)
  assertGuardedVisitFields(study)
  assertFormatOfConfiguration(study)
  assertNoFormat28FieldsBelow28(study)
  assertLibraryFacts(study)
  if (
    study.workspaceKey !== workspaceKey ||
    study.id !== `${study.instanceId}_${study.runId}`
  )
    throw new Error('Configured study belongs to a different workspace or run.')
  if (sha256(JSON.stringify(configuration)) !== study.configurationHash)
    throw new Error('Configured study intent changed.')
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
  if (descriptor) assertObservations(study, descriptor, stops)
  assertLearningSummary(study)
  assertOperationReceipts(study, stops.length)
  if (
    study.finalOutcome === 'demonstrated' &&
    (!study.terminal ||
      !study.operation?.afterVerified ||
      study.observations.length !== stops.length)
  )
    throw new Error('Configured completed study is missing required evidence.')
}
