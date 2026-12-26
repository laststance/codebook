/**
 * The failure of a CDP request that the browser answered with an error, thrown by {@link Cdp} for every request; its message is the one such a request always had, and the name stays `Error`, so `String(error)` reads as before.
 * Why it exists: an answer shows that the channel works, so a call on something in a page failed because that is gone, for example with a page that a key left; a request nobody answered shows nothing. A caller tells the two apart by this type, never by comparing the message. The check after a typed text reads it ({@link typedFieldCheckOf}).
 * @example
 * try {
 *   await cdp.request('Runtime.callFunctionOn', { objectId, functionDeclaration })
 * } catch (error) {
 *   if (error instanceof CdpErrorAnswer) String(error) // => 'Error: Runtime.callFunctionOn: Cannot find context with specified id'
 * }
 */
export class CdpErrorAnswer extends Error {
  /**
   * Builds the failure for one request.
   * @param method - The CDP method the browser refused.
   * @param answer - The browser's own words.
   * @example throw new CdpErrorAnswer('Runtime.callFunctionOn', 'Cannot find context with specified id')
   */
  constructor(method: string, answer: string) {
    super(`${method}: ${answer}`)
  }
}
