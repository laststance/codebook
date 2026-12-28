import { join } from 'node:path'

import { isFile } from './isFile'
import { laravelRefusal } from './laravelRefusal'
import { resolveFolderPackage } from './resolveFolderPackage'
import type { ResolvedPackage } from './resolveNextPackage'

/**
 * Resolves the Laravel application of a run from its declared `packageRoot`: the folder that holds `artisan`.
 *
 * Why it exists: an application can lie below the repository root, and its Vite, its PHP and the seal of a page's stop all work in this one folder. The run hands it to the adapter as `vitePackage`, since the modules of the page are Vite's.
 * Called by {@link ConfiguredBrowserRun} at the start of preparation and by the server of a saved session.
 * @param workspace - The opened repository's root.
 * @param packageRoot - The declared `packageRoot`; `undefined` or `"."` for the root.
 * @returns The resolved package.
 * @throws `INVALID_CONFIGURATION` for an unusable folder; `LARAVEL_REFUSED` (`not-laravel`) for one without `artisan`. Nothing was started.
 * @example (await resolveLaravelPackage('/repo', 'apps/web')).toPackageRelative('apps/web/resources/js/app.tsx') // => 'resources/js/app.tsx'
 */
export async function resolveLaravelPackage(
  workspace: string,
  packageRoot: string | undefined,
): Promise<ResolvedPackage> {
  const resolved = await resolveFolderPackage(
    workspace,
    packageRoot,
    {},
    'laravel',
  )
  if (await isFile(join(resolved.packageRoot, 'artisan'))) return resolved
  const { packageRootRelative } = resolved
  throw laravelRefusal(
    'not-laravel',
    `"${packageRootRelative}" has no \`artisan\` file, so it is no Laravel application. Declare the folder that holds it as packageRoot.`,
    { packageRoot: packageRootRelative },
  )
}
