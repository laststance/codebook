import {
  RECORDING_REASON_LIMIT_CHARS,
  STOP_IMAGE_NOT_TAKEN_TEXT,
} from '../constants'
import type { RecordingContext } from '../recordingSchemas'
import type { RetainedStudy } from '../retainedStudySchemas'

/** One phase entry of a recording context, of any recording format. */
type RecordingPhase = RecordingContext['phases'][number]

/** The image entries a saved study holds, one per phase or stop. */
type SavedImages = RetainedStudy['captures']

/**
 * Finds the saved study's image entry of one stop: the entry with the stop's phase and id, or, when the study holds only that stop in its phase, an entry of the phase that names no stop (the form the study's decoder allows, {@link decodeConfiguredStudy}).
 * Called by {@link savedReasonOf} for a stop whose recording phase holds neither an image nor a reason.
 * @param captures - The saved study's image entries.
 * @param observations - The saved study's observations, which say how many stops share the phase.
 * @param phase - The stop's capture phase.
 * @param snapshotId - The stop's observation id.
 * @returns
 * - The entry with that phase and id, when there is one
 * - Otherwise the phase's entry without an id, when the study holds exactly one observation of that phase
 * - Otherwise `undefined`
 * @example
 * savedImageOfStop([{ phase: 'paused-server', status: 'failed', reason: 'Late.' }], [server], 'paused-server', 'server-session:1') // => the failed entry, when server is the only paused-server observation
 */
function savedImageOfStop(
  captures: SavedImages,
  observations: RecordingContext['study']['observations'],
  phase: RecordingPhase['phase'],
  snapshotId: string,
): SavedImages[number] | undefined {
  const own = captures.find(
    (capture) => capture.phase === phase && capture.snapshotId === snapshotId,
  )
  if (own) return own
  const stopsOfPhase = observations.filter(
    (observation) => observation.capturePhase === phase,
  ).length
  // An entry that names no stop belongs to a stop only when that stop is alone in its phase.
  return stopsOfPhase === 1
    ? captures.find(
        (capture) =>
          capture.phase === phase && capture.snapshotId === undefined,
      )
    : undefined
}

/**
 * Tells whether a recording phase holds neither an image nor a reason of its own; of a stop's phases only such a one may take a sentence as the context is read.
 * Called by {@link savedReasonOf} before it looks for the stop's saved image entry.
 * @param phase - One phase entry of the stored context.
 * @returns
 * - `true` when the phase has no `hash` and no `reason`
 * - `false` for a phase whose image the recording holds, and a phase that already says why
 * @example
 * holdsNoImageOrReason({ phase: 'paused-server', snapshotId: 'server-session:1', requestedMs: 1500 }) // => true
 * holdsNoImageOrReason({ phase: 'paused-server', snapshotId: 'server-session:1', reason: 'Late.' }) // => false
 */
function holdsNoImageOrReason(phase: RecordingPhase): boolean {
  return phase.hash === undefined && phase.reason === undefined
}

/**
 * Gives Codebook's own sentence for a stop the run never asked an image of, when its saved image entry is `failed`.
 * Why it exists: a stop whose required inspection failed asks for no image (its phase holds no `requestedMs`), and its saved entry is `failed` with the inspection's failure, which the chat reads and which says nothing about the page; without a reason the replay showed the film's last frame there, also one received before the stop (Cycle 0171, `/gstack-ship` pass 2, Codex structured P1-2). Only a `failed` entry takes it: a `captured` entry is a stop whose image the recording holds although a learner secret masked the journal's phase name, so its own frame shows, and an `absent` entry is an image the run did not owe. Called by {@link savedReasonOf} for a phase without `requestedMs`.
 * @param image - The stop's saved image entry, or `undefined` when the study holds none.
 * @returns
 * - {@link STOP_IMAGE_NOT_TAKEN_TEXT} for a `failed` entry
 * - `undefined` for an `absent`, `pending` or `captured` entry, and for no entry
 * @example
 * untakenImageSentenceOf({ phase: 'paused-server', status: 'failed', reason: 'Required inspection value:mode is unavailable; …' }) // => 'No image of this stop was taken.'
 * untakenImageSentenceOf({ phase: 'paused-server', status: 'captured', base64: '…', hash: '…' }) // => undefined
 */
function untakenImageSentenceOf(
  image: SavedImages[number] | undefined,
): string | undefined {
  return image?.status === 'failed' ? STOP_IMAGE_NOT_TAKEN_TEXT : undefined
}

/**
 * Gives the sentence a saved image entry keeps for a missing image, for the phase {@link savedReasonOf} matched to it.
 * Called by {@link savedReasonOf} with the stop's entry from {@link savedImageOfStop}.
 * @param image - The stop's saved image entry, or `undefined` when the study holds none.
 * @returns
 * - The entry's `reason`, cut to {@link RECORDING_REASON_LIMIT_CHARS}, when the entry is `failed` or `absent` and its sentence is not empty
 * - `undefined` for a `pending` or `captured` entry, for no entry, and for an empty saved sentence
 * @example
 * missingImageSentenceOf({ phase: 'paused-server', status: 'failed', reason: 'Late.' }) // => 'Late.'
 * missingImageSentenceOf(undefined) // => undefined
 */
function missingImageSentenceOf(
  image: SavedImages[number] | undefined,
): string | undefined {
  // Only an image the run missed (failed) or did not owe (absent) says why; a pending or captured one, or none, says nothing.
  if (image?.status !== 'failed' && image?.status !== 'absent') return undefined
  // An empty saved sentence says nothing, and a context's reason holds at least one character.
  return image.reason.slice(0, RECORDING_REASON_LIMIT_CHARS) || undefined
}

/**
 * Gives the sentence the replay shows at a stop whose recording phase has neither an image nor a reason of its own: the saved study's sentence when the run asked for the image, Codebook's own sentence when it never did and the saved entry is `failed`.
 * Called by {@link withSavedImageReasons} for each phase of the context.
 * @param phase - One phase entry of the stored context.
 * @param captures - The saved study's image entries.
 * @param observations - The saved study's observations.
 * @returns
 * - The `reason` of the stop's `failed` or `absent` image entry, cut to {@link RECORDING_REASON_LIMIT_CHARS}, when the phase belongs to a stop, holds `requestedMs` and has no `hash` and no `reason`
 * - {@link STOP_IMAGE_NOT_TAKEN_TEXT} when such a phase holds no `requestedMs` and the stop's entry is `failed`
 * - `undefined` for every other phase, for a `pending` or `captured` entry (and an `absent` one without `requestedMs`), for a stop without an entry, and for an empty saved sentence
 * @example
 * savedReasonOf({ phase: 'paused-server', snapshotId: 'server-session:1', requestedMs: 1500 }, captures, observations) // => 'The page did not deliver an image of this stop in time.'
 * savedReasonOf({ phase: 'paused-server', snapshotId: 'server-session:1' }, captures, observations) // => 'No image of this stop was taken.', beside a failed entry
 */
function savedReasonOf(
  phase: RecordingPhase,
  captures: SavedImages,
  observations: RecordingContext['study']['observations'],
): string | undefined {
  // Only a stop's phase without an image and without a reason of its own takes a sentence.
  if (phase.snapshotId === undefined || !holdsNoImageOrReason(phase))
    return undefined
  const image = savedImageOfStop(
    captures,
    observations,
    phase.phase,
    phase.snapshotId,
  )
  // An image the run asked for and did not get says why in the saved study's words; one it never asked for says only that none was taken.
  return phase.requestedMs !== undefined
    ? missingImageSentenceOf(image)
    : untakenImageSentenceOf(image)
}

/**
 * Adds to a stored recording context the reason the saved study keeps for each stop whose image is missing, as the context is read.
 *
 * Why it exists: up to 0.2.165 a context took a phase's `reason` only from a `capture.failed` entry, so a stop whose image timed out (saved as a `failed` image with its sentence) or whose application was not yet available (saved as `absent`) has a phase with no `hash` and no `reason`, and the replay showed a frame from before the pause beside the stop's values ({@link projectRecording} acts only on a phase with a `reason`). The saved study holds that sentence in its image entry. The rule is one for every version: a stop whose image the run asked for (`requestedMs`) and did not get says why, so a stop whose image the secret frame gate withheld (saved as `absent` with the gate's sentence; no context takes a reason from `capture.withheld`) shows that sentence too, in a recording of any version. A stop whose image was never requested (no `requestedMs`: its required inspection failed first) does not take its entry's text, which is that failure as the chat reads it and says nothing about the page; when its entry is `failed` it takes Codebook's own sentence {@link STOP_IMAGE_NOT_TAKEN_TEXT}, so the replay shows that sentence there instead of the film's last frame, which can be one received before the stop (Cycle 0171, `/gstack-ship` pass 2, Codex structured P1-2). Such a phase with a `captured` entry (its image is in the recording although a learner secret masked the journal's phase name) or an `absent` one takes nothing, as before. The stored file is never rewritten: {@link RecordingStore.saveContext} treats a stored phase as immutable. Called by {@link RecordingStore.readContext}.
 * @param context - The stored context, as validated from its file.
 * @param captures - The image entries of the saved study the context belongs to.
 * @returns The context with `reason` added to each phase that has a `snapshotId`, no `hash` and no `reason`: the stop's entry's sentence when the phase holds `requestedMs` and the entry is `failed` or `absent` with a sentence, {@link STOP_IMAGE_NOT_TAKEN_TEXT} when it holds none and the entry is `failed`; every other phase and field unchanged.
 * @example
 * withSavedImageReasons(context, [{ phase: 'paused-server', snapshotId: 'server-session:1', status: 'failed', reason: 'The page did not deliver an image of this stop in time.' }]).phases[3]?.reason // => 'The page did not deliver an image of this stop in time.'
 */
export function withSavedImageReasons<Context extends RecordingContext>(
  context: Context,
  captures: SavedImages,
): Context {
  return {
    ...context,
    phases: context.phases.map((phase) => {
      const reason = savedReasonOf(phase, captures, context.study.observations)
      return reason === undefined ? phase : { ...phase, reason }
    }),
  }
}
