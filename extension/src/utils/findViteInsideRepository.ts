import { realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import {
  findPackageInsideRepository,
  type PackageNotFoundReason,
} from './findPackageInsideRepository'
import { isFolderOrInside } from './resolveNextPackage'
import { resolveVitePlusBundledPackage } from './resolveVitePlusBundledPackage'

/** What the bounded walk found: the real path of the nearest `vite/package.json` (direct or bundled through `vite-plus`), or why there is none. */
type ViteInsideRepositoryLookup =
  | { found: true; packagePath: string; viaDirectFallback?: true }
  | { found: false; reason: ViteNotFoundReason }

/**
 * Why no usable Vite was found for an app: Yarn Plug-n-Play, nothing installed, the nearest entry resolving outside the repository (or a link that cannot be followed), or a package that is not Vite (D7).
 */
export type ViteNotFoundReason = PackageNotFoundReason | 'not-vite'

/**
 * Checks whether a directory holds `node_modules/vite-plus` and resolves its bundled Vite package inside `canonicalRoot`.
 * Called by {@link walkVitePlusSource}.
 * @param canonicalRoot - Canonical real path of the opened repository root.
 * @param directory - Candidate directory along the walk from the app to the root.
 * @returns
 * - `undefined` when `node_modules/vite-plus` does not exist there.
 * - `{ found: true, packagePath }` when bundled Vite resolves inside `canonicalRoot`.
 * - `{ found: false, reason }` when `vite-plus` or its bundled Vite leaves `canonicalRoot`, is broken, or is invalid.
 * @example
 * await checkVitePlusAt('/repo', '/repo/apps/spa') // => { found: true, packagePath: '/repo/node_modules/.pnpm/@voidzero-dev+vite-plus-core@8.4.4000/node_modules/@voidzero-dev/vite-plus-core/package.json' }
 */
async function checkVitePlusAt(
  canonicalRoot: string,
  directory: string,
): Promise<ViteInsideRepositoryLookup | undefined> {
  const bundled = await resolveVitePlusBundledPackage(
    canonicalRoot,
    directory,
    'vite',
  )
  if (bundled.state === 'not-installed') return undefined
  if (bundled.state === 'found')
    return { found: true, packagePath: join(bundled.directory, 'package.json') }
  if (bundled.state === 'outside-repository' || bundled.state === 'broken-link')
    return { found: false, reason: 'outside-repository' }
  return { found: false, reason: 'not-vite' }
}

/** Walks from `canonicalApp` up to `canonicalRoot` looking for `node_modules/vite-plus` and its bundled Vite package. */
async function walkVitePlusSource(
  canonicalRoot: string,
  canonicalApp: string,
): Promise<ViteInsideRepositoryLookup | undefined> {
  for (let current = canonicalApp; ; current = dirname(current)) {
    const found = await checkVitePlusAt(canonicalRoot, current)
    if (found !== undefined) return found
    if (current === canonicalRoot) return undefined
    const parent = dirname(current)
    if (parent === current) return undefined
  }
}

/**
 * Finds the nearest Vite installation from an app folder up to the repository root, accepted only when its real path lies inside the repository (decision D7).
 * - When `preferVitePlus` is `true` (`scripts.dev` invokes `vp`), walks `node_modules/vite-plus` up to `repositoryRoot` first, and falls back to direct `node_modules/vite` (marked `viaDirectFallback: true` so the caller requires `@voidzero-dev/vite-plus-core`) only when `vite-plus` is not installed anywhere in the walk.
 * - When `preferVitePlus` is `false`, resolves direct `node_modules/vite` only (covering both upstream `vite` and direct `vite: npm:@voidzero-dev/vite-plus-core@...` aliases) so a tooling-only `vite-plus` installation never masquerades as a Vite web app.
 * Called by {@link resolveViteInstallation} for a nested app.
 *
 * @param appFolder - The app's real path, inside the repository.
 * @param repositoryRoot - The opened repository's root.
 * @param preferVitePlus - `true` when `scripts.dev` invokes `vp`.
 * @returns The real `package.json` path of the nearest Vite, or `not-installed` / `yarn-pnp` / `outside-repository` / `not-vite`.
 * @example
 * await findViteInsideRepository('/repo/examples/basic', '/repo') // => { found: true, packagePath: '/repo/node_modules/.pnpm/vite@8.3.5/node_modules/vite/package.json' }
 */
export async function findViteInsideRepository(
  appFolder: string,
  repositoryRoot: string,
  preferVitePlus = false,
): Promise<ViteInsideRepositoryLookup> {
  const canonicalRoot = await realpath(repositoryRoot).catch(() => undefined)
  const canonicalApp = await realpath(appFolder).catch(() => undefined)
  if (
    canonicalRoot === undefined ||
    canonicalApp === undefined ||
    !isFolderOrInside(canonicalRoot, canonicalApp)
  )
    return { found: false, reason: 'outside-repository' }

  if (!preferVitePlus)
    return findPackageInsideRepository(canonicalApp, canonicalRoot, 'vite')

  const viaVitePlus = await walkVitePlusSource(canonicalRoot, canonicalApp)
  if (viaVitePlus !== undefined) return viaVitePlus
  const direct = await findPackageInsideRepository(
    canonicalApp,
    canonicalRoot,
    'vite',
  )
  return direct.found ? { ...direct, viaDirectFallback: true } : direct
}
