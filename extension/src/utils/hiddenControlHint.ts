import type { PageSize } from '../runtimeSupport/utils/pageMetricsOf'

/**
 * Says that a control stands in the page and nobody sees it at the run's page size, and how a run at another size begins.
 *
 * Why it exists: an application can show its menu in a wide window alone, and a chat that reads only "not visible" tries one selector after another. It names no cause, since the page can hide the control for any other reason.
 * Called where an operation of a page run or an action of an extension run is refused for a hidden control; a control that is not in the page keeps its own words.
 * @param pageSize - The size of the run's page; `undefined` for a popup, which takes no other.
 * @returns Two sentences that begin with a space, or nothing for a popup.
 * @example hiddenControlHint({ width: 1280, height: 800 }) // => " The control exists but is not visible at the run's page size, 1280 × 800. If your browser shows another layout, start again with viewport set to its width and height."
 */
export function hiddenControlHint(pageSize: PageSize | undefined): string {
  return pageSize
    ? ` The control exists but is not visible at the run's page size, ${pageSize.width} × ${pageSize.height}. If your browser shows another layout, start again with viewport set to its width and height.`
    : ''
}
