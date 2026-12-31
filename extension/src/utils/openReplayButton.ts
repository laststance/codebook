import { z } from 'zod'

import { OPEN_REPLAY_ACTION } from '../constants'
import type { StudyId } from '../domainTypes'
import { studyIdSchema } from '../studyModel'

import { escapeHtml } from './escapeHtml'

/** The learner's press on **Open Replay** in a pane, with the study its button named: a page can still show the button of a replay that does not wait any more ({@link AwaitedReplay.press}). */
export const openReplayPressSchema = z.strictObject({
  type: z.literal('open-replay'),
  studyId: studyIdSchema,
})

/**
 * Writes the **Open Replay** button of a page that has no other control: the Application pane of a loading replay ({@link capturedAppHtml}) and the Learning summary's view without a replay ({@link summaryWithoutReplayHtml}).
 * @param studyId - The study whose replay waits.
 * @returns The button; {@link OPEN_REPLAY_BUTTON_SCRIPT} makes it work.
 * @example openReplayButtonHtml(studyId) // => '<button type="button" class="primary" data-open-replay="0f…_7c…">Open Replay</button>'
 */
export function openReplayButtonHtml(studyId: StudyId): string {
  return `<button type="button" class="primary" data-open-replay="${escapeHtml(studyId)}">${OPEN_REPLAY_ACTION}</button>`
}

/** Tells the host of the press on {@link openReplayButtonHtml}; it stands in the page's script after `const api = acquireVsCodeApi()`, and does nothing on a page without the button. */
export const OPEN_REPLAY_BUTTON_SCRIPT =
  "document.querySelector('[data-open-replay]')?.addEventListener('click', ({ currentTarget }) => api.postMessage({ type: 'open-replay', studyId: currentTarget.dataset.openReplay }));"
