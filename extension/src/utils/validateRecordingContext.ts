import { CROSS_RUNTIME_RECORDING_VERSION } from '../constants'
import {
  retainedRecordingContextSchema,
  type RecordingContext,
} from '../recordingSchemas'

import { describeStudy } from './describeStudy'
import { assertNoFormat28FieldsBelow28 } from './format28Fields'
import { isCrossRuntimeStudy } from './isCrossRuntimeStudy'
import { recordingOperationOf } from './recordingOperationOf'
import { validateConfiguredStudyEvidence } from './validateConfiguredStudyEvidence'

/** Rejects mismatched identities, source hashes and impossible availability before recording context reaches playback. @example validateRecordingContext(value, key).studyId */
export function validateRecordingContext(
  value: unknown,
  workspaceKey: string,
): RecordingContext {
  const context = retainedRecordingContextSchema.parse(value),
    study = context.study
  validateConfiguredStudyEvidence(study, workspaceKey)
  assertNoFormat28FieldsBelow28(study, context.phases)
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
  const intervals = context.pausedIntervals ?? []
  if (
    new Set(intervals.map((interval) => interval.snapshotId)).size !==
    intervals.length
  )
    throw new Error('Recording context repeats a historical pause interval.')
  for (const interval of intervals) {
    const observation = study.observations.find(
      (value) => value.id === interval.snapshotId,
    )
    if (!observation?.debugger || observation.elapsedMs !== interval.startMs)
      throw new Error(
        'Recorded pause interval differs from its historical observation.',
      )
  }
  const interpretations = study.observations.flatMap((observation) =>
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
    if (
      phase.snapshotId &&
      (!observation || observation.capturePhase !== phase.phase)
    )
      throw new Error('Recording phase points to another observation.')
    if (
      phase.pixelsMs !== undefined &&
      (!phase.hash ||
        phase.requestedMs === undefined ||
        phase.requestedMs > phase.pixelsMs)
    )
      throw new Error('Recording pixels lack their earlier request.')
    if (
      phase.pauseVerifiedMs !== undefined &&
      (!observation ||
        phase.pixelsMs === undefined ||
        phase.pauseVerifiedMs < Math.max(phase.pixelsMs, observation.elapsedMs))
    )
      throw new Error('Pause confirmation precedes its pixels or observation.')
    if (
      phase.hashRedacted === true &&
      (phase.hash !== undefined ||
        phase.pixelsMs !== undefined ||
        phase.pauseVerifiedMs !== undefined ||
        phase.rendererConfirmedMs !== undefined)
    )
      throw new Error(
        'Hash-redacted recording phase cannot retain hash or pixel timestamps.',
      )
    if (
      phase.rendererConfirmedMs !== undefined &&
      (phase.pixelsMs === undefined ||
        phase.rendererConfirmedMs < phase.pixelsMs)
    )
      throw new Error('Renderer confirmation precedes its pixels.')
  }
  for (const step of study.learningSummary?.content.steps ?? []) {
    const reference = step.reference
    if (!reference) continue
    if ('captureHash' in reference) {
      if (
        !context.phases.some(
          (phase) =>
            phase.phase === 'after' &&
            phase.rendererConfirmedMs !== undefined &&
            phase.hash === reference.captureHash,
        )
      )
        throw new Error(
          'Learning summary result frame changed or lacks renderer confirmation.',
        )
      continue
    }
    if (
      'captureHashRedacted' in reference &&
      !context.phases.some(
        (phase) =>
          phase.phase === 'after' &&
          (phase.hashRedacted === true ||
            phase.rendererConfirmedMs !== undefined),
      )
    )
      throw new Error(
        'Learning summary result frame changed or lacks renderer confirmation.',
      )
  }
  return context
}
