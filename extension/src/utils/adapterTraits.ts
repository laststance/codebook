import { LARAVEL_ADAPTER } from '../constants'
import type { DevelopmentServerAdapterName } from '../developmentServerAdapter'

/** The adapters whose page takes its modules from a Vite dev server, whoever serves the page itself. */
const ADAPTERS_WITH_VITE_MODULES: ReadonlySet<string> = new Set([
  'vite-dev',
  LARAVEL_ADAPTER,
])

/**
 * Tells whether the page's modules come from a Vite dev server.
 *
 * Why it exists: Vite's optimizer can reload a page once after its first load, and Vite rewrites the imports of a module it serves, so such a run waits for a page that stays, seals its stops again after a reload and proves the rewrite; that can hold for a page that Laravel serves too, and its plan says whether it does. Called by {@link ConfiguredBrowserRun} for every other adapter.
 * @param adapter - The name of the run's adapter; `undefined` before it is chosen.
 * @returns `true` for `vite-dev` and `laravel-dev`.
 * @example servesViteModules('laravel-dev') // => true
 */
export function servesViteModules(
  adapter: DevelopmentServerAdapterName | undefined,
): boolean {
  return adapter !== undefined && ADAPTERS_WITH_VITE_MODULES.has(adapter)
}

/**
 * Tells whether a new document after the inputs ends the run, because only a reload the run did not ask for can load one.
 *
 * Why it exists: a `vite-dev` page is one document for the whole run; a form of Laravel posts, is redirected and loads the next document in its own way, as a Next page does. Called by {@link ConfiguredBrowserRun} for each document the page's main frame commits.
 * @param adapter - The name of the run's adapter; `undefined` before it is chosen.
 * @returns `true` for `vite-dev` alone.
 * @example failsOnReload('laravel-dev') // => false
 */
export function failsOnReload(
  adapter: DevelopmentServerAdapterName | undefined,
): boolean {
  return adapter === 'vite-dev'
}
