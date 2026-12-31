import type { ConfiguredStudy } from '../configuredStudySchemas'
import { OPERATIONS_CONFIG_VERSION } from '../constants'

import { afterOperationOf } from './afterOperationOf'
import { configuredStops } from './configuredStops'
import { declaredOperationsOf } from './declaredOperationsOf'
import { mayHoldUnmetDeclarations } from './mayHoldUnmetDeclarations'
import { operationMomentOf } from './operationMomentOf'
import {
  studyFormatOfConfiguration,
  usesServerRenderEvidence,
} from './studyFormatOfConfiguration'
import { unreadRequiredInspections } from './unreadRequiredInspections'

/** What the format 31 rules read of a study. */
type UnmetSubject = Pick<
  ConfiguredStudy,
  | 'configuration'
  | 'observations'
  | 'operations'
  | 'stopsNotReached'
  | 'learningSummary'
> & {
  /** The run's outcome, as a live run or a saved study words it. */
  finalOutcome: string
}

/**
 * Says whether a declared stop's required value is missing from one of the study's observations.
 * @param study - The study, or one being written.
 * @returns `true` when at least one observation lists a required inspection of its stop as unavailable.
 * @example hasUnreadRequiredValue(study) // => true for a stop whose required value was a getter
 */
function hasUnreadRequiredValue(
  study: Pick<UnmetSubject, 'configuration' | 'observations'>,
): boolean {
  const stops = configuredStops(study.configuration)
  return study.observations.some((observation, position) => {
    const stop = stops[observation.declaredIndex ?? position]
    return (
      stop !== undefined &&
      unreadRequiredInspections(observation, stop.inspections).length > 0
    )
  })
}

/**
 * Says whether a study holds something the run declared and did not get: a required value, a stop its operation did not reach, or an operation's own `after`.
 * Why it exists: such a run went to its end and shows what it observed, but its outcome is at most `partial`. Called by {@link holdsUnmetDeclarations} and {@link assertUnmetDeclarations}.
 * @param study - The study, or one being written.
 * @returns `true` when one of the three is there.
 * @example lacksDeclaredEvidence({ ...study, stopsNotReached: [{ declaredIndex: 3, reason: '…' }] }) // => true
 */
function lacksDeclaredEvidence(
  study: Omit<UnmetSubject, 'finalOutcome' | 'learningSummary'>,
): boolean {
  return (
    Boolean(study.stopsNotReached?.length) ||
    Boolean(study.operations?.some((record) => record.afterNotMet)) ||
    hasUnreadRequiredValue(study)
  )
}

/**
 * Says whether the summary of a `partial` run cites the run's result, which only format 31 allows ({@link isResultReferable}).
 * @param study - The study, or one being written.
 * @returns `true` for a run that lacks a picture or anything else and whose summary ends at its verified result.
 * @example citesPartialResult({ ...study, finalOutcome: 'partial' }) // => true when a step of its summary names the terminal reference
 */
function citesPartialResult(
  study: Pick<UnmetSubject, 'finalOutcome' | 'learningSummary'>,
): boolean {
  return (
    study.finalOutcome === 'partial' &&
    Boolean(
      study.learningSummary?.content.steps.some(
        ({ reference }) => reference && 'kind' in reference,
      ),
    )
  )
}

/**
 * Says whether the stops of a run paused in another order than they were declared, and only format 31 can say so: a study with stops of the page alone finds the stop of an observation by its position, while one with a server stop names it anyway.
 * Why it exists: the stops of one operation pause in the order in which their lines run. Called by {@link holdsUnmetDeclarations}.
 * @param study - The study, or one being written, its observations with their `declaredIndex`.
 * @returns `true` when an observation of such a study stands at another position than its stop.
 * @example pausesOutOfDeclaredOrder({ configuration, observations: [{ ...observation, declaredIndex: 1 }] }) // => true
 */
function pausesOutOfDeclaredOrder({
  configuration,
  observations,
}: Pick<UnmetSubject, 'configuration' | 'observations'>): boolean {
  const namesStops = usesServerRenderEvidence({
    version: studyFormatOfConfiguration(configuration),
    configuration,
  })
  return (
    !namesStops &&
    observations.some(
      ({ declaredIndex }, position) =>
        declaredIndex !== undefined && declaredIndex !== position,
    )
  )
}

/**
 * Says whether a study is written as format 31: it lacks something the run declared, its stops paused in another order than the declared one ({@link pausesOutOfDeclaredOrder}), it holds a value a proxy reported (`reportedByProxy`) or an operation sent to a corrected selector, or its summary cites the result of a run that is partial for another reason, such as a missing picture.
 * Called by {@link projectCapturedStudy} for {@link studyFormatOfEvidence}.
 * @param study - The study being written, its observations with their `declaredIndex`.
 * @returns `true` for a study only format 31 keeps.
 * @example holdsUnmetDeclarations({ configuration, finalOutcome: 'partial', observations: [], operations: [{ ...record, afterNotMet: '…' }] }) // => true
 */
export function holdsUnmetDeclarations(study: UnmetSubject): boolean {
  return (
    lacksDeclaredEvidence(study) ||
    pausesOutOfDeclaredOrder(study) ||
    citesPartialResult(study) ||
    Boolean(study.operations?.some((record) => record.correctedSelector)) ||
    study.observations.some(
      (observation) => observation.reportedByProxy !== undefined,
    )
  )
}

/**
 * Checks what `reportedByProxy` names: inspections of the observation's own stop, each once, whose value the observation holds.
 * @param study - The saved study.
 * @throws When an index is not declared, repeated, or names a value the observation lacks.
 * @example assertReportedByProxy(study) // throws 'Configured observation names a proxy value it does not hold.'
 */
function assertReportedByProxy(
  study: Pick<UnmetSubject, 'configuration' | 'observations'>,
): void {
  const stops = configuredStops(study.configuration)
  for (const [position, observation] of study.observations.entries()) {
    const indexes = observation.reportedByProxy ?? []
    const inspections =
      stops[observation.declaredIndex ?? position]?.inspections ?? []
    const holdsEach = indexes.every((index) => {
      const inspection = inspections[index]
      return (
        inspection !== undefined &&
        (`${inspection.mode}:${inspection.path}` in observation.values ||
          `inspection:${index}` in observation.values)
      )
    })
    if (!holdsEach || new Set(indexes).size !== indexes.length)
      throw new Error(
        'Configured observation names a proxy value it does not hold.',
      )
  }
}

/**
 * Says whether the run can have given a stop up: it does so while the page loads for a stop of the entry load, while the stop's operation is under way, or before its input, when the debugger cannot place the stop ({@link operationMomentOf}).
 * @param stop - The declared stop, if the index names one.
 * @param operations - The study's operation records.
 * @returns `false` for an unknown stop, one of a run without operations' order (versions 1 and 2) and one whose operation's turn never came.
 * @example hasHadItsTurn({ afterOperation: 2 }, records) // => true once operation 1 is done
 */
function hasHadItsTurn(
  stop: Parameters<typeof afterOperationOf>[0] | undefined,
  operations: UnmetSubject['operations'],
): boolean {
  const operation = stop && afterOperationOf(stop)
  if (operation === undefined) return false
  return operation === 0 || operationMomentOf(operations, operation) !== 'ahead'
}

/**
 * Checks the stops a study says were not reached: each is declared for the entry load or after an operation whose turn came, is named once, and has no observation.
 * @param study - The saved study.
 * @throws When an entry contradicts the configuration, the operations or the observations.
 * @example assertStopsNotReached(study) // throws 'Configured stop is both observed and not reached.'
 */
function assertStopsNotReached(study: UnmetSubject): void {
  const stops = configuredStops(study.configuration)
  const observed = new Set(
    study.observations.map(({ declaredIndex }) => declaredIndex),
  )
  const seen = new Set<number>()
  for (const { declaredIndex } of study.stopsNotReached ?? []) {
    if (!hasHadItsTurn(stops[declaredIndex], study.operations))
      throw new Error(
        'Configured stop that was not reached follows an operation whose turn never came.',
      )
    if (observed.has(declaredIndex) || seen.has(declaredIndex))
      throw new Error('Configured stop is both observed and not reached.')
    seen.add(declaredIndex)
  }
}

/**
 * Says whether an operation record may keep an unmet `after`: once the browser acknowledged the input ({@link operationMomentOf}), an operation before the last whose declared `after` was not verified, or the last one of a run whose result was not verified.
 * @param record - The saved record.
 * @param operations - The declared operations.
 * @param isResultVerified - Whether the run's result conditions held.
 * @returns `true` for a record the run can have gone on from, or ended with, be it completed, stopped or failed.
 * @example mayLackAfter({ ...record, index: 1, ack: 'yes', effect: 'dispatched' }, operations, true) // => true
 */
function mayLackAfter(
  record: NonNullable<UnmetSubject['operations']>[number],
  operations: ReturnType<typeof declaredOperationsOf>,
  isResultVerified: boolean,
): boolean {
  // The last operation takes the run's result conditions as its own; its own after may have held before them.
  if (record.index === operations.length) return !isResultVerified
  return (
    record.effect !== 'after-verified' &&
    Boolean(operations[record.index - 1]?.after)
  )
}

/**
 * Checks the operations whose `after` did not hold ({@link mayLackAfter}): a run that verified its result keeps no such reason on its last operation.
 * @param study - The saved study.
 * @throws When the reason stands on another operation.
 * @example assertAftersNotMet(study) // throws 'Operation 2 keeps an unmet after it cannot have.'
 */
function assertAftersNotMet(
  study: UnmetSubject & Pick<ConfiguredStudy, 'operation'>,
): void {
  const operations =
    study.configuration.version === OPERATIONS_CONFIG_VERSION
      ? declaredOperationsOf(study.configuration)
      : []
  const isResultVerified = Boolean(study.operation?.afterVerified)
  for (const record of study.operations ?? []) {
    if (record.afterNotMet === undefined) continue
    const isAcknowledged =
      operationMomentOf(study.operations, record.index) === 'acknowledged'
    if (!isAcknowledged || !mayLackAfter(record, operations, isResultVerified))
      throw new Error(
        `Operation ${record.index} keeps an unmet after it cannot have.`,
      )
  }
}

/**
 * Pairs formats 31 to 35 with the facts only they keep, and checks them: a study of another format holds none of their fields, one of these four carries `declaredIndex` on every observation and never claims a complete outcome while something declared is missing.
 * It may hold none of the facts: a study takes format 31 with the first of them and keeps the format, also when that one is taken back (a corrected selector that was refused too, a summary that no longer cites the result).
 * An older study that ended at a stop whose required value was unavailable keeps its own format: that run did not go on.
 * Called by {@link validateConfiguredStudyEvidence}.
 * @param study - The saved study, without its images.
 * @throws When a field sits in another format, a fact contradicts the run, or the outcome claims more than the study holds.
 * @example assertUnmetDeclarations({ ...study, version: 26, stopsNotReached: [{ declaredIndex: 1, reason: '…' }] }) // throws 'Only a study of format 31 keeps what a run did not get.'
 */
export function assertUnmetDeclarations(
  study: UnmetSubject & Pick<ConfiguredStudy, 'version' | 'operation'>,
): void {
  if (!mayHoldUnmetDeclarations(study.version)) {
    const holdsField =
      study.stopsNotReached !== undefined ||
      study.operations?.some(
        (record) =>
          record.afterNotMet !== undefined ||
          record.correctedSelector !== undefined,
      ) ||
      study.observations.some(
        (observation) => observation.reportedByProxy !== undefined,
      )
    if (holdsField)
      throw new Error('Only a study of format 31 keeps what a run did not get.')
    return
  }
  if (
    study.observations.some(({ declaredIndex }) => declaredIndex === undefined)
  )
    throw new Error(
      `Configured observation of format ${study.version} lacks declaredIndex.`,
    )
  if (study.finalOutcome === 'demonstrated' && lacksDeclaredEvidence(study))
    throw new Error('Configured completed study is missing required evidence.')
  assertReportedByProxy(study)
  assertStopsNotReached(study)
  assertAftersNotMet(study)
}
