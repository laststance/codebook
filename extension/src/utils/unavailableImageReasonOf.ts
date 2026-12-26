import {
  FIRST_IMAGE_UNAVAILABLE_TEXT,
  IMAGE_NOT_SHOWN_TEXT,
  RESULT_IMAGE_UNAVAILABLE_TEXT,
  SERVER_STOP_IMAGE_UNAVAILABLE_TEXT,
  SERVER_STOP_PAGE_NOT_DRAWN_TEXT,
  STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT,
  STOP_IMAGE_UNAVAILABLE_TEXT,
} from '../constants'

/** What the capture of each phase reads when the page did not deliver its image in time. */
const LATE_IMAGE_TEXT: Readonly<Record<string, string>> = {
  before: FIRST_IMAGE_UNAVAILABLE_TEXT,
  'paused-browser': STOP_IMAGE_UNAVAILABLE_TEXT,
  'paused-server': SERVER_STOP_IMAGE_UNAVAILABLE_TEXT,
  after: RESULT_IMAGE_UNAVAILABLE_TEXT,
}

/** The sentences of a picture the run went on without: late from the page, or not shown in the pane. */
const MISSED_IMAGE_TEXTS: ReadonlySet<string> = new Set([
  ...Object.values(LATE_IMAGE_TEXT),
  IMAGE_NOT_SHOWN_TEXT,
])

/**
 * Says whether a saved image entry's reason tells of a picture the run went on without; called by {@link describeRunGaps}.
 * A picture nobody owed (the page had drawn nothing yet), one a secret withheld and one whose failure ended the run are told elsewhere.
 * @param reason - The entry's reason.
 * @returns `true` for a picture that came too late or that the Application pane did not show in time.
 * @example isMissedImageReason(FIRST_IMAGE_UNAVAILABLE_TEXT) // => true
 */
export function isMissedImageReason(reason: string): boolean {
  return MISSED_IMAGE_TEXTS.has(reason)
}

/**
 * Words why a moment has no image of its own, from the `capture.unavailable` entry the run journaled for it and, at a stop, its saved observation: the sentence the moment's capture reads in the Study pane.
 * Why it exists: the journal keeps only the entry's reason code, and the replay shows the sentence at the stop instead of an earlier frame (Cycle 0170, `/gstack-ship` pass 1: a server stop whose page had drawn nothing showed the frame of an earlier page). A learner secret masks journal text, so a secret such as "drawn" turns the code `page-not-drawn` into `page-not-[masked]`; the saved observation's `pageDrawn: false` says it instead, so the replay does not say a demonstrated run "ends partial" (Cycle 0170, `/gstack-ship` pass 3). Called by {@link buildRecordingContext}, which gives `capture.unavailable` the reason path `capture.failed` has.
 * Called by {@link ConfiguredBrowserRun} for the image itself, too, so the live run, the saved study and the replay read the same.
 * @param phase - The capture phase of the image.
 * @param reason - The entry's reason code; `undefined` for an image the page did not deliver in time.
 * @param pageDrawn - The stop's saved observation's `pageDrawn`: `false` when the browser had drawn nothing of the requested page; `undefined` otherwise or when no observation is saved for the phase.
 * @returns
 * - `pageDrawn` `false`: {@link SERVER_STOP_PAGE_NOT_DRAWN_TEXT}
 * - `application-not-yet-available`: {@link STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT}
 * - `pane-not-painted`: {@link IMAGE_NOT_SHOWN_TEXT}
 * - Otherwise the phase's sentence for an image that came too late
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
  if (reason === 'pane-not-painted') return IMAGE_NOT_SHOWN_TEXT
  // An image the page did not deliver in time reads as the moment's capture reads it.
  return LATE_IMAGE_TEXT[phase] ?? STOP_IMAGE_UNAVAILABLE_TEXT
}
