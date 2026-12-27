import { randomUUID } from 'node:crypto'

import type { SummaryPartRequest } from '../../studyWorkspace/summaryPartMessages'

/** A fake Application pane, as far as its page's lower part needs it. */
interface FakePane {
  webview: {
    html: string
    // The harness gives the pane a function that knows each message of the reader; the part takes its own out first.
    postMessage(message: never): Promise<boolean>
  }
  emit(message: unknown): void
}

/** What the lower part of a fake Application pane shows, and what a learner does there. */
export interface FakeSummaryPart {
  /** The Learning summary's page in the pane's present page; empty while there is none. */
  html: string
  /** How many times the summary's page was given, over all pages of the pane. */
  documentsGiven: number
  /** How many times the reader took the summary out of a page. */
  withdrawals: number
  /** The share of the pane's height the summary's page came with. */
  share?: number
  /** Whether the learner hid the summary. */
  isHidden: boolean
  /** How many times the reader put the keyboard into the summary. */
  keyboardTaken: number
  /** How many times the reader meant the application's part with the keyboard. */
  applicationKeyboard: number
  /** Whether the next page of the summary stays silent, as one that cannot run does. */
  staysSilent: boolean
  /** Sends what the summary's page says. @example part.say({ type: 'pane-focus', focused: true }) */
  say(message: unknown): void
  /** Presses Hide or Show, or moves the divider. @example part.report({ kind: 'hidden', isHidden: true }) */
  report(
    content:
      { kind: 'hidden'; isHidden: boolean } | { kind: 'share'; share: number },
  ): void
}

/**
 * Makes the page of a fake Application pane answer as the real page with the Learning summary's part does ({@link installSummaryPart}): it names itself once it is loaded, loads the summary's page it gets, and lets the summary's page answer.
 * Called by the Study workspace harness for each Application pane; a page without the part leaves the pane as it was.
 *
 * @param pane - The pane, right after it was made.
 * @param part - What the harness shows of the part; one for all panes, as a learner sees one.
 * @param answerSummary - What the summary's page does with a message of the reader.
 * @example answerAsSummaryPart(value, summaryPart, answerSummaryMessage)
 */
export function answerAsSummaryPart(
  pane: FakePane,
  part: FakeSummaryPart,
  answerSummary: (message: never) => Promise<boolean>,
): void {
  const postToPane = pane.webview.postMessage
  let html = '',
    page: string | undefined
  /** Sends a report of the page that is there now. */
  const report = (content: unknown): void =>
    pane.emit({ type: 'codebook-summary', page, content })
  Object.defineProperty(pane.webview, 'html', {
    get: () => html,
    set: (value: string) => {
      html = value
      part.html = ''
      page = value.includes('id="summary-part"') ? randomUUID() : undefined
      if (!page) return
      part.say = (message): void => report({ kind: 'message', message })
      part.report = (content): void => {
        // The page hides or shows the summary itself, and then tells the reader.
        if (content.kind === 'hidden') part.isHidden = content.isHidden
        report(content)
      }
      const loaded = page
      // The script runs once the page has loaded, after the extension wrote it.
      queueMicrotask(() => {
        if (page === loaded) report({ kind: 'page-ready' })
      })
    },
  })
  /** Does what the part does with a request of the reader. */
  const answer = async ({ content }: SummaryPartRequest): Promise<boolean> => {
    // A page that never started takes a message without a word.
    if (content.kind === 'message')
      return part.staysSilent || answerSummary(content.message as never)
    if (content.kind === 'keyboard') part.keyboardTaken++
    if (content.kind === 'application') part.applicationKeyboard++
    if (content.kind === 'show') part.isHidden = false
    if (content.kind === 'withdraw') {
      part.html = ''
      part.withdrawals++
    }
    if (content.kind === 'document') {
      part.html = content.html
      part.documentsGiven++
      part.share = content.share
      part.isHidden = content.isHidden
      if (!part.staysSilent) queueMicrotask(() => part.say({ type: 'ready' }))
    }
    return true
  }
  pane.webview.postMessage = async (
    message: SummaryPartRequest | { type: string },
  ): Promise<boolean> => {
    if (!isPartRequest(message)) return postToPane(message as never)
    return message.page === page ? answer(message) : true
  }
}

/** Says whether a message of the reader is meant for the summary's part. */
function isPartRequest(message: {
  type: string
}): message is SummaryPartRequest {
  return message.type === 'codebook-summary'
}
