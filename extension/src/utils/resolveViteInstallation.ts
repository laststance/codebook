import { access, readFile, realpath, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

import { z } from 'zod'

import {
  VITE_PLUS_CORE_PACKAGE_NAME,
  VITE_PLUS_PACKAGE_NAME,
  VITE_VERSION_MAX_CHARS,
  VITEST_PACKAGE_JSON_LIMIT_BYTES,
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
  bundledVersions: z.object({ vite: z.string().optional() }).optional(),
  engines: z.object({ node: z.string().optional() }).optional(),
  exports: z.unknown().optional(),
  module: z.string().optional(),
  main: z.string().optional(),
})

const vitePlusNameSchema = z.object({ name: z.literal(VITE_PLUS_PACKAGE_NAME) })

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

/** Picks the import entry of a package `exports["."]` value: `import`, `node` or `default`, depth-first. */
function importEntryOf(exported: unknown): string | undefined {
  if (typeof exported === 'string') return exported
  if (typeof exported !== 'object' || exported === null) return undefined
  const conditions = new Map(Object.entries(exported))
  for (const condition of ['import', 'node', 'default']) {
    const entry = importEntryOf(conditions.get(condition))
    if (entry) return entry
  }
  return undefined
}

/**
 * Reads the Vite manifest; a nested app's is read through the repository's containment check and must name `vite` (decision D7).
 *
 * Called by {@link resolveViteInstallation}.
 *
 * @param packagePath - The real `vite/package.json` path.
 * @param nestedRoot - The repository's real root for a nested app; `undefined` keeps the root run's unchecked read.
 * @returns The manifest, or `undefined` for a nested manifest that is unreadable, outside the repository, invalid or names another package.
 * @throws For the root run, a read or parse failure, as it always did.
 * @example
 * await readViteManifest('/repo/node_modules/vite/package.json', '/repo') // => { name: 'vite', version: '8.3.5', … }
 */
async function readViteManifest(
  packagePath: string,
  nestedRoot: string | undefined,
): Promise<z.infer<typeof vitePackageSchema> | undefined> {
  if (nestedRoot === undefined)
    return vitePackageSchema.parse(
      JSON.parse(await readFile(packagePath, 'utf8')),
    )
  const manifest = await readJsonInside(
    nestedRoot,
    repositoryPosixPath(nestedRoot, packagePath),
    vitePackageSchema,
  )
  return isAcceptedVitePackageName(manifest?.name) ? manifest : undefined
}

/**
 * Picks the effective Vite version for compatibility and readiness: `@voidzero-dev/vite-plus-core` carries its real bundled Vite release under `bundledVersions.vite` (for example core `1.6.0` bundles Vite `8.3.7`, and core `8.4.4000` bundles Vite `8.4.4`), whereas upstream `vite` uses `version`.
 * Called by {@link resolveViteInstallation}.
 * @param manifest - Validated Vite or `@voidzero-dev/vite-plus-core` package manifest.
 * @returns Effective Vite version and optional distinct package version.
 * @example
 * effectiveViteVersionOf({ name: '@voidzero-dev/vite-plus-core', version: '1.6.0', bundledVersions: { vite: '8.3.7' } })
 * // => { version: '8.3.7', packageVersion: '1.6.0' }
 */
function effectiveViteVersionOf(manifest: z.infer<typeof vitePackageSchema>): {
  version: string
  packageVersion: string | undefined
} {
  if (
    manifest.name === VITE_PLUS_CORE_PACKAGE_NAME &&
    manifest.bundledVersions?.vite !== undefined
  )
    return {
      version: manifest.bundledVersions.vite,
      packageVersion:
        manifest.version !== manifest.bundledVersions.vite
          ? manifest.version
          : undefined,
    }
  return { version: manifest.version, packageVersion: undefined }
}

/**
 * Judges a nested app's import entry by real path: it must be a regular file inside the repository.
 *
 * Called by {@link resolveViteInstallation} after the entry is named.
 *
 * @param entry - The absolute import entry.
 * @param nestedRoot - The repository's real root; `undefined` for the root run, which is not judged.
 * @returns `undefined` when acceptable, else the refusal reason.
 * @example
 * await nestedEntryRefusal('/repo/node_modules/vite/index.mjs', '/repo') // => undefined
 */
async function nestedEntryRefusal(
  entry: string,
  nestedRoot: string | undefined,
): Promise<'outside-repository' | 'not-vite' | undefined> {
  if (nestedRoot === undefined) return undefined
  const realEntry = await realpath(entry).catch(() => undefined)
  if (realEntry === undefined) return 'not-vite'
  if (!isFolderOrInside(nestedRoot, realEntry)) return 'outside-repository'
  const entryStat = await stat(realEntry).catch(() => undefined)
  return entryStat?.isFile() ? undefined : 'not-vite'
}

/** Resolves `vite/package.json` through a root workspace's `vite-plus` package when installed and verified as `vite-plus`. */
async function resolveRootViteViaVitePlus(
  requireFromRoot: ReturnType<typeof createRequire>,
): Promise<string | undefined> {
  let vitePlusPackagePath: string
  try {
    vitePlusPackagePath = requireFromRoot.resolve(
      `${VITE_PLUS_PACKAGE_NAME}/package.json`,
    )
  } catch {
    return undefined
  }
  const entryStat = await stat(vitePlusPackagePath).catch(() => undefined)
  if (!entryStat?.isFile() || entryStat.size > VITEST_PACKAGE_JSON_LIMIT_BYTES)
    return undefined
  const verified = vitePlusNameSchema.safeParse(
    await readFile(vitePlusPackagePath, 'utf8')
      .then((text): unknown => JSON.parse(text))
      .catch(() => undefined),
  )
  if (!verified.success) return undefined
  try {
    return createRequire(vitePlusPackagePath).resolve('vite/package.json')
  } catch {
    return undefined
  }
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

/**
 * Finds the `vite/package.json` of the app: the bounded walk for a nested app (decision D7), Node's own resolution for the root app, respecting `vp dev` vs `vite` precedence.
 *
 * Called by {@link resolveViteInstallation}.
 *
 * @param workspace - The package root.
 * @param repositoryRoot - Set for a nested app; absent or equal to `workspace` keeps Node's resolution.
 * @param preferVitePlus - When `true` (`scripts.dev` invokes `vp dev`), resolve through `vite-plus` before direct `vite`.
 * @returns The package path (with the repository's real root for a nested app), or the reason there is none.
 * @example
 * await locateVitePackage('/repo/examples/basic', '/repo', false) // => { packagePath: '/repo/node_modules/vite/package.json', nestedRoot: '/repo' }
 */
async function locateVitePackage(
  workspace: string,
  repositoryRoot: string | undefined,
  preferVitePlus: boolean,
): Promise<
  | { packagePath: string; nestedRoot: string | undefined }
  | { reason: ViteNotFoundReason }
> {
  // A nested app finds Vite only inside the repository; the root app keeps Node's own resolution.
  if (
    repositoryRoot !== undefined &&
    resolve(repositoryRoot) !== resolve(workspace)
  ) {
    const bounded = await findViteInsideRepository(
      workspace,
      repositoryRoot,
      preferVitePlus,
    )
    if (!bounded.found) return { reason: bounded.reason }
    return {
      packagePath: bounded.packagePath,
      nestedRoot: await realpath(repositoryRoot).catch(() => repositoryRoot),
    }
  }
  const requireFromRoot = createRequire(
    join(resolve(workspace), 'package.json'),
  )
  const packagePath = preferVitePlus
    ? ((await resolveRootViteViaVitePlus(requireFromRoot)) ??
      resolveRootDirectVite(requireFromRoot))
    : (resolveRootDirectVite(requireFromRoot) ??
      (await resolveRootViteViaVitePlus(requireFromRoot)))
  if (packagePath !== undefined) return { packagePath, nestedRoot: undefined }
  const isPnp = await access(join(workspace, '.pnp.cjs')).then(
    () => true,
    () => false,
  )
  return { reason: isPnp ? 'yarn-pnp' : 'not-installed' }
}

/**
 * Finds the app's own `vite` (or `vite-plus` core) package from the package root, for {@link assessViteWorkspace} and {@link readCodebookStatus}'s Vite prerequisite.
 *
 * Why it exists: Codebook runs the project's Vite, never one of its own, so pnpm and npm workspaces work as the project does. A Yarn Plug-n-Play project with no `node_modules` has nothing to resolve and is told apart.
 *
 * @param workspace - The package root.
 * @param repositoryRoot - Set for a nested app: Vite is then the nearest `node_modules/vite` (or `node_modules/vite-plus`'s bundled Vite) from the package root up to this root with its real path inside it ({@link findViteInsideRepository}); absent or equal to `workspace` keeps Node's resolution.
 * @param preferVitePlus - When `true` (`scripts.dev` invokes `vp dev`), resolve through `vite-plus` before direct `vite` so an unrelated hoisted `vite` cannot shadow Vite+'s bundled core.
 * @returns The installation, or the reason there is none: `yarn-pnp`, `not-installed`, `outside-repository` or `not-vite`.
 * @throws `VITE_UNSUPPORTED` when the effective Vite version is not semver-like or is longer than {@link VITE_VERSION_MAX_CHARS}; an error when it lacks a version or names no importable entry.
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
  const { packagePath, nestedRoot } = located
  const manifest = await readViteManifest(packagePath, nestedRoot)
  if (manifest === undefined) return { found: false, reason: 'not-vite' }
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
  const entry = resolve(directory, relativeEntry)
  const entryReason = await nestedEntryRefusal(entry, nestedRoot)
  if (entryReason !== undefined) return { found: false, reason: entryReason }
  return {
    found: true,
    installation: {
      directory,
      version,
      ...(packageVersion === undefined ? {} : { packageVersion }),
      major: Number.parseInt(version, 10),
      enginesNode: manifest.engines?.node,
      entry,
    },
  }
}
