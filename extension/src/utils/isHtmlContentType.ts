/**
 * Tells whether an HTTP `Content-Type` header names an HTML document (`text/html`, ignoring case and parameters such as `; charset=utf-8`).
 *
 * Why it exists: standalone Vite `appType: "custom"` servers and library entry fetches both require an actual HTML page response rather than JSON or plain text. Called by {@link launchDevelopmentServer} (for `requireHtmlEntry`) and {@link createViteLibraryModuleSource}.
 *
 * @param header - Raw `Content-Type` header value, or `null` when absent.
 * @returns `true` when the media type before any `;` parameter is `text/html`; `false` otherwise.
 * @example
 * isHtmlContentType('text/html; charset=utf-8') // => true
 * isHtmlContentType('application/json') // => false
 */
export function isHtmlContentType(header: string | null): boolean {
  if (header === null) return false
  const mediaType = header.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return mediaType === 'text/html'
}
