import { isDeepStrictEqual } from 'node:util'

import type { RecordingContext } from '../recordingSchemas'
import type { RetainedStudy } from '../retainedStudySchemas'

import { assertStudyCheckpoint } from './assertStudyCheckpoint'
import { isCaptureHashWithheld } from './format28Fields'

/**
 * Finds the matching prior phase entry for `(phase, snapshotId)`, permitting the `snapshotId === undefined` fallback only for the first occurrence (`index === 0`) of each phase, matching {@link buildRecordingContext}.
 * Why it exists: shared by {@link assertPairedFormat28Captures} and {@link RecordingStore} first-write phase privacy checks so both apply identical phase identity matching.
 * @param phases - Recorded phases from a prior or candidate context.
 * @param phase - The capture phase name.
 * @param snapshotId - The associated stop snapshot id, if any.
 * @param allowUndefinedSnapshotFallback - Whether a legacy `snapshotId === undefined` entry may match when no exact entry exists.
 * @returns The matching phase entry, or `undefined`.
 * @example findMatchingPriorPhase(context.phases, 'paused-browser', 'snap-1', false)
 */
export function findMatchingPriorPhase(
  phases: RecordingContext['phases'] | undefined,
  phase: RecordingContext['phases'][number]['phase'],
  snapshotId: string | undefined,
  allowUndefinedSnapshotFallback: boolean,
): RecordingContext['phases'][number] | undefined {
  const exact = phases?.find(
    (entry) => entry.phase === phase && entry.snapshotId === snapshotId,
  )
  if (exact || !allowUndefinedSnapshotFallback || snapshotId === undefined)
    return exact
  return phases?.find(
    (entry) => entry.phase === phase && entry.snapshotId === undefined,
  )
}

/** Verifies every `hashRedacted: true` recording phase has a matching hash-redacted archive capture. */
function assertWithheldPhasesHaveCaptures(
  study: RetainedStudy,
  phases: RecordingContext['phases'],
): void {
  for (const phase of phases) {
    if (phase.hashRedacted !== true) continue
    const matchingCapture = study.captures.find(
      (capture) =>
        capture.phase === phase.phase &&
        capture.snapshotId === phase.snapshotId,
    )
    if (
      !matchingCapture ||
      !isCaptureHashWithheld(study.version, matchingCapture)
    )
      throw new Error(
        'Hash-redacted recording phase lacks matching hash-redacted archive capture.',
      )
  }
}

/**
 * Verifies that archive capture `hashRedacted` flags agree bidirectionally with the paired recording context's phases.
 * Why it exists: both {@link RecordingStore} and {@link assertMonotonicPointerCommit} must reject any context whose `hashRedacted` phase flags disagree with its paired study archive.
 * @param study - The paired retained study archive.
 * @param context - The recording context claiming correspondence with `study`.
 * @throws When a capture and its phase disagree on `hashRedacted`.
 * @example assertPairedFormat28Captures(archive, context)
 */
export function assertPairedFormat28Captures(
  study: RetainedStudy,
  context: RecordingContext,
): void {
  for (const capture of study.captures) {
    const matchingPhase = findMatchingPriorPhase(
      context.phases,
      capture.phase,
      capture.snapshotId,
      false,
    )
    const captureWithheld = isCaptureHashWithheld(study.version, capture)
    const phaseWithheld = matchingPhase?.hashRedacted === true
    if (captureWithheld && !phaseWithheld)
      throw new Error(
        'Recording phase disagrees with hash-redacted archive capture.',
      )
    if (phaseWithheld && !captureWithheld)
      throw new Error(
        'Hash-redacted recording phase lacks matching hash-redacted archive capture.',
      )
  }
  assertWithheldPhasesHaveCaptures(study, context.phases)
}

/** Verifies that every previously defined recording phase field stays unchanged in `nextPhases`. */
function assertRecordedPhasesAdvance(
  previousPhases: RecordingContext['phases'],
  nextPhases: RecordingContext['phases'],
): void {
  for (const prior of previousPhases) {
    const next = nextPhases.find(
      (value) =>
        value.phase === prior.phase &&
        (prior.snapshotId === undefined ||
          value.snapshotId === prior.snapshotId),
    )
    if (
      !next ||
      Object.entries(prior).some(
        ([key, value]) =>
          value !== undefined &&
          !isDeepStrictEqual(value, Reflect.get(next, key)),
      )
    )
      throw new Error('Recorded phase availability changed.')
  }
}

/** Verifies that every previously recorded observation and its interpretation prefix stay unchanged in `nextObservations`. */
function assertRecordedObservationsAdvance(
  previousObservations: RecordingContext['study']['observations'],
  nextObservations: RecordingContext['study']['observations'],
): void {
  for (const prior of previousObservations) {
    const next = nextObservations.find((value) => value.id === prior.id)
    if (
      !next ||
      !isDeepStrictEqual(
        { ...prior, interpretations: [] },
        { ...next, interpretations: [] },
      ) ||
      prior.interpretations.some(
        (value, position) =>
          !isDeepStrictEqual(value, next.interpretations[position]),
      )
    )
      throw new Error('Recording context rewrites captured facts.')
  }
}

/**
 * Verifies append-only immutability of a new recording context against a previously committed context on disk.
 * Why it exists: both normal saves in {@link RecordingStore} and crash-recovery/pointer reads in {@link assertMonotonicPointerCommit} must enforce identical revision, interpretation availability, phase, and observation monotonicity.
 * @param previous - Previously committed recording context on disk.
 * @param context - Candidate replacement recording context.
 * @throws When `context` rolls back `historyRevision`, diverges at the same revision, or rewrites prior study/phase/interpretation history.
 * @example assertContextAdvancesPrior(existingContext, nextContext)
 */
export function assertContextAdvancesPrior(
  previous: RecordingContext,
  context: RecordingContext,
): void {
  if (context.historyRevision < previous.historyRevision)
    throw new Error('Older recording context cannot replace a later revision.')
  if (
    context.historyRevision === previous.historyRevision &&
    !isDeepStrictEqual(context, previous)
  )
    throw new Error('Recording context revision already names different bytes.')
  assertStudyCheckpoint(
    { ...previous.study, captures: [] },
    { ...context.study, captures: [] },
  )
  for (const prior of previous.interpretationAvailability)
    if (
      !context.interpretationAvailability.some((value) =>
        isDeepStrictEqual(prior, value),
      )
    )
      throw new Error('Recorded interpretation availability changed.')
  for (const prior of previous.pausedIntervals ?? [])
    if (
      !(context.pausedIntervals ?? []).some((value) =>
        isDeepStrictEqual(prior, value),
      )
    )
      throw new Error('Recorded paused interval changed.')
  assertRecordedPhasesAdvance(previous.phases, context.phases)
  assertRecordedObservationsAdvance(
    previous.study.observations,
    context.study.observations,
  )
}
