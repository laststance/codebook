import { repositoryPosixPath } from './repositoryPosixPath'
import {
  buildPackageMappers,
  type PackageFolderKind,
  resolveDeclaredFolder,
  type ResolvedPackage,
  type ResolveNextPackageOptions,
} from './resolveNextPackage'
import { rootVitePackage } from './resolveVitePackage'

/**
 * Resolves the folder a run works in from its declared `packageRoot`, for an adapter that is not told by a `package.json`.
 *
 * Why it exists: a plain page and a Laravel application may live below the repository root like any other app; the folder rules are {@link resolveDeclaredFolder}'s, and what the folder has to hold is the adapter's own question.
 * Called by {@link resolveStaticPagePackage} and {@link resolveLaravelPackage}.
 * @param repositoryRoot - The opened repository's root.
 * @param packageRoot - The declared `packageRoot`; `undefined` or `"."` for the root, which is described without touching the disk.
 * @param options - An optional provider of discovered values for refusals.
 * @param kind - Whose folder it is, for the refusals' words.
 * @returns The resolved package.
 * @throws `INVALID_CONFIGURATION` for an unusable folder. Nothing was started.
 * @example (await resolveFolderPackage('/repo', 'apps/web', {}, 'laravel')).packageRootRelative // => 'apps/web'
 */
export async function resolveFolderPackage(
  repositoryRoot: string,
  packageRoot: string | undefined,
  options: ResolveNextPackageOptions,
  kind: PackageFolderKind,
): Promise<ResolvedPackage> {
  const declared = packageRoot ?? '.'
  if (declared === '.') return rootVitePackage(repositoryRoot)
  const folders = await resolveDeclaredFolder(
    repositoryRoot,
    declared,
    options,
    kind,
  )
  return buildPackageMappers({
    repositoryRoot: folders.repositoryRoot,
    packageRoot: folders.packageRoot,
    packageRootRelative: repositoryPosixPath(
      folders.repositoryRoot,
      folders.packageRoot,
    ),
    declaredPackageRoot: declared,
    isRoot: folders.packageRoot === folders.repositoryRoot,
  })
}
