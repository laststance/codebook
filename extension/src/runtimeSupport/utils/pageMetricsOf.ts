import type { Protocol } from 'devtools-protocol'

/** The size of a run's page in CSS pixels; {@link DEFAULT_PAGE_SIZE} unless the run declares another. */
export type PageSize = Readonly<{ width: number; height: number }>

/**
 * Says to Chrome how large a run's page is, and that it stands on a screen of that size.
 *
 * Why the screen: a headless Chrome has one of 800 × 600, and an application that asks for the screen's width would lay itself out for less than its own window.
 * Called before the first navigation of a run, by {@link ConfiguredBrowserRun} for a repository's page and by {@link launchOwnedExtensionBrowser} for an extension's: an application that reads its width once, as it starts, keeps the layout it finds then.
 * @param size - The page's size.
 * @returns What `Emulation.setDeviceMetricsOverride` takes.
 * @example await cdp.request('Emulation.setDeviceMetricsOverride', pageMetricsOf({ width: 390, height: 844 }))
 */
export function pageMetricsOf({
  width,
  height,
}: PageSize): Protocol.Emulation.SetDeviceMetricsOverrideRequest {
  return {
    width,
    height,
    screenWidth: width,
    screenHeight: height,
    deviceScaleFactor: 1,
    mobile: false,
  }
}
