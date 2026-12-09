import {
  SERVER_STOP_IMAGE_UNAVAILABLE_TEXT,
  SERVER_STOP_PAGE_NOT_DRAWN_TEXT,
  STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT,
  STOP_IMAGE_UNAVAILABLE_TEXT,
} from '../constants'

/**
 * Words why a stop has no image of its own, from the `capture.unavailable` entry the run journaled for it and the stop's saved observation: the sentence the stop's capture reads in the Study pane.
 * Why it exists: the journal keeps only the entry's reason code, and the replay shows the sentence at the stop instead of an earlier frame (Cycle 0170, `/gstack-ship` pass 1: a server stop whose page had drawn nothing showed the frame of an earlier page). A learner secret masks journal text, so a secret such as "drawn" turns the code `page-not-drawn` into `page-not-[masked]`; the saved observation's `pageDrawn: false` says it instead, so the replay does not say a demonstrated run "ends partial" (Cycle 0170, `/gstack-ship` pass 3). Called by {@link buildRecordingContext}, which gives `capture.unavailable` the reason path `capture.failed` has.
 * @param phase - The capture phase of the stop's image.
 * @param reason - The entry's reason code; `undefined` for an image the page did not deliver in time.
 * @param pageDrawn - The stop's saved observation's `pageDrawn`: `false` when the browser had drawn nothing of the requested page; `undefined` otherwise or when no observation is saved for the phase.
 * @returns
 * - `pageDrawn` `false`: {@link SERVER_STOP_PAGE_NOT_DRAWN_TEXT}
 * - `application-not-yet-available`: {@link STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT}
 * - Otherwise a server stop's {@link SERVER_STOP_IMAGE_UNAVAILABLE_TEXT}, or a browser stop's {@link STOP_IMAGE_UNAVAILABLE_TEXT}
 * @example
 * unavailableImageReasonOf('paused-server', 'page-not-[masked]', false) // => 'The browser had not drawn the requested page yet: …'
 * unavailableImageReasonOf('paused-browser', undefined, undefined) // => 'The paused page drew no image of this stop within 3 s; …'
 */
export function unavailableImageReasonOf(
  phase: string,
  reason: string | undefined,
  pageDrawn: false | undefined,
): string {
  // The saved observation, which no secret masks, says the page had drawn nothing.
  if (pageDrawn === false) return SERVER_STOP_PAGE_NOT_DRAWN_TEXT
  if (reason === 'application-not-yet-available')
    return STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT
  // An image the page did not deliver in time reads as the stop's capture reads it, by participant.
  return phase === 'paused-server'
    ? SERVER_STOP_IMAGE_UNAVAILABLE_TEXT
    : STOP_IMAGE_UNAVAILABLE_TEXT
}
