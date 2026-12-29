import { percentDecodedText } from './percentDecodedText'

/**
 * Says whether a text is the address of a page of the application, without a query or a fragment.
 *
 * Why it exists: a cookie can hold the address the visitor came for, as the one of Auth.js does. Hidden like a session's value, it would take the page's own address out of everything the run says. A query or a fragment may hold a token, so such an address stays a secret.
 * Called by {@link ConfiguredBrowserRun} for each cookie value it is about to hide.
 * @param text - The value, plain or percent-encoded.
 * @param isOwned - Whether an origin is the application's.
 * @example
 * isPageAddress('http%3A%2F%2Flocalhost%3A3000%2Forders', (origin) => origin === 'http://localhost:3000') // => true
 * isPageAddress('made-up-session-0001', () => true) // => false
 */
export function isPageAddress(
  text: string,
  isOwned: (origin: string) => boolean,
): boolean {
  const address = URL.parse(percentDecodedText(text))
  return (
    address !== null &&
    isOwned(address.origin) &&
    // The origin leaves a name and a password out.
    address.username === '' &&
    address.password === '' &&
    address.search === '' &&
    address.hash === ''
  )
}
