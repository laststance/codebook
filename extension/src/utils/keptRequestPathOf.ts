import {
  LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN,
  REDACTION_MASK,
  REQUEST_PATH_PATTERN,
} from '../constants'

import { capRequestPath } from './capRequestPath'
import { maskPathFromLearnerSecret } from './maskPathFromLearnerSecret'
import { percentDecodedText } from './percentDecodedText'

/** A percent escape: `%` and two hex digits. A decoded spelling that still holds one was encoded more than once, or holds an escape that is no UTF-8, so the mask was not shown the text a reader can get back. */
const PERCENT_ESCAPE = /%[0-9a-f]{2}/i

/**
 * Says whether a path text holds no value the run's mask hides, neither in the spelling it was sent in nor once its percent escapes are decoded, and whether that decoded spelling is final.
 * @param text - A path segment, or a whole path, as it would be kept.
 * @param maskText - Masks a text as the run masks the text it serves.
 * @returns `false` when the mask changes the text or its decoded spelling ({@link percentDecodedText}), or the decoded spelling still holds a percent escape; `true` otherwise.
 * @example
 * holdsNoHiddenValue('plain%2Fwords', (text) => text.replaceAll('plain/words', '[masked]')) // => false
 * holdsNoHiddenValue('a%252Fb', (text) => text)                                          // => false
 * holdsNoHiddenValue('invoices', (text) => text)                                         // => true
 */
function holdsNoHiddenValue(
  text: string,
  maskText: (text: string) => string,
): boolean {
  const decoded = percentDecodedText(text)
  return (
    !PERCENT_ESCAPE.test(decoded) &&
    maskText(text) === text &&
    // A text without escapes was already shown to the mask.
    (decoded === text || maskText(decoded) === decoded)
  )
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
 * Gives the path a request fact keeps for a request URL: cut at a learner secret, masked as the run masks its text, in the spelling the URL gives it and in its decoded spelling, in the shape a saved study accepts, within the length bound.
 *
 * Why it exists: a run's mask replaces a value anywhere in a text, so an env-file value that starts a path (`VITE_API_BASE=/api/v1`) takes the path's leading `/` with it, and one path the saved schema refuses made every checkpoint of the run fail to save. A page that sends a value through `encodeURIComponent` spells it with escapes the mask does not know (`plain%2Fwords%2Bvalue%3D%3D`), so each kept segment is also shown to the mask decoded, the way the learner-secret cut compares a decoded spelling. Both request facts that are saved with a study build their path here, so neither keeps a path the saved schema refuses, a one-line sentence cannot name, or a reader can decode to a hidden value: the page request log ({@link PageRequestLog.start}) and the API request attribution ({@link ApiRequestTracker.attribute}).
 * @param url - The parsed request URL.
 * @param masking.maskText - Masks a text as the run masks the text it serves.
 * @param masking.learnerSecrets - The secrets the learner typed so far in any run of the service: the path is cut at the segment that holds one ({@link maskPathFromLearnerSecret}).
 * @returns
 * - the masked path, with its leading `/` back when the mask took it: `[masked]/invoices` is kept as `/[masked]/invoices`, `[masked]` as `/[masked]`
 * - each segment whose decoded spelling the mask changes, or that still holds a percent escape once decoded (a value encoded twice, an escape that is no UTF-8), kept as `[masked]`, never partly masked or encoded again
 * - `/[masked]` when the masked path still is not of the saved shape (it holds a `?`, a `#`, a control character or a line separator), or the mask hides a value its decoded segments spell only together
 * - either cut to {@link API_REQUEST_PATH_LIMIT_CHARS} ({@link capRequestPath})
 * @example
 * keptRequestPathOf(new URL('http://app.test/api/v1/invoices?page=2'), { maskText: (text) => text.replaceAll('/api/v1', '[masked]'), learnerSecrets: [] }) // => '/[masked]/invoices'
 * keptRequestPathOf(new URL('http://app.test/graphql'), { maskText: (text) => text.replaceAll('/graphql', '[masked]'), learnerSecrets: [] }) // => '/[masked]'
 * keptRequestPathOf(new URL('http://app.test/keys/plain%2Fwords/edit'), { maskText: (text) => text.replaceAll('plain/words', '[masked]'), learnerSecrets: [] }) // => '/keys/[masked]/edit'
 */
export function keptRequestPathOf(
  url: URL,
  masking: {
    maskText: (text: string) => string
    learnerSecrets: Iterable<string>
  },
): string {
  const { maskText } = masking
  const masked = maskText(
    maskPathFromLearnerSecret(url, masking.learnerSecrets),
  )
  // A mask that hid a value starting with "/" took the path's leading slash with it.
  const rooted = masked.startsWith('/') ? masked : `/${masked}`
  // Anything else the saved shape refuses leaves nothing of the path but the mask.
  if (!isSavedShape(rooted)) return `/${REDACTION_MASK}`
  const kept = rooted
    .split('/')
    .map((segment) =>
      holdsNoHiddenValue(segment, maskText) ? segment : REDACTION_MASK,
    )
    .join('/')
  // A value whose decoded spelling spans segments (`a%20b/c`) sits nowhere the path can name, so nothing of it is kept.
  return capRequestPath(
    holdsNoHiddenValue(kept, maskText) ? kept : `/${REDACTION_MASK}`,
  )
}
