/** A module of the Pages Router in Next's server: in its own layer since Next 15.2, in none before; every other server module of a project has a layer. */
const PAGES_SERVER_MODULE =
  /webpack-internal:\/\/\/(?:\(pages-dir-node\)\/|\.{1,2}\/)/

/**
 * Says whether a script address of the server is a module of a Pages page's server compile, the layer a Pages server stop is sealed in.
 *
 * Why it exists: a repeat hit of a Pages data function and the label of a Pages server pause are judged by the layer of the script, as an App Router hit is by `(rsc)` ({@link isRscScriptUrl}). Called by {@link serverExecutionOfScriptUrl} and by {@link ConfiguredBrowserRun}'s repeat-hit check.
 * @param scriptUrl - A script address, if known.
 * @returns `true` when the address names the `(pages-dir-node)` layer, or a module without a layer.
 * @example
 * isPagesServerScriptUrl('webpack-internal:///(pages-dir-node)/./src/pages/index.tsx') // => true
 * isPagesServerScriptUrl('webpack-internal:///./src/pages/index.tsx') // => true (Next before 15.2)
 * isPagesServerScriptUrl('webpack-internal:///(rsc)/./app/page.tsx') // => false
 * isPagesServerScriptUrl(undefined) // => false
 */
export function isPagesServerScriptUrl(scriptUrl: string | undefined): boolean {
  return scriptUrl !== undefined && PAGES_SERVER_MODULE.test(scriptUrl)
}
