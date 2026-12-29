import { posix } from 'node:path'

const HTML_ENDINGS: readonly string[] = ['.html', '.htm']

/**
 * Splits the address of an extension's page into the file Chrome loads and what only the page reads: a query and a fragment.
 *
 * Why it exists: one HTML file often serves several views (`popup.html#/home`, `index.html?view=popup`), and Chrome opens such an address, while a file of that name does not exist. Called by {@link resolveChromeExtensionRun} for the popup of the manifest and the page a run declares, and by the configuration's schema.
 * @param address - The address as the manifest or the configuration writes it, relative to the extension root.
 * @param endings - The endings of the files that have such an address; those of HTML files when left out.
 * @returns `path`, the file, and `suffix`, the rest from the `?` or `#` behind the file's name on; empty when there is none, also for a file whose own name holds one of them (`page#1.html`).
 * @example
 * splitExtensionPageAddress('popup.html?view=popup#/home') // => { path: 'popup.html', suffix: '?view=popup#/home' }
 */
export function splitExtensionPageAddress(
  address: string,
  endings: readonly string[] = HTML_ENDINGS,
): {
  path: string
  suffix: string
} {
  for (const { index } of address.matchAll(/[?#]/g)) {
    const path = address.slice(0, index)
    if (endings.includes(posix.extname(path).toLowerCase()))
      return { path, suffix: address.slice(index) }
  }
  return { path: address, suffix: '' }
}
