import { CROSS_RUNTIME_RECORDING_VERSION } from '../constants'
import {
  retainedRecordingContextSchema,
  type RecordingContext,
} from '../recordingSchemas'

import { describeStudy } from './describeStudy'
import { isCrossRuntimeStudy } from './isCrossRuntimeStudy'
import { recordingOperationOf } from './recordingOperationOf'
import { validateConfiguredStudyEvidence } from './validateConfiguredStudyEvidence'

/**
 * Refuses a phase's pause time (`pausedWallMs`) that the run could not have written: one beside the phase's pixels, on a phase of no stop, or later than the wall time of the stop's commit (the observation's `capturedAt`).
 * Why it exists: the run notes the wall time at which it first received a stop's pause before it commits the stop, whose `snapshot.committed` entry stamps the observation's `capturedAt`, and writes it only on a phase without pixels (Cycle 0171), so these refusals reject what the run cannot write while the machine's wall clock does not step back between the two; when it did step back, {@link buildRecordingContext} writes no pause time on that phase (the stop keeps the image-request rule), so a context the run saves never meets the refusal against the commit, which only an edited context reaches. A pause time later than the commit could only hide frames: the replay shows a frame the browser captured from that time on at a stop without an image ({@link projectRecording}). A pause time that is too early cannot be refused: a queued pause can be received before an earlier stop's commit, so no earlier bound holds for every run. The image request is not compared: it is a time on the run's journal clock, another clock. Called by {@link validateRecordingContext} for each phase.
 * @param phase - One phase entry of the context.
 * @param observation - The observation the phase's `snapshotId` names; `undefined` for a phase of no stop.
 * @throws When `pausedWallMs` sits beside a `hash`, on a phase without a `snapshotId`, or later than the observation's `capturedAt` (or the `capturedAt` reads as no time).
 * @example assertPauseTimeFits({ phase: 'paused-server', snapshotId: 'server-session:1', pausedWallMs: Date.parse('2026-09-20T00:00:01.000Z') }, { capturedAt: '2026-09-20T00:00:04.600Z' }) // returns; with the pause at 00:00:04.700Z it throws
 */
function assertPauseTimeFits(
  phase: RecordingContext['phases'][number],
  observation: { capturedAt: string } | undefined,
): void {
  const pausedWallMs = phase.pausedWallMs
  // A phase without a pause time is as every context before Cycle 0171 wrote it.
  if (pausedWallMs === undefined) return
  if (phase.hash !== undefined)
    throw new Error('Recording pause time sits beside its pixels.')
  if (phase.snapshotId === undefined || !observation)
    throw new Error('Recording pause time lacks its observation.')
  // Written as "not at or before" so that a commit time that parses as no number refuses too.
  if (!(pausedWallMs <= Date.parse(observation.capturedAt)))
    throw new Error('Recording pause time follows its observation.')
}

/** Rejects mismatched identities, source hashes and impossible availability before recording context reaches playback. @example validateRecordingContext(value, key).studyId */
export function validateRecordingContext(
  value: unknown,
  workspaceKey: string,
): RecordingContext {
  const context = retainedRecordingContextSchema.parse(value),
    study = context.study
  validateConfiguredStudyEvidence(study, workspaceKey)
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
      phase.rendererConfirmedMs !== undefined &&
      (phase.pixelsMs === undefined ||
        phase.rendererConfirmedMs < phase.pixelsMs)
    )
      throw new Error('Renderer confirmation precedes its pixels.')
    assertPauseTimeFits(phase, observation)
  }
  for (const step of study.learningSummary?.content.steps ?? []) {
    const reference = step.reference
    if (!reference || !('captureHash' in reference)) continue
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
  }
  return context
}
