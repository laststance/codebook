import type { Protocol } from 'devtools-protocol'

import { PAGE_OF_NO_SITE_PATTERN } from '../constants'
import type { Cdp } from '../runtimeSupport/cdp'
import type { SecretFrameGate } from '../runtimeSupport/secretFrameGate'
import { valuesSentWith } from '../utils/valuesSentWith'

/** What Chrome says of a document request that it or the page gave up. */
const GIVEN_UP = 'net::ERR_ABORTED'

/** What {@link AwaitedDocument} needs from the run. */
type AwaitedDocumentOptions = {
  gate: Pick<
    SecretFrameGate,
    | 'awaitDocument'
    | 'endDocumentWait'
    | 'withholdOtherSite'
    | 'releaseOtherSite'
  >
  /** Whether a frame is the page's main frame. */
  isMainFrame(frameId: string | undefined): boolean
  /** Whether an origin is the application's own: that of its pages, or of the API server that the run starts beside them. */
  isOwned(origin: string): boolean
  /** Hears what another site sent the page back with, as soon as Chrome tells the request. */
  onSentBack(values: readonly string[]): void
  /** Hears of a form on the way back that Chrome leaves out of its news because it is long; its values are asked for apart. */
  onLongFormSentBack(requestId: string): void
}

/** The document that the main frame asked for. */
type OpenDocument = {
  requestId: string
  loaderId: string
  isOtherSite: boolean
  /** Another site that could not be reached: Chrome's own page about it, which names the site, comes next. */
  hasFailed?: true
}

/**
 * Follows which document the page's main frame shows and which one it asked for, and tells the secret frame gate what follows from it.
 *
 * Why it exists: between the request for a document and its commit Chrome answers nothing that is asked of the page. A sign-in form without a script is such a request, and the server can stand at a stop for minutes meanwhile; the gate would read the silence as a password control that stopped being safe and end the run. A document of a frame inside the page and a script's `fetch` hold no answer back.
 * The document can also be one of another site, such as a sign-in service that leads back by itself. Nothing of it is kept: no image is stored from the request on, since the first one can arrive before the commit is told, and the run asks and sends nothing there.
 * Created by {@link ConfiguredBrowserRun}; fed by the page's own `Network` events and by the commits of its main frame, for every adapter of a version 3 run.
 * @example
 * const awaited = new AwaitedDocument({ gate, isMainFrame: (frameId) => frameId === 'main', isOwned, onSentBack, onLongFormSentBack })
 * cdp.subscribe(awaited.watch(cdp)) // POST /login of a form: images are withheld until the next page commits
 */
export class AwaitedDocument {
  /** The document request that is open. The main frame has one at most: a further one ends the one before it. */
  private open?: OpenDocument
  /** What stands in the main frame: a page of the application (or an empty one), another site, or Chrome's page about a site it could not reach. */
  private standing: 'home' | 'other-site' | 'unreachable-site' = 'home'
  private hasSeenRequest = false
  private readonly returned = new Set<string>()

  constructor(private readonly options: AwaitedDocumentOptions) {}

  /** Whether the page's main frame shows a document of another site, or Chrome's page about one that it could not reach. */
  get isOnOtherSite(): boolean {
    return this.standing !== 'home'
  }

  /** Whether Chrome could not reach the other site that the page went to. */
  get isOtherSiteUnreachable(): boolean {
    return this.standing === 'unreachable-site'
  }

  /** Whether the main frame shows another site or is on its way there, so that nothing may be asked of the page or sent to it. */
  get mayShowOtherSite(): boolean {
    return this.isOnOtherSite || this.open?.isOtherSite === true
  }

  /** What another site sent the page back to the application with, such as a code and a state: secrets of the visitor, in memory alone. */
  get sentBack(): readonly string[] {
    return [...this.returned]
  }

  /** Whether the way over another site can be watched: Chrome tells the page's requests, as it does not after a refused `Network.enable`. */
  get canFollow(): boolean {
    return this.hasSeenRequest
  }

  /**
   * Listens to the page's document requests.
   * @param cdp - The page's channel.
   * @returns The event names to subscribe.
   * @example events.push(...awaitedDocument.watch(cdp))
   */
  watch(cdp: Pick<Cdp, 'on'>): string[] {
    cdp.on(
      'Network.requestWillBeSent',
      ({ type, frameId, requestId, loaderId, request }) => {
        if (type !== 'Document' || !this.options.isMainFrame(frameId)) return
        this.hasSeenRequest = true
        const isOtherSite = this.isOtherSite(request.url)
        // The way back, by the other site's page or by its redirect.
        if (this.mayShowOtherSite && !isOtherSite)
          this.noteWayBack(requestId, request)
        // A redirect sends the same request on, there or back.
        this.open = { requestId, loaderId, isOtherSite }
        this.options.gate.awaitDocument()
        this.tellGate()
      },
    )
    cdp.on('Network.loadingFailed', ({ requestId, errorText }) => {
      if (this.open?.requestId === requestId) this.noteFailure(errorText)
    })
    return ['Network.requestWillBeSent', 'Network.loadingFailed']
  }

  /**
   * Notes a commit of the page's main frame.
   * Called by {@link ConfiguredBrowserRun} for each one, also for a page that Chrome restored without a request.
   * @param document - The committed document; one that names no loader is taken for the awaited one. `unreachableUrl` is there for Chrome's own page about an address it could not reach.
   * @example awaitedDocument.noteDocument({ url: 'http://localhost:3000/orders', loaderId: 'loader-3' })
   */
  noteDocument({
    url,
    unreachableUrl,
    loaderId,
  }: Pick<Protocol.Page.Frame, 'url' | 'unreachableUrl'> & {
    loaderId?: string
  }): void {
    this.standing = this.standingAt(url, unreachableUrl)
    if (loaderId === undefined || this.isAwaited(loaderId)) this.end()
    else this.tellGate()
  }

  /** Whose page a committed document is; an empty one belongs to the site that opened it, which is the one that stood before. Called by {@link noteDocument}. */
  private standingAt(
    url: string,
    unreachableUrl: string | undefined,
  ): AwaitedDocument['standing'] {
    const address = unreachableUrl ?? url
    if (PAGE_OF_NO_SITE_PATTERN.test(address)) return this.standing
    if (!this.isOtherSite(address)) return 'home'
    return unreachableUrl === undefined ? 'other-site' : 'unreachable-site'
  }

  /** Whether a commit is that of the document which was asked for, or Chrome's own page after its request failed. Called by {@link noteDocument}. */
  private isAwaited(loaderId: string): boolean {
    return this.open?.loaderId === loaderId || this.open?.hasFailed === true
  }

  /** Keeps what the way back carries, and tells the run of what it did not know. Called for each request that leads from the other site to the application. */
  private noteWayBack(
    requestId: string,
    request: Protocol.Network.Request,
  ): void {
    if (request.hasPostData && request.postData === undefined)
      this.options.onLongFormSentBack(requestId)
    const news = valuesSentWith(request).filter(
      (value) => !this.returned.has(value),
    )
    for (const value of news) this.returned.add(value)
    if (news.length > 0) this.options.onSentBack(news)
  }

  /**
   * Ends the wait for a document that never comes: an answer that opens none (204, a download), or a request that was given up.
   * One of another site that failed otherwise is followed by Chrome's own page, which names the site, so the wait for it goes on.
   */
  private noteFailure(errorText: string): void {
    if (this.open?.isOtherSite && errorText !== GIVEN_UP) {
      this.open.hasFailed = true
      return
    }
    this.end()
  }

  private end(): void {
    this.open = undefined
    this.options.gate.endDocumentWait()
    this.tellGate()
  }

  private tellGate(): void {
    if (this.mayShowOtherSite) this.options.gate.withholdOtherSite()
    else this.options.gate.releaseOtherSite()
  }

  /**
   * Whether an address is one of another site. An empty page and Chrome's own page about an error name none; a `blob:` page is of the site that made it.
   * Asked for each document here, and by {@link ConfiguredBrowserRun} before it names where a page went.
   * @example awaitedDocument.isOtherSite('https://sign-in.example.test/authorize') // => true
   */
  isOtherSite(url: string): boolean {
    if (PAGE_OF_NO_SITE_PATTERN.test(url)) return false
    const origin = URL.parse(url)?.origin
    return origin !== undefined && !this.options.isOwned(origin)
  }
}
