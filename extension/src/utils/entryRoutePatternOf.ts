import { appRouteSegmentsOf } from './appRouteSegmentsOf'

/**
 * Converts the App paths manifest key the run resolved for the entry into the URL pattern Next's work store reports as `route`.
 *
 * Why it exists: the work store holds the route in URL form without route groups (`/shop`, `/shop/orders/[id]/edit`), while the manifest key is `/shop/(overview)/page`; the entry-route check compares the two in one form. {@link appRouteSegmentsOf} reads manifest keys only, so the store value is never passed to it. Called by {@link ConfiguredBrowserRun} once the entry route is resolved.
 * @param manifestKey - An App paths manifest key such as `/shop/(overview)/page`.
 * @returns The URL pattern (`/shop`), `/` for the root page, `undefined` for a key that names no page.
 * @example
 * entryRoutePatternOf('/shop/(overview)/page') // => '/shop'
 * entryRoutePatternOf('/page') // => '/'
 * entryRoutePatternOf('/api/hello/route') // => undefined
 */
export function entryRoutePatternOf(manifestKey: string): string | undefined {
  const segments = appRouteSegmentsOf(manifestKey)
  return segments === undefined ? undefined : `/${segments.join('/')}`
}
