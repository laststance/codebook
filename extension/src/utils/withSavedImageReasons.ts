import {
  RECORDING_REASON_LIMIT_CHARS,
  STOP_IMAGE_NOT_TAKEN_TEXT,
} from '../constants'
import type { RecordingContext } from '../recordingSchemas'
import type { RetainedStudy } from '../retainedStudySchemas'

import { cutToSavedTextLimit } from './cutToSavedTextLimit'
import {
  isRunImageSentence,
  isSaveDefaultImageSentence,
} from './savedImageReasonOf'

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
 * Gives the sentence for a stop whose recording phase holds no image request: the saved entry's own sentence when it is one a run assigns to a capture's `error`, else Codebook's sentence that no image was taken when the entry is `failed`.
 * Why it exists: a stop whose required inspection failed asks for no image (its phase holds no `requestedMs`), and its saved entry is `failed` with the inspection's failure, which the chat reads and which says nothing about the page; without a reason the replay showed the film's last frame there, also one received before the stop (Cycle 0171, `/gstack-ship` pass 2, Codex structured P1-2). A recording of Codebook 0.2.166.0 or older can also keep a stop's phase without its request although the run asked for the image (a learner secret typed before the stop masked the journal's phase name, or the journal dropped capture entries at its size limit): its saved entry then holds the sentence of why the image is missing, which a run writes only after it asked for the image ({@link isRunImageSentence}), so that sentence shows, for a `failed` entry (a timed-out image) and an `absent` one (a withheld image, a page not drawn yet) alike (pass 3, Codex structured P1-1). A `failed` entry with any other text takes {@link STOP_IMAGE_NOT_TAKEN_TEXT}; a `captured` entry is a stop whose image the recording holds although a learner secret masked the journal's phase name, so its own frame shows, and an `absent` entry with any other text is an image the run did not owe. Called by {@link savedReasonOf} for a phase without `requestedMs`.
 * @param image - The stop's saved image entry, or `undefined` when the study holds none.
 * @returns
 * - The entry's `reason`, for a `failed` or `absent` entry whose reason is a sentence a run assigns to a capture's `error`
 * - {@link STOP_IMAGE_NOT_TAKEN_TEXT} for a `failed` entry with any other text
 * - The entry's `reason` as saved, for an `absent` entry with any other text than {@link captureStudy}'s two defaults (a sentence Codebook 0.2.166.0 or older saved masked by a learner's secret)
 * - `undefined` for an `absent` entry with a default sentence, a `pending` or `captured` entry, and no entry
 * @example
 * unrequestedImageSentenceOf({ phase: 'paused-server', status: 'failed', reason: SERVER_STOP_IMAGE_UNAVAILABLE_TEXT }) // => SERVER_STOP_IMAGE_UNAVAILABLE_TEXT
 * unrequestedImageSentenceOf({ phase: 'paused-server', status: 'failed', reason: 'Required inspection value:mode is unavailable; …' }) // => 'No image of this stop was taken.'
 * unrequestedImageSentenceOf({ phase: 'paused-server', status: 'captured', base64: '…', hash: '…' }) // => undefined
 */
function unrequestedImageSentenceOf(
  image: SavedImages[number] | undefined,
): string | undefined {
  const saved = missingImageSentenceOf(image)
  // A sentence a run writes only after it asked for the image says why it is missing, whether or not the stored phase kept the request.
  if (saved !== undefined && isRunImageSentence(saved)) return saved
  // Any other text of a failed entry, an empty one included, is a failure before the image request (a required inspection), which says nothing about the page.
  if (image?.status === 'failed') return STOP_IMAGE_NOT_TAKEN_TEXT
  // An absent entry's text is always a sentence of Codebook's own; Codebook 0.2.166.0 and older saved it masked by the learner's secrets, so it is read as saved. A default sentence names no cause and adds nothing, like no sentence at all.
  return saved === undefined || isSaveDefaultImageSentence(saved)
    ? undefined
    : saved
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
  // An empty saved sentence says nothing, and a context's reason holds at least one character; cutToSavedTextLimit avoids splitting `[masked]` or surrogate pairs.
  return (
    cutToSavedTextLimit(image.reason, RECORDING_REASON_LIMIT_CHARS) || undefined
  )
}

/**
 * Gives the sentence the replay shows at a stop whose recording phase has neither an image nor a reason of its own: the saved study's sentence when the run asked for the image or the saved sentence says why it is missing, Codebook's own sentence when the stored phase holds no request and the saved entry is `failed` with other text.
 * Called by {@link withSavedImageReasons} for each phase of the context.
 * @param phase - One phase entry of the stored context.
 * @param captures - The saved study's image entries.
 * @param observations - The saved study's observations.
 * @returns
 * - The `reason` of the stop's `failed` or `absent` image entry, cut to {@link RECORDING_REASON_LIMIT_CHARS}, when the phase belongs to a stop, holds `requestedMs` and has no `hash` and no `reason`
 * - Without `requestedMs`: that `reason` when it is a sentence a run assigns to a capture's `error` ({@link isRunImageSentence}), else {@link STOP_IMAGE_NOT_TAKEN_TEXT} when the stop's entry is `failed`, else an `absent` entry's text as saved unless it is a default sentence
 * - `undefined` for every other phase, for a `pending` or `captured` entry (and an `absent` one without `requestedMs` whose text is a default sentence of {@link captureStudy}), for a stop without an entry, and for an empty saved sentence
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
  // An image the run asked for and did not get says why in the saved study's words; without a stored request, only a run's own sentence about the image does, and a failed entry otherwise says that none was taken.
  return phase.requestedMs !== undefined
    ? missingImageSentenceOf(image)
    : unrequestedImageSentenceOf(image)
}

/**
 * Adds to a stored recording context the reason the saved study keeps for each stop whose image is missing, as the context is read.
 *
 * Why it exists: up to 0.2.165 a context took a phase's `reason` only from a `capture.failed` entry, so a stop whose image timed out (saved as a `failed` image with its sentence) or whose application was not yet available (saved as `absent`) has a phase with no `hash` and no `reason`, and the replay showed a frame from before the pause beside the stop's values ({@link projectRecording} acts only on a phase with a `reason`). The saved study holds that sentence in its image entry. The rule is one for every version: a stop whose image the run asked for (`requestedMs`) and did not get says why, so a stop whose image the secret frame gate withheld (saved as `absent` with the gate's sentence; no context takes a reason from `capture.withheld`) shows that sentence too, in a recording of any version. A stop whose phase holds no `requestedMs` takes its entry's sentence only when it is one a run assigns to a capture's `error` ({@link isRunImageSentence}): a run writes such a sentence only once it asked for the image, and a recording of Codebook 0.2.166.0 or older can keep a phase without its request (a learner secret typed before the stop masked the journal's phase name, or the journal dropped capture entries at its size limit), so a timed-out or withheld image says why there too (Cycle 0171, `/gstack-ship` pass 3, Codex structured P1-1). Any other text is a stop whose image was never requested (its required inspection failed first): that failure, as the chat reads it, says nothing about the page, so a `failed` entry takes Codebook's own sentence {@link STOP_IMAGE_NOT_TAKEN_TEXT} instead, and the replay shows that sentence there instead of the film's last frame, which can be one received before the stop (pass 2, Codex structured P1-2). Such a phase with a `captured` entry (its image is in the recording although a learner secret masked the journal's phase name), or an `absent` one with other text, takes nothing, as before. The stored file is never rewritten: {@link RecordingStore.saveContext} treats a stored phase as immutable. Called by {@link RecordingStore.readContext}.
 * @param context - The stored context, as validated from its file.
 * @param captures - The image entries of the saved study the context belongs to.
 * @returns The context with `reason` added to each phase that has a `snapshotId`, no `hash` and no `reason`: the stop's entry's sentence when the phase holds `requestedMs` and the entry is `failed` or `absent` with a sentence, or when it holds none and that sentence is one a run assigns to a capture's `error`; {@link STOP_IMAGE_NOT_TAKEN_TEXT} when it holds none and the entry is `failed` with other text; every other phase and field unchanged.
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
