/** What Turbopack writes in front of a module's code: its file, the layer it is compiled for, and what kind of module it is. */
type TurbopackModuleName = {
  /** The file's path below Turbopack's root, which can lie above the application; for a module that is no file, what stands in its place. */
  path: string
  /** The layer in Turbopack's words (`app-rsc`). */
  turbopackLayer: string
  /** The words in parentheses (`ecmascript`, `client reference proxy`); empty when there are none. */
  kind: string
}

/**
 * `[project]/<path> [<layer>] (<kind>) <type or part>…`, as `AssetIdent` of Turbopack writes it (Next 16.0 to 16.5). The path is written raw and may hold spaces and brackets, so the layer is the last one before the kind.
 */
const MODULE_NAME =
  /^\[project\]\/(.+) \[([a-z][a-z-]*)\](?: \(([^()]*)\))?(?: <[^<>]*>)*$/s

/**
 * Reads the name of a module in a Turbopack chunk.
 * Called by {@link turbopackModuleAt} for the module that holds the paused place.
 * @param name - The name as the chunk holds it, its escapes resolved.
 * @returns Its parts, or `undefined` for a name of another form, such as a module outside the project (`[externals]/…`) or without a layer.
 * @example
 * turbopackModuleNameOf('[project]/app/[id]/page.tsx [app-rsc] (ecmascript)') // => { path: 'app/[id]/page.tsx', turbopackLayer: 'app-rsc', kind: 'ecmascript' }
 * turbopackModuleNameOf('[externals]/node:fs [external] (node:fs, cjs)')      // => undefined
 */
export function turbopackModuleNameOf(
  name: string,
): TurbopackModuleName | undefined {
  const parts = MODULE_NAME.exec(name)
  if (!parts) return undefined
  const [, path = '', turbopackLayer = '', kind = ''] = parts
  return { path, turbopackLayer, kind }
}
