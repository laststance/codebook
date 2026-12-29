/** A segment whose folder intercepts another route: `(.)`, `(..)`, `(..)(..)` or `(...)`, and the segment it stands for. */
const INTERCEPTING_SEGMENT = /^(\(\.\)|(?:\(\.\.\))+|\(\.\.\.\))(.+)$/

/**
 * Gives the route whose address the browser shows for a route that Next renders.
 *
 * Why it exists: Next draws a page over another one from a folder such as `feed/(..)photo/[id]`, and its work store names that folder, while the address, and so the declared page, reads `/photo/[id]`.
 * Called by {@link renderHitVerdictOf} for the route a server pause renders.
 * @param route - The route as Next names it.
 * @returns The route of the address; a route that intercepts nothing as it is.
 * @example
 * interceptedRouteOf('/feed/(..)photo/[id]') // => '/photo/[id]'
 * interceptedRouteOf('/orders/[id]') // => '/orders/[id]'
 */
export function interceptedRouteOf(route: string): string {
  const segments: string[] = []
  for (const segment of route.split('/').filter(Boolean)) {
    const [, marker, own] = INTERCEPTING_SEGMENT.exec(segment) ?? []
    if (marker === undefined || own === undefined) {
      segments.push(segment)
      continue
    }
    // Each pair of dots climbs one route segment, three dots climb to the root, and one dot stays.
    if (marker === '(...)') segments.length = 0
    else if (marker !== '(.)')
      segments.length = Math.max(0, segments.length - marker.length / 4)
    segments.push(own)
  }
  return `/${segments.join('/')}`
}
