import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { LARAVEL_VITE_PLUGIN_PACKAGE } from '../constants'

import { findPackageInsideRepository } from './findPackageInsideRepository'
import { findViteConfigFileName } from './findViteConfigFileName'
import { manifestDeclaresPackage } from './manifestDeclaresPackage'
import { readLaravelManifest } from './readLaravelManifest'

/**
 * Tells whether something shows that an application's Vite runs with laravel-vite-plugin, which writes the file by which Laravel finds it.
 *
 * Why it exists: a config can take the plugin from another file of the repository, so its own text does not have to name it. A Vite without the plugin would be started in vain: the page would not find it.
 * Called by {@link chooseLaravelScripts} before Vite is started for a page.
 * @param application - The application's real folder, and that of the repository, above which nothing is looked for.
 * @returns
 * - `true`: its `package.json` or its Vite config names the plugin, or the plugin is installed where Node looks from its folder; also for a `package.json` that cannot be read, of which Vite's own check then speaks
 * - `false`: nothing shows it
 * @example await hasLaravelVitePlugin({ packageRoot: '/repo/apps/shop', repositoryRoot: '/repo' }) // => true with the plugin in /repo/node_modules
 */
export async function hasLaravelVitePlugin({
  packageRoot,
  repositoryRoot,
}: {
  packageRoot: string
  repositoryRoot: string
}): Promise<boolean> {
  const manifest = await readLaravelManifest(packageRoot)
  if (
    manifest === null ||
    manifestDeclaresPackage(manifest, LARAVEL_VITE_PLUGIN_PACKAGE)
  )
    return true
  const config = findViteConfigFileName(packageRoot, undefined)
  const text =
    config === undefined
      ? ''
      : await readFile(join(packageRoot, config), 'utf8').catch(() => '')
  if (text.includes(LARAVEL_VITE_PLUGIN_PACKAGE)) return true
  const { found } = await findPackageInsideRepository(
    packageRoot,
    repositoryRoot,
    LARAVEL_VITE_PLUGIN_PACKAGE,
  )
  return found
}
