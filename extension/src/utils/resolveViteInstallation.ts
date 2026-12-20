import { access, readFile, realpath, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

import { z } from 'zod'

import {
  VITE_PLUS_CORE_PACKAGE_NAME,
  VITE_VERSION_MAX_CHARS,
} from '../constants'
import { viteRefusal } from '../viteRefusals'

import {
  findViteInsideRepository,
  type ViteNotFoundReason,
} from './findViteInsideRepository'
import { isSemverLikeVersion } from './isSemverLikeVersion'
import { repositoryPosixPath } from './repositoryPosixPath'
import { isFolderOrInside, readJsonInside } from './resolveNextPackage'
import { isAcceptedVitePackageName } from './resolveVitePlusBundledPackage'

const vitePackageSchema = z.object({
  name: z.string().optional(),
  version: z.string(),
  bundledVersions: z.unknown().optional(),
  engines: z.object({ node: z.string().optional() }).optional(),
  exports: z.unknown().optional(),
  module: z.string().optional(),
  main: z.string().optional(),
})

/** What the app's own `vite` (or `@voidzero-dev/vite-plus-core`) package says about itself. */
export type ViteInstallation = {
  /** The package folder. */
  directory: string
  /** Effective Vite version (`bundledVersions.vite` for `@voidzero-dev/vite-plus-core`, otherwise `package.json`'s `version`). */
  version: string
  /** Underlying package `version` when distinct from the effective Vite version (e.g. `@voidzero-dev/vite-plus-core@1.6.0` bundling Vite `8.3.7`). */
  packageVersion?: string
  major: number
  /** The `engines.node` range, when the package has one. */
  enginesNode: string | undefined
  /** The absolute path of the ESM entry the launcher imports. */
  entry: string
}

/** What looking for Vite found: it, or why there is none. */
type ViteInstallationLookup =
  | { found: true; installation: ViteInstallation }
  | { found: false; reason: ViteNotFoundReason }

/** Maximum nesting depth of `exports["."]` condition objects inspected by {@link importEntryOf}. */
const EXPORTS_CONDITION_MAX_DEPTH = 16

/** Picks the import entry of a package `exports["."]` value: `import`, `node` or `default`, depth-first up to {@link EXPORTS_CONDITION_MAX_DEPTH}. */
function importEntryOf(exported: unknown, depth = 0): string | undefined {
  if (depth > EXPORTS_CONDITION_MAX_DEPTH) return undefined
  if (typeof exported === 'string') return exported
  if (typeof exported !== 'object' || exported === null) return undefined
  const conditions = new Map(Object.entries(exported))
  for (const condition of ['import', 'node', 'default']) {
    const entry = importEntryOf(conditions.get(condition), depth + 1)
    if (entry) return entry
  }
  return undefined
}

/**
 * Reads the Vite manifest; a nested app's or `vite-plus`-resolved manifest is read through the repository's containment check and must name `vite` or `@voidzero-dev/vite-plus-core` (decision D7).
 *
 * Called by {@link resolveViteInstallation}.
 *
 * @param packagePath - The real `vite/package.json` path.
 * @param containedRoot - The repository's real root for a nested app or `vite-plus` lookup; `undefined` keeps the root direct-`vite` run's unchecked read.
 * @returns The manifest, or `undefined` for a contained manifest that is unreadable, outside the repository, invalid or names another package.
 * @throws For the root direct-`vite` run, a read or parse failure, as it always did.
 * @example
 * await readViteManifest('/repo/node_modules/vite/package.json', '/repo') // => { name: 'vite', version: '8.3.5', … }
 */
async function readViteManifest(
  packagePath: string,
  containedRoot: string | undefined,
): Promise<z.infer<typeof vitePackageSchema> | undefined> {
  if (containedRoot === undefined)
    return vitePackageSchema.parse(
      JSON.parse(await readFile(packagePath, 'utf8')),
    )
  const manifest = await readJsonInside(
    containedRoot,
    repositoryPosixPath(containedRoot, packagePath),
    vitePackageSchema,
  )
  return isAcceptedVitePackageName(manifest?.name) ? manifest : undefined
}

/**
 * Picks the effective Vite version for compatibility and readiness: `@voidzero-dev/vite-plus-core` carries its real bundled Vite release under `bundledVersions.vite` (for example core `1.6.0` bundles Vite `8.3.7`, and core `8.4.4000` bundles Vite `8.4.4`), whereas upstream `vite` uses `version`.
 * Called by {@link resolveViteInstallation}.
 * @param manifest - Validated Vite or `@voidzero-dev/vite-plus-core` package manifest.
 * @returns Effective Vite version and optional distinct package version.
 * @throws `VITE_UNSUPPORTED` when `@voidzero-dev/vite-plus-core` declares a malformed `bundledVersions` field.
 * @example
 * effectiveViteVersionOf({ name: '@voidzero-dev/vite-plus-core', version: '1.6.0', bundledVersions: { vite: '8.3.7' } })
 * // => { version: '8.3.7', packageVersion: '1.6.0' }
 */
function effectiveViteVersionOf(manifest: z.infer<typeof vitePackageSchema>): {
  version: string
  packageVersion: string | undefined
} {
  if (
    manifest.name !== VITE_PLUS_CORE_PACKAGE_NAME ||
    manifest.bundledVersions === undefined
  )
    return { version: manifest.version, packageVersion: undefined }
  if (
    typeof manifest.bundledVersions !== 'object' ||
    manifest.bundledVersions === null ||
    Array.isArray(manifest.bundledVersions)
  )
    throw viteRefusal(
      'VITE_UNSUPPORTED',
      'The installed @voidzero-dev/vite-plus-core/package.json has a malformed bundledVersions field; reinstall the workspace dependencies so Vite+ reports a real Vite version.',
    )
  const bundledVite = new Map(Object.entries(manifest.bundledVersions)).get(
    'vite',
  )
  if (bundledVite === undefined)
    return { version: manifest.version, packageVersion: undefined }
  if (typeof bundledVite !== 'string')
    throw viteRefusal(
      'VITE_UNSUPPORTED',
      'The installed @voidzero-dev/vite-plus-core/package.json has a non-string bundledVersions.vite value; reinstall the workspace dependencies so Vite+ reports a real Vite version.',
    )
  return {
    version: bundledVite,
    packageVersion:
      manifest.version !== bundledVite ? manifest.version : undefined,
  }
}

/**
 * Judges a contained app's import entry by real path: it must be a regular file inside the repository, returning its canonical real path so no post-check symlink swap reaches the launcher.
 *
 * Called by {@link resolveViteInstallation} after the entry is named.
 *
 * @param entry - The absolute import entry.
 * @param containedRoot - The repository's real root; `undefined` for the root direct-`vite` run, which keeps `entry` unchanged.
 * @returns `{ ok: true, entry }` with the canonical path (or original `entry` when uncontained), else `{ ok: false, reason }`.
 * @example
 * await resolveContainedEntry('/repo/node_modules/vite/index.mjs', '/repo') // => { ok: true, entry: '/repo/node_modules/vite/index.mjs' }
 */
async function resolveContainedEntry(
  entry: string,
  containedRoot: string | undefined,
): Promise<
  | { ok: true; entry: string }
  | { ok: false; reason: 'outside-repository' | 'not-vite' }
> {
  if (containedRoot === undefined) return { ok: true, entry }
  const realEntry = await realpath(entry).catch(() => undefined)
  if (realEntry === undefined) return { ok: false, reason: 'not-vite' }
  if (!isFolderOrInside(containedRoot, realEntry))
    return { ok: false, reason: 'outside-repository' }
  const entryStat = await stat(realEntry).catch(() => undefined)
  return entryStat?.isFile()
    ? { ok: true, entry: realEntry }
    : { ok: false, reason: 'not-vite' }
}

/** Resolves direct `vite/package.json` from a root workspace, returning `undefined` when absent. */
function resolveRootDirectVite(
  requireFromRoot: ReturnType<typeof createRequire>,
): string | undefined {
  try {
    return requireFromRoot.resolve('vite/package.json')
  } catch {
    return undefined
  }
}

type LocatedVitePackage =
  | {
      packagePath: string
      containedRoot: string | undefined
      /** Set for `vp dev` lookups so unrelated plain upstream `vite` packages cannot masquerade as `@voidzero-dev/vite-plus-core`. */
      nonCoreReason?: 'not-vite' | 'not-installed'
    }
  | { reason: ViteNotFoundReason }

/** Locates Vite strictly inside `effectiveRoot` (nested apps and all `vp dev` apps, root included). */
async function locateBoundedVitePackage(
  workspace: string,
  effectiveRoot: string,
  preferVitePlus: boolean,
): Promise<LocatedVitePackage> {
  const bounded = await findViteInsideRepository(
    workspace,
    effectiveRoot,
    preferVitePlus,
  )
  if (!bounded.found) return { reason: bounded.reason }
  const containedRoot = await realpath(effectiveRoot).catch(() => effectiveRoot)
  if (!preferVitePlus)
    return { packagePath: bounded.packagePath, containedRoot }
  return {
    packagePath: bounded.packagePath,
    containedRoot,
    nonCoreReason: bounded.viaDirectFallback ? 'not-installed' : 'not-vite',
  }
}

/** Locates legacy root direct-`vite` via Node resolution, preserving existing root-app test contracts. */
async function locateRootDirectVitePackage(
  workspace: string,
): Promise<LocatedVitePackage> {
  const requireFromRoot = createRequire(
    join(resolve(workspace), 'package.json'),
  )
  const directPath = resolveRootDirectVite(requireFromRoot)
  if (directPath !== undefined)
    return { packagePath: directPath, containedRoot: undefined }
  const isPnp = await access(join(workspace, '.pnp.cjs')).then(
    () => true,
    () => false,
  )
  return { reason: isPnp ? 'yarn-pnp' : 'not-installed' }
}

/**
 * Finds the `vite/package.json` of the app: repository-contained walk for every nested app (decision D7) and every `vp dev` app (root included), and Node's resolution for legacy root direct-`vite` apps.
 *
 * Called by {@link resolveViteInstallation}.
 *
 * @param workspace - The package root.
 * @param repositoryRoot - Set for a nested app; absent or equal to `workspace` keeps root resolution for direct `vite`.
 * @param preferVitePlus - `true` when `scripts.dev` invokes `vp`.
 * @returns The package path (with optional `containedRoot` and `nonCoreReason`), or the reason there is none.
 * @example
 * await locateVitePackage('/repo/examples/basic', '/repo', false) // => { packagePath: '/repo/node_modules/vite/package.json', containedRoot: '/repo' }
 */
async function locateVitePackage(
  workspace: string,
  repositoryRoot: string | undefined,
  preferVitePlus: boolean,
): Promise<LocatedVitePackage> {
  const isNested =
    repositoryRoot !== undefined &&
    resolve(repositoryRoot) !== resolve(workspace)
  if (isNested || preferVitePlus)
    return locateBoundedVitePackage(
      workspace,
      repositoryRoot ?? workspace,
      preferVitePlus,
    )
  return locateRootDirectVitePackage(workspace)
}

/**
 * Finds the app's own `vite` (or `vite-plus` core) package from the package root, for {@link assessViteWorkspace} and {@link readCodebookStatus}'s Vite prerequisite.
 *
 * Why it exists: Codebook runs the project's Vite, never one of its own, so pnpm and npm workspaces work as the project does. A Yarn Plug-n-Play project with no `node_modules` has nothing to resolve and is told apart.
 *
 * @param workspace - The package root.
 * @param repositoryRoot - Set for a nested app: Vite is then the nearest `node_modules/vite` (or `node_modules/vite-plus`'s bundled Vite) from the package root up to this root with its real path inside it ({@link findViteInsideRepository}); absent or equal to `workspace` keeps root resolution.
 * @param preferVitePlus - When `true` (`scripts.dev` invokes `vp`), resolve repository-contained `node_modules/vite-plus` first, and only accept direct `node_modules/vite` when it is `@voidzero-dev/vite-plus-core`.
 * @returns The installation, or the reason there is none: `yarn-pnp`, `not-installed`, `outside-repository` or `not-vite`.
 * @throws `VITE_UNSUPPORTED` when the effective Vite version is malformed, not semver-like, or longer than {@link VITE_VERSION_MAX_CHARS}; an error when it lacks a version or names no importable entry.
 * @example
 * await resolveViteInstallation('/repo') // => { found: true, installation: { version: '8.3.5', major: 8, … } }
 */
export async function resolveViteInstallation(
  workspace: string,
  repositoryRoot?: string,
  preferVitePlus = false,
): Promise<ViteInstallationLookup> {
  const located = await locateVitePackage(
    workspace,
    repositoryRoot,
    preferVitePlus,
  )
  if ('reason' in located) return { found: false, reason: located.reason }
  const { packagePath, containedRoot, nonCoreReason } = located
  const manifest = await readViteManifest(packagePath, containedRoot)
  if (manifest === undefined) return { found: false, reason: 'not-vite' }
  // Every `vp dev` lookup requires `@voidzero-dev/vite-plus-core` so unrelated hoisted plain `vite` packages never masquerade as Vite+.
  if (
    nonCoreReason !== undefined &&
    manifest.name !== VITE_PLUS_CORE_PACKAGE_NAME
  )
    return { found: false, reason: nonCoreReason }
  const { version, packageVersion } = effectiveViteVersionOf(manifest)
  if (!isSemverLikeVersion(version, VITE_VERSION_MAX_CHARS))
    throw viteRefusal(
      'VITE_UNSUPPORTED',
      `The installed vite/package.json version is not a semantic version of at most ${VITE_VERSION_MAX_CHARS} characters; reinstall the workspace dependencies so vite reports a real version.`,
    )
  const directory = dirname(packagePath)
  const exported =
    typeof manifest.exports === 'object' && manifest.exports !== null
      ? new Map(Object.entries(manifest.exports)).get('.')
      : manifest.exports
  const relativeEntry =
    importEntryOf(exported) ?? manifest.module ?? manifest.main
  if (!relativeEntry)
    throw new Error('vite/package.json names no importable entry')
  const verifiedEntry = await resolveContainedEntry(
    resolve(directory, relativeEntry),
    containedRoot,
  )
  if (!verifiedEntry.ok) return { found: false, reason: verifiedEntry.reason }
  return {
    found: true,
    installation: {
      directory,
      version,
      ...(packageVersion === undefined ? {} : { packageVersion }),
      major: Number.parseInt(version, 10),
      enginesNode: manifest.engines?.node,
      entry: verifiedEntry.entry,
    },
  }
}
