import {
  CAPTURE_HASH_WITHHELD_TEXT,
  FIRST_IMAGE_UNAVAILABLE_TEXT,
  IMAGE_CAPTURE_PENDING_TEXT,
  IMAGE_NOT_SHOWN_TEXT,
  NO_CONFIRMED_IMAGE_TEXT,
  RESULT_IMAGE_UNAVAILABLE_TEXT,
  SERVER_STOP_IMAGE_UNAVAILABLE_TEXT,
  SERVER_STOP_PAGE_NOT_DRAWN_TEXT,
  STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT,
  STOP_IMAGE_UNAVAILABLE_TEXT,
} from '../constants'
import { WITHHOLD_REASON_OF_VERDICT } from '../runtimeSupport/secretFrameGate'
import { describeWithheldImage } from '../runtimeSupport/utils/describeWithheldImage'

/** {@link captureStudy}'s two default sentences, for an image entry whose capture has no sentence of its own; members of {@link OWN_IMAGE_SENTENCES}, and the only ones no run assigns to a capture's `error`. */
const SAVE_DEFAULT_SENTENCES: ReadonlySet<string> = new Set([
  IMAGE_CAPTURE_PENDING_TEXT,
  NO_CONFIRMED_IMAGE_TEXT,
])

/**
 * Codebook's own sentences about an image, the closed set a saved image entry's reason keeps its bytes for: every constant {@link ConfiguredBrowserRun} assigns to a capture's `error` (a stop image the page did not deliver in time, browser and server; a server stop whose page had drawn nothing yet; a pause before the application could be drawn; the withheld sentence of each verdict of {@link WITHHOLD_REASON_OF_VERDICT}) and {@link captureStudy}'s two defaults ({@link SAVE_DEFAULT_SENTENCES}). A sentence built with run data (a failed capture's error text, a required inspection's failure message) is no member. The one list both {@link savedImageReasonOf} and {@link isRunImageSentence} read.
 */
const OWN_IMAGE_SENTENCES: ReadonlySet<string> = new Set([
  STOP_IMAGE_UNAVAILABLE_TEXT,
  SERVER_STOP_IMAGE_UNAVAILABLE_TEXT,
  SERVER_STOP_PAGE_NOT_DRAWN_TEXT,
  STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT,
  FIRST_IMAGE_UNAVAILABLE_TEXT,
  RESULT_IMAGE_UNAVAILABLE_TEXT,
  IMAGE_NOT_SHOWN_TEXT,
  CAPTURE_HASH_WITHHELD_TEXT,
  ...Object.values(WITHHOLD_REASON_OF_VERDICT).map(describeWithheldImage),
  ...SAVE_DEFAULT_SENTENCES,
])

/**
 * Says whether a saved image entry's reason is one of the sentences a run assigns to a capture's `error`: a member of {@link OWN_IMAGE_SENTENCES} other than {@link captureStudy}'s two defaults.
 *
 * Why it exists: such a sentence says by itself why a stop's image is missing (it timed out, the page had drawn nothing yet, the application was not yet available, the image was withheld), and a run writes it only once it asked for that image. A recording of Codebook 0.2.166.0 or older can keep a stop's phase without its image request (a learner secret typed before the stop masked the journal's phase name, or the journal dropped capture entries at its size limit), so the replay reads the saved sentence in place of "No image of this stop was taken." (Cycle 0171, `/gstack-ship` pass 3, Codex structured P1-1). Equality with a closed set of constants, which no learner text decides. Called by {@link withSavedImageReasons} for a stop's phase without `requestedMs`.
 * @param reason - A saved image entry's reason.
 * @returns
 * - `true` for a sentence a run assigns to a capture's `error`
 * - `false` for {@link captureStudy}'s two defaults and for any other text (a required inspection's failure, a failed capture's error text)
 * @example
 * isRunImageSentence(SERVER_STOP_IMAGE_UNAVAILABLE_TEXT) // => true
 * isRunImageSentence('No confirmed image for this phase.') // => false
 */
export function isRunImageSentence(reason: string): boolean {
  return OWN_IMAGE_SENTENCES.has(reason) && !SAVE_DEFAULT_SENTENCES.has(reason)
}

/**
 * Says whether a saved image entry's reason is one of {@link captureStudy}'s two default sentences, which say that an image is missing and nothing about why.
 *
 * Why it exists: an `absent` entry's reason is always a sentence of Codebook's own, and Codebook 0.2.166.0 and older saved it masked by the learner's secrets, so its exact text cannot be matched; a default sentence is the one kind that names no cause. Called by {@link withSavedImageReasons} for a stop whose stored phase holds no image request (Cycle 0171, the final-range check).
 * @param reason - A saved image entry's reason.
 * @returns `true` for "Capturing this observation…" and "No confirmed image for this phase."; `false` for any other text.
 * @example
 * isSaveDefaultImageSentence('No confirmed image for this phase.') // => true
 * isSaveDefaultImageSentence('The page drew no image while the [masked] was paused at this stop within 3 s; …') // => false
 */
export function isSaveDefaultImageSentence(reason: string): boolean {
  return SAVE_DEFAULT_SENTENCES.has(reason)
}

/**
 * Gives the reason a saved study's image entry keeps: a text that equals one of Codebook's own image sentences as it is, any other text masked by the learner's secrets.
 *
 * Why it exists: every checkpoint masks the saved reasons with the secrets known then, and a later checkpoint must keep a `failed` entry byte for byte ({@link assertStudyCheckpoint}). A stop image that timed out saves Codebook's own sentence, which holds words such as `server` and `paused`; a learner who typed one of them later in the run made the next checkpoint rewrite that sentence, the library refused it ("Confirmed or failed image history changed.") and the learner's later work was not saved (Cycle 0171, `/gstack-ship` pass 2, outside voice 1). Codebook's own sentence holds no learner text, so it is kept by equality with the closed set {@link OWN_IMAGE_SENTENCES}, which no learner text decides; a failed capture's free-text error is masked as before. Called by {@link captureStudy} for each image entry it saves without pixels.
 * @param reason - The capture's error, or {@link captureStudy}'s default sentence.
 * @param maskText - Masks the learner's secrets in a text ({@link StudyService.maskLearnerSecretsInText}).
 * @returns
 * - The reason itself, when it equals one of Codebook's own image sentences
 * - `maskText(reason)` otherwise
 * @example
 * savedImageReasonOf(SERVER_STOP_IMAGE_UNAVAILABLE_TEXT, (text) => text.replaceAll('server', '[masked]')) // => SERVER_STOP_IMAGE_UNAVAILABLE_TEXT
 * savedImageReasonOf('Error: refused for server', (text) => text.replaceAll('server', '[masked]')) // => 'Error: refused for [masked]'
 */
export function savedImageReasonOf(
  reason: string,
  maskText: (text: string) => string,
): string {
  // Codebook's own sentence is kept whole; any other text may hold a learner's secret.
  return OWN_IMAGE_SENTENCES.has(reason) ? reason : maskText(reason)
}
