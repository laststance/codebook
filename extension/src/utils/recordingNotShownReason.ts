import { withoutErrorName } from './withoutErrorName'

/**
 * Says that the recording the reader holds failed to load, and why; the first sentence of {@link recordingNotShownReason} for a chat and of {@link layoutIssueForLearner} for the learner, who get different next steps.
 * @param failure - The playback controller's reason for the failed load, as it reports it (`Error: …`), or `undefined` when it gave none.
 * @returns One sentence: what is not shown, and why.
 * @example recordingLoadFailure('Error: The saved frame is missing') // => 'The recording is not shown: it could not be loaded (The saved frame is missing).'
 */
export function recordingLoadFailure(failure: string | undefined): string {
  const cause = failure === undefined ? undefined : withoutErrorName(failure)
  return `The recording is not shown: it could not be loaded${cause ? ` (${cause})` : ''}.`
}

/**
 * Words the reason a presentation state gives while the recording the reader holds failed to load, for {@link StudyWorkspace.presentationState}: the sentence about a captured source that is "not ready" would send the reader to Return to current, which loads no recording.
 * @param failure - The playback controller's reason for the failed load, as it reports it (`Error: …`), or `undefined` when it gave none.
 * @returns One line: what is not shown, why, and the step that loads the recording again.
 * @example
 * recordingNotShownReason('Error: Configured recording article context is unavailable. Reload its saved context.')
 * // => 'The recording is not shown: it could not be loaded (Configured recording article context is unavailable. Reload its saved context.). Open the recording again, then restore the layout.'
 */
export function recordingNotShownReason(failure: string | undefined): string {
  return `${recordingLoadFailure(failure)} Open the recording again, then restore the layout.`
}
