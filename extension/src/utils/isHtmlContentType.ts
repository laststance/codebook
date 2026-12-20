/** Tells whether a `Content-Type` header carries an unquoted comma separating multiple header values or an unclosed quoted parameter that could hide a comma-joined second header. */
function hasUnquotedComma(header: string): boolean {
  let quoted = false
  for (let index = 0; index < header.length; index += 1) {
    const ch = header[index]
    if (quoted) {
      if (ch === '\\') index += 1
      else if (ch === '"') quoted = false
    } else if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      return true
    }
  }
  return quoted
}

/**
 * Tells whether an HTTP `Content-Type` header names a single HTML document (`text/html`, ignoring case and parameters such as `; charset=utf-8`, and rejecting duplicate comma-joined headers).
 *
 * Why it exists: standalone Vite `appType: "custom"` servers and library entry fetches both require an actual HTML page response rather than JSON, plain text, or ambiguous duplicate `Content-Type` headers. Called by {@link launchDevelopmentServer} (for `requireHtmlEntry`) and {@link createViteLibraryModuleSource}.
 *
 * @param header - Raw `Content-Type` header value, or `null` when absent.
 * @returns `true` when the single media type before any `;` parameter is `text/html`; `false` otherwise.
 * @example
 * isHtmlContentType('text/html; charset=utf-8') // => true
 * isHtmlContentType('application/json') // => false
 */
export function isHtmlContentType(header: string | null): boolean {
  if (header === null || hasUnquotedComma(header)) return false
  const mediaType = header.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return mediaType === 'text/html'
}
