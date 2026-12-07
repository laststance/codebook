import {
  API_REQUEST_METHOD_LIMIT_CHARS,
  API_REQUEST_METHOD_TOKEN_PATTERN,
} from '../constants'

/**
 * Says whether an upper-cased request method can be named in a request fact: token characters only, within {@link API_REQUEST_METHOD_LIMIT_CHARS}.
 *
 * Why it exists: the method comes from the page, so a fact never names one that is no HTTP token or is long enough to fill the fact. Called by {@link ApiRequestTracker.attribute} and by {@link PageRequestLog.start}.
 * @param method - The method, already upper-cased.
 * @returns `true` when the method may be kept.
 * @example
 * isKeepableRequestMethod('POST') // => true
 * isKeepableRequestMethod('GE T') // => false
 */
export function isKeepableRequestMethod(method: string): boolean {
  return (
    method.length <= API_REQUEST_METHOD_LIMIT_CHARS &&
    API_REQUEST_METHOD_TOKEN_PATTERN.test(method)
  )
}
