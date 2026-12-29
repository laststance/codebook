import type { ObservedPage } from '../configuredStudySchemas'
import { REDACTION_MASK } from '../constants'

import type { PagePlace } from './pagePlaceOf'
import { stripTerminalControls } from './stripTerminalControls'

/** The page of a moment as a reader is told it. */
export type PageWords = {
  /** The page's name beside a stop: its path, else its route, also for a path that was hidden. */
  name: string
  /** How Codebook knows the page, in one sentence; absent where the browser showed its path. */
  note?: string
  /** Set where the pause only served the request for the page: it stands `asked for` the page and not `on` it. */
  isAskedFor?: true
}

/** How Codebook knows a page whose path the browser did not show at the pause. */
const PAGE_BASIS_NOTES: Record<
  Exclude<ObservedPage['basis'], 'address'>,
  string
> = {
  navigation: 'The page was on its way there; the browser did not show it yet.',
  route: 'Next rendered this route on the server.',
  unconfirmed:
    'This is the address at this moment; Codebook did not observe which page the code belongs to.',
}

/**
 * Words the page a pause belongs to for a reader.
 *
 * Why it exists: every place of a replay that names a stop names its page the same way, and none shows a page as certain that Codebook did not observe. Called by {@link momentNotesOf} for the Study pane, by {@link projectLearningSummary} for the steps of the summary and by {@link recordedStopsOfStudy} for the rows of a Trace Table.
 * @param page - The page as the run saved it, its path with every secret hidden; absent in a study that names no pages.
 * @returns
 * - The name, with ` (not confirmed)` after an address that proves no page, and how Codebook knows it
 * - `undefined` without a page
 * @example
 * pageWordsOf({ path: '/orders', basis: 'address' }) // => { name: '/orders' }
 * pageWordsOf({ route: '/orders/[id]', basis: 'route' }) // => { name: '/orders/[id]', note: 'Next rendered this route on the server.' }
 */
export function pageWordsOf(
  page: PagePlace | undefined,
): PageWords | undefined {
  if (!page) return undefined
  const { path, route, basis } = page
  const asked = page.isAskedFor && { isAskedFor: page.isAskedFor }
  // A hidden path names nothing; the application's own route does, unless nobody knows that the code belongs to it.
  const isPathHidden =
    path === undefined ||
    (path === `/${REDACTION_MASK}` && basis !== 'unconfirmed')
  const name = stripTerminalControls(
    (isPathHidden ? (route ?? path) : path) ?? '',
  )
  if (basis === 'address') return { name, ...asked }
  return {
    ...asked,
    name: basis === 'unconfirmed' ? `${name} (not confirmed)` : name,
    note: PAGE_BASIS_NOTES[basis],
  }
}
