import { VITE_CACHE_BUSTING_QUERY_PARAMS } from '../constants'

/** Tells whether one raw `&`-delimited Vite query pair is a cache-busting marker rather than a module-transform query (`?raw`, `?url`, `?worker`, `?import=custom`). */
function isViteCacheBustingQueryPair(pair: string): boolean {
  const equals = pair.indexOf('=')
  const name = equals === -1 ? pair : pair.slice(0, equals)
  if (!(VITE_CACHE_BUSTING_QUERY_PARAMS as readonly string[]).includes(name))
    return false
  // Vite's `importQueryRE` only treats bare `?import` or `?import=` as an import marker; `?import=custom` reaches plugins as a distinct query.
  if (name === 'import') return equals === -1 || equals === pair.length - 1
  return true
}

/**
 * Splits a raw Vite URL query string (excluding leading `?` and any `#` fragment) and drops Vite's cache-busting query pairs (`t=...`, `v=...`, bare `import`/`import=`) without percent-decoding parameter names.
 *
 * Why it exists: {@link isViteScriptOfModule}, {@link viteModuleIdentityKey}, and {@link createViteTransformObserver} must agree on which queries name the same module versus a distinct transformed module (`?raw`, `?url`, `?worker`, `?%74=1`, `?import=custom`).
 *
 * @param rawUrlOrPath - Full URL, URL pathname+query, or Vite module id.
 * @returns The remaining non-cache-busting raw query pairs in their original order.
 * @example
 * nonCacheViteQueryPairs('/src/a.js?t=1&v=2&import') // => []
 * nonCacheViteQueryPairs('/src/a.js?t=1&raw') // => ['raw']
 */
export function nonCacheViteQueryPairs(rawUrlOrPath: string): string[] {
  const queryStart = rawUrlOrPath.indexOf('?')
  if (queryStart === -1) return []
  const fragmentStart = rawUrlOrPath.indexOf('#', queryStart + 1)
  const query =
    fragmentStart === -1
      ? rawUrlOrPath.slice(queryStart + 1)
      : rawUrlOrPath.slice(queryStart + 1, fragmentStart)
  return query
    .split('&')
    .filter((pair) => pair !== '' && !isViteCacheBustingQueryPair(pair))
}
