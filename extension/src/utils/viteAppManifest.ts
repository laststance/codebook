import { stat } from 'node:fs/promises'
import { join } from 'node:path'

import { VITE_PLUS_PACKAGE_NAME } from '../constants'

import {
  manifestDeclaresPackage,
  viteManifestFieldsSchema,
} from './manifestDeclaresPackage'
import { parseViteDevScript } from './parseViteDevScript'

/** Checks whether a folder contains a regular `index.html` file. */
function hasIndexHtmlFile(folder: string): Promise<boolean> {
  return stat(join(folder, 'index.html')).then(
    (entry) => entry.isFile(),
    () => false,
  )
}

/**
 * Says whether a folder is a Vite app by decision D5 (widened for Vite+ in API 1.58):
 * - A `package.json` declaring `vite` is a Vite app when it holds an `index.html` or an accepted `dev` script (`vite` or `vp dev`).
 * - A `package.json` declaring only `vite-plus` (without direct `vite`) is a Vite app only when it has both an accepted `dev` script (`vp dev` or `vite`) and an `index.html`, so tooling-only `vite-plus` repos (lint/format/test) and monorepo roots delegating `vp dev` without a root page are never misclassified as Vite apps.
 *
 * Called by {@link resolveVitePackage} for a declared `packageRoot`, by {@link readStatusAdapterReadiness} for `rootIsApp`, and by discovery for each tracked manifest.
 *
 * @param manifest - The parsed JSON value of the folder's `package.json`.
 * @param folder - The folder's path, where `index.html` is looked for and the `dev` script's `--config` must stay.
 * @returns `true` for a Vite app; `false` otherwise.
 * @example
 * await isViteAppManifest({ devDependencies: { vite: '^8.3.5' }, scripts: { dev: 'vite' } }, '/repo/examples/react/basic') // => true
 * await isViteAppManifest({ devDependencies: { 'vite-plus': '1.11.0' }, scripts: { test: 'vp test run' } }, '/repo') // => false
 */
export async function isViteAppManifest(
  manifest: unknown,
  folder: string,
): Promise<boolean> {
  const declaresVite = manifestDeclaresPackage(manifest, 'vite')
  const declaresVitePlus = manifestDeclaresPackage(
    manifest,
    VITE_PLUS_PACKAGE_NAME,
  )
  if (!declaresVite && !declaresVitePlus) return false
  const parsed = viteManifestFieldsSchema.safeParse(manifest)
  const dev = parsed.success ? parsed.data.scripts?.dev : undefined
  const acceptedDev =
    typeof dev === 'string' && parseViteDevScript(dev, folder).accepted
  // Direct `vite` keeps decision D5: an accepted dev script alone makes the folder an app.
  if (declaresVite) return acceptedDev ? true : hasIndexHtmlFile(folder)
  // A `vite-plus`-only package requires both an accepted dev script and an `index.html` page.
  return acceptedDev && (await hasIndexHtmlFile(folder))
}
