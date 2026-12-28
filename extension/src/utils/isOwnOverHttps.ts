/**
 * Tells whether an address is the application's own, asked for over https.
 *
 * Why it exists: an application that forces https sends every visitor to an address that PHP's web server cannot answer, on this very port. Read as another site, it would send the learner looking for one.
 * Called by {@link askLaravelEntryPage} for a guest's redirect and by {@link EntryDocument} for the browser's.
 * @param address - The full address a redirect names; a relative one stays on the page's own protocol.
 * @param isOwned - Whether an origin is the application's own.
 * @returns `true` for the application's host and port under https.
 * @example isOwnOverHttps('https://localhost:52011/login', (origin) => origin === 'http://localhost:52011') // => true
 */
export function isOwnOverHttps(
  address: string,
  isOwned: (origin: string) => boolean,
): boolean {
  if (!/^https:/i.test(address) || !URL.canParse(address)) return false
  const target = new URL(address)
  target.protocol = 'http:'
  return isOwned(target.origin)
}
