import {
  API_REQUEST_PATH_LIMIT_CHARS,
  LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN,
  PLAIN_REQUEST_PATH_PATTERN,
  REDACTION_MASK,
  REQUEST_PATH_PATTERN,
} from '../constants'

import { capRequestPath } from './capRequestPath'
import { changedRegionOf, type TextRegion } from './changedRegionOf'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { maskPathFromLearnerSecret } from './maskPathFromLearnerSecret'
import { pathQueryAndFragmentOf } from './pathQueryAndFragmentOf'

/** The path a request fact keeps when it keeps nothing of the request's path. */
const MASKED_PATH = `/${REDACTION_MASK}`

/** How a request fact masks the path it keeps; the masking {@link keptRequestPathOf} is given. */
interface RequestPathMasking {
  /** Masks a text as the run masks the text it serves. */
  maskText: (text: string) => string
  /** The secrets the learner typed so far in any run of the service. */
  learnerSecrets: Iterable<string>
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
 * Finds the stretches of a plain request path that hold a value the run hides, all read on the path as it was sent: from the segment that holds a learner secret to the path's end ({@link maskPathFromLearnerSecret}), and where the run's mask answers otherwise than it was shown, once for the path alone and once for the path with its query and fragment ({@link changedRegionOf}).
 * @param url - The parsed request URL; its path is plain ({@link PLAIN_REQUEST_PATH_PATTERN}).
 * @param masking - The run's mask and the learner's secrets.
 * @returns The regions, as offsets in the path; a region that ran on into the query or the fragment ends at the path's end, and one that starts there is left out.
 * @example
 * hiddenPathRegionsOf(new URL('http://app.test/api/v1/invoices'), { maskText: (text) => text.replaceAll('/api/v1', '[masked]'), learnerSecrets: [] }) // => [{ start: 0, end: 7 }, { start: 0, end: 7 }]
 */
function hiddenPathRegionsOf(
  url: URL,
  masking: RequestPathMasking,
): TextRegion[] {
  const { pathname } = url
  const learnerSecrets = [...masking.learnerSecrets]
  const learnerSecretSet = new Set(learnerSecrets)
  // The mask is an oracle: the run's mask, then every learner secret of the service in each form a page may write it in.
  const answerOf = (text: string) =>
    maskLearnerSecretText(masking.maskText(text), learnerSecretSet)
  const regions: TextRegion[] = []
  const cut = maskPathFromLearnerSecret(url, learnerSecrets)
  // The cut keeps the whole segments before the secret's segment and ends with one `/[masked]`, so the text it kept ends where that segment's slash stands.
  if (cut !== pathname)
    regions.push({
      start: cut.length - MASKED_PATH.length,
      end: pathname.length,
    })
  const inPath = changedRegionOf(pathname, answerOf(pathname))
  if (inPath) regions.push(inPath)
  const sent = pathQueryAndFragmentOf(url)
  const inSent = changedRegionOf(sent, answerOf(sent))
  // A region that starts in the query or the fragment holds nothing of the path; one that starts in the path and runs past its end hides up to that end.
  if (inSent && inSent.start < pathname.length)
    regions.push({
      start: inSent.start,
      end: Math.min(inSent.end, pathname.length),
    })
  return regions
}

/**
 * Says whether a region overlaps a path segment's stretch (its leading slash and its text).
 * @param region - A hidden region; an empty one (the mask only inserted text) is read as touching the character on each side.
 * @param segment - The segment's stretch.
 * @returns `true` when they share a character.
 * @example overlaps({ start: 0, end: 7 }, { start: 4, end: 7 }) // => true; overlaps({ start: 0, end: 7 }, { start: 7, end: 16 }) // => false
 */
function overlaps(region: TextRegion, segment: TextRegion): boolean {
  const isEmpty = region.start === region.end
  const start = isEmpty ? region.start - 1 : region.start
  const end = isEmpty ? region.end + 1 : region.end
  return start < segment.end && end > segment.start
}

/**
 * Writes a plain path with every segment a hidden region overlaps as `[masked]`, consecutive masked segments as one.
 * @param pathname - The plain path as sent.
 * @param regions - The hidden regions ({@link hiddenPathRegionsOf}).
 * @returns The path, its leading `/` kept.
 * @example pathWithHiddenSegmentsMasked('/api/v1/invoices', [{ start: 0, end: 7 }]) // => '/[masked]/invoices'
 */
function pathWithHiddenSegmentsMasked(
  pathname: string,
  regions: readonly TextRegion[],
): string {
  const kept: string[] = []
  // Where the current segment's leading slash stands.
  let slashAt = 0
  for (const segment of pathname.slice(1).split('/')) {
    const stretch = { start: slashAt, end: slashAt + 1 + segment.length }
    const isHidden = regions.some((region) => overlaps(region, stretch))
    if (!isHidden) kept.push(segment)
    // A plain segment never reads `[masked]`, so the last kept entry tells whether the segment before was masked too.
    else if (kept.at(-1) !== REDACTION_MASK) kept.push(REDACTION_MASK)
    slashAt = stretch.end
  }
  return `/${kept.join('/')}`
}

/**
 * Gives the path a request fact keeps for a request URL: a plain path within the length bound, with each segment that holds a value the run hides read as `[masked]`; nothing of any other path.
 *
 * Why it exists: both request facts that are saved with a study build their path here, the page request log's ({@link PageRequestLog.start}) and the API request attribution's ({@link ApiRequestTracker.attribute}), so neither keeps a path the saved schema refuses, a one-line sentence cannot name, or a reader can turn back into a hidden value. Comparing a path in each spelling a page or a reader may give it failed review after review (a form `+`, a `%uXXXX` escape, an HTML entity, an escape inside the value, a value that spans segments), so a path is kept only in the one spelling that has no other: plain characters ({@link PLAIN_REQUEST_PATH_PATTERN}). It is compared once, on its original text, and nothing is decoded; any other path, and a path longer than {@link API_REQUEST_PATH_LIMIT_CHARS}, reads `/[masked]` and is never shown to a mask.
 *
 * Guarantee: no kept segment, and no run of kept segments, holds in its text a learner secret or a value the run's mask hides. Two decisions are taken on the path as it was sent and applied together: from the segment that holds a learner secret onward ({@link maskPathFromLearnerSecret}, which also reads the query and the fragment for a secret that starts in the path), and every segment the mask's changed region overlaps when it is shown the path alone and the path with its query and fragment, each once (a region that runs past the path's end hides up to that end). The mask is the run's `maskText` composed with {@link maskLearnerSecretText} over the same secrets the cut reads, so a secret typed in an earlier run gets the forms the run's own secrets get. Consecutive masked segments read as one `[masked]`.
 *
 * Boundary, not recognized: a value the application itself rewrites before it sends it (re-cased, hashed, cut into pieces), and a value that continues from a plain path into the query in an encoded spelling.
 * @param url - The parsed request URL.
 * @param masking.maskText - Masks a text as the run masks the text it serves.
 * @param masking.learnerSecrets - The secrets the learner typed so far in any run of the service.
 * @returns
 * - the plain path as sent, each segment that holds a hidden value read as `[masked]`, consecutive ones as one: `/api/v1/invoices` with `/api/v1` hidden is kept as `/[masked]/invoices`
 * - `/[masked]` for a path longer than {@link API_REQUEST_PATH_LIMIT_CHARS}, a path with any character outside the plain set (`/files/caf%C3%A9`, `/a+b`), or one not of the saved shape
 * - either cut to {@link API_REQUEST_PATH_LIMIT_CHARS} ({@link capRequestPath}), since `[masked]` can be longer than the segment it stands for
 * @example
 * keptRequestPathOf(new URL('http://app.test/api/v1/invoices?page=2'), { maskText: (text) => text.replaceAll('/api/v1', '[masked]'), learnerSecrets: [] }) // => '/[masked]/invoices'
 * keptRequestPathOf(new URL('http://app.test/users/id-hunter2-x/edit'), { maskText: (text) => text, learnerSecrets: ['hunter2'] }) // => '/users/[masked]'
 * keptRequestPathOf(new URL('http://app.test/keys/plain%2Fwords/edit'), { maskText: (text) => text, learnerSecrets: [] }) // => '/[masked]'
 */
export function keptRequestPathOf(
  url: URL,
  masking: RequestPathMasking,
): string {
  const { pathname } = url
  // Bound first, then one spelling: such a path is never shown to a mask, and nothing of it is kept.
  if (
    pathname.length > API_REQUEST_PATH_LIMIT_CHARS ||
    !PLAIN_REQUEST_PATH_PATTERN.test(pathname)
  )
    return MASKED_PATH
  const kept = pathWithHiddenSegmentsMasked(
    pathname,
    hiddenPathRegionsOf(url, masking),
  )
  return capRequestPath(isSavedShape(kept) ? kept : MASKED_PATH)
}
