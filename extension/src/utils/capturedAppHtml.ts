import { randomUUID } from 'node:crypto'

import { installWebviewFocus } from '../runtimeSupport/utils/installWebviewFocus'
import { STUDY_STYLES, STUDY_UI_OPTIONS } from '../ui/constants'
import { shortcutRequestScript } from '../ui/shortcutHelpScript'
import type { StudyViewMessage } from '../ui/studyHtml'

import { escapeHtml } from './escapeHtml'
import type { NodeTestOutputReading } from './installNodeTestOutput'
import { installPaneHeightReport } from './installPaneHeightReport'
import { testOutputHtml } from './testOutputHtml'
import { waitingAppHtml } from './waitingAppHtml'

/**
 * Gives what the pane says a run waits for: only the reader that follows this run, and only until its first picture.
 * Called by {@link capturedAppHtml}, and by {@link StudyWorkspace} to see whether the pane has to be written anew.
 * @param message - The Study message.
 * @returns The wait; `undefined` for every other selection.
 * @example shownWaitOf(message)?.text // => 'The development server is compiling /shop.'
 */
export function shownWaitOf(
  message: StudyViewMessage,
): StudyViewMessage['preparationWait'] {
  return message.model.selection.follow &&
    !message.model.observation &&
    !message.nodeHistoryApplication &&
    !message.recording
    ? message.preparationWait
    : undefined
}

/**
 * Renders a labeled historical PNG, a test replay's recorded output, what a run waits for before its first picture, or explicit absence without granting a runtime paint receipt.
 * @param message - The Study message whose selection the pane shows.
 * @param reading - For a test replay, the learner's follow choice and scroll anchor as the host keeps them (D22); the document follows the output without it.
 * @example capturedAppHtml(message)
 */
export function capturedAppHtml(
  message: StudyViewMessage,
  reading?: NodeTestOutputReading,
): string {
  const wait = shownWaitOf(message)
  if (wait) return waitingAppHtml(wait)
  const nonce = randomUUID()
  // A test replay has no application to show; its pane is the recorded output, one document updated in place for each event (EN3).
  if (message.nodeHistoryApplication)
    return testOutputHtml(
      message.nodeHistoryApplication,
      nonce,
      message.nodeHistory?.header.studyId ?? '',
      reading,
    )
  const image = message.model.image,
    observation = message.model.observation
  const failedRecording = message.recording?.readiness === 'failed'
  const label = failedRecording
    ? 'Recorded playback unavailable'
    : message.loading
      ? 'Loading selected observation…'
      : observation
        ? `Captured ${message.model.selectedItem.title} observation · ${observation.capturedAt}`
        : 'No application observation yet'
  // Lead with recovery; retain escaped diagnostics behind an explicit disclosure for the learner's agent.
  const content = failedRecording
    ? `<p>${STUDY_UI_OPTIONS.playbackFailureRecovery}</p><details><summary>Recording error details</summary><p>${escapeHtml(message.recording?.reason ?? 'The selected recording could not be read.')}</p></details>`
    : !message.loading && image?.status === 'captured'
      ? `<img alt="Application pixels captured at the selected ${escapeHtml(message.model.selectedItem.title)} pause" src="data:image/png;base64,${image.base64}">`
      : `<p>${escapeHtml(message.loading ? 'Waiting for the matching source and observation.' : image?.status === 'captured' ? 'Image unavailable' : (image?.reason ?? 'Run the selected scenario to observe this item.'))}</p>`
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><style nonce="${nonce}">${STUDY_STYLES}</style></head><body><p class="status">${escapeHtml(label)}</p>${content}<p class="muted">Historical observation. Reading it does not resume execution.</p><script nonce="${nonce}">const api = acquireVsCodeApi();(${installWebviewFocus.toString()})(api);(${installPaneHeightReport.toString()})(api);${shortcutRequestScript()}</script></body></html>`
}
