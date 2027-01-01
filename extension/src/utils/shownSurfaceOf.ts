import type { ResolvedExtensionRun } from '../chromeExtensionContracts'
import type { ViewportSurface } from '../runtimeSupport/browserViewport'

import { pageSizeOf } from './pageSizeOf'

/**
 * Says what the Application view of an extension run shows: a page of the run's size, or a popup, which is as large as its own content makes it.
 * Called by {@link launchOwnedExtensionBrowser}, which gives the page its size before it opens, and by {@link OwnedChromeExtensionRun} for the view.
 * @param run - The resolved declaration.
 * @returns The page's size, or `popup`.
 * @example shownSurfaceOf({ surface: { kind: 'page', path: 'options.html' } }) // => { width: 1280, height: 800 }
 */
export function shownSurfaceOf(
  run: Pick<ResolvedExtensionRun, 'surface' | 'viewport'>,
): ViewportSurface {
  return run.surface.kind === 'popup' ? 'popup' : pageSizeOf(run)
}
