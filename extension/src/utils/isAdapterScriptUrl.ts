/** The address js-debug gives a script of its own: `eval-` and eight random hexadecimal digits. */
const ADAPTER_SCRIPT_URL = /^eval-[0-9a-f]{8}\.cdp$/

/**
 * Says whether a script is one that js-debug put into the program for itself.
 *
 * Why it exists: js-debug pauses in such a script each time the program has compiled WebAssembly, as Next's Edge runtime does while the project's middleware runs, and goes on without a word to the editor. A pause there is never the one that a `stopped` tells of.
 * Called by {@link ConfiguredBrowserRun} when it looks for the pause behind a `stopped`.
 * @param scriptUrl - A paused script's address, if known.
 * @example
 * isAdapterScriptUrl('eval-984dc26a.cdp') // => true
 * isAdapterScriptUrl('webpack-internal:///(middleware)/./middleware.ts') // => false
 */
export function isAdapterScriptUrl(scriptUrl: string | undefined): boolean {
  return scriptUrl !== undefined && ADAPTER_SCRIPT_URL.test(scriptUrl)
}
