import type { Protocol } from 'devtools-protocol'

import {
  MILLISECONDS_PER_SECOND,
  PAGE_ANSWER_LIMIT_MS,
  PAGE_ANSWER_POLL_MS,
} from '../constants'
import type { Cdp } from '../runtimeSupport/cdp'
import type { RequestBeside } from '../utils/guardHitVerdictOf'
import { operationWindowOf } from '../utils/operationWindowOf'
import { pageAddressOfData } from '../utils/pageAddressOfData'
import { pagesRequestPathOf } from '../utils/pagesRequestPathOf'
import type { PageMoment, PageRequest } from '../utils/pageStopHitVerdictOf'

/** How long an answer that is there whole may take until the address shows its page: React first loads the code of the page. A page that never shows is not waited for beyond this. */
const SHOWN_LIMIT_MS = 10_000
/** The most navigations, and the most requests beside them, that are kept; a page that asks without end pushes the oldest one out. */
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
  /** Told of each redirect of a visit, with the operation after which the page asked. */
  onRedirect?(operation: number, redirect: PageRedirect): void
}

/** One answer that sent a visit on to another address, as the browser reported it. An address of another site is left out. */
export type PageRedirect = { status: number; from?: string; to?: string }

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
  /** Where the answer of a server action leads, or of the Pages Router's data where the proxy redirects; the page goes there by itself. */
  destination?: string
  /** Whether a redirect led, or the answer of a server action leads, to another site, whose address is kept nowhere. */
  isAway?: boolean
}

/** Whether a navigation can lead to another page: a refresh leads nowhere, and an action does not before its answer says so. */
const isLeading = ({ kind, destination, isRefresh }: Navigation): boolean =>
  !isRefresh && (kind !== 'action' || destination !== undefined)

/** Whether nobody knows where a navigation leads: a server action that has named no page of the application and no other site. */
const isOpen = (navigation: Navigation): boolean =>
  !isLeading(navigation) && !navigation.isAway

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

/** Whether the application has not begun to answer a request for a page. An action asks for none, and a refresh only for the page that stood when it was sent. Called by {@link PageWay.owedPage}. */
const isOwed = ({
  kind,
  state,
  isRefresh,
  isAnswered,
  endedAtMs,
}: Navigation): boolean =>
  kind !== 'action' &&
  !isRefresh &&
  state === 'asked' &&
  !isAnswered &&
  endedAtMs === undefined

/** The header in which the answer to a request of the router names the page to go to. Read by {@link destinationIn}. */
const REDIRECT_HEADERS: Partial<Record<Navigation['kind'], string>> = {
  action: 'x-action-redirect',
  data: 'x-nextjs-redirect',
}

/** Reads the address of the page that the answer to a request of the router names; `undefined` for an answer that names none. Called by {@link PageWay} for each answer. @example destinationIn({ 'x-action-redirect': '/orders;push' }, action) // => 'http://localhost:3000/orders' */
function destinationIn(
  headers: Protocol.Network.Headers,
  { kind, address }: Navigation,
): string | undefined {
  const name = REDIRECT_HEADERS[kind]
  const target = name && headerOf(headers, name)
  // Next writes `/orders;push` after an action since version 15 and the address alone before.
  return target
    ? URL.parse(target.replace(/;(?:push|replace)$/, ''), address)?.href
    : undefined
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

/**
 * Whether the page fetches another one ahead of a visit; the Pages Router marks it in its own way.
 * In development the App Router fetches nothing ahead, but Next 13 and 14 send the visit itself with the mark of a prefetch (`next-router-prefetch`). A real one names the segment it fetches.
 */
const isPrefetch = (headers: Protocol.Network.Headers): boolean =>
  headerOf(headers, 'next-router-segment-prefetch') !== undefined ||
  headerOf(headers, 'x-middleware-prefetch') !== undefined ||
  headerOf(headers, 'purpose') === 'prefetch' ||
  headerOf(headers, 'sec-purpose')?.startsWith('prefetch') === true

/** What a page loads for itself, which never looks like a visit. */
const PARTS_OF_A_PAGE: ReadonlySet<Protocol.Network.ResourceType | undefined> =
  new Set(['Script', 'Stylesheet', 'Image', 'Font', 'Media'])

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
 * It also tells each redirect of a visit, so a run can say where the application sent the visitor.
 * What counts: a request for a document, for the App Router's content of a page (header `rsc`) and for the Pages Router's data of one (`/_next/data/…`), and a server action (header `next-action`) whose answer names a redirect. A prefetch and a refresh after a file changed lead nowhere.
 * Created by {@link ConfiguredBrowserRun} for a run that names pages; fed by the page's own `Network` events and by the changes of its address. Addresses stay inside the run; whatever is shown or saved goes through the run's masks first.
 * @example
 * const way = new PageWay({ isOwned, isMainFrame, address: () => 'http://localhost:3000/orders', operationsSent: () => 1 })
 * cdp.subscribe(way.watch(cdp)) // a click on a link to /orders/new
 * way.moment(1) // => { address: 'http://localhost:3000/orders', ahead: 'http://localhost:3000/orders/new', hasMoved: true }
 */
export class PageWay {
  private navigations: Navigation[] = []
  /** What the page asked the application for beside its visits, with the number of operations sent by then. */
  private readonly beside: (RequestBeside & { window: number })[] = []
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

  /** Leaves a time out of what counts since the answers to the page's requests: the program stood in it, and the run waited to hear where. Called by {@link ConfiguredBrowserRun.leaveOut}. @example way.leaveOut(19_000) // answerRestMs(20_000) is 19 s longer */
  leaveOut(milliseconds: number): void {
    for (const navigation of this.navigations)
      if (navigation.endedAtMs !== undefined)
        navigation.endedAtMs = Math.min(
          Date.now(),
          navigation.endedAtMs + milliseconds,
        )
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
    return this.underWay(quietMs, isActionCounted).length > 0
  }

  /**
   * Names the other page that the application is on its way to, where nothing but an address can say it: a server action that has not told where it leads is left out.
   * Called for the refusal of an operation whose page stands there and is being left.
   * @returns Its address, which another site has none of, and whether its answer is there already; `undefined` while nothing leads away.
   * @example way.nextPage(500) // => { address: 'http://localhost:3000/orders', isAnswered: false }
   */
  nextPage(
    quietMs: number,
  ): { address?: string; isAnswered: boolean } | undefined {
    const next = this.underWay(quietMs, false).at(-1)
    return (
      next && {
        address: next.isAway ? undefined : pageOf(next),
        isAnswered: next.isAnswered,
      }
    )
  }

  /** Whether the application is known to leave for another site, by the answer that named it: what stands is then no page to act on, whichever one an operation names. Asked before an input. @example way.isLeavingSite(500) // => true once a sign-in action answered with the service's address, until that site's document comes */
  isLeavingSite(quietMs: number): boolean {
    return this.underWay(quietMs, false).some(({ isAway }) => isAway)
  }

  /** How many server actions of the page are open, so that nobody knows where they lead. Told in the journal beside an operation that was sent nevertheless. @example way.openActions(500) // => 1 */
  openActions(quietMs: number): number {
    return this.underWay(quietMs, true).filter(isOpen).length
  }

  /** Lists what can still change the page that stands. Called by {@link isUnderWay}, {@link nextPage}, {@link isLeavingSite} and {@link openActions}, which say what counts. */
  private underWay(quietMs: number, isActionCounted: boolean): Navigation[] {
    const nowMs = Date.now()
    return this.navigations.filter((navigation) => {
      const { endedAtMs, isRefresh, state } = navigation
      if (state !== 'asked' || isRefresh) return false
      const leads = !isOpen(navigation)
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
   * Names the page that was asked for and is not answered yet: a server that stands at a stop holds that answer back.
   * Called by {@link PageStops} for a pause of the server whose stop names no page.
   * @returns Its address; `undefined` while no answer of a page is owed, or only one of the page that stands.
   * @example way.owedPage() // => 'http://localhost:3000/orders' while the server renders it
   */
  owedPage(): string | undefined {
    const standing = this.options.address()
    return this.navigations.findLast(
      (navigation) =>
        isOwed(navigation) &&
        (standing === undefined || !isSamePage(navigation.address, standing)),
    )?.address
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
   * Lists what the page asked the application for beside its visits since an operation: pages fetched ahead, and what its code fetched by itself.
   * Called by {@link PageStops} for a pause in the project's proxy, which such a request passes as a visit does.
   * @param operation - The operation the stop follows.
   * @returns Their addresses, and whether each only fetched a page ahead.
   * @example way.besideSince(1) // => [{ address: 'http://localhost:3000/orders?_rsc=1a2b', isPrefetch: true }]
   */
  besideSince(operation: number): RequestBeside[] {
    return this.beside
      .filter(({ window }) => window >= operation)
      .map(({ address, isPrefetch }) => ({ address, isPrefetch }))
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
      // What was sent on to another site is no debt of the application any more.
      ({ window, isRefresh, state, isAway }) =>
        window >= operation && !isRefresh && !isAway && state !== 'over',
    )
    const isOwed = asked.some(({ endedAtMs }) => endedAtMs === undefined)
    const endedAtMs = Math.max(0, ...asked.map((ask) => ask.endedAtMs ?? 0))
    const restMs = isOwed ? PAGE_ANSWER_POLL_MS : endedAtMs + boundMs - nowMs
    return Math.max(0, Math.min(restMs, limitMs))
  }

  /** Takes a request that leads to a page; a redirect of a known one changes its address. */
  private noteRequest(event: Protocol.Network.RequestWillBeSentEvent): void {
    const url = event.request.url
    const known = this.navigations.find(
      ({ requestId }) => requestId === event.requestId,
    )
    if (known && event.redirectResponse) {
      this.followRedirect(known, event.redirectResponse.status, url)
      return
    }
    if (known || !this.isOwnAddress(url)) return
    const window = operationWindowOf(
      this.dispatchedAtMs,
      this.options.operationsSent(),
      event.wallTime === undefined
        ? undefined
        : event.wallTime * MILLISECONDS_PER_SECOND,
    )
    // A frame in the page goes nowhere with it, but the application answers it alike.
    const kind = this.options.isMainFrame(event.frameId)
      ? this.kindOf(event)
      : undefined
    if (!kind) {
      this.keepBeside(event, window)
      return
    }
    const address = this.pageAddressOf(url, kind)
    this.keep({
      requestId: event.requestId,
      kind,
      address,
      isRefresh: this.isRefresh(kind, address),
      window,
      isAnswered: false,
      state: 'asked',
    })
  }

  /** Follows a visit to where its answer sent it, and tells it. Another site's address is kept nowhere: the way back from there names it as none. */
  private followRedirect(
    known: Navigation,
    status: number,
    target: string,
  ): void {
    const from = known.isAway ? undefined : known.address
    known.isAway = !this.isOwnAddress(target)
    if (!known.isAway) {
      known.address = this.pageAddressOf(target, known.kind)
      // A page that asks for itself can be sent on to another one.
      known.isRefresh = this.isRefresh(known.kind, known.address)
    }
    this.tellRedirect(known, status, from)
  }

  /** Tells where an answer sent a visit; `from` is absent on the way back from another site. Called by {@link followRedirect}. */
  private tellRedirect(
    { isAway, address, window }: Navigation,
    status: number,
    from: string | undefined,
  ): void {
    const known = from === undefined ? { status } : { status, from }
    if (isAway) return this.options.onRedirect?.(window, known)
    // Next sends its router on to the same address with another mark of its own (`_rsc`), which leads nowhere. An application that sends a visitor to the very same address, with a new cookie for example, is told.
    const isMarkAlone =
      from !== undefined && from !== address && isSameAddress(from, address)
    if (!isMarkAlone)
      this.options.onRedirect?.(window, { ...known, to: address })
  }

  /** Keeps a request that is no visit and can look like one: a page fetched ahead, or a `fetch` of the page's own code or of a frame in it. Scripts, pictures and styles do not. */
  private keepBeside(
    {
      request: { url, headers },
      type,
    }: Protocol.Network.RequestWillBeSentEvent,
    window: number,
  ): void {
    if (PARTS_OF_A_PAGE.has(type)) return
    // The Pages Router fetches the data of the page.
    const address = this.pageAddressOf(url, 'data')
    this.beside.push({ address, isPrefetch: isPrefetch(headers), window })
    if (this.beside.length > KEPT_NAVIGATION_LIMIT) this.beside.shift()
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

  /** Notes that an answer began to arrive, and where it leads when it names another page. */
  private noteAnswer({
    requestId,
    response,
  }: Protocol.Network.ResponseReceivedEvent): void {
    const navigation = this.navigations.find(
      (candidate) => candidate.requestId === requestId,
    )
    if (!navigation) return
    navigation.isAnswered = true
    this.noteNamedRedirect(navigation, response)
  }

  /** Notes the page that an answer names in a header, where the router goes by itself: Next's after a server action that redirects, and the Pages Router's when the project's proxy sends its request for a page's data on. */
  private noteNamedRedirect(
    navigation: Navigation,
    { status, headers }: Protocol.Network.Response,
  ): void {
    const destination = destinationIn(headers, navigation)
    if (destination === undefined) return
    // One that leads to another site leads to no page of the application; its address is kept nowhere.
    const isOwn = this.isOwnAddress(destination)
    if (isOwn) navigation.destination = destination
    else navigation.isAway = true
    this.options.onRedirect?.(navigation.window, {
      status,
      from: navigation.address,
      ...(isOwn && { to: destination }),
    })
  }

  /** Names what a request is for, or nothing for every other one. */
  private kindOf({
    type,
    request: { url, headers },
  }: Protocol.Network.RequestWillBeSentEvent): PageRequest['kind'] | undefined {
    // A page can be fetched ahead as a document, too.
    if (isPrefetch(headers)) return undefined
    if (type === 'Document') return 'document'
    if (headerOf(headers, 'next-action') !== undefined) return 'action'
    if (headerOf(headers, 'next-hmr-refresh') !== undefined) return undefined
    if (headerOf(headers, 'rsc') !== undefined) return 'flight'
    return pagesRequestPathOf({ url, resourceType: type ?? 'Other' }) ===
      undefined
      ? undefined
      : 'data'
  }

  /** The address of the page a request asks for; the Pages Router asks for a page's data at an address of its own. */
  private pageAddressOf(url: string, kind: PageRequest['kind']): string {
    return kind === 'data' ? pageAddressOfData(url) : url
  }

  private isOwnAddress(url: string): boolean {
    const parsed = URL.parse(url)
    return parsed !== null && this.options.isOwned(parsed.origin)
  }
}
