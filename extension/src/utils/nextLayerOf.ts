/** The address webpack gives a module Next evaluates: a layer in parentheses, or none before Next 15.2 in the Pages Router, and the module's path. */
const NEXT_MODULE_ADDRESS =
  /^webpack-internal:\/\/\/(?:\(([^)/]+)\)\/)?([^?#]+)/

/** Drops the steps in front of a module's path, which Chrome resolves and Next writes. @example withoutLeadingSteps('../../packages/ui/button.tsx') // => 'packages/ui/button.tsx' */
function withoutLeadingSteps(path: string): string {
  return path.replace(/^(?:\.{1,2}\/)+/, '')
}

/** Reads a percent-encoded path; one that cannot be read stays as it is. */
function decoded(path: string): string {
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

/**
 * Says in which layer of a Next build a script is a given file's module.
 *
 * Why it exists: Next compiles one file once for the page, once for the server's drawing of it, once for server components, once for server actions; a pause at a declared line means something else in each. The browser spells an address without the steps that lead out of the application's folder, so both spellings are one module.
 * Called by {@link PageStops} for every pause at a waiting stop's breakpoint.
 * @param scriptUrl - The script's address, if known.
 * @param modulePath - The file's path from the package root, with `../` for one outside it.
 * @returns The layer's name; `''` for a module without a layer (the Pages Router before Next 15.2); `undefined` when the script is no module of the file, such as React's copy of it.
 * @example
 * nextLayerOf('webpack-internal:///(rsc)/./app/orders/[id]/page.tsx', 'app/orders/[id]/page.tsx') // => 'rsc'
 * nextLayerOf('about://React/Server/webpack-internal:///(rsc)/./app/page.tsx?3', 'app/page.tsx') // => undefined
 */
export function nextLayerOf(
  scriptUrl: string | undefined,
  modulePath: string,
): string | undefined {
  const address = NEXT_MODULE_ADDRESS.exec(scriptUrl ?? '')
  if (!address) return undefined
  const [, layer = '', path = ''] = address
  return withoutLeadingSteps(decoded(path)) === withoutLeadingSteps(modulePath)
    ? layer
    : undefined
}
