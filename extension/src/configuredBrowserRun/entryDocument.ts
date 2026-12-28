import type { Protocol } from 'devtools-protocol'

import {
  ENTRY_DOCUMENT_ANSWER_WAIT_MS,
  ERROR_PAGE_READ_TIMEOUT_MS,
  HTTP_REDIRECT_STATUS_END,
} from '../constants'
import type { LaravelEntryAnswer } from '../laravelRunTypes'
import type { Cdp } from '../runtimeSupport/cdp'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { exceptionWordsOf } from '../utils/exceptionWordsOf'
import { isOwnOverHttps } from '../utils/isOwnOverHttps'

/** What {@link EntryDocument} needs from the run. */
type EntryDocumentOptions = {
  /** Whether an origin is the application's own. */
  isOwned(origin: string): boolean
  /** Hides everything the run knows of the project's and the learner's secrets. */
  mask(text: string): string
}

/** The answer behind the document, as the browser reported it; `httpsPath` when it was a redirect to the application's own address over https, where nobody answers. */
type DocumentAnswer = {
  requestId: string
  status: number
  isOwn: boolean
  httpsPath?: string
}

/**
 * Tells what the application answered when the run's own browser loaded the entry page.
 *
 * Why it exists: Codebook's own request for that page has no session, and a page can answer a member otherwise than a guest. Only the browser's load says what the learner would get, and a page that shows no more than an error would leave the run waiting for conditions that never hold.
 * Created by {@link LaravelRun} for a `laravel-dev` run; fed by the page's own `Network` events.
 * @example
 * const entry = new EntryDocument({ isOwned, mask })
 * cdp.subscribe(entry.watch(cdp)) // before the page loads
 * await entry.answer(cdp, signal) // => { status: 404 }
 */
export class EntryDocument {
  /** The first document the browser got: a run loads its entry page before any other one, and a frame's document only after it. */
  private document?: DocumentAnswer
  private isBodyWhole = false

  constructor(private readonly options: EntryDocumentOptions) {}

  /**
   * Listens to the page's answers.
   * @param cdp - The page's channel.
   * @returns The event names to subscribe.
   * @example events.push(...entryDocument.watch(cdp))
   */
  watch(cdp: Pick<Cdp, 'on'>): string[] {
    cdp.on('Network.requestWillBeSent', (event) => this.noteRedirect(event))
    cdp.on('Network.responseReceived', (event) => this.noteAnswer(event))
    cdp.on('Network.loadingFinished', ({ requestId }) => {
      if (requestId === this.document?.requestId) this.isBodyWhole = true
    })
    return [
      'Network.requestWillBeSent',
      'Network.responseReceived',
      'Network.loadingFinished',
    ]
  }

  /**
   * Gives what the application answered to the load of the entry page.
   * Called once the browser committed that page.
   * @param cdp - The page's channel, for the words of an error page.
   * @param signal - Ends the wait.
   * @returns The status, with the words of an error page as its `exception`, or with a redirect to https as its `location`; `undefined` when the browser reported none or another site answered, so the page's own conditions decide.
   * @throws When the run ends meanwhile.
   * @example await entryDocument.answer(cdp, signal) // => { status: 500, exception: 'ErrorException: Attempt to read property "name" on null' }
   */
  async answer(
    cdp: Pick<Cdp, 'requestQuietly'>,
    signal: AbortSignal,
  ): Promise<LaravelEntryAnswer | undefined> {
    // The commit and the answer are told by events of their own.
    const document = await this.soon(() => this.document, signal)
    if (!document?.isOwn) return undefined
    const { status, requestId, httpsPath } = document
    if (httpsPath !== undefined)
      return {
        status,
        location: { isOwn: false, path: httpsPath, isOverHttps: true },
      }
    if (status < HTTP_REDIRECT_STATUS_END) return { status }
    const words = await this.wordsOf(requestId, cdp, signal)
    return { status, ...(words !== '' && { exception: words }) }
  }

  /** Keeps a redirect of the entry page to https as its answer, because no other one follows. Called for every request the page sends. */
  private noteRedirect({
    requestId,
    type,
    request: { url },
    redirectResponse,
  }: Protocol.Network.RequestWillBeSentEvent): void {
    if (type !== 'Document' || this.document || !redirectResponse) return
    if (!isOwnOverHttps(url, (origin) => this.options.isOwned(origin))) return
    const { status } = redirectResponse
    const httpsPath = new URL(url).pathname
    this.document = { requestId, status, isOwn: true, httpsPath }
  }

  /** Keeps the first document's answer. Called for every answer the page gets. */
  private noteAnswer({
    requestId,
    type,
    response: { status, url },
  }: Protocol.Network.ResponseReceivedEvent): void {
    if (type !== 'Document' || this.document) return
    const isOwn = URL.canParse(url) && this.options.isOwned(new URL(url).origin)
    this.document = { requestId, status, isOwn }
  }

  /** Reads what an error page says happened, hidden; nothing for a page without a heading. */
  private async wordsOf(
    requestId: string,
    cdp: Pick<Cdp, 'requestQuietly'>,
    signal: AbortSignal,
  ): Promise<string> {
    // The body can be read only when it is whole.
    if (!(await this.soon(() => this.isBodyWhole, signal))) return ''
    const body = await cdp
      .requestQuietly(
        'Network.getResponseBody',
        { requestId },
        ERROR_PAGE_READ_TIMEOUT_MS,
      )
      .then(
        (answer) => answer.body,
        () => '',
      )
    return exceptionWordsOf(body, this.options.mask).join(': ')
  }

  /** Waits a moment for what an event tells. @returns It, or `undefined` when no event came. */
  private soon<Value>(
    read: () => Value,
    signal: AbortSignal,
  ): Promise<NonNullable<Value> | undefined> {
    return waitUntil(
      read,
      "the entry page's answer",
      ENTRY_DOCUMENT_ANSWER_WAIT_MS,
      signal,
    ).catch(() => {
      signal.throwIfAborted()
      return undefined
    })
  }
}
