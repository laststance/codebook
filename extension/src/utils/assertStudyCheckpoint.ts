import type { RetainedStudy } from '../retainedStudySchemas'

import { assertOperationRecordsAdvance } from './assertOperationRecordsAdvance'
import { declaresLaravelPage } from './declaresLaravelPage'
import { isHiddenFurther } from './isHiddenFurther'
import { isSameCapturedObservation } from './isSameCapturedObservation'
import { isSaveDefaultImageSentence } from './savedImageReasonOf'
import { isCheckpointFormatKept } from './studyFormatOfConfiguration'

/**
 * Refuses a checkpoint whose accepted intent or copied article differs from the saved one; called by {@link assertStudyCheckpoint}.
 * @param prior - The saved checkpoint.
 * @param study - The checkpoint that is to replace it.
 * @throws When the format, the configuration or a descriptor that was already bound changed.
 * @example assertIntentKept(prior, { ...study, configurationHash: other }) // throws 'Configured study intent changed after acceptance.'
 */
function assertIntentKept(prior: RetainedStudy, study: RetainedStudy): void {
  if (
    // A Next study moves from format 8 or 9 to 12 at its first module-evaluation or preparation observation, and from 8, 9 or 12 to 13 at its first route-handler observation; any version 3 study moves to 26 at its first pageRequests fact, and a format 26 study's base format moves by the same rule; all with the configuration unchanged.
    !isCheckpointFormatKept(prior, study) ||
    prior.configurationHash !== study.configurationHash ||
    JSON.stringify(prior.configuration) !== JSON.stringify(study.configuration)
  )
    throw new Error('Configured study intent changed after acceptance.')
  if (
    prior.descriptor &&
    JSON.stringify(prior.descriptor) !== JSON.stringify(study.descriptor)
  )
    throw new Error('Configured article/source descriptor changed.')
}

/**
 * Finds the stop of a checkpoint that a pause belongs to; called by {@link isContinuationKept}.
 * @param study - The checkpoint.
 * @param pause - The pause an operation says it continued.
 * @returns The position of its observation, or -1 when the checkpoint holds none.
 * @example stopIndexOf(study, study.observations[1].pause) // => 1
 */
function stopIndexOf(
  study: RetainedStudy,
  pause: RetainedStudy['observations'][number]['pause'],
): number {
  return study.observations.findIndex(
    (observation) =>
      JSON.stringify(observation.pause) === JSON.stringify(pause),
  )
}

/**
 * Says whether the pause that the saved operation continued still stands: a later confirmed stop can advance the receipt, while a stopped run's receipt stays as it is; called by {@link assertOperationKept}.
 * @param prior - The saved checkpoint.
 * @param study - The checkpoint that is to replace it.
 * @returns `true` when nothing was continued before, or the same or a later stop is continued now.
 * @example isContinuationKept(prior, { ...study, operation: { ...study.operation, continuedPause: undefined } }) // => false once a stop was continued
 */
function isContinuationKept(
  prior: RetainedStudy,
  study: RetainedStudy,
): boolean {
  const oldPause = prior.operation?.continuedPause,
    newPause = study.operation?.continuedPause
  if (!oldPause) return true
  if (!newPause) return false
  const oldIndex = stopIndexOf(prior, oldPause)
  if (oldIndex < 0 || stopIndexOf(study, newPause) < oldIndex) return false
  return (
    !prior.terminal || JSON.stringify(newPause) === JSON.stringify(oldPause)
  )
}

/**
 * Refuses a checkpoint that names another operation than the saved one or takes back one of its confirmed receipts; called by {@link assertStudyCheckpoint}.
 * @param prior - The saved checkpoint.
 * @param study - The checkpoint that is to replace it.
 * @throws When the operation's identity changed, or a dispatch, an acknowledgement, a verification or a continuation is gone.
 * @example assertOperationKept(prior, { ...study, operation: undefined }) // throws 'Configured operation identity or confirmed receipts changed.'
 */
function assertOperationKept(prior: RetainedStudy, study: RetainedStudy): void {
  const previous = prior.operation,
    next = study.operation
  if (!previous) return
  if (
    !next ||
    previous.id !== next.id ||
    previous.key !== next.key ||
    (previous.inputDispatched && !next.inputDispatched) ||
    (previous.inputAcknowledged && !next.inputAcknowledged) ||
    (previous.afterVerified && !next.afterVerified) ||
    !isContinuationKept(prior, study)
  )
    throw new Error(
      'Configured operation identity or confirmed receipts changed.',
    )
}

/**
 * Refuses a checkpoint that rewrites or drops a stop, or an explanation of one; called by {@link assertStudyCheckpoint}. A later checkpoint may append stops and explanations, and that of a Laravel page may hide in the earlier ones what a request told as a secret since then ({@link isHiddenFurther}).
 * @param prior - The saved checkpoint.
 * @param study - The checkpoint that is to replace it.
 * @throws When a captured fact changed, a stop is gone, or an earlier explanation changed or moved.
 * @example assertStopsKept(prior, { ...study, observations: [] }) // throws 'Captured observation or interpretation history changed.'
 */
function assertStopsKept(prior: RetainedStudy, study: RetainedStudy): void {
  const mayHideMore = declaresLaravelPage(study.configuration)
  for (const [index, previous] of prior.observations.entries()) {
    const next = study.observations[index]
    if (
      !next ||
      !isSameCapturedObservation(previous, next, mayHideMore) ||
      previous.interpretations.some((value, position) => {
        const later = next.interpretations[position]
        return (
          JSON.stringify(later) !== JSON.stringify(value) &&
          !(mayHideMore && isHiddenFurther(value, later))
        )
      })
    )
      throw new Error('Captured observation or interpretation history changed.')
  }
}

/**
 * Says whether an image entry can never change again: one that was captured or failed, and an absent one whose reason is its own; called by {@link assertImagesKept}.
 * @param capture - One image entry of the saved checkpoint.
 * @returns `false` for an entry that still waits, or is absent only by the save's default sentence.
 * @example isFinalImage({ phase: 'after', status: 'captured', base64, hash }) // => true
 */
function isFinalImage(capture: RetainedStudy['captures'][number]): boolean {
  if (capture.status === 'absent')
    return (
      ('hashRedacted' in capture && capture.hashRedacted === true) ||
      !isSaveDefaultImageSentence(capture.reason)
    )
  return capture.status === 'captured' || capture.status === 'failed'
}

/**
 * Refuses a checkpoint that lacks a final image entry of the saved one; called by {@link assertStudyCheckpoint}.
 * @param prior - The saved checkpoint.
 * @param study - The checkpoint that is to replace it.
 * @throws When a captured, failed or finally absent image changed or is gone.
 * @example assertImagesKept(prior, { ...study, captures: [] }) // throws 'Confirmed or failed image history changed.'
 */
function assertImagesKept(prior: RetainedStudy, study: RetainedStudy): void {
  for (const previous of prior.captures.filter(isFinalImage))
    if (
      !study.captures.some(
        (value) => JSON.stringify(value) === JSON.stringify(previous),
      )
    )
      throw new Error('Confirmed or failed image history changed.')
}

/** Preserves accepted identity/evidence when {@link LearningLibrary} advances a checkpoint under its writer lock. @example assertStudyCheckpoint(previous, next) // throws if captured facts changed */
export function assertStudyCheckpoint(
  prior: RetainedStudy,
  study: RetainedStudy,
): void {
  if (prior.profile !== study.profile || prior.createdAt !== study.createdAt)
    throw new Error('Study profile or creation identity changed.')
  if (prior.savedAt > study.savedAt || (prior.terminal && !study.terminal))
    throw new Error('An older checkpoint cannot replace later study history.')
  // Configured intent, copied sources and admitted operation become immutable once acquired.
  assertIntentKept(prior, study)
  // Operation records only move forward (not-run, sending, paused, then done or failed).
  assertOperationRecordsAdvance(prior.operations, study.operations)
  assertOperationKept(prior, study)
  // A later checkpoint may append interpretations/status, never rewrite captured facts, reorder earlier interpretations, or erase a stop.
  assertStopsKept(prior, study)
  assertImagesKept(prior, study)
}
