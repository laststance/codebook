import type { Protocol } from 'devtools-protocol'

import {
  MILLISECONDS_PER_SECOND,
  PAGE_ANSWER_LIMIT_MS,
  PAGE_ANSWER_POLL_MS,
} from '../constants'
import type { Cdp } from '../runtimeSupport/cdp'
import { operationWindowOf } from '../utils/operationWindowOf'
import { pagesRequestPathOf } from '../utils/pagesRequestPathOf'
import type { PageMoment, PageRequest } from '../utils/pageStopHitVerdictOf'

/** How long an answer that is there whole may take until the address shows its page: React first loads the code of the page. A page that never shows is not waited for beyond this. */
const SHOWN_LIMIT_MS = 10_000
/** The most navigations kept; a page that asks without end pushes the oldest one out. */
const KEPT_NAVIGATION_LIMIT = 64

/** What {@link PageWay} asks the run. */
type PageWayOptions = {
  /** Whether an origin is the application's own. */
  isOwned(origin: string): boolean
  isMainFrame(frameId: string | undefined): boolean
  /** The address the main frame shows; `undefined` before the first page. */
  address(): string | undefined
  /** How many operations were sent. */
  operationsSent(): number
}

/** One request that leads to a page, or a server action, from its start to its end. */
type Navigation = PageRequest & {
  requestId: string
  /** How many operations had been sent when the page asked. */
  window: number
  /** Whether the page asked for itself again, as `router.refresh()` and a page that polls do: it leads nowhere. */
  isRefresh: boolean
  /** Whether its answer began to arrive. */
  isAnswered: boolean
  /** The wall time at which its answer had arrived whole, or failed; none while the application owes it. Next streams a page: the answer begins before a slow part of it is there. */
  endedAtMs?: number
  /**
   * What became of it: `asked` while it can still change the page, `shown` once the address shows its page, `over` when nothing comes of it any more.
   * A request is over when it failed without an answer, when the page asked for another page instead, and when a new document replaced the one that asked; Chrome reports no end of these.
   */
  state: 'asked' | 'shown' | 'over'
  /** Where the answer of a server action leads; the page goes there without a request of its own. */
  destination?: string
}

/** Whether a navigation can lead to another page: a refresh leads nowhere, and an action does not before its answer says so. */
const isLeading = ({ kind, destination, isRefresh }: Navigation): boolean =>
  !isRefresh && (kind !== 'action' || destination !== undefined)

/** The page a request asks for. A server action is posted to the page that stands, which says nothing of where it leads: that page is known with its answer. */
const pageOf = ({
  kind,
  address,
  destination,
}: Navigation): string | undefined =>
  destination ?? (kind === 'action' ? undefined : address)

/**
 * Whether an address shows the page a request asks for.
 * Where the page stays on its path and only its query changes, the query has to be the one that was asked for: a jump to an anchor of the page before is no arrival. The Pages Router asks for a page's data with a query of its own, which says nothing.
 * @example isArrival(tabRequest, 'http://localhost:3000/orders', 'http://localhost:3000/orders#top') // => false while /orders?tab=new is asked for
 */
function isArrival(
  navigation: Navigation,
  before: string | undefined,
  address: string,
): boolean {
  const target = pageOf(navigation)
  if (target === undefined || !isSamePage(target, address)) return false
  const isSamePath = before !== undefined && isSamePage(before, address)
  return (
    !isSamePath || navigation.kind === 'data' || isSameAddress(target, address)
  )
}

/** Reads a header whatever its letter case, since Next writes it in lower case and Chrome gives an answer's as it was sent. @example headerOf({ RSC: '1' }, 'rsc') // => '1' */
function headerOf(
  headers: Protocol.Network.Headers,
  name: string,
): string | undefined {
  return Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name,
  )?.[1]
}

/** Whether a request asks for the very address that stands, its query included; `_rsc` is Next's own mark. */
function isSameAddress(one: string, other: string): boolean {
  const [left, right] = [new URL(one), new URL(other)].map((address) => {
    address.searchParams.delete('_rsc')
    return `${address.origin}${address.pathname}${address.search}`
  })
  return left === right
}

/** Whether two addresses show the same page: the same path of the same origin. */
function isSamePage(one: string, other: string): boolean {
  const [left, right] = [new URL(one), new URL(other)]
  return left.origin === right.origin && left.pathname === right.pathname
}

/**
 * Follows where the main frame of a Next page is going: which page it asks for, when the answer comes and when the address shows it.
 *
 * Why it exists: Next evaluates and draws the next page's code while the address still reads the page before, and after a redirecting server action the browser asks for no page at all. A pause in that code can only be named with what the page had asked for by then.
 * What counts: a request for a document, for the App Router's content of a page (header `rsc`) and for the Pages Router's data of one (`/_next/data/…`), and a server action (header `next-action`) whose answer names a redirect. A prefetch and a refresh after a file changed lead nowhere.
 * Created by {@link ConfiguredBrowserRun} for a run that names pages; fed by the page's own `Network` events and by the changes of its address. Addresses stay inside the run; whatever is shown or saved goes through the run's masks first.
 * @example
 * const way = new PageWay({ isOwned, isMainFrame, address: () => 'http://localhost:3000/orders', operationsSent: () => 1 })
 * cdp.subscribe(way.watch(cdp)) // a click on a link to /orders/new
 * way.moment(1) // => { address: 'http://localhost:3000/orders', ahead: 'http://localhost:3000/orders/new', hasMoved: true }
 */
export class PageWay {
  private navigations: Navigation[] = []
  /** The wall time at which each operation's input was sent, by operation order. */
  private readonly dispatchedAtMs: number[] = []
  /** The time read at stops by then, by operation order. */
  private readonly heldAtDispatchMs: number[] = []
  /** How many operations had been sent when the address last changed; none before the first page. */
  private addressWindow = 0
  /** The address that stood when this part last heard of one. */
  private standing?: string
  /** The time the learner has read at stops so far, which counts for nothing: what is over, and since when the present stop stands. */
  private heldMs = 0
  private heldSinceMs?: number
  /** The wall time at which the program last went on from a stop. */
  private resumedAtMs = 0

  constructor(private readonly options: PageWayOptions) {}

  /**
   * Listens to the page's requests.
   * @param cdp - The page's channel.
   * @returns The event names to subscribe.
   * @example events.push(...pageWay.watch(cdp))
   */
  watch(cdp: Pick<Cdp, 'on'>): string[] {
    cdp.on('Network.requestWillBeSent', (event) => this.noteRequest(event))
    cdp.on('Network.responseReceived', (event) => this.noteAnswer(event))
    cdp.on('Network.loadingFinished', ({ requestId }) =>
      this.noteEnd(requestId),
    )
    cdp.on('Network.loadingFailed', ({ requestId }) => {
      const ended = this.noteEnd(requestId)
      // Next ends the answer of a page by itself once it has read what it needs, which Chrome reports as a failure.
      if (ended && !ended.isAnswered) ended.state = 'over'
    })
    return [
      'Network.requestWillBeSent',
      'Network.responseReceived',
      'Network.loadingFinished',
      'Network.loadingFailed',
    ]
  }

  /**
   * Records the wall time at which an operation's input was sent, so that a request belongs to the operation after which the page sent it and not to the one during which its event arrived.
   * @param operation - The operation (1-based) whose input is being sent.
   * @param wallMs - The wall clock in epoch milliseconds.
   * @example way.noteDispatch(1, Date.now())
   */
  noteDispatch(operation: number, wallMs: number): void {
    this.dispatchedAtMs[operation - 1] = wallMs
    this.heldAtDispatchMs[operation - 1] = this.heldUntil(wallMs)
  }

  /** Notes that the program stands at a stop: the time the learner reads there does not count against the page. @example way.noteHold() */
  noteHold(): void {
    this.heldSinceMs ??= Date.now()
  }

  /** Notes that the program goes on from a stop. @example way.noteResume() */
  noteResume(): void {
    this.noteLetGo()
    this.resumedAtMs = Date.now()
  }

  /** Notes that a pause which was no stop of the learner was let go on: the time it stood counts for nothing, and a wait since the last stop runs on. @example way.noteLetGo() */
  noteLetGo(): void {
    this.heldMs = this.heldUntil(Date.now())
    this.heldSinceMs = undefined
  }

  /**
   * Notes that the main frame shows another address: what led there is over.
   * Called by {@link ConfiguredBrowserRun} for a new document and for a change within one, after it kept the address.
   * @param isNewDocument - A new document ends every navigation of the one before.
   * @returns Whether the page changed with it, or a page that was asked for came; `false` for a page that only writes something into its address, as a map does while it moves, or that asked for itself.
   * @example way.noteAddress(false) // the App Router showed the page it had drawn
   */
  noteAddress(isNewDocument: boolean): boolean {
    const address = this.options.address()
    if (address === undefined) return isNewDocument
    this.addressWindow = this.options.operationsSent()
    const before = this.standing
    const isOtherPage =
      isNewDocument || before === undefined || !isSamePage(before, address)
    this.standing = address
    let hasArrived = false
    for (const navigation of this.navigations) {
      const isShown = isArrival(navigation, before, address)
      // Of what the page before asked for, only the new document itself can still be on its way: it is streamed.
      if (isNewDocument && !(navigation.kind === 'document' && isShown)) {
        navigation.state = 'over'
        continue
      }
      if (navigation.state !== 'asked' || !isShown) continue
      navigation.state = 'shown'
      hasArrived ||= isLeading(navigation)
    }
    return isOtherPage || hasArrived
  }

  /**
   * Says whether the page is still on its way to another one, so that what stands is the page before.
   * Called before an operation is sent: the button of the page before has the same place and the same words as the one that comes.
   * @param quietMs - How long a server action that leads nowhere may still change the page after its answer.
   * @param isActionCounted - Whether a server action that has not said where it leads counts; it can lead away too.
   * @returns `true` from the request until the address shows its page.
   * @example way.isUnderWay(500) // => true while /orders/18 is asked for and /orders/17 stands
   */
  isUnderWay(quietMs: number, isActionCounted = true): boolean {
    const nowMs = Date.now()
    return this.navigations.some((navigation) => {
      const { endedAtMs, isRefresh, state } = navigation
      if (state !== 'asked' || isRefresh) return false
      const leads = isLeading(navigation)
      if (!leads && !isActionCounted) return false
      return (
        endedAtMs === undefined ||
        nowMs - endedAtMs < (leads ? SHOWN_LIMIT_MS : quietMs)
      )
    })
  }

  /**
   * Tells how long a stop of an operation was waited for, in whole seconds: since the operation was sent, or since the program last went on from a stop.
   * @param operation - The operation (1-based).
   * @example way.waitedSeconds(2) // => 27
   */
  waitedSeconds(operation: number): number {
    const sinceMs = Math.max(
      this.dispatchedAtMs[operation - 1] ?? 0,
      this.resumedAtMs,
    )
    return Math.floor((Date.now() - sinceMs) / MILLISECONDS_PER_SECOND)
  }

  /**
   * Tells where the page stands and where it goes, now.
   * Called at the very moment a pause arrives: an instant later the address may have changed.
   * @param operation - The operation the stop follows.
   * @returns The address, the answered navigation the page is drawing, and whether the page moved since that operation; `undefined` before the first page.
   * @example way.moment(2)?.ahead // => 'http://localhost:3000/orders/new'
   */
  moment(operation: number): PageMoment | undefined {
    const address = this.options.address()
    if (address === undefined) return undefined
    // Only the latest one is drawn: the router drops an earlier one once another is asked for.
    const leading = this.navigations.filter(
      (navigation) => navigation.state === 'asked' && isLeading(navigation),
    )
    const latest = leading.at(-1)
    const ahead =
      latest?.isAnswered === true
        ? (latest.destination ?? latest.address)
        : undefined
    return {
      address,
      ...(ahead !== undefined && !isSamePage(ahead, address) && { ahead }),
      hasMoved:
        this.addressWindow >= operation ||
        leading.some(({ window }) => window >= operation),
    }
  }

  /**
   * Lists the requests the page sent since an operation that can make the server run a page's code.
   * @param operation - The operation the stop follows.
   * @returns The requests in the order they were sent, a refresh of the page that stands included.
   * @example way.requestsSince(1) // => [{ kind: 'action', address: 'http://localhost:3000/sign-in' }]
   */
  requestsSince(operation: number): PageRequest[] {
    return this.navigations
      .filter(({ window }) => window >= operation)
      .map(({ kind, address }) => ({ kind, address }))
  }

  /**
   * Tells how much longer to wait for something that the operation under way shall bring, once its time is over: a page that the server still compiles is late, not missing.
   * Called when a wait of the run or its deadline has run out.
   * @param boundMs - The time that the page has once its answer is there.
   * @returns The milliseconds left of `boundMs` since the last answer ended, or until the next look while an answer is owed; `0` when the operation led to no request, or once the program ran for {@link PAGE_ANSWER_LIMIT_MS} since the operation, the time at stops left out. A page that asks for itself again and a request nothing comes of do not count.
   * @example way.answerRestMs(20_000) // => 1000 while the server compiles /orders/new
   */
  answerRestMs(boundMs: number): number {
    const operation = this.options.operationsSent()
    const sentAtMs = this.dispatchedAtMs[operation - 1]
    if (sentAtMs === undefined) return 0
    const nowMs = Date.now()
    const readMs =
      this.heldUntil(nowMs) - (this.heldAtDispatchMs[operation - 1] ?? 0)
    const limitMs = PAGE_ANSWER_LIMIT_MS - (nowMs - sentAtMs - readMs)
    const asked = this.navigations.filter(
      ({ window, isRefresh, state }) =>
        window >= operation && !isRefresh && state !== 'over',
    )
    const isOwed = asked.some(({ endedAtMs }) => endedAtMs === undefined)
    const endedAtMs = Math.max(0, ...asked.map((ask) => ask.endedAtMs ?? 0))
    const restMs = isOwed ? PAGE_ANSWER_POLL_MS : endedAtMs + boundMs - nowMs
    return Math.max(0, Math.min(restMs, limitMs))
  }

  /** Takes a request that leads to a page; a redirect of a known one changes its address. */
  private noteRequest(event: Protocol.Network.RequestWillBeSentEvent): void {
    if (!this.options.isMainFrame(event.frameId)) return
    const url = event.request.url
    if (!this.isOwnAddress(url)) return
    const known = this.navigations.find(
      ({ requestId }) => requestId === event.requestId,
    )
    if (known && event.redirectResponse) {
      known.address = this.pageAddressOf(url, known.kind)
      // A page that asks for itself can be sent on to another one.
      known.isRefresh = this.isRefresh(known.kind, known.address)
      return
    }
    const kind = this.kindOf(event)
    if (known || !kind) return
    this.keep({
      requestId: event.requestId,
      kind,
      address: this.pageAddressOf(url, kind),
      isRefresh: this.isRefresh(kind, this.pageAddressOf(url, kind)),
      window: operationWindowOf(
        this.dispatchedAtMs,
        this.options.operationsSent(),
        event.wallTime === undefined
          ? undefined
          : event.wallTime * MILLISECONDS_PER_SECOND,
      ),
      isAnswered: false,
      state: 'asked',
    })
  }

  /** Whether a request asks for the very page that stands, as a page that polls does. A document is always a new one, and an action no page at all. */
  private isRefresh(kind: PageRequest['kind'], address: string): boolean {
    const standing = this.options.address()
    return (
      (kind === 'flight' || kind === 'data') &&
      standing !== undefined &&
      isSameAddress(address, standing)
    )
  }

  /** Adds a request to those that lead to a page, and gives up what it takes the place of: the page draws one next page. A server action still runs, and its answer can lead away. */
  private keep(asked: Navigation): void {
    if (asked.kind !== 'action' && !asked.isRefresh)
      for (const navigation of this.navigations)
        if (navigation.kind !== 'action') navigation.state = 'over'
    this.navigations.push(asked)
    if (this.navigations.length > KEPT_NAVIGATION_LIMIT)
      this.navigations.shift()
  }

  /** The time read at stops until a moment. */
  private heldUntil(wallMs: number): number {
    return (
      this.heldMs +
      (this.heldSinceMs === undefined
        ? 0
        : Math.max(0, wallMs - this.heldSinceMs))
    )
  }

  /** Notes that a request is over, whole or failed; gives it when it leads to a page. */
  private noteEnd(requestId: string): Navigation | undefined {
    const navigation = this.navigations.find(
      (candidate) => candidate.requestId === requestId,
    )
    if (navigation) navigation.endedAtMs = Date.now()
    return navigation
  }

  /** Notes that an answer began to arrive, and where the answer of a server action leads. */
  private noteAnswer({
    requestId,
    response,
  }: Protocol.Network.ResponseReceivedEvent): void {
    const navigation = this.navigations.find(
      (candidate) => candidate.requestId === requestId,
    )
    if (!navigation) return
    navigation.isAnswered = true
    if (navigation.kind !== 'action') return
    // Next writes `/orders;push` since version 15 and the address alone before.
    const target = headerOf(response.headers, 'x-action-redirect')?.replace(
      /;(?:push|replace)$/,
      '',
    )
    const destination =
      target === undefined
        ? undefined
        : URL.parse(target, navigation.address)?.href
    // An action without a redirect, or one that leads to another site, leads to no page of the application.
    if (destination !== undefined && this.isOwnAddress(destination))
      navigation.destination = destination
  }

  /** Names what a request is for, or nothing for every other one. */
  private kindOf({
    type,
    request: { url, headers },
  }: Protocol.Network.RequestWillBeSentEvent): PageRequest['kind'] | undefined {
    if (type === 'Document') return 'document'
    if (headerOf(headers, 'next-action') !== undefined) return 'action'
    const isLeadingNowhere =
      headerOf(headers, 'next-router-prefetch') !== undefined ||
      headerOf(headers, 'next-hmr-refresh') !== undefined ||
      headerOf(headers, 'purpose') === 'prefetch'
    if (isLeadingNowhere) return undefined
    if (headerOf(headers, 'rsc') !== undefined) return 'flight'
    return pagesRequestPathOf({ url, resourceType: type ?? 'Other' }) ===
      undefined
      ? undefined
      : 'data'
  }

  /** The address of the page a request asks for; the Pages Router asks for a page's data at an address of its own. */
  private pageAddressOf(url: string, kind: PageRequest['kind']): string {
    if (kind !== 'data') return url
    const path = pagesRequestPathOf({ url, resourceType: 'Fetch' })
    return path === undefined ? url : new URL(path, url).href
  }

  private isOwnAddress(url: string): boolean {
    const parsed = URL.parse(url)
    return parsed !== null && this.options.isOwned(parsed.origin)
  }
}
