import { DEFAULT_PAGE_SIZE } from '../runtimeSupport/constants'
import type { PageSize } from '../runtimeSupport/utils/pageMetricsOf'

/**
 * Gives the size that the page of a run has: the declared one, or the ordinary one.
 * Called by {@link ConfiguredBrowserRun} and {@link shownSurfaceOf} for the page, its pictures and what a refusal says of it; nothing of it is saved.
 * @param declaration - The run's configuration, or what was resolved from it.
 * @returns The declared `viewport`, else {@link DEFAULT_PAGE_SIZE}.
 * @example pageSizeOf({ version: 3, viewport: { width: 390, height: 844 } }) // => { width: 390, height: 844 }
 */
export function pageSizeOf(declaration: {
  version?: number
  viewport?: PageSize | undefined
}): PageSize {
  return declaration.viewport ?? DEFAULT_PAGE_SIZE
}
