import { z } from 'zod'

import { LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE } from '../constants'

/** The refusal by its shape, because an error of another realm is no `Error` of this one. */
const refusalSchema = z.object({
  code: z.literal('EVIDENCE_UNAVAILABLE'),
  message: z.literal(LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE),
})

/**
 * Says whether the Study workspace refused to show the Learning summary because the window shows no replay.
 * Called by the Show Learning Summary command, which then offers the saved replays instead of the editor's error dialog, and by {@link showLearningSummaryFromNotice}, whose notice may outlive its replay.
 * @param error - What {@link StudyWorkspace.showLearningSummary} threw.
 * @returns `true` for that refusal alone, told by its code and its sentence together: an {@link EvidenceIntegrityError} has the same code.
 * @example isNoReplayShownRefusal(new StudyError('EVIDENCE_UNAVAILABLE', LEARNING_SUMMARY_WITHOUT_REPLAY_MESSAGE)) // => true
 */
export function isNoReplayShownRefusal(error: unknown): boolean {
  return refusalSchema.safeParse(error).success
}
