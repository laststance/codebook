import {
  API_REQUEST_PATH_ELLIPSIS,
  API_REQUEST_PATH_LIMIT_CHARS,
} from '../constants'

/**
 * Keeps a masked request path within {@link API_REQUEST_PATH_LIMIT_CHARS}, ending a cut path with {@link API_REQUEST_PATH_ELLIPSIS}.
 *
 * Why it exists: a request path is named in a fact the chat relays and, for an `apiRequest`, saved with the study, so a hostile page cannot make it grow without bound. Called by {@link keptRequestPathOf}, for both request facts, after the path was masked and given the saved shape.
 * @param path - The masked pathname (no query, no fragment).
 * @returns `path` itself when it fits, otherwise its beginning ending with the ellipsis, exactly {@link API_REQUEST_PATH_LIMIT_CHARS} characters long.
 * @example
 * capRequestPath('/dashboard/invoices') // => '/dashboard/invoices'
 * capRequestPath(`/${'a'.repeat(3_000)}`).length // => 2048
 */
export function capRequestPath(path: string): string {
  if (path.length <= API_REQUEST_PATH_LIMIT_CHARS) return path
  return (
    path.slice(
      0,
      API_REQUEST_PATH_LIMIT_CHARS - API_REQUEST_PATH_ELLIPSIS.length,
    ) + API_REQUEST_PATH_ELLIPSIS
  )
}
