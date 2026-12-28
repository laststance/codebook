/** The layers of a Next build whose module addresses changed between versions; the name is the current version's, which saved studies keep. */
const EARLIER_ADDRESS_PREFIXES: Readonly<Record<string, string>> = {
  // Before Next 15.2 the Pages Router has no layer: the server and the browser each name a module by its path alone.
  'pages-dir-browser': '',
  'pages-dir-node': '',
  'api-node': '(api)/',
}

/**
 * Lists the script addresses a Next development build may give one module of a layer, the current version's first.
 *
 * Why it exists: Next 15.2 gave the Pages Router's modules layers of their own, so one file has another address in an earlier build; which one it is, the build itself says. Called where a sealed module is looked for ({@link selectNextModule}) and where a server stop is bound by its address before the module loads ({@link ConfiguredBrowserRun}).
 * @param layer - The layer, by its current name (`pages-dir-node`, `rsc`, …).
 * @param modulePath - The module as Next names it: `./` or `../` and the path from the package root.
 * @returns One address, or two for a layer that earlier versions wrote otherwise.
 * @example
 * nextModuleAddressesOf('rsc', './app/page.tsx') // => ['webpack-internal:///(rsc)/./app/page.tsx']
 * nextModuleAddressesOf('pages-dir-node', './pages/index.tsx')
 * // => ['webpack-internal:///(pages-dir-node)/./pages/index.tsx', 'webpack-internal:///./pages/index.tsx']
 */
export function nextModuleAddressesOf(
  layer: string,
  modulePath: string,
): [current: string, ...earlier: string[]] {
  const earlier = EARLIER_ADDRESS_PREFIXES[layer]
  return [
    `webpack-internal:///(${layer})/${modulePath}`,
    ...(earlier === undefined
      ? []
      : [`webpack-internal:///${earlier}${modulePath}`]),
  ]
}
