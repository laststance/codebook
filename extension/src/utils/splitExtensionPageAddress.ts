/**
 * Splits the address of an extension's page into the file Chrome loads and what only the page reads: a query and a fragment.
 *
 * Why it exists: one HTML file often serves several views (`popup.html#/home`, `index.html?view=popup`), and Chrome opens such an address, while a file of that name does not exist. Called by {@link resolveChromeExtensionRun} for the popup of the manifest and the page a run declares, and by the configuration's schema.
 * @param address - The address as the manifest or the configuration writes it, relative to the extension root.
 * @returns `path`, the file, and `suffix`, the rest from the `?` or `#` behind the HTML file's name on; empty when there is none, also for a file whose own name holds one of them (`page#1.html`).
 * @example
 * splitExtensionPageAddress('popup.html?view=popup#/home') // => { path: 'popup.html', suffix: '?view=popup#/home' }
 */
export function splitExtensionPageAddress(address: string): {
  path: string
  suffix: string
} {
  const [, path, suffix] = /^(.+?\.html?)([?#].*)$/i.exec(address) ?? []
  return path === undefined || suffix === undefined
    ? { path: address, suffix: '' }
    : { path, suffix }
}
