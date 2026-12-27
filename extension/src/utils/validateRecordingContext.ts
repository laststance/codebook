import { CROSS_RUNTIME_RECORDING_VERSION } from '../constants'
import type { WorkspaceKey } from '../domainTypes'
import {
  retainedRecordingContextSchema,
  type RecordingContext,
} from '../recordingSchemas'

import { describeStudy } from './describeStudy'
import { assertRecordingContextFormat28Fields } from './format28Fields'
import { isCrossRuntimeStudy } from './isCrossRuntimeStudy'
import { recordingOperationOf } from './recordingOperationOf'
import { validateConfiguredStudyEvidence } from './validateConfiguredStudyEvidence'

/** What one image phase of a recording context confirms, and when. */
type RecordedPhase = RecordingContext['phases'][number]

/**
 * Refuses a context that is not the one its saved study was recorded with; called by {@link validateRecordingContext} before anything in it is trusted.
 * @param context - The parsed context.
 * @param workspaceKey - The workspace whose library is read.
 * @throws When its format, workspace, study, checkpoint or operations differ from the study's.
 * @example assertContextOfStudy({ ...context, studyId: other }, workspaceKey) // throws 'Recording context belongs to another checkpoint.'
 */
function assertContextOfStudy(
  context: RecordingContext,
  workspaceKey: WorkspaceKey,
): void {
  const { study } = context
  if (
    isCrossRuntimeStudy(study) !==
    (context.version === CROSS_RUNTIME_RECORDING_VERSION)
  )
    throw new Error('Recording context and study format disagree.')
  if (
    context.workspaceKey !== workspaceKey ||
    context.studyId !== study.id ||
    context.materialSignature !== study.materialSignature
  )
    throw new Error('Recording context belongs to another checkpoint.')
  // The context's operations are the study's, on the recording clock; a seek to an operation trusts them.
  const savedOperations = study.operations?.map(recordingOperationOf)
  if (
    JSON.stringify(savedOperations) !==
    JSON.stringify(
      'operations' in context && context.operations
        ? context.operations
        : undefined,
    )
  )
    throw new Error('Recording context operations differ from the study.')
}

/**
 * Refuses a recorded pause that is not the pause of one saved stop with a debugger's state; called by {@link validateRecordingContext}.
 * @param context - The parsed context.
 * @throws When a stop has two intervals, or an interval starts at another time than its stop.
 * @example assertPausedIntervals({ ...context, pausedIntervals: [interval, interval] }) // throws 'Recording context repeats a historical pause interval.'
 */
function assertPausedIntervals(context: RecordingContext): void {
  const intervals = context.pausedIntervals ?? []
  if (
    new Set(intervals.map((interval) => interval.snapshotId)).size !==
    intervals.length
  )
    throw new Error('Recording context repeats a historical pause interval.')
  for (const interval of intervals) {
    const observation = context.study.observations.find(
      (value) => value.id === interval.snapshotId,
    )
    if (!observation?.debugger || observation.elapsedMs !== interval.startMs)
      throw new Error(
        'Recorded pause interval differs from its historical observation.',
      )
  }
}

/**
 * Refuses times at which explanations became available that do not belong to the study's explanations, one each; called by {@link validateRecordingContext}.
 * @param context - The parsed context.
 * @throws When an explanation has no time or two, or its time lies before its stop.
 * @example assertInterpretationTimes({ ...context, interpretationAvailability: [] }) // throws 'Recording context has duplicate or missing interpretation times.'
 */
function assertInterpretationTimes(context: RecordingContext): void {
  const interpretations = context.study.observations.flatMap((observation) =>
    observation.interpretations.map((interpretation) => ({
      observation,
      interpretation,
    })),
  )
  if (
    new Set(interpretations.map((value) => value.interpretation.id)).size !==
      interpretations.length ||
    context.interpretationAvailability.length !== interpretations.length ||
    new Set(context.interpretationAvailability.map((value) => value.id))
      .size !== interpretations.length
  )
    throw new Error(
      'Recording context has duplicate or missing interpretation times.',
    )
  for (const availability of context.interpretationAvailability) {
    const match = interpretations.find(
      (value) =>
        value.interpretation.id === availability.id &&
        value.observation.id === availability.snapshotId,
    )
    if (
      !match ||
      (availability.elapsedMs !== null &&
        availability.elapsedMs < match.observation.elapsedMs)
    )
      throw new Error(
        'Interpretation availability precedes or mismatches its observation.',
      )
  }
}

/**
 * Refuses confirmations of an image phase that come before what they confirm: the request, then its pixels, then the pause and the renderer; called by {@link assertPhases} for each phase.
 * @param phase - The recorded phase.
 * @param pausedAtMs - When the stop of the phase was recorded; `undefined` for a phase of no stop.
 * @throws When a confirmation lacks the earlier one, or lies before it.
 * @example assertPhaseTimes({ phase: 'after', pixelsMs: 900 }, undefined) // throws 'Recording pixels lack their earlier request.'
 */
function assertPhaseTimes(
  phase: RecordedPhase,
  pausedAtMs: number | undefined,
): void {
  const { requestedMs, pixelsMs, pauseVerifiedMs, rendererConfirmedMs } = phase
  if (
    pixelsMs !== undefined &&
    (!phase.hash || requestedMs === undefined || requestedMs > pixelsMs)
  )
    throw new Error('Recording pixels lack their earlier request.')
  if (
    pauseVerifiedMs !== undefined &&
    (pausedAtMs === undefined ||
      pixelsMs === undefined ||
      pauseVerifiedMs < Math.max(pixelsMs, pausedAtMs))
  )
    throw new Error('Pause confirmation precedes its pixels or observation.')
  if (
    rendererConfirmedMs !== undefined &&
    (pixelsMs === undefined || rendererConfirmedMs < pixelsMs)
  )
    throw new Error('Renderer confirmation precedes its pixels.')
}

/**
 * Refuses image phases the study's profile does not have, that name another stop, or whose confirmations are out of order; called by {@link validateRecordingContext}.
 * @param context - The parsed context.
 * @throws When a phase is repeated, foreign or of another stop, or {@link assertPhaseTimes} refuses its times.
 * @example assertPhases({ ...context, phases: [phase, phase] }) // throws 'Recording context repeats a phase.'
 */
function assertPhases(context: RecordingContext): void {
  const { study } = context
  if (
    new Set(
      context.phases.map((value) => `${value.phase}:${value.snapshotId ?? ''}`),
    ).size !== context.phases.length
  )
    throw new Error('Recording context repeats a phase.')
  for (const phase of context.phases) {
    if (
      !describeStudy(study).capturePhases.some(
        (allowed) => allowed === phase.phase,
      )
    )
      throw new Error('Recording context contains a foreign phase.')
    const observation = study.observations.find(
      (value) => value.id === phase.snapshotId,
    )
    if (phase.snapshotId && observation?.capturePhase !== phase.phase)
      throw new Error('Recording phase points to another observation.')
    assertPhaseTimes(phase, observation?.elapsedMs)
  }
}

/**
 * Refuses a learning summary that cites a result picture this recording did not confirm; called by {@link validateRecordingContext}.
 * @param context - The parsed context.
 * @throws When a cited picture is no confirmed frame after the operation; for a picture whose hash is withheld, when no such frame was confirmed or withheld.
 * @example assertCitedResultFrames({ ...context, phases: [] }) // throws 'Learning summary result frame changed or lacks renderer confirmation.' for a summary that cites its result
 */
function assertCitedResultFrames(context: RecordingContext): void {
  const resultPhases = context.phases.filter(({ phase }) => phase === 'after')
  const isConfirmed = (phase: RecordedPhase): boolean =>
    phase.rendererConfirmedMs !== undefined
  for (const { reference } of context.study.learningSummary?.content.steps ??
    []) {
    // A step without a reference, or one that cites a stop, cites no result picture.
    if (!reference || 'snapshotUri' in reference) continue
    const isRecorded =
      'captureHash' in reference
        ? resultPhases.some(
            (phase) =>
              isConfirmed(phase) && phase.hash === reference.captureHash,
          )
        : resultPhases.some(
            (phase) => phase.hashRedacted === true || isConfirmed(phase),
          )
    if (!isRecorded)
      throw new Error(
        'Learning summary result frame changed or lacks renderer confirmation.',
      )
  }
}

/** Rejects mismatched identities, source hashes and impossible availability before recording context reaches playback. @example validateRecordingContext(value, key).studyId */
export function validateRecordingContext(
  value: unknown,
  workspaceKey: WorkspaceKey,
): RecordingContext {
  const context = retainedRecordingContextSchema.parse(value)
  validateConfiguredStudyEvidence(context.study, workspaceKey)
  assertRecordingContextFormat28Fields(context.study, context.phases)
  assertContextOfStudy(context, workspaceKey)
  assertPausedIntervals(context)
  assertInterpretationTimes(context)
  assertPhases(context)
  assertCitedResultFrames(context)
  return context
}
