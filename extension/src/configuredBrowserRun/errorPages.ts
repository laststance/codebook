import type { Protocol } from 'devtools-protocol'

import {
  ERROR_PAGE_READ_TIMEOUT_MS,
  ERROR_PAGE_STATUS_MIN,
  ERROR_PAGES_READ_LIMIT,
  LARAVEL_ERROR_VIEW_STATUSES,
} from '../constants'
import type { Cdp } from '../runtimeSupport/cdp'
import type { SecretFrameGate } from '../runtimeSupport/secretFrameGate'
import { exceptionWordsOf } from '../utils/exceptionWordsOf'
import { withFinalPeriod } from '../utils/withFinalPeriod'

/** What {@link ErrorPages} needs from the run. */
type ErrorPagesOptions = {
  gate: Pick<SecretFrameGate, 'withholdErrorPage' | 'releaseErrorPage'>
  /** Whether an origin is the application's own. */
  isOwned(origin: string): boolean
  /** Hides everything the run knows of the project's and the learner's secrets. */
  mask(text: string): string
  /** Takes one sentence about a picture the run does not keep. */
  tell(sentence: string): void
}

/** Tells whether an address is one of the application's; one that is no URL is not. */
function isOwnAddress(
  url: string,
  isOwned: ErrorPagesOptions['isOwned'],
): boolean {
  return URL.canParse(url) && isOwned(new URL(url).origin)
}

/** Tells whether an HTML answer with this status can be the exception page. @example canBeExceptionPage(405) // => true; 404 // => false */
const canBeExceptionPage = (status: number): boolean =>
  status >= ERROR_PAGE_STATUS_MIN && !LARAVEL_ERROR_VIEW_STATUSES.has(status)

/**
 * Keeps an error page of the application out of the recorded pictures, and says what it said.
 *
 * Why it exists: Laravel's own exception page prints the request's headers, the cookies of the learner's session among them, and Inertia draws it in a dialog over the page; no mask reaches into a picture. From an HTML answer whose status can be that page's ({@link LARAVEL_ERROR_VIEW_STATUSES} names those that cannot) until the main frame loads the next document, {@link SecretFrameGate} withholds every image, and the exception's words are told in their place. An answer of another kind, such as the JSON of an API, draws nothing by itself and is left alone.
 * Created by {@link LaravelRun} for the page of a `laravel-dev` run; fed by the page's own `Network` events and by the commits of its main frame.
 * @example
 * const pages = new ErrorPages({ gate, isOwned, mask, tell })
 * cdp.subscribe(pages.watch(cdp)) // a 500 of POST /orders: 'The page answered 500: RuntimeException: No order. Its picture is not kept, …'
 */
export class ErrorPages {
  /** The documents an error page may be drawn in: the one a form led to, or the one whose code asked for it. Empty while no error page can be on screen. */
  private readonly documents = new Set<string>()
  /** The error answers whose body is awaited, by request, with their status. */
  private readonly awaited = new Map<string, number>()
  /** The addresses whose error was read, so a page that polls a failing one costs one read. */
  private readonly read = new Set<string>()
  private readonly told = new Set<string>()

  constructor(private readonly options: ErrorPagesOptions) {}

  /**
   * Listens to the page's answers.
   * @param cdp - The page's channel.
   * @returns The event names to subscribe.
   * @example events.push(...errorPages.watch(cdp))
   */
  watch(cdp: Pick<Cdp, 'on' | 'requestQuietly'>): string[] {
    cdp.on('Network.responseReceived', (event) => this.noteAnswer(event))
    // The body is whole only now.
    cdp.on('Network.loadingFinished', ({ requestId }) => {
      const status = this.awaited.get(requestId)
      if (status === undefined) return
      this.awaited.delete(requestId)
      void this.tellWords(requestId, status, cdp)
    })
    return ['Network.responseReceived', 'Network.loadingFinished']
  }

  /**
   * Lets pictures through again when the main frame commits a document that is no error page itself.
   * Called by {@link LaravelRun} for each commit of the page's main frame.
   * @param loaderId - The committed document's loader; one that names none may be the error page, so nothing changes.
   * @example errorPages.noteDocument('loader-3')
   */
  noteDocument(loaderId: string | undefined): void {
    // A form that posts and gets the error as its next document: that commit shows the error page, it does not replace it.
    if (
      this.documents.size === 0 ||
      loaderId === undefined ||
      this.documents.has(loaderId)
    )
      return
    this.documents.clear()
    this.options.gate.releaseErrorPage()
  }

  /** Withholds the page's pictures from an error page on. Called for every answer the page gets. */
  private noteAnswer({
    requestId,
    loaderId,
    response: { status, url, mimeType },
  }: Protocol.Network.ResponseReceivedEvent): void {
    if (
      !canBeExceptionPage(status) ||
      mimeType !== 'text/html' ||
      !isOwnAddress(url, this.options.isOwned)
    )
      return
    this.documents.add(loaderId)
    this.options.gate.withholdErrorPage()
    const address = `${status} ${url}`
    if (this.read.has(address) || this.read.size >= ERROR_PAGES_READ_LIMIT)
      return
    this.read.add(address)
    this.awaited.set(requestId, status)
  }

  /** Tells what an error page said, or its status alone when its body cannot be read any more. */
  private async tellWords(
    requestId: string,
    status: number,
    cdp: Pick<Cdp, 'requestQuietly'>,
  ): Promise<void> {
    const words = await cdp
      .requestQuietly(
        'Network.getResponseBody',
        { requestId },
        ERROR_PAGE_READ_TIMEOUT_MS,
      )
      .then(
        ({ body }) => exceptionWordsOf(body, this.options.mask),
        // The page can have gone meanwhile: the picture is missing all the same.
        () => [],
      )
    const answer = withFinalPeriod(
      [`The page answered ${status}`, ...words].join(': '),
    )
    if (this.told.has(answer)) return
    this.told.add(answer)
    this.options.tell(
      `${answer} Its picture is not kept, because an error page can print the cookies of your session.`,
    )
  }
}
