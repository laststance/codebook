import {
  AWAITED_REPLAY_SENTENCES,
  SUMMARY_PART_MAX_SHARE,
  SUMMARY_PART_MIN_SHARE,
  SUMMARY_PART_SHARE_STEP,
} from '../constants'
import type { StudyId } from '../domainTypes'
import { escapeHtml } from '../utils/escapeHtml'
import { installSummaryFrame } from '../utils/installSummaryFrame'
import {
  installSummaryPart,
  type SummaryPartOptions,
} from '../utils/installSummaryPart'
import {
  OPEN_REPLAY_BUTTON_SCRIPT,
  openReplayButtonHtml,
} from '../utils/openReplayButton'

import { STUDY_UI_OPTIONS } from './constants'
import { shortcutRequestScript } from './shortcutHelpScript'
import { studyHtml } from './studyHtml'

/** The global of the Application pane's page under which the summary's frame finds the editor's API. */
const SUMMARY_FRAME_HOST_NAME = 'codebookSummaryHost'
const SUMMARY_PART_WORDS: SummaryPartOptions['words'] = {
  show: 'Show',
  hide: 'Hide',
  showName: STUDY_UI_OPTIONS.showLearningSummary,
  hideName: 'Hide learning summary',
}
/**
 * The two parts of the Application pane. Without a summary (`has-summary`) the wrapper around the application is no box of its own, so the page looks as it does without this part.
 * Each part keeps 120 px, whatever share the learner chose for a higher pane.
 */
const SUMMARY_PART_STYLES = `
#application-part{display:contents}#summary-part{display:none}
body.has-summary{display:flex;flex-direction:column;height:100vh;padding:0;overflow:hidden}
body.has-summary>#application-part{display:flex;flex-direction:column;flex:1 1 0;min-height:0;overflow:auto}
body.has-summary>#application-part>:is(p,details){margin-inline:16px}body.has-summary>#application-part>main{flex:1 0 auto;height:auto}body.has-summary>#application-part>main:has(.extension-frame){flex:1 1 0}
/* The application has a part of the pane now: its regions are bounded by that part, and the recorded output keeps six lines and scrolls with the part where they do not fit. */
body.has-summary>#application-part{container-type:size}body.has-summary>#application-part:focus{outline:none}
body.has-summary #test-output{flex:1 0 0;min-height:calc(6lh + 18px)}body.has-summary #test-output-request-claim{max-height:20cqh}body.has-summary #test-output-response-body{max-height:30cqh}
body.has-summary>#summary-part{display:flex;flex-direction:column;flex:none;height:clamp(120px,calc(var(--summary-share,.5)*100vh),calc(100vh - 120px))}
/* The summary asks for the press itself, right below: one button in the pane while the learner has it open. */
body.has-summary:not(.summary-hidden) [data-open-replay]{display:none}
body.summary-hidden>#summary-part{height:auto}body.summary-hidden #summary-place,body.summary-hidden #summary-divider{display:none}
#summary-divider{flex:none;height:7px;margin-bottom:-3px;z-index:1;cursor:row-resize;touch-action:none}#summary-divider:hover,#summary-divider:focus-visible{outline:none;background:var(--vscode-sash-hoverBorder,var(--vscode-focusBorder,#007fd4))}
#summary-bar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px;padding:0 8px 0 16px;border-top:1px solid var(--vscode-panel-border,#444);border-bottom:1px solid var(--vscode-panel-border,#444);font-size:12px;font-weight:600}
#summary-toggle{min-height:24px;padding:2px 8px;border:0;border-radius:4px;background:transparent;color:var(--vscode-textLink-foreground,#3794ff);font:inherit;cursor:pointer}#summary-toggle:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:-2px}
#summary-place{flex:1 1 0;min-height:0}#summary-place>iframe{display:block;width:100%;height:100%;border:0}`
/** What the summary's page leaves out in the pane: the bar above it names it already. */
const SUMMARY_FRAME_STYLES = '#reader-kind{display:none}'
const SUMMARY_PART_MARKUP = `<div id="summary-part"><div id="summary-divider" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="Height of the Learning summary" aria-controls="summary-place" aria-valuemin="${SUMMARY_PART_MIN_SHARE * 100}" aria-valuemax="${SUMMARY_PART_MAX_SHARE * 100}" aria-valuenow="50"></div><div id="summary-bar"><span>Learning summary</span><button id="summary-toggle" type="button" aria-controls="summary-place"></button></div><div id="summary-place"></div></div>`

/** Reads the nonce of a page one of Codebook's own functions wrote. @example nonceOf(capturedAppHtml(message)) // => '6d0f…' */
function nonceOf(page: string): string {
  const nonce = /<style nonce="([^"]+)">/.exec(page)?.[1]
  if (!nonce) throw new Error('The page has no style of its own.')
  return nonce
}

/**
 * Adds the place of the Learning summary to a page of the Application pane, below the application; {@link SummarySurfaces.completePage} calls it in Cursor for every page of a replay.
 *
 * Why it works on the finished page: the pages of a recorded application, a recorded output and a page that loads are written by three functions which every editor uses, and none of them knows where the summary stands. All three have one style, one body and one script, and print what a repository says escaped, so the markup it looks for stands in the page's own text only.
 *
 * @param page - The page of {@link viewportHtml} or {@link capturedAppHtml}.
 * @param frameNonce - The nonce of the summary's page, which its frame inherits this page's policy for.
 * @returns The page with the part, which stays hidden until the host sends the summary.
 * @throws When the page has no style with a nonce.
 * @example withSummaryPart(viewportHtml('recording'), nonce)
 */
export function withSummaryPart(page: string, frameNonce: string): string {
  const nonce = nonceOf(page),
    options: SummaryPartOptions = {
      hostName: SUMMARY_FRAME_HOST_NAME,
      nonce: frameNonce,
      minShare: SUMMARY_PART_MIN_SHARE,
      maxShare: SUMMARY_PART_MAX_SHARE,
      shareStep: SUMMARY_PART_SHARE_STEP,
      words: SUMMARY_PART_WORDS,
    }
  const head = `<style nonce="${nonce}">${SUMMARY_PART_STYLES}</style><script nonce="${nonce}">(${installSummaryPart.toString()})(globalThis, ${JSON.stringify(options)})</script></head>`
  // A replacement text would read `$` in the scripts as a pattern, so each replacement is a function.
  return (
    page
      // The frame's page inherits this policy, so it has to allow what that page needs.
      .replace(
        /http-equiv="Content-Security-Policy" content="[^"]*"/,
        (policy) =>
          policy
            .replaceAll(
              `'nonce-${nonce}'`,
              `'nonce-${nonce}' 'nonce-${frameNonce}'`,
            )
            .replace("default-src 'none';", (first) =>
              policy.includes('img-src') ? first : `${first} img-src data:;`,
            ),
      )
      .replace('</head>', () => head)
      .replace(/<body[^>]*>/, (body) => `${body}<div id="application-part">`)
      .replace('</body>', () => `</div>${SUMMARY_PART_MARKUP}</body>`)
  )
}

/** Says whether a page of the Application pane has the place of the Learning summary. @example hasSummaryPart(withSummaryPart(page, nonce)) // => true */
export function hasSummaryPart(page: string): boolean {
  return page.includes(SUMMARY_PART_MARKUP)
}

/**
 * Writes the Learning summary's page for its frame in the Application pane; {@link SummaryInApplicationPane} sends it.
 * It is the page of the summary's own view, with the pane's nonce and with {@link installSummaryFrame} before its script.
 * @param nonce - The nonce {@link withSummaryPart} allowed in the pane's page.
 * @returns The page.
 * @example summaryFrameHtml(nonce)
 */
export function summaryFrameHtml(nonce: string): string {
  const page = studyHtml('context')
  return page
    .replaceAll(nonceOf(page), nonce)
    .replace(
      '<style ',
      (style) =>
        `<script nonce="${nonce}">(${installSummaryFrame.toString()})(window.parent, '${SUMMARY_FRAME_HOST_NAME}', '${nonce}')</script>${style}`,
    )
    .replace(
      '</head>',
      () => `<style nonce="${nonce}">${SUMMARY_FRAME_STYLES}</style></head>`,
    )
}

/**
 * Writes a page of the Learning summary's own view that says a sentence in the summary's stead. ? asks for the editor's list, as in every pane without a list of its own.
 * @param nonce - The page's nonce.
 * @param sentence - What the page says.
 * @param extras - A control below the sentence, with its styles and its script.
 * @returns The page.
 * @example viewSentenceHtml(nonce, 'Open a replay…')
 */
function viewSentenceHtml(
  nonce: string,
  sentence: string,
  extras = { styles: '', markup: '', script: '' },
): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><style nonce="${nonce}">${extras.styles}</style></head><body><p>${escapeHtml(sentence)}</p>${extras.markup}<script nonce="${nonce}">const api = acquireVsCodeApi();${shortcutRequestScript()}${extras.script}</script></body></html>`
}

/** Gives the button below a sentence the editor's look. @param background - The theme color it stands on. @param foreground - The one of its words. @example sentenceButtonStyles('button-background', 'button-foreground') */
const sentenceButtonStyles = (background: string, foreground: string): string =>
  `body{padding:8px 16px}button{min-height:32px;padding:4px 12px;border:1px solid var(--vscode-button-border,transparent);border-radius:4px;background:var(--vscode-${background});color:var(--vscode-${foreground});font:inherit;cursor:pointer}button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}`

/**
 * Writes what the Learning summary's own view in Cursor's side bar says while the summary stands in the Application pane; {@link SummarySurfaces} shows it.
 * Its button is the learner's choice to have the summary in this view from now on.
 * @param nonce - The page's nonce.
 * @returns The page.
 * @example view.webview.html = summaryElsewhereHtml(randomUUID())
 */
export function summaryElsewhereHtml(nonce: string): string {
  return viewSentenceHtml(
    nonce,
    'During a replay, the Learning summary stands below the application.',
    {
      styles: sentenceButtonStyles(
        'button-secondaryBackground',
        'button-secondaryForeground',
      ),
      markup: '<button type="button">Show it here</button>',
      script:
        "document.querySelector('button').addEventListener('click', () => api.postMessage({ type: 'summary-here' }))",
    },
  )
}

/**
 * Writes what the Learning summary's own view says while no replay is open, in every editor; {@link SummarySurfaces} shows it.
 * @param nonce - The page's nonce.
 * @param awaitedStudyId - The study whose replay waits for the learner's press; the page asks for that then.
 * @returns The page.
 * @example view.webview.html = summaryWithoutReplayHtml(randomUUID())
 */
export function summaryWithoutReplayHtml(
  nonce: string,
  awaitedStudyId?: StudyId,
): string {
  return awaitedStudyId === undefined
    ? viewSentenceHtml(
        nonce,
        'Open a replay from the Learning Library to view its summary.',
      )
    : viewSentenceHtml(nonce, AWAITED_REPLAY_SENTENCES.ahead, {
        styles: sentenceButtonStyles('button-background', 'button-foreground'),
        markup: openReplayButtonHtml(awaitedStudyId),
        script: OPEN_REPLAY_BUTTON_SCRIPT,
      })
}
