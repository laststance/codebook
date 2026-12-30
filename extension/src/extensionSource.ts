import type {
  ChromeExtensionConfiguration,
  DeclaredBrowserStop,
} from './chromeExtensionConfigSchemas'
import type {
  ExtensionBuildFacts,
  ExtensionBrowserContext,
  ResolvedExtensionStop,
} from './chromeExtensionContracts'
import { StudyError } from './errors'
import { assertBuiltStopsInsideRepository } from './utils/assertBuiltStopsInsideRepository'
import { assertNoDuplicateExtensionStops } from './utils/assertNoDuplicateExtensionStops'
import { buildProjectExtension } from './utils/buildProjectExtension'
import { buildWxtExtension } from './utils/buildWxtExtension'
import {
  discoverStaticLoads,
  type StaticLoads,
} from './utils/discoverStaticLoads'
import type { ExtensionBuildNode } from './utils/extensionBuildTypes'
import {
  listMappedSources,
  type MappedSources,
} from './utils/listMappedSources'
import type { ExtensionManifest } from './utils/readExtensionManifest'
import { readInstalledWxtVersion } from './utils/readInstalledWxtVersion'
import { resolveBuiltExtensionStop } from './utils/resolveBuiltExtensionStop'
import { resolveExtensionRoot } from './utils/resolveExtensionRoot'
import { resolveStopContextEntry } from './utils/resolveStopContextEntry'
import { resolveUnpackedExtensionStop } from './utils/resolveUnpackedExtensionStop'

type DeclaredStop = DeclaredBrowserStop

/** What a source needs of the loaded extension to check a stop: the id Chrome gives it, its manifest, and either the surface page or matching content-script entry files. */
export interface ExtensionStopEnvironment {
  extensionId: string
  manifest: ExtensionManifest
  /** The surface page's real path inside the load root (`popup` / `page` surfaces). */
  surfaceHtml?: string
  /** Relative `js` paths of `manifest.content_scripts` entries matching the candidate host URL (`content-script` surface). */
  contentScriptPaths?: readonly string[]
}

/**
 * Where a chrome-extension run's code comes from, behind one boundary for every adapter.
 * The resolver, the run, the debugger and the history ask it instead of branching on the adapter.
 */
export interface ExtensionSource {
  adapter: ChromeExtensionConfiguration['adapter']
  /** The repository's canonical path: identity, revision and the tracked-file check. */
  repositoryRoot: string
  /** The folder stops are declared in: `extensionRoot`'s real path inside the repository. */
  projectRoot: string
  /** The folder Chrome loads: the project root for an unpacked extension, the folder the build wrote for the others. */
  loadRoot: string
  /** What built the extension; absent for an unpacked one. */
  build?: ExtensionBuildFacts
  /**
   * Checks one declared stop and pins its source.
   * @param stop - The declared stop.
   * @param position - The stop's 0-based position in the configuration.
   * @param environment - The loaded extension's identity, manifest and surface page.
   * @throws `INVALID_CONFIGURATION`, `STOP_FILE_NOT_LOADED` (for a built extension with `details.contextSources`) or `BUNDLED_EXTENSION_UNSUPPORTED`.
   */
  resolveStop(
    stop: DeclaredStop,
    position: number,
    environment: ExtensionStopEnvironment,
  ): Promise<ResolvedExtensionStop>
}

/** What {@link prepareExtensionSource} is given. */
type PrepareExtensionSourceInput = {
  repositoryRoot: string
  configuration: ChromeExtensionConfiguration
  /** The run's private folder; the `wxt-build` adapter builds into `wxt-build/` inside it. Required for `wxt-build`, unused otherwise. */
  privateFolder?: string
  /** The external Node the build runs with; `undefined` when none could be resolved. */
  node?: ExtensionBuildNode
  /** Cancels the build; the build ends with the stop error. */
  signal?: AbortSignal
  /** Tells, just before the build starts, what builds: `WXT 0.21.4` (`WXT` when no version resolves) or `script build`. */
  onBuilding?: (buildingWith: string) => void
  /** Replaces {@link buildWxtExtension}; a test passes a fake build. */
  buildExtension?: typeof buildWxtExtension
}

/** The error a build that the run's own stop ended raises, as a stop before `ready` always did. */
function stoppedBeforeReady(): StudyError {
  return new StudyError(
    'RUNTIME_FAILED',
    'The extension run was stopped before it was ready.',
  )
}

/** Cache key distinguishing separate content-script candidate sets when evaluating multiple loopback hosts. */
function discoveryCacheKey(
  context: ExtensionBrowserContext,
  environment: ExtensionStopEnvironment,
): string {
  return context === 'content-script'
    ? `content-script\u0000${(environment.contentScriptPaths ?? []).join('\u0000')}`
    : context
}
/** The source of an unpacked extension: the three roots are one folder, and a stop is checked by the static-load rules. */
async function prepareUnpackedSource(
  input: PrepareExtensionSourceInput,
): Promise<ExtensionSource> {
  const { repositoryRoot } = input
  const root = await resolveExtensionRoot(
    repositoryRoot,
    input.configuration.extensionRoot,
  )
  // Discovery runs once per context (and per content-script candidate set), however many stops are resolved.
  const loadsByKey = new Map<string, Promise<StaticLoads>>()
  const loadsFor = (
    context: ExtensionBrowserContext,
    environment: ExtensionStopEnvironment,
  ): Promise<StaticLoads> => {
    const key = discoveryCacheKey(context, environment)
    const cached = loadsByKey.get(key)
    if (cached !== undefined) return cached
    const pending = resolveStopContextEntry({
      loadRoot: root,
      context,
      manifest: environment.manifest,
      surfaceHtml: environment.surfaceHtml,
      contentScriptPaths: environment.contentScriptPaths,
    }).then((entry) =>
      discoverStaticLoads({
        extensionRoot: root,
        repositoryRoot,
        extensionId: environment.extensionId,
        entry,
      }),
    )
    loadsByKey.set(key, pending)
    return pending
  }
  return {
    adapter: 'chrome-mv3-unpacked',
    repositoryRoot,
    projectRoot: root,
    loadRoot: root,
    resolveStop: (stop, position, environment) =>
      resolveUnpackedExtensionStop({
        stop,
        position,
        extensionRoot: root,
        surfaceHtml: environment.surfaceHtml,
        loads: (context) => loadsFor(context, environment),
      }),
  }
}

/** The source of an extension that a build wrote: Chrome loads the build's folder, and a stop is checked through the source maps of the files its context loads. */
function builtSource(
  adapter: ExtensionSource['adapter'],
  roots: { repositoryRoot: string; projectRoot: string; loadRoot: string },
  build: ExtensionBuildFacts,
): ExtensionSource {
  // Maps are read once per context (and per content-script candidate set), however many stops are resolved.
  const mappedByKey = new Map<string, Promise<MappedSources>>()
  const mappedFor = (
    context: ExtensionBrowserContext,
    environment: ExtensionStopEnvironment,
  ): Promise<MappedSources> => {
    const key = discoveryCacheKey(context, environment)
    const cached = mappedByKey.get(key)
    if (cached !== undefined) return cached
    const pending = resolveStopContextEntry({
      loadRoot: roots.loadRoot,
      context,
      manifest: environment.manifest,
      surfaceHtml: environment.surfaceHtml,
      contentScriptPaths: environment.contentScriptPaths,
    }).then((entry) =>
      listMappedSources({
        ...roots,
        extensionId: environment.extensionId,
        entry,
      }),
    )
    mappedByKey.set(key, pending)
    return pending
  }
  return {
    adapter,
    ...roots,
    build,
    resolveStop: async (stop, position, environment) =>
      resolveBuiltExtensionStop({
        stop,
        position,
        repositoryRoot: roots.repositoryRoot,
        mapped: await mappedFor(stop.context, environment),
      }),
  }
}

/** Builds the `wxt-build` source: the project's own WXT builds into the private folder. */
async function prepareWxtSource(
  input: PrepareExtensionSourceInput,
  projectRoot: string,
): Promise<ExtensionSource> {
  const { repositoryRoot, privateFolder } = input
  if (privateFolder === undefined)
    throw new StudyError(
      'RUNTIME_FAILED',
      'The wxt-build adapter needs a private folder for the build.',
    )
  const installed = await readInstalledWxtVersion(projectRoot)
  input.onBuilding?.(installed === undefined ? 'WXT' : `WXT ${installed}`)
  const result = await (input.buildExtension ?? buildWxtExtension)({
    repositoryRoot,
    projectRoot,
    privateFolder,
    node: input.node,
    signal: input.signal ?? new AbortController().signal,
  })
  // The run's own stop ended the build: the tracked files are verified unchanged, so the stop's own error stands.
  if (result.kind === 'cancelled') throw stoppedBeforeReady()
  return builtSource(
    'wxt-build',
    { repositoryRoot, projectRoot, loadRoot: result.loadRoot },
    {
      tool: 'wxt',
      version: result.wxtVersion,
      durationMs: result.durationMs,
    },
  )
}

/** Builds the `project-build` source: a script of the project's package.json builds in the project's own folder, or the folder is loaded as the last build left it. */
async function prepareProjectSource(
  input: PrepareExtensionSourceInput,
  projectRoot: string,
  build: NonNullable<ChromeExtensionConfiguration['build']>,
): Promise<ExtensionSource> {
  const { repositoryRoot } = input
  if (build.script !== undefined) input.onBuilding?.(`script ${build.script}`)
  const result = await buildProjectExtension({
    repositoryRoot,
    projectRoot,
    build,
    node: input.node,
    signal: input.signal ?? new AbortController().signal,
  })
  if (result.kind === 'cancelled') throw stoppedBeforeReady()
  return builtSource(
    'project-build',
    { repositoryRoot, projectRoot, loadRoot: result.loadRoot },
    {
      tool: 'project',
      folder: build.folder,
      ...(build.script === undefined ? {} : { script: build.script }),
      durationMs: result.durationMs,
    },
  )
}

/**
 * Prepares where a chrome-extension run's code comes from: the roots, the build (for the adapters that build) and the rule that decides whether a stop's source ran.
 * Why: every difference between the adapters lives here, not in the resolver, the run, the debugger and the history.
 * Called by {@link resolveChromeExtensionRun} when it is not handed a source, and by the run before it arms its preparation bound, so a slow build never ends as a preparation failure.
 * @param input - The repository, the configuration and, for an adapter that builds, the private folder, the external Node and the cancellation.
 * @returns The source: for `chrome-mv3-unpacked` the project and load roots are the resolved extension root and a stop is checked by the files its context loads; for the others the load root is the folder the build wrote and a stop is checked through its source maps.
 * @throws `STOP_DUPLICATE`, `INVALID_CONFIGURATION` for a root that leaves the repository or does not exist, and for an adapter that builds also `EXTENSION_BUILD_UNSUPPORTED`, `EXTENSION_BUILD_FAILED`, and `RUNTIME_FAILED` when the signal ended the build.
 * @example
 * const source = await prepareExtensionSource({ repositoryRoot: '/repo', configuration })
 * source.loadRoot // => '/repo/ext' for an unpacked extension
 */
export async function prepareExtensionSource(
  input: PrepareExtensionSourceInput,
): Promise<ExtensionSource> {
  const { repositoryRoot, configuration } = input
  assertNoDuplicateExtensionStops(configuration.stops)
  if (configuration.adapter === 'chrome-mv3-unpacked')
    return prepareUnpackedSource(input)
  const projectRoot = await resolveExtensionRoot(
    repositoryRoot,
    configuration.extensionRoot,
  )
  // A stop that leaves the repository is refused before the build, with nothing started.
  assertBuiltStopsInsideRepository(
    repositoryRoot,
    projectRoot,
    configuration.stops,
  )
  // The schema gives `build` to the project-build adapter alone.
  return configuration.build === undefined
    ? prepareWxtSource(input, projectRoot)
    : prepareProjectSource(input, projectRoot, configuration.build)
}
