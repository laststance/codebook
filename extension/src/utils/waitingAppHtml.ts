import { randomUUID } from 'node:crypto'

import { MILLISECONDS_PER_SECOND } from '../constants'
import type { PreparationWait } from '../runtime'
import { installWebviewFocus } from '../runtimeSupport/utils/installWebviewFocus'
import { STUDY_STYLES } from '../ui/constants'
import { shortcutRequestScript } from '../ui/shortcutHelpScript'

import { escapeHtml } from './escapeHtml'
import { installPaneHeightReport } from './installPaneHeightReport'
import { installWaitClock } from './installWaitClock'
import { waitedTimeText } from './waitedTimeText'

/**
 * Renders what a run waits for on its way to its entry page, in the place where the page will stand.
 *
 * Why it exists: a development server compiles a page before it answers, which takes from seconds to minutes, and until then the place read as if no run were under way.
 * Called by {@link capturedAppHtml} while the reader follows a run that has no picture yet.
 * @param wait - The words and since when ({@link waitOfRun}).
 * @param nowMs - The present moment.
 * @returns The page, which counts the seconds on by itself.
 * @example waitingAppHtml({ text: 'The development server has not answered /shop yet.', startedAtMs: Date.now() - 42_000 })
 */
export function waitingAppHtml(
  wait: PreparationWait,
  nowMs: number = Date.now(),
): string {
  const nonce = randomUUID()
  const waitedSeconds = Math.max(
    0,
    Math.floor((nowMs - wait.startedAtMs) / MILLISECONDS_PER_SECOND),
  )
  // Only the sentence is told to a screen reader: the seconds would be read out one by one.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><style nonce="${nonce}">${STUDY_STYLES}</style></head><body><p class="status">Your application is on its way</p><p role="status">${escapeHtml(wait.text)}</p><p>Waiting for <span id="waited">${waitedTimeText(waitedSeconds)}</span>.</p><p class="muted">The page shows here as soon as it is ready. The first compile of a page can take minutes. Stop ends the run.</p><script nonce="${nonce}">const api = acquireVsCodeApi();(${installWebviewFocus.toString()})(api);(${installPaneHeightReport.toString()})(api);(${installWaitClock.toString()})(document.getElementById('waited'), ${waitedSeconds}, ${waitedTimeText.toString()});${shortcutRequestScript()}</script></body></html>`
}
