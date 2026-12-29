import { REDACTION_MASK } from '../constants'

import type { PagePlace } from './pagePlaceOf'
import { pageWordsOf } from './pageWordsOf'

/** Gives the path that tells a page from the others of its route; a hidden one tells nothing. */
function knownPathOf({ path }: PagePlace): string | undefined {
  return path === `/${REDACTION_MASK}` ? undefined : path
}

/**
 * Says whether two moments stand on one page, as far as the recording knows: by the path of both, else by their route, since a pause in the server often knows the route alone.
 * A page that is not confirmed is never one with a confirmed one, and a page that was only asked for none with one that stood.
 */
function isOnePage(one: PagePlace, other: PagePlace): boolean {
  if (one.isAskedFor !== other.isAskedFor) return false
  if ((one.basis === 'unconfirmed') !== (other.basis === 'unconfirmed'))
    return false
  const [path, otherPath] = [knownPathOf(one), knownPathOf(other)]
  if (path !== undefined && otherPath !== undefined) return path === otherPath
  return one.route !== undefined && one.route === other.route
}

/**
 * Says of a list of moments where it comes to another page of the application, in the words that stand beside a stop.
 *
 * Why it exists: several stops in a row often stand on one page, and its name on each of them would hide where the page changes. Called for each list of a replay that names pages: the observed moments, the steps of the summary and the rows of a Trace Table.
 * @param pages - The page of each moment in the order of the list; `undefined` for one without a page, which changes nothing.
 * @returns For each moment `on <page>`, or `asked for <page>` for a pause that only served the request for it, where its page is another one than before; else `undefined`.
 * @example
 * pagesWhereChanged([{ route: '/orders/[id]', basis: 'route' }, { path: '/orders/17', route: '/orders/[id]', basis: 'address' }]) // => ['on /orders/[id]', undefined]
 */
export function pagesWhereChanged(
  pages: readonly (PagePlace | undefined)[],
): (string | undefined)[] {
  let shown: PagePlace | undefined
  return pages.map((page) => {
    if (!page) return undefined
    const isSame = shown !== undefined && isOnePage(shown, page)
    // A stop that knows its route alone does not make the page before it forgotten.
    if (!isSame || knownPathOf(page) !== undefined) shown = page
    const place = page.isAskedFor ? 'asked for' : 'on'
    return isSame ? undefined : `${place} ${pageWordsOf(page)?.name}`
  })
}
