import type { OwnedExtensionBrowser } from '../../chromeExtensionContracts'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

/**
 * Sends the surface of a launched browser to its own page, as the run does, and waits until it has loaded.
 *
 * Why it exists: the launch leaves the surface at a page without code. Called by the real-Chrome tests that look at the surface without a debugger.
 * @param browser - The launched browser.
 * @returns The flat session of the surface.
 * @example const surfaceSession = await openOwnSurface(browser)
 */
export async function openOwnSurface(
  browser: OwnedExtensionBrowser,
): Promise<string> {
  const sessionId = await browser.attachSurface()
  await browser.cdp.request(
    'Page.navigate',
    { url: browser.surfaceAddress },
    sessionId,
  )
  await waitUntil(async () => {
    const { result } = (await browser.cdp.request(
      'Runtime.evaluate',
      {
        expression:
          "document.readyState === 'complete' && !location.pathname.endsWith('/manifest.json')",
      },
      sessionId,
    )) as { result?: { value?: unknown } }
    return result?.value === true
  }, "the surface's own page to load")
  return sessionId
}
