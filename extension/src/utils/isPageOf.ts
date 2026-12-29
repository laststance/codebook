import { mostSpecificNextRouteOf } from './mostSpecificNextRouteOf'
import { nextRequestedSegmentsOf } from './nextRequestedSegmentsOf'
import {
  nextRoutePrecedenceOf,
  SEGMENT_PRECEDENCE,
  segmentPrecedenceOf,
} from './nextRoutePrecedenceOf'

/**
 * Says whether a declared page is a route pattern, so that it means every page of the route and not one address.
 * Called by {@link isPageOf}, and by {@link ConfiguredBrowserRun} when it looks for the page's file.
 * @param declared - A declared `page`.
 * @returns `true` when one of its segments stands in brackets as Next writes them.
 * @example isPagePattern('/orders/[id]') // => true
 */
export function isPagePattern(declared: string): boolean {
  return declared
    .split('/')
    .some(
      (segment) => segmentPrecedenceOf(segment) !== SEGMENT_PRECEDENCE.static,
    )
}

/** Decodes the fixed parts of a route pattern, as an address is decoded before the two are compared; a part that cannot be decoded stays as it is. Called by {@link isPageOf}. @example decodedPattern('/tags/caf%C3%A9/[id]') // => '/tags/café/[id]' */
function decodedPattern(pattern: string): string {
  try {
    return pattern.split('/').map(decodeURIComponent).join('/')
  } catch {
    return pattern
  }
}

/**
 * Says whether an address shows the page a stop or an operation declares.
 *
 * Why it exists: `/orders/17` and `/orders/18` are two pages of one route. A declared path means that very page, so an input for one order never reaches another; only a written pattern means every page of the route. An address that a more specific page of the application answers (`/orders/new`) belongs to that page and not to the pattern beside it.
 * Called by {@link PageWay} and by the wait before an operation.
 * @param declared - The declared `page`: a path or a route pattern.
 * @param address - The address to judge: a path or a whole address.
 * @param routes - The application's own routes ({@link nextPagesOf}); none when they are not known, as under `vite-dev`.
 * @returns `true` when the address shows the declared page; `false` for every other one, also for one that cannot be read.
 * @example
 * isPageOf('/orders/[id]', '/orders/17', ['/orders/[id]', '/orders/new']) // => true
 * isPageOf('/orders/[id]', '/orders/new', ['/orders/[id]', '/orders/new']) // => false
 * isPageOf('/orders/17', '/orders/18', ['/orders/[id]']) // => false
 */
export function isPageOf(
  declared: string,
  address: string,
  routes: readonly string[] = [],
): boolean {
  let requested: string[]
  try {
    requested = nextRequestedSegmentsOf(address)
  } catch {
    // An address or a percent escape that cannot be read shows no declared page.
    return false
  }
  if (!isPagePattern(declared)) {
    const wanted = nextRequestedSegmentsOf(declared)
    return (
      wanted.length === requested.length &&
      wanted.every((segment, index) => segment === requested[index])
    )
  }
  const pattern = declared.length > 1 ? declared.replace(/\/$/, '') : declared
  if (nextRoutePrecedenceOf(decodedPattern(pattern), requested) === undefined)
    return false
  const served = mostSpecificNextRouteOf(
    routes.map((route) => [route, route] as const),
    address,
  )
  return served === undefined || served === pattern
}
