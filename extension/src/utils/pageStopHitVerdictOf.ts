import type { ObservedPage } from '../configuredStudySchemas'

import { interceptedRouteOf } from './interceptedRouteOf'
import { isPagePattern } from './isPageOf'

/** Why a run lets a hit of a later page's stop go on. */
export type PageStopResumeReason =
  /** The code ran for another page than the declared one. */
  | 'other-page'
  /** Next's server drew the page's component for the first answer; the page itself runs it afterwards. */
  | 'server-copy'
  /** The server ran a line that is declared for the page, in code of its own: a Server Component, a Server Action or a route handler. */
  | 'in-server'
  /** The server ran a line that is declared for the page, and nothing tells for what: as its file was loaded, or in a callback that no request stands behind. */
  | 'server-run'
  /** In the Pages Router: a data function of a page ran a line that is declared for the page itself. */
  | 'in-data-function'
  /** In the Pages Router: an API route ran the line. */
  | 'in-api-route'
  /** In the Pages Router: the server drew the page, outside `getServerSideProps` and `getStaticProps`. */
  | 'outside-data-function'
  /** In the project's proxy: a prefetch, an image, or another request that is no visit of the page. */
  | 'no-visit'
  /** In the project's proxy, behind an `await` in Next 14: the request has no address there, and the page asked for nothing that it can be. */
  | 'unnamed-request'
  /** In the project's proxy: Next named no request that the line serves, so its cookies are not known either. */
  | 'unread-request'
  /** The project's proxy ran a line that is declared for a page's own code. */
  | 'in-guard'
  /** A page's own code ran a line that is declared for the project's proxy. */
  | 'outside-guard'
  /** The page drew itself after the stop was armed and before its operation was sent. */
  | 'before-operation'
  /** The line ran for a request that Codebook made itself while it prepared the page, and not as its own file was loaded. */
  | 'preparation'
  /** The debugger paused past the lines that the stop's citation holds; the run goes on without the stop. */
  | 'outside-citation'
  /** On Turbopack: nothing proves which code ran ({@link UnprovenReason}). */
  | 'unproven'

/** What a hit of a later page's stop means: the learner's pause, with the address and how it is known, or a hit the run resumes and counts. */
export type PageStopHitVerdict =
  | {
      action: 'pause'
      /** The page's address as observed; absent when only the route is known. */
      address?: string
      basis: ObservedPage['basis']
    }
  | { action: 'resume'; reason: PageStopResumeReason }

/** Where the page stood and where it was going, at one moment. */
export type PageMoment = {
  /** The main frame's address. */
  address: string
  /** The address of a navigation whose answer had begun to arrive, while the main frame still showed another one. */
  ahead?: string
  /** Whether the page asked for another page, or its address changed, since the stop's operation was sent. */
  hasMoved: boolean
}

/** A request of the page that can make the server run a page's code. */
export type PageRequest = {
  /** `action` is a server action, which the page posts to its own address; every other kind asks for the page it names. */
  kind: 'document' | 'flight' | 'data' | 'action'
  address: string
}

/**
 * Decides whether a pause in the page's own copy of a module is the stop of the declared page.
 *
 * Why it exists: Next draws the next page while the address still reads the page before, and a component can stand on both. The address is therefore asked first, then the navigation whose answer the page is drawing. With neither, a file that came to the page only after the operation is shown as unconfirmed, since the client router can take a page from its cache without a request; a file that was there before belongs to the page that stands.
 * Called by {@link PageStops} for a pause of the browser.
 * @param moment - Where the page stood at the pause.
 * @param isPage - Whether an address shows the declared page.
 * @param isFileNew - Whether the page loaded the stop's file for the first time after the operation.
 * @returns The verdict.
 * @example
 * pageHitVerdictOf({ address: '/orders', ahead: '/orders/new', hasMoved: true }, (address) => address === '/orders/new', true)
 * // => { action: 'pause', address: '/orders/new', basis: 'navigation' }
 */
export function pageHitVerdictOf(
  { address, ahead, hasMoved }: PageMoment,
  isPage: (address: string) => boolean,
  isFileNew: boolean,
): PageStopHitVerdict {
  const isHere = isPage(address)
  if (ahead === undefined) {
    if (isHere) return { action: 'pause', address, basis: 'address' }
  } else {
    // The page is left while another one is drawn: a file that came with that one is its code, an older one can be either's.
    const isAhead = isPage(ahead)
    if (isHere && !isFileNew)
      return { action: 'pause', address, basis: 'unconfirmed' }
    if (isAhead) return { action: 'pause', address: ahead, basis: 'navigation' }
    if (isHere) return { action: 'resume', reason: 'other-page' }
  }
  return !hasMoved && isFileNew
    ? { action: 'pause', address, basis: 'unconfirmed' }
    : { action: 'resume', reason: 'other-page' }
}

/**
 * Says how sure a render of the route is the declared page's when that page was asked for.
 * Next names the route alone, and the server also finishes a request the page gave up: with another page of the route asked for, too, nobody can tell whose render it is.
 * Called by {@link renderHitVerdictOf}.
 * @example basisBeside([{ kind: 'flight', address: '/orders/18' }], (address) => address.startsWith('/orders/')) // => 'unconfirmed'
 */
function basisBeside(
  others: readonly PageRequest[],
  isRoute: (address: string) => boolean,
): 'route' | 'unconfirmed' {
  return others.some(({ address }) => isRoute(address))
    ? 'unconfirmed'
    : 'route'
}

/** The address of the one page that requests name; `undefined` when they name none or several pages of a route. @example onlyPageOf([{ kind: 'flight', address: '/orders/18' }, { kind: 'flight', address: '/orders/19' }]) // => undefined */
function onlyPageOf(requests: readonly PageRequest[]): string | undefined {
  const pathOf = (address: string): string =>
    URL.parse(address)?.pathname ?? address
  const [first, ...others] = requests.map(({ address }) => address)
  return first !== undefined &&
    others.every((other) => pathOf(other) === pathOf(first))
    ? first
    : undefined
}

/**
 * Decides whether a pause in a server action is the stop of the declared page: an action is its sender's alone, whichever page's server code Next runs it with, and whatever else the declared page was asked for.
 * Called by {@link renderHitVerdictOf} once an action was sent since the operation.
 * @param asked - The requests for the declared page.
 * @param address - The page's address.
 * @example actionHitVerdictOf([{ kind: 'flight', address: '/orders/17' }], '/orders/18') // => { action: 'resume', reason: 'other-page' }, since /orders/17 sent no action
 */
function actionHitVerdictOf(
  asked: readonly PageRequest[],
  address: string,
): PageStopHitVerdict {
  const sent = asked.filter(({ kind }) => kind === 'action')
  if (sent.length === 0) return { action: 'resume', reason: 'other-page' }
  const sender = onlyPageOf(sent)
  return sender === undefined
    ? { action: 'pause', address, basis: 'unconfirmed' }
    : { action: 'pause', address: sender, basis: 'address' }
}

/**
 * Decides whether a pause of an App Router page's server code (its render, a server action, or what they call) is the stop of the declared page.
 *
 * Why it exists: Next's own work store names the route it renders, and one route holds many pages (`/orders/[id]`); the page's request after the operation says which one was asked for. After a redirecting action Next renders the next page inside the action's request, so no request names that page and the route alone is known.
 * Called by {@link PageStops} for a pause of the server.
 * @param hit - What was read at the pause: the route Next renders (`undefined` when it could not be read), whether the code ran in the layer of server actions, the requests of the page since the operation, the page's address, and the declared page with its route.
 * @param isPage - Whether an address shows the declared page.
 * @param isRoute - Whether an address shows any page of its route.
 * @returns The verdict.
 * @example
 * renderHitVerdictOf({ renderedRoute: '/orders', isAction: false, requests: [{ kind: 'action', address: '/sign-in' }], address: '/sign-in', declared: '/orders', route: '/orders' }, (address) => address === '/orders', (address) => address === '/orders')
 * // => { action: 'pause', basis: 'route' }
 */
export function renderHitVerdictOf(
  hit: {
    renderedRoute: string | undefined
    isAction: boolean
    requests: readonly PageRequest[]
    address: string
    declared: string
    route: string
  },
  isPage: (address: string) => boolean,
  isRoute: (address: string) => boolean,
): PageStopHitVerdict {
  const { renderedRoute, isAction, requests, address, declared, route } = hit
  const asked = requests.filter((request) => isPage(request.address))
  const askedPage = onlyPageOf(asked)
  const hasAction = requests.some(({ kind }) => kind === 'action')
  if (isAction && hasAction) return actionHitVerdictOf(asked, address)
  if (renderedRoute === undefined)
    // Without the route a request for the page, the page itself, or an action that may have led there makes it likely and never certain.
    return asked.length > 0 || isPage(address) || hasAction
      ? { action: 'pause', address, basis: 'unconfirmed' }
      : { action: 'resume', reason: 'other-page' }
  if (interceptedRouteOf(renderedRoute) !== route)
    return { action: 'resume', reason: 'other-page' }
  if (asked.length > 0) {
    const others = requests.filter(({ address: other }) => !isPage(other))
    return {
      action: 'pause',
      // Of two records that were asked for, nobody can tell whose render it is; the route holds for both.
      ...(askedPage !== undefined && { address: askedPage }),
      basis: basisBeside(others, isRoute),
    }
  }
  // The route is the declared one and its page was not asked for: another page of the route was, or an action led here.
  const isWholeRoute = isPagePattern(declared) || !isPagePattern(route)
  if (hasAction)
    return isWholeRoute
      ? { action: 'pause', basis: 'route' }
      : { action: 'pause', address, basis: 'unconfirmed' }
  return requests.length > 0
    ? { action: 'resume', reason: 'other-page' }
    : { action: 'pause', address, basis: 'unconfirmed' }
}

/**
 * Decides whether a pause in `getServerSideProps` or `getStaticProps` is the stop of the declared page, once Next's renderer named the declared page's route.
 *
 * Why it exists: the renderer names the route alone, and one route holds many pages (`/orders/[id]`). What the page asked for since the operation says which one is meant; of two records that were asked for, nobody can tell whose data the pause belongs to.
 * Called by {@link PageStops} for a pause of the server in the Pages Router.
 * @param requests - The requests of the page since the operation.
 * @param isPage - Whether an address shows the declared page.
 * @param address - The page's address.
 * @returns The verdict.
 * @example dataFunctionHitVerdictOf([{ kind: 'data', address: '/orders/18' }], (address) => address === '/orders/18', '/orders') // => { action: 'pause', address: '/orders/18', basis: 'route' }
 */
export function dataFunctionHitVerdictOf(
  requests: readonly PageRequest[],
  isPage: (address: string) => boolean,
  address: string,
): PageStopHitVerdict {
  const visits = requests.filter(({ kind }) => kind !== 'action')
  const asked = visits.filter((request) => isPage(request.address))
  if (asked.length === 0 && visits.length > 0)
    return { action: 'resume', reason: 'other-page' }
  const askedPage = onlyPageOf(asked)
  return askedPage === undefined
    ? { action: 'pause', address, basis: 'unconfirmed' }
    : { action: 'pause', address: askedPage, basis: 'route' }
}
