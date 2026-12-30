import type { ExtensionBrowserContext } from '../chromeExtensionContracts'

import type { StaticLoadEntry } from './discoverStaticLoads'
import type { ExtensionManifest } from './readExtensionManifest'
import { resolveExtensionFile } from './resolveExtensionFile'

/**
 * Finds the file(s) a context's static loads start from: the surface page for `page`, the manifest's `background.service_worker` for `service-worker`, or the matching `manifest.content_scripts[].js` files for `content-script`.
 * Called by the extension source once per context that declares a stop, for either adapter.
 * @param options.loadRoot - The folder the extension is loaded from.
 * @param options.context - The stop's context.
 * @param options.manifest - The extension's manifest.
 * @param options.surfaceHtml - The surface page's real path (`popup`/`page` only).
 * @param options.contentScriptPaths - Relative `js` paths of the `manifest.content_scripts` entries matching the selected loopback host URL (`content-script` only).
 * @returns The entry for the static-load discovery.
 * @throws `MANIFEST_SURFACE_MISSING` when a required worker or content script file is not inside the load root or does not exist.
 * @example
 * await resolveStopContextEntry({ loadRoot, context: 'page', manifest, surfaceHtml }) // => { kind: 'page', htmlPath: surfaceHtml }
 */
export async function resolveStopContextEntry(options: {
  loadRoot: string
  context: ExtensionBrowserContext
  manifest: ExtensionManifest
  surfaceHtml?: string
  contentScriptPaths?: readonly string[]
}): Promise<StaticLoadEntry> {
  const { loadRoot, context, manifest, surfaceHtml, contentScriptPaths } =
    options
  if (context === 'page') return { kind: 'page', htmlPath: surfaceHtml ?? '' }
  if (context === 'content-script') {
    const scriptPaths: string[] = []
    for (const relativePath of contentScriptPaths ?? []) {
      const resolved = await resolveExtensionFile({
        extensionRoot: loadRoot,
        relativePath,
        field: "The manifest's content_scripts[].js",
        code: 'MANIFEST_SURFACE_MISSING',
      })
      if (!scriptPaths.includes(resolved)) scriptPaths.push(resolved)
    }
    return { kind: 'content-script', scriptPaths }
  }
  const scriptPath = await resolveExtensionFile({
    extensionRoot: loadRoot,
    relativePath: manifest.workerPath ?? '',
    field: "The manifest's background.service_worker",
    code: 'MANIFEST_SURFACE_MISSING',
  })
  return {
    kind: 'worker',
    scriptPath,
    isModule: manifest.workerType === 'module',
  }
}
