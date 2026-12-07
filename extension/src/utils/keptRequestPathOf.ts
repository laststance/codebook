import {
  LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN,
  REDACTION_MASK,
  REQUEST_PATH_PATTERN,
} from '../constants'

import { capRequestPath } from './capRequestPath'
import { maskPathFromLearnerSecret } from './maskPathFromLearnerSecret'

/**
 * Gives the path a request fact keeps for a request URL: cut at a learner secret, masked as the run masks its text, in the shape a saved study accepts, within the length bound.
 *
 * Why it exists: a run's mask replaces a value anywhere in a text, so an env-file value that starts a path (`VITE_API_BASE=/api/v1`) takes the path's leading `/` with it, and one path the saved schema refuses made every checkpoint of the run fail to save. Both request facts that are saved with a study build their path here, so neither keeps a path the saved schema refuses or a one-line sentence cannot name: the page request log ({@link PageRequestLog.start}) and the API request attribution ({@link ApiRequestTracker.attribute}).
 * @param url - The parsed request URL.
 * @param masking.maskText - Masks a text as the run masks the text it serves.
 * @param masking.learnerSecrets - The secrets the learner typed so far: the path is cut at the segment that holds one ({@link maskPathFromLearnerSecret}).
 * @returns
 * - the masked path, with its leading `/` back when the mask took it: `[masked]/invoices` is kept as `/[masked]/invoices`, `[masked]` as `/[masked]`
 * - `/[masked]` when the masked path still is not of the saved shape: it holds a `?`, a `#`, a control character or a line separator ({@link REQUEST_PATH_PATTERN}, {@link LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN})
 * - either cut to {@link API_REQUEST_PATH_LIMIT_CHARS} ({@link capRequestPath})
 * @example
 * keptRequestPathOf(new URL('http://app.test/api/v1/invoices?page=2'), { maskText: (text) => text.replaceAll('/api/v1', '[masked]'), learnerSecrets: [] }) // => '/[masked]/invoices'
 * keptRequestPathOf(new URL('http://app.test/graphql'), { maskText: (text) => text.replaceAll('/graphql', '[masked]'), learnerSecrets: [] }) // => '/[masked]'
 */
export function keptRequestPathOf(
  url: URL,
  masking: {
    maskText: (text: string) => string
    learnerSecrets: Iterable<string>
  },
): string {
  const masked = masking.maskText(
    maskPathFromLearnerSecret(url, masking.learnerSecrets),
  )
  // A mask that hid a value starting with "/" took the path's leading slash with it.
  const rooted = masked.startsWith('/') ? masked : `/${masked}`
  // Anything else the saved shape refuses leaves nothing of the path but the mask.
  const isSavedShape =
    REQUEST_PATH_PATTERN.test(rooted) &&
    !LINE_BREAK_OR_CONTROL_CHARACTER_PATTERN.test(rooted)
  return capRequestPath(isSavedShape ? rooted : `/${REDACTION_MASK}`)
}
