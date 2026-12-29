import type { SecretFrameWithholdReason } from '../secretFrameGate'

/** One fixed sentence for each reason: a saved study keeps such a sentence as it is, whatever the learner types later ({@link savedImageReasonOf}), so none of them holds a text of the page. */
const WITHHELD_IMAGE_SENTENCES: Readonly<
  Record<SecretFrameWithholdReason, string>
> = {
  'secret-not-verified':
    'An image was withheld while a secret control was not safe to draw.',
  'cross-origin-frame':
    'An image was withheld while a frame from another origin, whose content Codebook cannot read, was on screen after a secret was typed.',
  'error-page':
    'An image was withheld because the application had answered with an error page, which can print the cookies of your session.',
  'another-site':
    'The page was on another site, of which Codebook keeps no picture.',
}

/** Every such sentence, for a reader that tells a picture kept out on purpose from one that was lost ({@link STUDY_UI_OPTIONS}). */
export const WITHHELD_IMAGE_TEXTS: readonly string[] = Object.values(
  WITHHELD_IMAGE_SENTENCES,
)

/**
 * Names, in a sentence for the learner, why an image was withheld.
 *
 * Why it exists: the recording's gap and the run's withheld stop image must say the same true cause, and a cross-origin frame is not an unsafe password control.
 * Called by {@link BrowserViewport} for a recording gap and by {@link ConfiguredBrowserRun} for a withheld stop image.
 * @param reason - Why the secret frame gate withheld the image.
 * @returns A sentence that names the cause and contains no page address.
 * @example
 * describeWithheldImage('secret-not-verified') // => 'An image was withheld while a secret control was not safe to draw.'
 */
export function describeWithheldImage(
  reason: SecretFrameWithholdReason,
): string {
  return WITHHELD_IMAGE_SENTENCES[reason]
}
