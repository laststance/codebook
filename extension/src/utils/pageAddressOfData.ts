import { pagesRequestPathOf } from './pagesRequestPathOf'

/**
 * Names the page that a request of Next's Pages Router for its data stands for.
 *
 * Why it exists: that router asks for `/_next/data/<build>/orders.json` when a link leads to `/orders`, and a project can tell Next to show its proxy that address too.
 * Called by {@link PageWay} for a request of the page and by {@link readGuardedRequest} for the one the proxy serves.
 * @param url - The address asked for.
 * @returns The page's own address without its query, which holds the route's parameters too; the address itself for every other request.
 * @example pageAddressOfData('http://localhost:3000/_next/data/development/orders/7.json?id=7') // => 'http://localhost:3000/orders/7'
 */
export function pageAddressOfData(url: string): string {
  const path = pagesRequestPathOf({ url, resourceType: 'Fetch' })
  return path === undefined ? url : new URL(path, url).href
}
