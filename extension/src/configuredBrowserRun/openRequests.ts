import type { Cdp } from '../runtimeSupport/cdp'

/**
 * Tells for how long the page has had no request open to the application.
 *
 * Why it exists: a page that has loaded is not done: an effect calls a Server Action or fetches, and the server runs the line of a stop only then. Nothing says that no more will come, so a while without a request stands for it.
 * Created by {@link ConfiguredBrowserRun} for a version 3 run; asked by {@link EntryLoad} before it goes on without the stops on the server.
 * @example
 * const openRequests = new OpenRequests((origin) => origin === 'http://localhost:3000')
 * openRequests.watch(cdp)
 * openRequests.quietMs() // => 0 while GET /api/orders has no whole answer
 */
export class OpenRequests {
  private readonly open = new Set<string>()
  private quietSinceMs = performance.now()

  constructor(private readonly isOwned: (origin: string) => boolean) {}

  /**
   * Follows the page's requests to the application, from the first on.
   * @param cdp - The page's channel.
   * @returns The event names to subscribe.
   * @example events.push(...openRequests.watch(cdp))
   */
  watch(cdp: Pick<Cdp, 'on'>): string[] {
    cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
      const origin = URL.parse(request.url)?.origin
      if (origin !== undefined && this.isOwned(origin)) this.open.add(requestId)
    })
    const end = ({ requestId }: { requestId: string }): void => {
      if (this.open.delete(requestId)) this.quietSinceMs = performance.now()
    }
    cdp.on('Network.loadingFinished', end)
    cdp.on('Network.loadingFailed', end)
    return [
      'Network.requestWillBeSent',
      'Network.loadingFinished',
      'Network.loadingFailed',
    ]
  }

  /** Gives how long no request has been open; `0` while one is. @example openRequests.quietMs() // => 2_150 */
  quietMs(): number {
    return this.open.size > 0 ? 0 : performance.now() - this.quietSinceMs
  }
}
