/**
 * Finds the longest declared prefix a path equals or continues at a `/` boundary, so a prefix matches whole path segments only.
 *
 * Why it exists: a declared path (an API proxy path, a development endpoint) names a route and its sub-paths, never a longer word that starts with the same letters. Called by {@link ApiRequestTracker} for a request's proxy path and by {@link PageRequestLog} for Metro's development endpoints ({@link PAGE_REQUEST_IGNORED_PATHS}).
 * @param pathname - The request's pathname.
 * @param prefixes - The declared paths; one ending in `/` is matched as it stands.
 * @returns The longest matching prefix; `undefined` when none matches.
 * @example
 * matchedPrefixOf('/api/x', ['/api'])      // => '/api'
 * matchedPrefixOf('/apiculture', ['/api']) // => undefined
 */
export function matchedPrefixOf(
  pathname: string,
  prefixes: readonly string[],
): string | undefined {
  let best: string | undefined
  for (const prefix of prefixes) {
    const boundary = prefix.endsWith('/') ? prefix : `${prefix}/`
    const isMatch = pathname === prefix || pathname.startsWith(boundary)
    // The longest matching prefix names the route.
    if (isMatch && (best === undefined || prefix.length > best.length))
      best = prefix
  }
  return best
}
