/**
 * Reads the origin of a page's address, for the question whether it is the application's own.
 * Called by {@link ConfiguredBrowserRun} when a page loaded between two operations.
 * @param address - The address, as the browser gives it.
 * @returns The origin; `undefined` for text that is no address.
 * @example addressOriginOf('https://pay.example.test/checkout?order=7') // => 'https://pay.example.test'
 */
export function addressOriginOf(address: string): string | undefined {
  return URL.parse(address)?.origin
}
