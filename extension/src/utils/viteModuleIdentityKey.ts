import { nonCacheViteQueryPairs } from './stripViteCacheQuery'

/**
 * Builds the key that tells whether two served Vite URLs of one file are the same module.
 *
 * Why it exists: `a.js?raw` is a string module and `a.js` is executable code, so listing by real file alone would let the first hide the second, while `a.js?t=1`, `a.js?v=2`, and `a.js?import` are one module under cache-busting names. Called by {@link walkViteLibraryModules} for each library module it reaches.
 *
 * @param realFile - The module's real file path.
 * @param url - The served URL, possibly with a query.
 * @returns The real file path plus the query with the cache-busting parameters removed; other parameters keep their order.
 * @example
 * viteModuleIdentityKey('/lib/a.js', '/@fs/lib/a.js?t=1&raw') // => '/lib/a.js?raw'
 */
export function viteModuleIdentityKey(realFile: string, url: string): string {
  const kept = nonCacheViteQueryPairs(url)
  return kept.length === 0 ? realFile : `${realFile}?${kept.join('&')}`
}
