import { readFile, realpath, stat } from 'node:fs/promises'
import { delimiter, dirname, join, relative, sep } from 'node:path'

import {
  LIBRARY_REACHED_THROUGH_LIMIT_PACKAGES,
  MIN_NODE_MAJOR_VERSION,
  NODE_SCRIPT_LIBRARY_PACKAGE_MANAGERS,
} from '../constants'
import type { StudyError } from '../errors'

import { createLibraryBuildError } from './createLibraryBuildError'
import { findLibraryBuild, type LibraryBuild } from './findLibraryBuild'
import { isAtOrInsideFolder } from './isAtOrInsideFolder'
import { isFile } from './isFile'
import { isNpmPackageName } from './isNpmPackageName'
import { readInstalledPackageManifest } from './readInstalledPackageManifest'
import { readPackageManifest } from './readPackageManifest'
import {
  resolveRepositoryPackageManager,
  type RepositoryPackageManagerResult,
} from './resolveRepositoryPackageManager'

/** The field path the library refusals name when the declared folder is at fault. */
const LIBRARY_PACKAGE_ROOT_FIELD = 'configuration.library.packageRoot'

/** What {@link assertLibraryRouteSupported} checks. */
type LibraryRouteInputs = {
  /** The Git repository root (a real path). */
  repositoryRoot: string
  /** The Example's `packageRoot` (a real path inside the repository). */
  examplePackageRoot: string
  /** The declared `library.packageRoot`, relative to the repository root. */
  declaredPackageRoot: string
  /** The external Node, or none when it could not be resolved. */
  node: { executable: string; version: string } | undefined
  /** The `PATH` the build runs with. */
  pathText: string
  platform?: NodeJS.Platform
  isProgramFile?: (path: string) => Promise<boolean>
  /** Set for a plain page, which loads the library from a CDN and so declares no dependency on it: neither the dependency nor the peers are checked. */
  isLoadedFromCdn?: boolean
}

/** What the checks learned about a supported library. */
export type SupportedLibrary = {
  /** The library folder's real path. */
  libraryRoot: string
  /** The folder as the facts and messages name it: relative to the repository root with forward slashes, `.` for the root. */
  relativeRoot: string
  name: string
  version: string | undefined
  /** The names in the library's `peerDependencies` that are not optional. */
  peers: string[]
  packageManager: Extract<RepositoryPackageManagerResult, { ok: true }>
  /** What makes the package before the pack. */
  build: LibraryBuild
  /** Only when the Example does not list the library itself and reaches it through installed dependencies: the names of those it lists, sorted, at most {@link LIBRARY_REACHED_THROUGH_LIMIT_PACKAGES}. */
  reachedThrough?: string[]
  /** The number of all such dependencies (at least the length of `reachedThrough`); present with it. */
  reachedThroughCount?: number
}

/** The parts of a `package.json` the checks read. */
type Manifest = {
  /** The whole parsed file. */
  value: unknown
  name: string | undefined
  version: string | undefined
  dependencies: string[]
  devDependencies: string[]
  peerDependencies: string[]
  optionalPeers: string[]
}

function namesOf(value: unknown): string[] {
  return typeof value === 'object' && value !== null ? Object.keys(value) : []
}

/** The names that a `peerDependenciesMeta` value marks as optional. @example optionalPeersOf({ react: { optional: true }, vue: {} }) // => ['react'] */
function optionalPeersOf(peerMeta: unknown): string[] {
  // `Object` turns a missing value into an empty object, so neither level needs a check of its own.
  return Object.entries<unknown>(Object(peerMeta))
    .filter(([, meta]) => Reflect.get(Object(meta), 'optional') === true)
    .map(([peer]) => peer)
}

/** Reads a `package.json`; `undefined` when absent, unreadable or not a JSON object. */
async function readManifest(folder: string): Promise<Manifest | undefined> {
  try {
    const value = await readPackageManifest(folder)
    if (typeof value !== 'object' || value === null) return undefined
    const name: unknown = Reflect.get(value, 'name')
    const version: unknown = Reflect.get(value, 'version')
    return {
      name: typeof name === 'string' && name !== '' ? name : undefined,
      version: typeof version === 'string' ? version : undefined,
      value,
      dependencies: namesOf(Reflect.get(value, 'dependencies')),
      devDependencies: namesOf(Reflect.get(value, 'devDependencies')),
      peerDependencies: namesOf(Reflect.get(value, 'peerDependencies')),
      optionalPeers: optionalPeersOf(
        Reflect.get(value, 'peerDependenciesMeta'),
      ),
    }
  } catch {
    return undefined
  }
}

/** How many installed manifests are read at once while looking for a transitive relation. */
const INSTALLED_READ_BATCH = 16

/**
 * Reads the dependency names an installed package declares for the library relation: `dependencies`, `optionalDependencies` and `peerDependencies` (optional peers included).
 * @param manifestPath - The installed `package.json` path.
 * @returns The names, or an empty list when the file is unreadable.
 */
async function declaredDependencyNames(
  manifestPath: string,
): Promise<string[]> {
  try {
    const value: unknown = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (typeof value !== 'object' || value === null) return []
    return ['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap(
      (field) => namesOf(Reflect.get(value, field)),
    )
  } catch {
    return []
  }
}

/** One installed package on the way from the Example to the library. */
type InstalledStep = {
  /** The folder its name is resolved from, as module resolution does. */
  from: string
  name: string
  /** The dependencies the Example itself lists through which this package is reached. */
  through: Set<string>
}

/**
 * Reads one installed package: where it lies and what it depends on.
 * Called by {@link installedDependentsOf} for each package of one step.
 * @param step - The package's name and where it is looked for.
 * @returns Its real folder with its declared dependency names, or `undefined` when it is not installed.
 * @example await readInstalledStep({ from: '/repo/examples/app', name: 'mid', through: new Set(['mid']) }) // => { folder: '/repo/node_modules/mid', names: ['lib'], … }
 */
async function readInstalledStep(
  step: InstalledStep,
): Promise<
  { folder: string; names: string[]; through: Set<string> } | undefined
> {
  const installed = await readInstalledPackageManifest(step.from, step.name)
  if (installed === undefined) return undefined
  // The real path follows a pnpm link to the package's own folder, whose neighbours are its dependencies.
  const manifestPath = await realpath(installed.manifestPath).catch(
    () => installed.manifestPath,
  )
  return {
    folder: dirname(manifestPath),
    names: await declaredDependencyNames(manifestPath),
    through: step.through,
  }
}

/** The packages one step further from the Example, by their real folders. */
type InstalledLevel = Map<string, { names: string[]; through: Set<string> }>

/**
 * Reads the packages of one step, those that an earlier step met left out.
 * Called by {@link installedDependentsOf} for each step away from the Example.
 * @param steps - The names to read and where each is looked for.
 * @param visited - The folders of earlier steps.
 * @returns What each new package depends on, and through which of the Example's own dependencies it is reached.
 * @example await readInstalledLevel([{ from: '/repo/examples/app', name: 'mid', through: new Set(['mid']) }], new Set()) // => Map { '/repo/node_modules/mid' => … }
 */
async function readInstalledLevel(
  steps: readonly InstalledStep[],
  visited: ReadonlySet<string>,
): Promise<InstalledLevel> {
  const level: InstalledLevel = new Map()
  // Batches keep the number of open files small for an Example with hundreds of dependencies.
  for (let start = 0; start < steps.length; start += INSTALLED_READ_BATCH) {
    const batch = steps.slice(start, start + INSTALLED_READ_BATCH)
    for (const found of await Promise.all(batch.map(readInstalledStep))) {
      if (found === undefined || visited.has(found.folder)) continue
      // Two listed dependencies may share the package on their way.
      const earlier = level.get(found.folder)?.through ?? []
      level.set(found.folder, {
        names: found.names,
        through: new Set([...earlier, ...found.through]),
      })
    }
  }
  return level
}

/**
 * Finds through which of the Example's listed dependencies the library is reached, following the installed packages from one to the next, each once and without a depth.
 *
 * Why it exists: an Example often imports a package that builds on the library and never names the library itself. Called by {@link readSupportedManifest} when the Example does not list the library.
 * @param examplePackageRoot - The Example's package folder (a real path); each name is resolved from there as module resolution does.
 * @param listed - The names the Example's package.json lists.
 * @param libraryName - The library's package name.
 * @returns The listed names that reach the library in the fewest steps, sorted in code-unit order; versions are not compared.
 * @example await installedDependentsOf('/repo/examples/app', ['widgets-react'], 'widgets') // => ['widgets-react']
 */
async function installedDependentsOf(
  examplePackageRoot: string,
  listed: readonly string[],
  libraryName: string,
): Promise<string[]> {
  const visited = new Set<string>()
  let steps: InstalledStep[] = listed.map((name) => ({
    from: examplePackageRoot,
    name,
    through: new Set([name]),
  }))
  while (steps.length > 0) {
    const level = await readInstalledLevel(steps, visited)
    const through = [...level.values()]
      .filter(({ names }) => names.includes(libraryName))
      .flatMap((found) => [...found.through])
    if (through.length > 0) return [...new Set(through)].sort()
    for (const folder of level.keys()) visited.add(folder)
    steps = [...level].flatMap(([from, found]) =>
      // Only a plain package name may build a node_modules path.
      found.names
        .filter(isNpmPackageName)
        .map((name) => ({ from, name, through: found.through })),
    )
  }
  return []
}

/** The real path of a folder, or `undefined` when it does not exist or is not a folder. */
async function realFolder(path: string): Promise<string | undefined> {
  try {
    const real = await realpath(path)
    return (await stat(real)).isDirectory() ? real : undefined
  } catch {
    return undefined
  }
}

/** Makes the refusal builder of one check run; every refusal carries the Node version found. */
function refuserFor(nodeVersion: string) {
  return (
    reason: string,
    sentence: string,
    details: Record<string, unknown> = {},
  ): StudyError =>
    createLibraryBuildError('LIBRARY_BUILD_UNSUPPORTED', reason, sentence, {
      nodeVersion,
      ...details,
    })
}

type Refuser = ReturnType<typeof refuserFor>

/** Checks the folder: inside the repository, and not the Example or inside it. */
async function locateLibraryFolder(
  inputs: LibraryRouteInputs,
  refuse: Refuser,
): Promise<string> {
  const fieldDetails = { field: LIBRARY_PACKAGE_ROOT_FIELD }
  const libraryRoot = await realFolder(
    join(inputs.repositoryRoot, inputs.declaredPackageRoot),
  )
  // A missing folder, a file, and a link that leaves the repository all fail the same check.
  if (
    libraryRoot === undefined ||
    !isAtOrInsideFolder(inputs.repositoryRoot, libraryRoot)
  )
    throw refuse(
      'outside-repository',
      '`library.packageRoot` is not a folder inside the opened repository.',
      fieldDetails,
    )
  if (isAtOrInsideFolder(inputs.examplePackageRoot, libraryRoot))
    throw refuse(
      'inside-example',
      "`library.packageRoot` is the Example's packageRoot or lies inside it.",
      fieldDetails,
    )
  return libraryRoot
}

/** Checks the manifests: a named package that the Example depends on. */
async function readSupportedManifest(
  inputs: LibraryRouteInputs,
  libraryRoot: string,
  refuse: Refuser,
): Promise<
  Manifest & {
    name: string
    reachedThrough?: string[]
    reachedThroughCount?: number
  }
> {
  const library = await readManifest(libraryRoot)
  // A name that is not a plain package name could build a path outside the pack folders.
  if (library?.name === undefined || !isNpmPackageName(library.name))
    throw refuse(
      'not-a-package',
      '`library.packageRoot` holds no package.json with a valid package name.',
      { field: LIBRARY_PACKAGE_ROOT_FIELD },
    )
  const example = await readManifest(inputs.examplePackageRoot)
  const exampleNames = [
    ...(example?.dependencies ?? []),
    ...(example?.devDependencies ?? []),
    ...(example?.peerDependencies ?? []),
  ]
  let relation: { reachedThrough?: string[]; reachedThroughCount?: number } = {}
  if (!exampleNames.includes(library.name) && !inputs.isLoadedFromCdn) {
    const dependents = await installedDependentsOf(
      inputs.examplePackageRoot,
      // Only a plain package name may build a node_modules path; a key such as "../x" would read a manifest outside node_modules.
      [...new Set(exampleNames)].filter(isNpmPackageName),
      library.name,
    )
    if (dependents.length === 0)
      throw refuse(
        'not-a-dependency',
        `Neither the Example's package.json nor any package installed for it depends on ${library.name}.`,
        { package: library.name },
      )
    relation = {
      reachedThrough: dependents.slice(
        0,
        LIBRARY_REACHED_THROUGH_LIMIT_PACKAGES,
      ),
      reachedThroughCount: dependents.length,
    }
  }
  return { ...library, name: library.name, ...relation }
}

/** Checks that the library's dependencies are installed for it and its peers for the Example. */
async function assertInstalled(
  inputs: LibraryRouteInputs,
  library: Manifest,
  libraryRoot: string,
  installCommand: string,
  refuse: Refuser,
): Promise<string[]> {
  for (const dependency of library.dependencies)
    if (
      (await readInstalledPackageManifest(libraryRoot, dependency)) ===
      undefined
    )
      throw refuse(
        'library-not-installed',
        "The library's dependencies are not installed; install the repository with its package manager.",
        { package: dependency, installCommand, folder: inputs.repositoryRoot },
      )
  // A page that loads the library from a CDN supplies its peers the same way; none is resolved for it.
  const peers = inputs.isLoadedFromCdn
    ? []
    : library.peerDependencies.filter(
        (peer) => !library.optionalPeers.includes(peer),
      )
  for (const peer of peers)
    if (
      (await readInstalledPackageManifest(inputs.examplePackageRoot, peer)) ===
      undefined
    )
      throw refuse(
        'peer-not-installed',
        `The Example cannot resolve ${peer}, a peer dependency of ${library.name}; install the Example's dependencies.`,
        { package: peer },
      )
  return peers
}

/**
 * Checks everything that can be known before the library build starts, and refuses with `LIBRARY_BUILD_UNSUPPORTED` and a `details.reason` when one fails.
 * Called first by {@link prepareLibraryPackage}; nothing is spawned or written when it throws.
 * @param inputs - The roots, the declared folder, the external Node, the `PATH` and whether a page loads the library from a CDN.
 * @returns The library's real folder, name, version, non-optional peers and the package manager found, and `reachedThrough` with `reachedThroughCount` when the Example reaches the library only through installed dependencies.
 * @throws `StudyError` `LIBRARY_BUILD_UNSUPPORTED` with reason `outside-repository`, `inside-example`, `not-a-package`, `not-a-dependency`, `package-manager-unsupported`, `package-manager-unknown`, `package-manager-missing`, `no-build-script`, `library-not-installed`, `peer-not-installed` or `node-version`, checked in that order.
 * @example
 * await assertLibraryRouteSupported({ repositoryRoot: '/repo', examplePackageRoot: '/repo/examples/node', declaredPackageRoot: 'packages/widgets', node, pathText: '/node/bin:/usr/bin' })
 * // => { libraryRoot: '/repo/packages/widgets', relativeRoot: 'packages/widgets', name: '@acme/widgets', … }
 */
export async function assertLibraryRouteSupported(
  inputs: LibraryRouteInputs,
): Promise<SupportedLibrary> {
  const nodeVersion = inputs.node?.version ?? 'none'
  const refuse = refuserFor(nodeVersion)
  const libraryRoot = await locateLibraryFolder(inputs, refuse)
  const library = await readSupportedManifest(inputs, libraryRoot, refuse)
  const packageManager = await resolveRepositoryPackageManager(
    inputs.repositoryRoot,
    inputs,
  )
  if (!packageManager.ok)
    throw refuse(
      packageManager.reason,
      packageManagerSentence(packageManager),
      {
        packageManager: packageManager.packageManager,
      },
    )
  if (await isFile(join(inputs.repositoryRoot, '.pnp.cjs')))
    throw refuse(
      'package-manager-unsupported',
      "The repository is installed with Yarn Plug'n'Play, which has no node_modules folder; Codebook finds the library's and the Example's packages in node_modules only.",
      { packageManager: "yarn Plug'n'Play" },
    )
  const build = await findLibraryBuild({
    libraryRoot,
    manifest: library.value,
    repositoryRoot: inputs.repositoryRoot,
    packsWithScripts: packageManager.packsWithScripts,
  })
  if (build === undefined)
    throw refuse(
      'no-build-script',
      `Nothing builds ${library.name}: its package.json names files that are not in the repository, and neither it nor the repository's root has a script that writes them (build, one build:…, compile, bundle, dist, prepack, prepublishOnly or prepare; build at the root).`,
      { package: library.name },
    )
  const peers = await assertInstalled(
    inputs,
    library,
    libraryRoot,
    `${packageManager.name} install`,
    refuse,
  )
  const nodeMajor = Number(inputs.node?.version.split('.')[0])
  if (!Number.isInteger(nodeMajor) || nodeMajor < MIN_NODE_MAJOR_VERSION)
    throw refuse(
      'node-version',
      `The library build needs an external Node ${MIN_NODE_MAJOR_VERSION} or later; it is ${nodeVersion}.`,
    )
  return {
    libraryRoot,
    relativeRoot:
      relative(inputs.repositoryRoot, libraryRoot).split(sep).join('/') || '.',
    name: library.name,
    version: library.version,
    peers,
    packageManager,
    build,
    // Only a transitive Example states the relation, so every other result stays as it was.
    ...(library.reachedThrough === undefined
      ? {}
      : {
          reachedThrough: library.reachedThrough,
          reachedThroughCount: library.reachedThroughCount,
        }),
  }
}

/** The sentence of a package manager refusal. */
function packageManagerSentence(
  refusal: Extract<RepositoryPackageManagerResult, { ok: false }>,
): string {
  if (refusal.reason === 'package-manager-missing')
    return `The repository's package manager ${refusal.packageManager} was not found.`
  if (refusal.reason === 'package-manager-unknown')
    return `The repository declares no packageManager and has the files of several: ${refusal.packageManager}; add a packageManager field to the root package.json or keep the files of one.`
  return `The root package.json names a package manager Codebook does not run: ${refusal.packageManager}. It runs ${NODE_SCRIPT_LIBRARY_PACKAGE_MANAGERS.join(', ')}.`
}

/**
 * Builds the `PATH` of a library build: the external Node's folder first, then the host's.
 * @param nodeExecutable - The external Node's path, if resolved.
 * @param hostPath - The host's `PATH`.
 * @returns The `PATH` text.
 * @example
 * libraryBuildPath('/node/bin/node', '/usr/bin') // => '/node/bin:/usr/bin'
 */
export function libraryBuildPath(
  nodeExecutable: string | undefined,
  hostPath: string,
): string {
  if (nodeExecutable === undefined) return hostPath
  const nodeFolder = dirname(nodeExecutable)
  return hostPath === '' ? nodeFolder : `${nodeFolder}${delimiter}${hostPath}`
}
