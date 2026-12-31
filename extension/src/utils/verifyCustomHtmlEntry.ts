import {
  CONTENT_TYPE_REPORT_LIMIT_CHARS,
  HTTP_REDIRECT_STATUS_END,
  HTTP_REDIRECT_STATUS_MIN,
  VITE_ENTRY_PAGE_LIMIT_BYTES,
} from '../constants'
import { StudyError } from '../errors'

import { askOwnedPage } from './askOwnedPage'
import { isHtmlContentType } from './isHtmlContentType'
import { readCappedBody } from './readCappedBody'
import { redactSecretText } from './redactSecretText'

/** Tells whether an error is Node's fatal UTF-8 `TextDecoder` rejection (`ERR_ENCODING_INVALID_ENCODED_DATA`), as opposed to an abort, timeout, or stream reset. */
function isUtf8DecodeError(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
  )
}

/** Formats and masks a non-HTML `Content-Type` header safely before placing it in a refusal message. */
export function formatReportedContentType(
  raw: string | null,
  mask: (text: string) => string = redactSecretText,
): string {
  const trimmed = raw?.trim() ?? ''
  if (trimmed.length === 0) return 'missing'
  const masked = mask(trimmed)
  return masked.length > CONTENT_TYPE_REPORT_LIMIT_CHARS
    ? `${masked.slice(0, CONTENT_TYPE_REPORT_LIMIT_CHARS)}…`
    : masked
}

/** Recovery text for a standalone Vite `appType: "custom"` server whose entry path did not answer with non-empty HTTP 200 HTML. */
const VITE_CUSTOM_HTML_ENTRY_RECOVERY =
  'A standalone Vite appType "custom" server must answer entryPath with HTTP 200 and non-empty text/html without redirecting (details.entryPath names the path). Correct entryPath or tell the learner this custom Vite server does not serve an HTML page there; never edit the project. Recovery: fix entryPath or learner decision. Codebook started the owned Vite server and schedules stopping it (check resourcesReleased and cleanupError in the run resource; details.sideEffects is unknown). See codebook://help/repository-browser#VITE_UNSUPPORTED.'

/** Builds the post-launch `VITE_UNSUPPORTED` refusal for a standalone custom Vite server that did not serve a valid HTML entry page. */
function customHtmlRefusal(
  entryPath: string,
  problem: string,
  status?: number,
): StudyError {
  const message = `The standalone Vite appType "custom" server did not serve an HTML page at ${entryPath}: ${problem}.`
  return new StudyError(
    'VITE_UNSUPPORTED',
    message,
    message,
    VITE_CUSTOM_HTML_ENTRY_RECOVERY,
    undefined,
    {
      reason: 'custom-app-not-html',
      entryPath,
      ...(status === undefined ? {} : { status }),
      sideEffects: 'unknown',
    },
  )
}

/**
 * Verifies that a standalone Vite `appType: "custom"` server answers `entryPath` with HTTP 200, `text/html` media type, a non-empty bounded body, and no redirect.
 *
 * Why it exists: Vite omits built-in SPA HTML handling when `appType` is `"custom"`, so an API-only middleware server can answer 200 JSON or 204 empty; verifying HTML at readiness fails cleanly before opening Chrome. Called by {@link launchDevelopmentServer} only when `spec.requireHtmlEntry?.()` is true.
 *
 * @param listening - Owned loopback origin (`http://127.0.0.1:<port>`).
 * @param entryPath - Declared entry path (`/` or `/...`).
 * @param signal - Combined cancellation and readiness timeout signal.
 * @param mask - Hides what the server's own answer may hold of secrets.
 * @param observed - Sends the request, so the run can keep a record of it.
 * @throws `VITE_UNSUPPORTED` (`details.reason: "custom-app-not-html"`, `details.sideEffects: "unknown"`) when the response redirects, is not HTTP 200, is not `text/html`, is empty, or exceeds the entry-page cap.
 * @example
 * await verifyCustomHtmlEntry('http://127.0.0.1:5173', '/', signal)
 */
export async function verifyCustomHtmlEntry(
  listening: string,
  entryPath: string,
  signal: AbortSignal,
  mask: (text: string) => string = redactSecretText,
  observed: (ask: () => Promise<Response>) => Promise<Response> = (ask) =>
    ask(),
): Promise<void> {
  const response = await observed(() =>
    askOwnedPage(`${listening}${entryPath}`, signal, 'text/html'),
  )
  if (
    response.status >= HTTP_REDIRECT_STATUS_MIN &&
    response.status < HTTP_REDIRECT_STATUS_END
  ) {
    await response.body?.cancel().catch(() => undefined)
    throw customHtmlRefusal(
      entryPath,
      `it redirected with status ${response.status} (redirects are not followed for custom Vite servers)`,
      response.status,
    )
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined)
    throw customHtmlRefusal(
      entryPath,
      `it answered HTTP ${response.status}, not HTTP 200`,
      response.status,
    )
  }
  const contentType = response.headers.get('content-type')
  if (!isHtmlContentType(contentType)) {
    await response.body?.cancel().catch(() => undefined)
    throw customHtmlRefusal(
      entryPath,
      `content-type was ${formatReportedContentType(contentType, mask)}, not text/html`,
      response.status,
    )
  }
  const body = await readCappedBody(
    response,
    VITE_ENTRY_PAGE_LIMIT_BYTES,
  ).catch((error: unknown) => {
    signal.throwIfAborted()
    if (isUtf8DecodeError(error))
      throw customHtmlRefusal(
        entryPath,
        'response body is not valid UTF-8',
        200,
      )
    throw error
  })
  if (body === undefined)
    throw customHtmlRefusal(
      entryPath,
      `HTML response exceeds ${VITE_ENTRY_PAGE_LIMIT_BYTES} bytes`,
      200,
    )
  if (body.trim().length === 0)
    throw customHtmlRefusal(entryPath, 'HTML response body is empty', 200)
}
