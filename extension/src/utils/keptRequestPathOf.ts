import {
  API_REQUEST_PATH_LIMIT_CHARS,
  LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN,
  PLAIN_REQUEST_PATH_PATTERN,
  REDACTION_MASK,
  REQUEST_PATH_PATTERN,
  REQUEST_PATH_QUERY_AND_FRAGMENT_LIMIT_CHARS,
} from '../constants'

import { changedRegionOf, type TextRegion } from './changedRegionOf'
import { maskPathFromLearnerSecret } from './maskPathFromLearnerSecret'
import { pathQueryAndFragmentOf } from './pathQueryAndFragmentOf'

/** The path a request fact keeps when it keeps nothing of the request's path. */
const MASKED_PATH = `/${REDACTION_MASK}`

/** One of the run's masks, read as an oracle: shown a text, it answers the text with each value it hides replaced. */
export type TextMasker = (text: string) => string

/** How a request fact masks the path it keeps; the masking {@link keptRequestPathOf} is given. */
interface RequestPathMasking {
  /** The run's masks, each shown the request's original text on its own, never another mask's answer. */
  maskers: readonly TextMasker[]
  /** The secrets the learner typed so far in any run of the service. */
  learnerSecrets: Iterable<string>
}

/** One text of a request a mask is shown, with the stretch that follows the origin in it: the path, the query and the fragment, as sent. */
interface RequestView {
  text: string
  afterOrigin: TextRegion
}

/**
 * Says whether a path is of the shape a saved study accepts and a one-line sentence can name ({@link REQUEST_PATH_PATTERN}, {@link LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN}).
 * @example isSavedShape('/invoices') // => true; isSavedShape('/in?voices') // => false
 */
function isSavedShape(path: string): boolean {
  return (
    REQUEST_PATH_PATTERN.test(path) &&
    !LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN.test(path)
  )
}

/**
 * Gives the view of the absolute URL that starts at an offset: its text from there, and where the text after the origin and the slash that follows it lies in it.
 *
 * After the origin, the path's first slash is the URL's own separator and holds nothing of the path: a value that ends with it (an env value that is the origin with its closing slash) changes nothing after the origin.
 * @param absolute - The absolute URL without a user name or a password.
 * @param originLength - How long the origin is in it.
 * @param start - Where the view starts: 0 for the whole URL, a later offset inside the origin for one of its suffixes.
 * @returns The view.
 * @example absoluteViewFrom('http://app.test/a?x=1', 15, 7) // => { text: 'app.test/a?x=1', afterOrigin: { start: 9, end: 14 } }
 */
function absoluteViewFrom(
  absolute: string,
  originLength: number,
  start: number,
): RequestView {
  return {
    text: absolute.slice(start),
    afterOrigin: {
      start: originLength + 1 - start,
      end: absolute.length - start,
    },
  }
}

/**
 * Says whether a region a mask changed touches a stretch of the text it was shown.
 * @param region - Where the mask's answer differs from the text it was shown ({@link changedRegionOf}); an empty one (the mask only inserted text) touches the character on each side of it.
 * @param stretch - The stretch in that text.
 * @returns `true` when they share a character; a change wholly in the origin does not touch the text after it.
 * @example touches({ start: 0, end: 16 }, { start: 16, end: 21 }) // => false; touches({ start: 10, end: 17 }, { start: 16, end: 21 }) // => true
 */
function touches(region: TextRegion, stretch: TextRegion): boolean {
  const widening = region.start === region.end ? 1 : 0
  return (
    region.start - widening < stretch.end &&
    region.end + widening > stretch.start
  )
}

/**
 * Says whether a mask changes a view, and whether its change reaches the text after the origin.
 * @param mask - One of the run's masks.
 * @param view - The text it is shown, with the stretch after the origin.
 * @returns `after-origin` when the change touches that stretch, `origin` when the mask changed only text before it, `none` when it changed nothing.
 * @example changeOf((text) => text.replace('x=1', '[masked]'), { text: '/a?x=1', afterOrigin: { start: 0, end: 6 } }) // => 'after-origin'
 */
function changeOf(
  mask: TextMasker,
  view: RequestView,
): 'none' | 'origin' | 'after-origin' {
  const region = changedRegionOf(view.text, mask(view.text))
  if (region === undefined) return 'none'
  return touches(region, view.afterOrigin) ? 'after-origin' : 'origin'
}

/**
 * Says whether a mask hides any text of the request after its origin, shown the original request's text after the origin, then its absolute URL, then, when it changed only the origin there, each suffix of the absolute URL that starts inside the origin.
 *
 * The suffixes are shown because a longer value that lies in the origin is replaced before a value that runs from the origin into the path (`http://localhost:3000` beside `localhost:3000/api`), so the absolute URL alone shows no change after the origin.
 * @param mask - One of the run's masks.
 * @param url - The parsed request URL.
 * @returns `true` when any change the mask makes in any of these texts touches the text after the origin.
 * @example masksAfterOrigin((text) => text.replaceAll('x=1', '[masked]'), new URL('http://app.test/a?x=1')) // => true
 */
function masksAfterOrigin(mask: TextMasker, url: URL): boolean {
  const { origin } = url
  const sent = pathQueryAndFragmentOf(url)
  // Any change in the text after the origin, path, query or fragment, hides the path.
  if (mask(sent) !== sent) return true
  const absolute = `${origin}${sent}`
  const change = changeOf(mask, absoluteViewFrom(absolute, origin.length, 0))
  if (change !== 'origin') return change === 'after-origin'
  // A change wholly inside the origin may have eaten the start of a value that runs on into the path: each suffix that starts inside the origin is shown on its own.
  for (let start = 1; start <= origin.length; start++)
    if (
      changeOf(mask, absoluteViewFrom(absolute, origin.length, start)) ===
      'after-origin'
    )
      return true
  return false
}

/**
 * Gives the path a request fact keeps for a request URL: the path exactly as it was sent, or `/[masked]`; never a partly masked path.
 *
 * Why it exists: both request facts that are saved with a study build their path here, the page request log's ({@link PageRequestLog.start}) and the API request attribution's ({@link ApiRequestTracker.attribute}), so neither keeps a path the saved schema refuses, a one-line sentence cannot name, or a reader can turn back into a hidden value. Masking a part of a path failed review after review: a path in a spelling of the page's own (a form `+`, an escape, an HTML entity), masks composed one after another so that one replacement ate text another hidden value needed, and a value no view of the path alone showed (the whole request URL). So a path is kept whole or not at all, and only in plain characters ({@link PLAIN_REQUEST_PATH_PATTERN}), its one spelling; nothing is decoded.
 *
 * Rule: any change a mask makes to the request's text after the origin (the path, the query or the fragment, as sent: {@link pathQueryAndFragmentOf}) hides the path, for a value that runs from the path into the query may be eaten there by a longer value that lies only in the query. A change wholly inside the origin, its closing slash included, keeps the path, so a run whose env file names its own origin keeps its paths; but a longer value that lies in the origin may eat the start of a value that runs from the origin into the path, so a mask that changes only the origin of the absolute URL is shown each suffix of it that starts inside the origin, and a change of any suffix after the origin hides the path.
 *
 * Guarantee: a kept path was sent in plain characters, within both bounds, holds no learner secret ({@link maskPathFromLearnerSecret}), and no mask changed anything in the request's text after the origin, nor anything that runs from the origin into the path, each mask having been shown the original text and never another mask's answer. A path longer than {@link API_REQUEST_PATH_LIMIT_CHARS}, or a request whose text after the origin is longer than {@link REQUEST_PATH_QUERY_AND_FRAGMENT_LIMIT_CHARS}, is never shown to a mask.
 *
 * Boundary, not recognized: a value the application itself rewrites before it sends it (re-cased, hashed, cut into pieces).
 *
 * Cost, accepted: a path that starts with or holds an env-file value (`/api/v1/invoices` with `/api/v1` hidden), a request whose query or fragment holds a hidden value, and a path that holds a learner secret read `/[masked]` whole, so two such requests are told apart only by their methods. A mask that changes the origin is called once more for each character of the origin.
 * @param url - The parsed request URL.
 * @param masking.maskers - The run's masks, each a text in and a text out.
 * @param masking.learnerSecrets - The secrets the learner typed so far in any run of the service.
 * @returns
 * - the path as sent, when it is plain, within both bounds, holds no learner secret, and no mask changes anything after the origin
 * - `/[masked]` otherwise: `/api/v1/invoices` with `/api/v1` hidden, `/dashboard/invoices?page=2` with `page=2` hidden, `/files/caf%C3%A9`, `/a+b`, or a path over a bound
 * @example
 * keptRequestPathOf(new URL('http://app.test/dashboard/invoices?page=2'), { maskers: [(text) => text.replaceAll('http://app.test', '[masked]')], learnerSecrets: [] }) // => '/dashboard/invoices'
 * keptRequestPathOf(new URL('http://app.test/dashboard/invoices?page=2'), { maskers: [(text) => text.replaceAll('page=2', '[masked]')], learnerSecrets: [] }) // => '/[masked]'
 * keptRequestPathOf(new URL('http://app.test/api/v1/invoices'), { maskers: [(text) => text.replaceAll('/api/v1', '[masked]')], learnerSecrets: [] }) // => '/[masked]'
 * keptRequestPathOf(new URL('http://app.test/users/hunter2/edit'), { maskers: [], learnerSecrets: ['hunter2'] }) // => '/[masked]'
 */
export function keptRequestPathOf(
  url: URL,
  masking: RequestPathMasking,
): string {
  const { pathname } = url
  // Bounds first, then one spelling: such a request is never shown to a mask, and nothing of its path is kept.
  if (
    pathname.length > API_REQUEST_PATH_LIMIT_CHARS ||
    !PLAIN_REQUEST_PATH_PATTERN.test(pathname) ||
    pathQueryAndFragmentOf(url).length >
      REQUEST_PATH_QUERY_AND_FRAGMENT_LIMIT_CHARS
  )
    return MASKED_PATH
  // The learner-secret cut is one more decision on the original request: any cut hides the whole path.
  if (maskPathFromLearnerSecret(url, masking.learnerSecrets) !== pathname)
    return MASKED_PATH
  if (masking.maskers.some((mask) => masksAfterOrigin(mask, url)))
    return MASKED_PATH
  // A plain path within the bound has the saved shape; the check stays as the last guard.
  return isSavedShape(pathname) ? pathname : MASKED_PATH
}
