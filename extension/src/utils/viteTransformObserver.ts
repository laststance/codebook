import { readFileSync, realpathSync } from 'node:fs'
import { basename, extname } from 'node:path'

import { VITE_RAW_JS_EXTENSIONS } from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { ViteModuleTransformEvidenceCommand } from '../viteLauncherProtocol'

import { buildIdentityScriptMap } from './buildIdentityScriptMap'
import { nonCacheViteQueryPairs } from './stripViteCacheQuery'
import { linesRewrittenByVite } from './viteImportRewrite'

/** Plugin name registered at `enforce: 'post'` right before Vite's core post-transform tail. */
const VITE_TRANSFORM_OBSERVER_PLUGIN_NAME =
  'codebook:observe-pre-import-analysis'

/** The name of Codebook's plugin that gives a plain JavaScript file its map under Vite 4. */
const VITE_PLAIN_JAVASCRIPT_MAP_PLUGIN_NAME = 'codebook:map-plain-javascript'

/** The first Vite major that appends a map to a plain JavaScript file by itself. */
const VITE_MAPS_PLAIN_JAVASCRIPT_MAJOR = 5

/** Fixed core Vite plugins permitted to follow {@link VITE_TRANSFORM_OBSERVER_PLUGIN_NAME} in `config.plugins`. */
const VITE_CORE_POST_IMPORT_PLUGINS: ReadonlySet<string> = new Set([
  'vite:client-inject',
  'vite:css-analysis',
  'vite:import-analysis',
])

/** Minimal Vite plugin shape inspected when validating post-observer transform ordering. */
type ViteObservedPluginEntry = {
  name?: unknown
  transform?: unknown
}

/** Minimal Vite client module node shape read by {@link createViteTransformObserver}. */
type ViteObservedModuleNode = {
  id?: string | null
  file?: string | null
  transformResult?: { code?: string | null } | null
}

/** Minimal Vite client module graph shape queried by {@link createViteTransformObserver}. */
export type ViteObservedModuleGraph = {
  getModuleById?(id: string): ViteObservedModuleNode | undefined
  urlToModuleMap?: {
    get(url: string): ViteObservedModuleNode | undefined
  }
}

/** Minimal Vite server shape observed by `configureServer` so finalized client plugins are checked after `resolveEnvironmentPlugins()`. */
type ViteObservedServer = {
  config?: { plugins?: readonly ViteObservedPluginEntry[] }
  environments?: {
    client?: {
      plugins?: readonly ViteObservedPluginEntry[]
      config?: { plugins?: readonly ViteObservedPluginEntry[] }
    }
  }
}

/** One cached pre-`vite:import-analysis` observation bound to an exact Vite client module `id`. */
type ObservedPreImport = {
  realFile: string
  preHash: string
}

/** Tells whether a value is a genuine unmodified `RegExp` instance with no custom own `test`/`exec`/`source`/`flags` or symbol overrides. */
function isPlainRegExp(value: unknown): value is RegExp {
  if (!(value instanceof RegExp)) return false
  if (Object.getPrototypeOf(value) !== RegExp.prototype) return false
  const ownNames = Object.getOwnPropertyNames(value)
  return (
    ownNames.length === 1 &&
    ownNames[0] === 'lastIndex' &&
    Object.getOwnPropertySymbols(value).length === 0
  )
}

/**
 * Tells whether the running Vite serves a plain JavaScript file without a source map, as every Vite 4 does.
 * @example servesPlainJavaScriptWithoutMap('4.5.14') // => true
 */
function servesPlainJavaScriptWithoutMap(
  viteVersion: string | undefined,
): boolean {
  // An unknown version gets no map; the seal then says that there is none.
  return (
    Number.parseInt(viteVersion ?? '', 10) < VITE_MAPS_PLAIN_JAVASCRIPT_MAJOR
  )
}

/** Tells whether a Vite runtime version enforces Rollup/Vite `transform.filter` hook filters (introduced in Vite 6.3.0). */
function supportsTransformHookFilters(
  viteVersion: string | undefined,
): boolean {
  if (!viteVersion) return false
  const match = /^(\d+)\.(\d+)\./.exec(viteVersion.trim())
  if (!match) return false
  const major = Number.parseInt(match[1]!, 10)
  const minor = Number.parseInt(match[2]!, 10)
  return major > 6 || (major === 6 && minor >= 3)
}

/** Normalizes a single `RegExp` or non-empty `RegExp[]` into a readonly list, or returns `undefined` when empty or containing non-RegExp entries. */
function asPlainRegExpList(value: unknown): readonly RegExp[] | undefined {
  if (isPlainRegExp(value)) return [value]
  if (!Array.isArray(value) || value.length === 0) return undefined
  return value.every(isPlainRegExp) ? value : undefined
}

/** Extracts a non-empty list of plain `RegExp` include patterns from a Rollup/Vite `HookFilter['id']` value, or `undefined` when open-ended or non-RegExp (fail closed). */
function extractIdIncludeRegExps(
  idFilter: unknown,
): readonly RegExp[] | undefined {
  const direct = asPlainRegExpList(idFilter)
  if (direct !== undefined) return direct
  if (typeof idFilter !== 'object' || idFilter === null) return undefined
  return asPlainRegExpList((idFilter as { include?: unknown }).include)
}

/** Tests a plain `RegExp` without stateful `g`/`y` flags against `candidate`, failing closed (`true` = may match) if recompilation throws. */
function regExpMatchesCandidate(pattern: RegExp, candidate: string): boolean {
  try {
    const stateless = new RegExp(
      pattern.source,
      pattern.flags.replace(/[gy]/g, ''),
    )
    return RegExp.prototype.test.call(stateless, candidate)
  } catch {
    return true
  }
}

/** Tells whether a plugin declares a hook-level `transform: { order: 'post' }` that can execute on any of `candidateIds` after plain `transform` hooks. */
function mayRunPostTransformOnModule(
  entry: ViteObservedPluginEntry,
  candidateIds: readonly string[],
  allowHookFilters: boolean,
): boolean {
  if (typeof entry.transform !== 'object' || entry.transform === null)
    return false
  const transform = entry.transform as { order?: unknown; filter?: unknown }
  if (transform.order !== 'post') return false
  // Vite < 6.3.0 ignores `transform.filter` and invokes `order: 'post'` handlers unconditionally.
  if (!allowHookFilters) return true
  const filter = transform.filter
  if (typeof filter !== 'object' || filter === null || Array.isArray(filter))
    return true
  const includes = extractIdIncludeRegExps((filter as { id?: unknown }).id)
  if (includes === undefined) return true
  // Vite runs the hook only when at least one `filter.id.include` pattern matches; if none matches any spelling of our module, the hook is provably skipped.
  return includes.some((pattern) =>
    candidateIds.some((candidate) =>
      regExpMatchesCandidate(pattern, candidate),
    ),
  )
}

/** Builds all candidate module ID spellings tested against late `transform.filter.id` patterns so Windows/POSIX paths and query variants are never missed. */
function filterCandidateIdsOf(
  nodeId: string,
  expectedRealPath: string,
  modulePath: string,
): string[] {
  const candidates = new Set<string>([
    nodeId,
    nodeId.split('?', 1)[0] ?? nodeId,
    expectedRealPath,
    expectedRealPath.replaceAll('\\', '/'),
    modulePath,
    modulePath.split('?', 1)[0] ?? modulePath,
  ])
  return [...candidates].filter((value) => value.length > 0)
}

/** Checks that the plugins trailing `observerIndex` are unique Vite core post-import plugins including `vite:import-analysis`. */
function hasValidCoreTail(
  plugins: readonly ViteObservedPluginEntry[],
  observerIndex: number,
): boolean {
  const trailingNames = plugins
    .slice(observerIndex + 1)
    .map((entry) => (typeof entry?.name === 'string' ? entry.name : ''))
  return (
    trailingNames.includes('vite:import-analysis') &&
    trailingNames.every((name) => VITE_CORE_POST_IMPORT_PLUGINS.has(name)) &&
    new Set(trailingNames).size === trailingNames.length
  )
}

/**
 * Verifies that exact `observerPlugin` appears once in `plugins`, no core-tail plugin name precedes it, only unique Vite core post-import plugins follow it, and no plugin has a `transform: { order: 'post' }` hook applicable to `candidateIds`.
 */
function isCleanClientPluginList(
  plugins: readonly ViteObservedPluginEntry[] | undefined,
  observerPlugin: object,
  candidateIds: readonly string[],
  allowHookFilters: boolean,
): boolean {
  if (!plugins || plugins.length === 0) return false
  const observerIndex = plugins.indexOf(observerPlugin)
  if (observerIndex < 0) return false
  const hasDuplicateObserver = plugins.some(
    (entry, index) =>
      index !== observerIndex &&
      entry?.name === VITE_TRANSFORM_OBSERVER_PLUGIN_NAME,
  )
  if (hasDuplicateObserver) return false
  const hasSpoofedCoreBeforeObserver = plugins
    .slice(0, observerIndex)
    .some(
      (entry) =>
        typeof entry?.name === 'string' &&
        VITE_CORE_POST_IMPORT_PLUGINS.has(entry.name),
    )
  if (hasSpoofedCoreBeforeObserver) return false
  // None of Vite's core tail plugins uses `order: 'post'`, so every plugin is checked without core-name exemptions.
  if (
    plugins.some((entry) =>
      mayRunPostTransformOnModule(entry, candidateIds, allowHookFilters),
    )
  )
    return false
  return hasValidCoreTail(plugins, observerIndex)
}

/** Resolves a filesystem path to its canonical real path, returning `undefined` when inaccessible. */
function safeRealpath(filePath: string): string | undefined {
  try {
    // The native call answers the name on disk; the JavaScript one keeps the letters it was asked with, and a page may ask for `App.js` where the file is `app.js`.
    return realpathSync.native(filePath)
  } catch {
    return undefined
  }
}

/** Safely decodes a URI path without throwing on malformed percent escapes. */
function safeDecodeUri(value: string): string | undefined {
  try {
    const decoded = decodeURI(value)
    return decoded === value ? undefined : decoded
  } catch {
    return undefined
  }
}

/** Strips Vite's `t` and bare `import` parameters while keeping `v` (matching Vite's `urlToModuleMap` key form for dependency-hashed URLs). */
function stripTransientTimestampQuery(modulePath: string): string | undefined {
  const queryStart = modulePath.indexOf('?')
  if (queryStart === -1) return undefined
  const base = modulePath.slice(0, queryStart)
  const kept = modulePath
    .slice(queryStart + 1)
    .split('#', 1)[0]!
    .split('&')
    .filter((pair) => {
      if (pair === '') return false
      const equals = pair.indexOf('=')
      const name = equals === -1 ? pair : pair.slice(0, equals)
      if (name === 't') return false
      if (name === 'import' && (equals === -1 || equals === pair.length - 1))
        return false
      return true
    })
  const normalized = kept.length === 0 ? base : `${base}?${kept.join('&')}`
  return normalized === modulePath ? undefined : normalized
}

/** Checks whether a resolved Vite client module node points at `expectedRealPath`. */
function matchNodeRealPath(
  node: ViteObservedModuleNode | undefined,
  expectedRealPath: string,
): ViteObservedModuleNode | undefined {
  if (!node?.file) return undefined
  return safeRealpath(node.file) === expectedRealPath ? node : undefined
}

/** Builds ordered candidate URL keys to probe in Vite's `urlToModuleMap` (raw, URI-decoded, timestamp-stripped, and bare base path). */
function moduleUrlLookupCandidates(modulePath: string): string[] {
  const basePath = modulePath.split('?', 1)[0] ?? modulePath
  const withoutT = stripTransientTimestampQuery(modulePath)
  const candidates = new Set<string>([modulePath])
  for (const variant of [
    safeDecodeUri(modulePath),
    withoutT,
    withoutT ? safeDecodeUri(withoutT) : undefined,
    basePath,
    safeDecodeUri(basePath),
  ]) {
    if (variant !== undefined) candidates.add(variant)
  }
  return [...candidates]
}

/**
 * Resolves a client module node from Vite's module graph and confirms its real file equals `expectedRealPath`.
 *
 * Why it exists: prevents a built `dist/` module or virtual/query module from matching a checked-out source path while handling Vite's URI-decoded and cache-busted `urlToModuleMap` keys. Called by {@link createViteTransformObserver}.
 */
function findMatchingClientModule(
  graph: ViteObservedModuleGraph | undefined,
  modulePath: string,
  expectedRealPath: string,
): ViteObservedModuleNode | undefined {
  if (!graph) return undefined
  for (const candidate of moduleUrlLookupCandidates(modulePath)) {
    const node = graph.urlToModuleMap?.get(candidate)
    if (node !== undefined) return matchNodeRealPath(node, expectedRealPath)
  }
  return matchNodeRealPath(
    graph.getModuleById?.(expectedRealPath),
    expectedRealPath,
  )
}

/** Resolves a path to its realpath when its lowercase extension is a raw JS extension (`.js`, `.mjs`, `.cjs`). */
function resolveRawJsRealpath(candidatePath: string): string | undefined {
  if (!VITE_RAW_JS_EXTENSIONS.includes(extname(candidatePath).toLowerCase()))
    return undefined
  return safeRealpath(candidatePath)
}

/** Resolves a query-stripped Vite module id to its raw-JS realpath, keeping literal `#` in filenames before trying `#fragment` stripping. */
function resolveModuleIdRealpath(withoutQuery: string): string | undefined {
  const direct = resolveRawJsRealpath(withoutQuery)
  if (direct !== undefined) return direct
  const hashIndex = withoutQuery.indexOf('#')
  return hashIndex === -1
    ? undefined
    : resolveRawJsRealpath(withoutQuery.slice(0, hashIndex))
}

/** Resolves a clean client plain-JS module id to its canonical real path, preserving literal `#` characters in filenames while rejecting SSR, virtual, query-modified, or non-raw-JS modules. */
function observableClientRawJsPath(
  id: string,
  environmentName: string | undefined,
  ssr: boolean | undefined,
): string | undefined {
  if (ssr === true || (environmentName ?? 'client') !== 'client')
    return undefined
  if (id.includes('\0') || nonCacheViteQueryPairs(id).length > 0)
    return undefined
  return resolveModuleIdRealpath(id.split('?', 1)[0] ?? id)
}

/** Extracts the validated `(nodeId, postCode)` pair from a resolved Vite client module node, or `undefined` when incomplete. */
function readVerifiedModulePair(
  node: ViteObservedModuleNode | undefined,
): { nodeId: string; postCode: string } | undefined {
  const nodeId = node?.id
  const postCode = node?.transformResult?.code
  return typeof nodeId === 'string' && typeof postCode === 'string'
    ? { nodeId, postCode }
    : undefined
}

/** Tells whether a cached pre-import observation and served `postCode` satisfy the IPC command's real-path and SHA-256 invariants. */
function observedMatchesCommand(
  observed: ObservedPreImport | undefined,
  postCode: string,
  command: ViteModuleTransformEvidenceCommand,
): observed is ObservedPreImport {
  return (
    observed !== undefined &&
    observed.realFile === command.expectedRealPath &&
    observed.preHash === command.expectedPreHash &&
    sha256(postCode) === command.expectedPostHash
  )
}

/** Validates basic preconditions of a transform-evidence query before touching the client module graph. */
function isEligibleTransformQuery(
  command: ViteModuleTransformEvidenceCommand,
): boolean {
  return (
    VITE_RAW_JS_EXTENSIONS.includes(
      extname(command.expectedRealPath).toLowerCase(),
    ) && nonCacheViteQueryPairs(command.modulePath).length === 0
  )
}

/**
 * Builds the read-only Vite `enforce: 'post'` plugin and verifier that prove a direct plain-JS file's served body came from checked-out source altered by nothing but Vite's own import analysis, and on which lines.
 *
 * Why it exists: the served text alone cannot prove which plugin rewrote a module. Observing `code` immediately before `vite:import-analysis` inside the owned launcher binds disk hash -> exact module-id pre-import hash -> `transformResult.code` hash. Called by `viteLauncher.ts` once per server.
 *
 * @returns `pluginsForServer`, which gives the Vite plugins to register in `createServer` once `setViteVersion` was called (`plugin` is the observer alone), and `verifyModuleTransform` for answering `vite-module-transform-evidence` IPC queries.
 * @example
 * const observer = createViteTransformObserver()
 * // Register observer.pluginsForServer() in Vite inlineConfig.plugins
 */
export function createViteTransformObserver(options?: {
  viteVersion?: string
}) {
  let runtimeViteVersion = options?.viteVersion
  let resolvedPlugins: readonly ViteObservedPluginEntry[] | undefined
  let configuredServer: ViteObservedServer | undefined
  // Only a hash is kept per module, so every module the server ever transforms stays known: the text itself is the checked-out file, read again when a stop asks for it.
  const observations = new Map<string, ObservedPreImport>()

  /**
   * Gives a plain JavaScript file of a Vite 4 application the map Vite 5 and newer append: every place of the served text on itself, under the file's name.
   * Without it the page's debugger knows the served text only as a script of its own, not as the project's file, as soon as Vite wrote an address into an import. It runs after Vite's import analysis, so the map holds what the page runs.
   */
  const plainJavaScriptMapPlugin = {
    name: VITE_PLAIN_JAVASCRIPT_MAP_PLUGIN_NAME,
    enforce: 'post' as const,
    apply: 'serve' as const,
    transform: {
      order: 'post' as const,
      handler(code: string, id: string, options?: { ssr?: boolean }) {
        // No stop is sealed in a dependency, and its text can be large.
        if (
          id.includes('/node_modules/') ||
          observableClientRawJsPath(id, undefined, options?.ssr) === undefined
        )
          return null
        const map = buildIdentityScriptMap({
          sourcePath: basename(id.split('?', 1)[0] ?? id),
          sourceText: code,
          scriptText: code,
          startLine: 0,
          startColumn: 0,
        })
        return { code, map }
      },
    },
  }

  const plugin = {
    name: VITE_TRANSFORM_OBSERVER_PLUGIN_NAME,
    enforce: 'post' as const,
    apply: 'serve' as const,
    configResolved(config: {
      plugins?: readonly ViteObservedPluginEntry[]
    }): void {
      resolvedPlugins = config.plugins
    },
    configureServer(server: ViteObservedServer): void {
      configuredServer = server
    },
    transform(
      this: { environment?: { name?: string } },
      code: string,
      id: string,
      options?: { ssr?: boolean },
    ): null {
      // Avoid touching Vite 8's deprecated `options.ssr` getter when `this.environment.name` is already present.
      const envName = this.environment?.name
      const realFile = observableClientRawJsPath(
        id,
        envName,
        envName === undefined ? options?.ssr : undefined,
      )
      if (realFile === undefined) return null
      observations.set(id, { realFile, preHash: sha256(code) })
      return null
    },
  }

  /** Reads the finalized client plugin list across Vite 6 (`environments.client.plugins`), Vite 7/8 (`environments.client.plugins` / `.config.plugins`), and fallback config. */
  const activeClientPlugins = ():
    readonly ViteObservedPluginEntry[] | undefined =>
    configuredServer?.environments?.client?.plugins ??
    configuredServer?.environments?.client?.config?.plugins ??
    configuredServer?.config?.plugins ??
    resolvedPlugins

  /**
   * Answers one `vite-module-transform-evidence` IPC query against the live client module graph and the cached pre-import observation of that exact Vite module node.
   *
   * @param graph - Vite's client environment `moduleGraph`.
   * @param command - Validated IPC command from the extension.
   * @returns Verification verdict and 1-based `changedLines` when verified.
   */
  const verifyModuleTransform = (
    graph: ViteObservedModuleGraph | undefined,
    command: ViteModuleTransformEvidenceCommand,
  ): { verified: boolean; changedLines?: number[] } => {
    if (!isEligibleTransformQuery(command)) return { verified: false }
    const pair = readVerifiedModulePair(
      findMatchingClientModule(
        graph,
        command.modulePath,
        command.expectedRealPath,
      ),
    )
    if (pair === undefined) return { verified: false }
    const candidateIds = filterCandidateIdsOf(
      pair.nodeId,
      command.expectedRealPath,
      command.modulePath,
    )
    if (
      !isCleanClientPluginList(
        activeClientPlugins()?.filter(
          (entry) => entry !== plainJavaScriptMapPlugin,
        ),
        plugin,
        candidateIds,
        supportsTransformHookFilters(runtimeViteVersion),
      )
    )
      return { verified: false }
    const observed = observations.get(pair.nodeId)
    if (!observedMatchesCommand(observed, pair.postCode, command))
      return { verified: false }
    const preCode = readFileSync(observed.realFile, 'utf8')
    // The file was edited after Vite read it.
    if (sha256(preCode) !== observed.preHash) return { verified: false }
    const changedLines = linesRewrittenByVite(preCode, pair.postCode)
    return changedLines === undefined
      ? { verified: false }
      : { verified: true, changedLines }
  }

  /** Records the loaded Vite module's version (`>= 6.3.0` enables statically verified `transform.filter` hook checks). */
  const setViteVersion = (version: string): void => {
    runtimeViteVersion = version
  }

  /** The plugins the server of the recorded Vite version needs, in the order they have to stand; the observer comes last. */
  const pluginsForServer = () =>
    servesPlainJavaScriptWithoutMap(runtimeViteVersion)
      ? [plainJavaScriptMapPlugin, plugin]
      : [plugin]

  return {
    plugin,
    pluginsForServer,
    setViteVersion,
    verifyModuleTransform,
  }
}
