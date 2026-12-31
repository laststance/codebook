/** A layer that Next compiles a file for, as Codebook names it: with webpack's words, which are not Turbopack's. */
type ModuleLayer =
  | 'app-pages-browser'
  | 'rsc'
  | 'ssr'
  | 'middleware'
  | 'pages-dir-browser'
  | 'pages-dir-node'
  | 'api-node'

/**
 * Codebook's names of the layers, by Turbopack's. `ssr` is in both lists with two meanings: in Turbopack's it is the server code of a Pages Router page.
 * Turbopack has no layer of its own for Server Actions, and one for route handlers that webpack has not: {@link executionOfTurbopackServerPause} tells them apart.
 */
const LAYERS: ReadonlyMap<string, ModuleLayer> = new Map([
  ['app-client', 'app-pages-browser'],
  ['app-rsc', 'rsc'],
  ['app-route', 'rsc'],
  ['app-ssr', 'ssr'],
  ['middleware', 'middleware'],
  ['middleware-edge', 'middleware'],
  ['client', 'pages-dir-browser'],
  ['ssr', 'pages-dir-node'],
  ['api', 'api-node'],
])

/**
 * Translates the layer of a Turbopack module into Codebook's name.
 * Called by {@link turbopackModuleAt}.
 * @param turbopackLayer - The layer as the module's name holds it.
 * @returns Codebook's name; `undefined` for a layer that is not known, which is never passed on.
 * @example
 * layerOfTurbopack('app-ssr')      // => 'ssr'
 * layerOfTurbopack('app-edge-rsc') // => undefined
 */
export function layerOfTurbopack(
  turbopackLayer: string,
): ModuleLayer | undefined {
  return LAYERS.get(turbopackLayer)
}
