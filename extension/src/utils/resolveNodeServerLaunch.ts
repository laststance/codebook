import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { z } from 'zod'

import { BUN_INSPECTOR_BOOTSTRAP } from '../bunInspectorBootstrapPath'
import { StudyError } from '../errors'
import type { NodeServerConfiguration } from '../nodeServerConfigSchemas'

import { isInsideFolder } from './isInsideFolder'
import { repositoryPosixPath } from './repositoryPosixPath'
import { resolveBunRuntime, type ResolvedBunRuntime } from './resolveBunRuntime'
import {
  resolveNodeOptions,
  type ResolvedNodeOptions,
} from './resolveNodeOptions'

/** How the server's entry runs: directly on node, through the repository's own tsx loader (named by its real path and the file URL `--import` receives) or its own ts-node (which `--require` receives), or on the learner's Bun with Codebook's inspector bootstrap preloaded. */
export type NodeServerLoader =
  | { kind: 'node' }
  | { kind: 'tsx'; path: string; url: string }
  /** The repository's own ts-node, by the real path of its `register` hook. */
  | { kind: 'ts-node'; path: string }
  | ({ kind: 'bun'; bootstrap: string } & ResolvedBunRuntime)

/** The real paths a node-server launch runs: the folder it starts in, its entry and its loader. */
export type ResolvedNodeServerLaunch = {
  packageRoot: string
  entry: string
  loader: NodeServerLoader
  /** The declared start options of Node (`nodeOptions`), checked; imports load after the tsx loader. Absent without the declaration, and never beside `libraryArguments`. */
  nodeOptions?: ResolvedNodeOptions
  /** `node-script` with `library` only: the arguments of the library's resolve hook (`['--import', <hook URL>]`), placed after the tsx loader (or alone with `loader: "node"`). */
  libraryArguments?: readonly string[]
  /** A `node-server` run with a node or tsx loader only: the file URL of Codebook's request-context preload ({@link NODE_REQUEST_CONTEXT_PRELOAD}), imported before the tsx loader ({@link resolveNodeServerRunLaunch}). */
  requestContextPreload?: string
  /** A `node-server` run that declares `env` only: the variables set beside the inherited ones, checked with the declaration ({@link devServerEnvProblem}). */
  environment?: Readonly<Record<string, string>>
  /** `node-script` only: bounded CLI arguments appended verbatim after the verified entry file (`shell: false`). Never written to disk or the start journal. */
  scriptArgs?: readonly string[]
}

/** What a declaration says of the process to start; only an extension's own server names `ts-node`. */
type LaunchDeclaration = Pick<
  NodeServerConfiguration,
  'packageRoot' | 'entry' | 'nodeOptions'
> & { loader: NodeServerConfiguration['loader'] | 'ts-node' }

/** The fields of a package manifest that the loader lookup reads. */
const packageManifestSchema = z.looseObject({ exports: z.unknown() })
const packageKindSchema = z.looseObject({ type: z.unknown() })

/** The export conditions node's ESM loader matches when `--import` loads a package's `.` export. */
const IMPORT_CONDITIONS = new Set(['node', 'import', 'default'])

/**
 * Builds the refusal of a node-server launch input, raised before anything is spawned.
 * @param message - What is wrong, naming the field as the declaration wrote it.
 * @returns The `NODE_SERVER_SOURCE_REFUSED` {@link StudyError}.
 * @example refusal("node-server's entry src/server.ts is not a file inside packageRoot apps/api by its real path.")
 */
function refusal(message: string): StudyError {
  return new StudyError('NODE_SERVER_SOURCE_REFUSED', message)
}

/**
 * Answers a path's real path, or `undefined` when it does not exist or cannot be read.
 * @param path - Any path.
 * @returns The real path, or `undefined`.
 * @example await realPathOrNothing('/repo/missing') // => undefined
 */
async function realPathOrNothing(path: string): Promise<string | undefined> {
  return realpath(path).catch(() => undefined)
}

/**
 * Says whether a path is a file or a folder now; a path removed since its real path was read is neither, so the refusal names it instead of a raw error.
 * @param path - A real path.
 * @param kind - The kind it must be.
 * @returns `true` when the path is of that kind.
 * @example await isEntryOfKind('/repo/apps/api', 'folder') // => true
 */
async function isEntryOfKind(
  path: string,
  kind: 'file' | 'folder',
): Promise<boolean> {
  const entry = await stat(path).catch(() => undefined)
  return kind === 'file'
    ? Boolean(entry?.isFile())
    : Boolean(entry?.isDirectory())
}

/**
 * Says whether a real path is the folder itself or lies below it.
 * @param folder - The folder's real path.
 * @param realPath - The real path to place.
 * @returns `true` for the folder or a path inside it.
 * @example isFolderOrInside('/repo', '/repo') // => true
 */
function isFolderOrInside(folder: string, realPath: string): boolean {
  return realPath === folder || isInsideFolder(folder, realPath)
}

/**
 * Picks the target node's ESM loader would load for `--import <package>` from a package's `exports` field: the `.` export, through the first condition of {@link IMPORT_CONDITIONS} in the field's own order.
 * @param exportsField - The package's `exports` value.
 * @returns The package-relative target (`./dist/loader.mjs`), or `undefined` when the package exports nothing for import as `.`.
 * @example
 * importTarget('./dist/loader.mjs')                                              // => './dist/loader.mjs'
 * importTarget({ '.': { require: './dist/a.cjs', import: './dist/a.mjs' } })     // => './dist/a.mjs'
 */
function importTarget(exportsField: unknown): string | undefined {
  if (typeof exportsField === 'string') return exportsField
  // A fallback list: the first entry that resolves is node's choice.
  if (Array.isArray(exportsField))
    return firstImportTarget(exportsField.values())
  if (!exportsField || typeof exportsField !== 'object') return undefined
  const entries = Object.entries(exportsField)
  // Subpath keys start with "."; without them the object is the `.` export's conditions.
  const dotExport = entries.find(([key]) => key === '.')
  if (dotExport) return importTarget(dotExport[1])
  if (entries.some(([key]) => key.startsWith('.'))) return undefined
  return firstImportTarget(
    entries
      .filter(([condition]) => IMPORT_CONDITIONS.has(condition))
      .map(([, target]) => target),
  )
}

/**
 * Answers the first of several export candidates that resolves for import, in their given order, as node tries a fallback list or the matching conditions of an object.
 * @param candidates - The candidates, in order.
 * @returns The first {@link importTarget} that is not `undefined`, or `undefined`.
 * @example firstImportTarget([{ require: './a.cjs' }, './a.mjs']) // => './a.mjs'
 */
function firstImportTarget(candidates: Iterable<unknown>): string | undefined {
  for (const candidate of candidates) {
    const target = importTarget(candidate)
    if (target !== undefined) return target
  }
  return undefined
}

/**
 * Finds the installed package node would resolve from the package root (`node_modules/tsx`), folder by folder up to the repository's root and no further.
 * @param workspace - The opened repository's real root.
 * @param packageRoot - The package root's real path, inside the workspace.
 * @param name - The package.
 * @returns Its `node_modules` folder as reached from its folder (a pnpm link is not yet followed), or `undefined` when none is installed in the repository.
 * @example await findInstalledLoader('/repo', '/repo/apps/api', 'tsx') // => '/repo/node_modules/tsx'
 */
async function findInstalledLoader(
  workspace: string,
  packageRoot: string,
  name: 'tsx' | 'ts-node',
): Promise<string | undefined> {
  // Walk from the package root up to the repository root, as node's own lookup would before it leaves the repository.
  for (let folder = packageRoot; ; folder = dirname(folder)) {
    const candidate = join(folder, 'node_modules', name)
    if (await realPathOrNothing(join(candidate, 'package.json')))
      return candidate
    if (folder === workspace || !isInsideFolder(workspace, folder))
      return undefined
  }
}

/**
 * Resolves the repository's own tsx loader for a TypeScript entry: the file its `.` export gives `--import`, by its real path inside the repository.
 * @param workspace - The opened repository's real root.
 * @param packageRoot - The package root's real path.
 * @param declaredPackageRoot - `packageRoot` as the declaration wrote it, for the refusal's words.
 * @returns The loader's real path and its file URL.
 * @throws `NODE_SERVER_SOURCE_REFUSED` when no tsx is installed in the repository, when it lies outside the repository by its real path (pnpm's `enableGlobalVirtualStore` links it so), or when it exports no loader file inside the repository.
 * @example await resolveTsxLoader('/repo', '/repo/apps/api', 'apps/api') // => { kind: 'tsx', path: '/repo/node_modules/.pnpm/tsx@4.23.15/node_modules/tsx/dist/loader.mjs', url: 'file:///repo/…/loader.mjs' }
 */
async function resolveTsxLoader(
  workspace: string,
  packageRoot: string,
  declaredPackageRoot: string,
): Promise<NodeServerLoader> {
  const installed = await findInstalledLoader(workspace, packageRoot, 'tsx')
  if (!installed)
    throw refusal(
      `node-server's TypeScript entry runs through the repository's own tsx, and none is installed for ${declaredPackageRoot} (${declaredPackageRoot === '.' ? 'searched node_modules/tsx at the repository root' : `searched node_modules/tsx from ${declaredPackageRoot} up to the repository root`}); install the repository's dependencies.`,
    )
  const installedName = repositoryPosixPath(workspace, installed)
  const packageFolder = await realPathOrNothing(installed)
  if (!packageFolder || !isInsideFolder(workspace, packageFolder))
    throw refusal(
      `node-server's tsx for ${declaredPackageRoot} (${installedName}) lies outside the opened repository by its real path, as with pnpm's enableGlobalVirtualStore; Codebook loads only a tsx inside the repository.`,
    )
  let manifest: unknown
  try {
    manifest = JSON.parse(
      await readFile(join(packageFolder, 'package.json'), 'utf8'),
    )
  } catch {
    // An unreadable manifest exports nothing; the refusal below names it.
    manifest = undefined
  }
  const parsedManifest = packageManifestSchema.safeParse(manifest)
  const target = parsedManifest.success
    ? importTarget(parsedManifest.data.exports)
    : undefined
  const loader = target
    ? await realPathOrNothing(resolve(packageFolder, target))
    : undefined
  // The loader file itself must also stay inside the repository and be a file.
  if (
    !loader ||
    !isInsideFolder(workspace, loader) ||
    !(await isEntryOfKind(loader, 'file'))
  )
    throw refusal(
      `node-server's tsx for ${declaredPackageRoot} (${installedName}) exports no loader file inside the repository as "." for import; install the repository's dependencies again.`,
    )
  return { kind: 'tsx', path: loader, url: pathToFileURL(loader).href }
}

/**
 * Tells whether Node loads a TypeScript file as an ES module: by its name, else by the `type` of the package it lies in.
 * Called by {@link resolveTsNodeLoader}, whose hook such a module never reaches.
 * @param workspace - The opened repository's real root, where the search for a manifest ends.
 * @param file - The file's real path.
 * @example await isModuleFile('/repo', '/repo/api/src/index.mts') // => true
 */
async function isModuleFile(workspace: string, file: string): Promise<boolean> {
  if (/\.[cm]ts$/.test(file)) return file.endsWith('.mts')
  for (let folder = dirname(file); ; folder = dirname(folder)) {
    const text = await readFile(join(folder, 'package.json'), 'utf8').catch(
      () => undefined,
    )
    if (text !== undefined) return packageKindOf(text) === 'module'
    if (folder === workspace || dirname(folder) === folder) return false
  }
}

/** Reads the `type` of a package manifest; a text that is none has none. @example packageKindOf('{"type":"module"}') // => 'module' */
function packageKindOf(text: string): unknown {
  try {
    return packageKindSchema.parse(JSON.parse(text)).type
  } catch {
    return undefined
  }
}

/**
 * Resolves the repository's own ts-node for a TypeScript entry: the file behind `ts-node/register`, by its real path inside the repository.
 * Why: many servers of the kind `nodemon src/index.ts` run through ts-node, whose modules carry the same inline source maps as tsx's.
 * @param workspace - The opened repository's real root.
 * @param packageRoot - The package root's real path.
 * @param declaredPackageRoot - `packageRoot` as the declaration wrote it, for the refusal's words.
 * @param entry - The entry's real path.
 * @throws `NODE_SERVER_SOURCE_REFUSED` when no ts-node is installed in the repository, its hook lies outside by its real path, or the entry is an ES module, which the hook never sees.
 * @example await resolveTsNodeLoader('/repo', '/repo/api', 'api', '/repo/api/src/index.ts') // => { kind: 'ts-node', path: '/repo/api/node_modules/ts-node/register/index.js' }
 */
async function resolveTsNodeLoader(
  workspace: string,
  packageRoot: string,
  declaredPackageRoot: string,
  entry: string,
): Promise<NodeServerLoader> {
  if (await isModuleFile(workspace, entry))
    throw refusal(
      'The entry is an ES module, and ts-node is supported for CommonJS entries only. Where the repository has tsx, declare loader tsx; otherwise the learner starts this server, and its side is explained from source.',
    )
  const installed = await findInstalledLoader(workspace, packageRoot, 'ts-node')
  const hook =
    installed &&
    (await realPathOrNothing(join(installed, 'register', 'index.js')))
  if (!hook || !isInsideFolder(workspace, hook))
    throw refusal(
      `The entry is to run through the repository's own ts-node, and none is installed for ${declaredPackageRoot} inside the repository; install the repository's dependencies.`,
    )
  return { kind: 'ts-node', path: hook }
}

/**
 * Resolves the declared loader into what the launch runs; called by {@link resolveNodeServerLaunch} once the folder and the entry are checked.
 * @param workspace - The opened repository's real root.
 * @param packageRoot - The package folder's real path.
 * @param configuration - The declared folder and loader.
 * @param resolveBun - Finds and checks the learner's Bun ({@link resolveBunRuntime}).
 * @returns
 * - `{ kind: 'tsx', … }` for `tsx`, the repository's own tsx
 * - `{ kind: 'ts-node', … }` for `ts-node`, the repository's own ts-node
 * - `{ kind: 'bun', … }` for `bun`, the checked Bun and the bootstrap to preload
 * - `{ kind: 'node' }` for `node`
 * @throws `NODE_SERVER_SOURCE_REFUSED` when the tsx or the Bun is missing or unusable.
 * @example await resolveLoader('/repo', '/repo/apps/api', { packageRoot: 'apps/api', loader: 'bun' }, '/repo/apps/api/src/server.ts', resolveBunRuntime) // => { kind: 'bun', executable: '/Users/learner/.bun/bin/bun', version: '1.4.5', bootstrap: '…/dist/bunInspectorBootstrap.js' }
 */
async function resolveLoader(
  workspace: string,
  packageRoot: string,
  configuration: Pick<LaunchDeclaration, 'packageRoot' | 'loader'>,
  entry: string,
  resolveBun: () => Promise<ResolvedBunRuntime>,
  bunBootstrap: string,
): Promise<NodeServerLoader> {
  if (configuration.loader === 'tsx')
    return resolveTsxLoader(workspace, packageRoot, configuration.packageRoot)
  if (configuration.loader === 'ts-node')
    return resolveTsNodeLoader(
      workspace,
      packageRoot,
      configuration.packageRoot,
      entry,
    )
  // Bun is the learner's own installation, so it is found and checked before anything is launched.
  if (configuration.loader === 'bun')
    return {
      kind: 'bun',
      bootstrap: bunBootstrap,
      ...(await resolveBun()),
    }
  return { kind: 'node' }
}

/**
 * Checks a node-server or node-script declaration's launch inputs on disk before anything is spawned: the package root is a folder inside the opened repository, the entry a file inside the package root, and when `loader` is `"tsx"` the repository's own tsx, each by its real path (`loader: "node"` needs no `tsx`, including explicit Node 24+ native TypeScript in `node-script`).
 * Called by the node-server and node-script runs' preparation after the declaration parsed and before the launch ({@link launchNodeServer}), which runs exactly these real paths.
 * @param workspace - The opened repository's real root.
 * @param configuration - The declaration's packageRoot, entry, (defaulted) loader and Node options.
 * @param resolveBun - Finds and checks the learner's Bun ({@link resolveBunRuntime}).
 * @param bunBootstrap - The bootstrap a Bun launch preloads.
 * @param node - The external Node executable, which resolves declared `nodeOptions` ({@link resolveNodeOptions}).
 * @returns The real package root, the real entry and the loader ({@link ResolvedNodeServerLaunch}).
 * @throws `NODE_SERVER_SOURCE_REFUSED` naming the field whose real path is missing or leaves the repository, the tsx that is missing, outside the repository or without a loader, or the Node option that cannot be used.
 * @example
 * await resolveNodeServerLaunch('/repo', { packageRoot: 'apps/api', entry: 'src/server.ts', loader: 'tsx' })
 * // => { packageRoot: '/repo/apps/api', entry: '/repo/apps/api/src/server.ts', loader: { kind: 'tsx', path: '/repo/node_modules/.pnpm/tsx@4.23.15/node_modules/tsx/dist/loader.mjs', url: 'file:///repo/…' } }
 */
export async function resolveNodeServerLaunch(
  workspace: string,
  configuration: LaunchDeclaration,
  resolveBun: () => Promise<ResolvedBunRuntime> = () => resolveBunRuntime(),
  bunBootstrap: string = BUN_INSPECTOR_BOOTSTRAP,
  node?: string,
): Promise<ResolvedNodeServerLaunch> {
  const packageRoot = await realPathOrNothing(
    join(workspace, configuration.packageRoot),
  )
  if (
    !packageRoot ||
    !isFolderOrInside(workspace, packageRoot) ||
    !(await isEntryOfKind(packageRoot, 'folder'))
  )
    throw refusal(
      `node-server's packageRoot ${configuration.packageRoot} is not a folder inside the opened repository by its real path.`,
    )
  const entry = await realPathOrNothing(join(packageRoot, configuration.entry))
  if (
    !entry ||
    !isInsideFolder(packageRoot, entry) ||
    !(await isEntryOfKind(entry, 'file'))
  )
    throw refusal(
      `node-server's entry ${configuration.entry} is not a file inside packageRoot ${configuration.packageRoot} by its real path.`,
    )
  const loader = await resolveLoader(
    workspace,
    packageRoot,
    configuration,
    entry,
    resolveBun,
    bunBootstrap,
  )
  const { nodeOptions } = configuration
  if (nodeOptions === undefined) return { packageRoot, entry, loader }
  if (node === undefined)
    throw new Error('A launch with nodeOptions needs the Node that runs it.')
  return {
    packageRoot,
    entry,
    loader,
    nodeOptions: await resolveNodeOptions(
      { node, workspace, folder: packageRoot, nodeOptions },
      (problem) => refusal(`node-server's nodeOptions ${problem}.`),
    ),
  }
}
