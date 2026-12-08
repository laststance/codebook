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

/** One text of a request a mask is shown, with the stretch the request's path takes in it. */
interface RequestView {
  text: string
  path: TextRegion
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
 * Lists the three texts of a request each mask is shown, each with the path's stretch in it: the path alone, the path with its query and fragment as sent ({@link pathQueryAndFragmentOf}), and the absolute URL without a user name or a password, where the path's text starts after the origin and the slash that follows it.
 * @param url - The parsed request URL.
 * @returns The three views.
 * @example
 * requestViewsOf(new URL('http://app.test/a?x=1')) // => [{ text: '/a', path: { start: 0, end: 2 } }, { text: '/a?x=1', path: { start: 0, end: 2 } }, { text: 'http://app.test/a?x=1', path: { start: 16, end: 17 } }]
 */
function requestViewsOf(url: URL): RequestView[] {
  const { origin, pathname } = url
  const sent = pathQueryAndFragmentOf(url)
  return [
    { text: pathname, path: { start: 0, end: pathname.length } },
    { text: sent, path: { start: 0, end: pathname.length } },
    {
      text: `${origin}${sent}`,
      // After the origin, the path's first slash is the URL's own separator and holds nothing of the path: a value that ends with it (an env value that is the origin with its closing slash) touches no path text.
      path: { start: origin.length + 1, end: origin.length + pathname.length },
    },
  ]
}

/**
 * Says whether a region a mask changed touches the path's stretch.
 * @param region - Where the mask's answer differs from the text it was shown ({@link changedRegionOf}); an empty one (the mask only inserted text) touches the character on each side of it.
 * @param path - The path's stretch in that text.
 * @returns `true` when they share a character; a change wholly in the origin, or wholly in the query or the fragment, does not touch the path.
 * @example touches({ start: 0, end: 16 }, { start: 16, end: 17 }) // => false; touches({ start: 10, end: 17 }, { start: 16, end: 17 }) // => true
 */
function touches(region: TextRegion, path: TextRegion): boolean {
  const widening = region.start === region.end ? 1 : 0
  return (
    region.start - widening < path.end && region.end + widening > path.start
  )
}

/**
 * Says whether any of the run's masks changes text that overlaps the request's path, each mask shown each view of the original request once ({@link requestViewsOf}).
 * @param url - The parsed request URL.
 * @param maskers - The run's masks.
 * @returns `true` when one of them touches the path in one of the views.
 * @example isPathTouchedByAMask(new URL('http://app.test/a/b?x=1'), [(text) => text.replace('x=1', '[masked]')]) // => false
 */
function isPathTouchedByAMask(
  url: URL,
  maskers: readonly TextMasker[],
): boolean {
  return requestViewsOf(url).some((view) =>
    maskers.some((mask) => {
      const region = changedRegionOf(view.text, mask(view.text))
      return region !== undefined && touches(region, view.path)
    }),
  )
}

/**
 * Gives the path a request fact keeps for a request URL: the path exactly as it was sent, or `/[masked]`; never a partly masked path.
 *
 * Why it exists: both request facts that are saved with a study build their path here, the page request log's ({@link PageRequestLog.start}) and the API request attribution's ({@link ApiRequestTracker.attribute}), so neither keeps a path the saved schema refuses, a one-line sentence cannot name, or a reader can turn back into a hidden value. Masking a part of a path failed review after review: a path in a spelling of the page's own (a form `+`, an escape, an HTML entity), masks composed one after another so that one replacement ate text another hidden value needed, and a value no view of the path alone showed (the whole request URL). So a path is kept whole or not at all, and only in plain characters ({@link PLAIN_REQUEST_PATH_PATTERN}), its one spelling; nothing is decoded.
 *
 * Guarantee: a kept path was sent in plain characters, and no mask changed any text that overlaps it in any of three views of the request (the path alone, the path with its query and fragment as sent, the absolute URL without a user name and password), each mask having been shown the original text and never another mask's answer; and no learner secret starts in it ({@link maskPathFromLearnerSecret}). A path longer than {@link API_REQUEST_PATH_LIMIT_CHARS}, or a request whose text after the origin is longer than {@link REQUEST_PATH_QUERY_AND_FRAGMENT_LIMIT_CHARS}, is never shown to a mask.
 *
 * Boundary, not recognized: a value the application itself rewrites before it sends it (re-cased, hashed, cut into pieces).
 *
 * Cost, accepted: a path that starts with or holds an env-file value (`/api/v1/invoices` with `/api/v1` hidden) and a path that holds a learner secret read `/[masked]` whole, so two such requests are told apart only by their methods.
 * @param url - The parsed request URL.
 * @param masking.maskers - The run's masks, each a text in and a text out.
 * @param masking.learnerSecrets - The secrets the learner typed so far in any run of the service.
 * @returns
 * - the path as sent, when it is plain, within both bounds, holds no learner secret, and no mask touches it
 * - `/[masked]` otherwise: `/api/v1/invoices` with `/api/v1` hidden, `/files/caf%C3%A9`, `/a+b`, or a path over a bound
 * @example
 * keptRequestPathOf(new URL('http://app.test/dashboard/invoices?page=2'), { maskers: [(text) => text.replaceAll('page=2', '[masked]')], learnerSecrets: [] }) // => '/dashboard/invoices'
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
  if (isPathTouchedByAMask(url, masking.maskers)) return MASKED_PATH
  // A plain path within the bound has the saved shape; the check stays as the last guard.
  return isSavedShape(pathname) ? pathname : MASKED_PATH
}
