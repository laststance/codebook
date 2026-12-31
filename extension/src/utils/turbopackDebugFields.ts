import { join } from 'node:path'

import { REPOSITORY_RUN_TIMEOUT_MS, TURBOPACK_PAGE_ASSETS } from '../constants'

import { realPathOf } from './realPathOf'
import type { ResolvedNextPackage } from './resolveNextPackage'
import { sourceMapLocationsOf } from './sourceMapLocationsOf'

/**
 * Gives what the page's debugger is told in a Turbopack run, beside the fields of every Next run.
 *
 * Why it exists: the debugger has to pause before each script of the page until it has read the map, or the first drawing of a later page passes the stop; the setting that a webpack run sends for such a stop missed it each time (measured 2026-12-31, Next 16.5.3).
 * - The run answers for the maps itself where the debugger reaches it first ({@link turbopackMapOfRequest}). Elsewhere they come from the application's server, which sends nothing while it stands at a stop of the learner: under a `reverseProxy`, and on a system whose `localhost` is `127.0.0.1` alone. The debugger's own limit, 11 s for the whole run, would then let the page pass its stop, so the page waits as long as the run may take; it goes on when the server does.
 * - A page without a stop has nothing to wait for, and can be drawn while the server stands.
 * - Only the maps of the build are read, wherever the page has its scripts from: below a prefix (`assetPrefix`), at the origin of a `reverseProxy` or at `127.0.0.1`. Those of React's copies come from another address, `/__nextjs_source-map`.
 * Called by {@link ConfiguredBrowserRun} when it launches the browser.
 * @param hasPageStop - Whether the run declares a stop in the page's own code.
 * @returns js-debug's `pauseForSourceMap`, `timeouts` and `resolveSourceMapLocations`.
 * @example turbopackPageDebugFields(true).timeouts // => { sourceMapCumulativePause: 600_000 }
 */
export const turbopackPageDebugFields = (
  hasPageStop: boolean,
): {
  pauseForSourceMap: boolean
  timeouts: { sourceMapCumulativePause: number } | { sourceMapMinPause: 0 }
  resolveSourceMapLocations: string[]
} => ({
  pauseForSourceMap: hasPageStop,
  timeouts: hasPageStop
    ? { sourceMapCumulativePause: REPOSITORY_RUN_TIMEOUT_MS }
    : { sourceMapMinPause: 0 },
  resolveSourceMapLocations: [`**${TURBOPACK_PAGE_ASSETS}**`],
})

/**
 * Gives where the server's debugger may read maps in a Turbopack run: in the build folder alone, also where the editor's window shows another folder.
 * Called by {@link ConfiguredBrowserRun} when it attaches to the server.
 * @param app - The application's folder and the folder Next builds into.
 * @returns js-debug's `resolveSourceMapLocations`.
 * @example turbopackServerMaps({ packageRoot: '/shop', buildFolder: '.next/dev' }) // => ['/shop/.next/dev/**', '!**\/node_modules/**']
 */
export function turbopackServerMaps({
  packageRoot,
  buildFolder,
}: Pick<ResolvedNextPackage, 'packageRoot' | 'buildFolder'>): string[] {
  // The runtime names its scripts by their real path.
  return sourceMapLocationsOf(
    join(realPathOf(packageRoot) ?? packageRoot, buildFolder),
  )
}
