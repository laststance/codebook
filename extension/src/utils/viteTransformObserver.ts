import { realpathSync } from 'node:fs'
import { extname } from 'node:path'

import {
  REPOSITORY_SOURCE_LIMIT_BYTES,
  VITE_OBSERVED_MODULE_LIMIT_BYTES,
  VITE_OBSERVED_MODULE_LIMIT_COUNT,
  VITE_RAW_JS_EXTENSIONS,
} from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { ViteModuleTransformEvidenceCommand } from '../viteLauncherProtocol'

import { nonCacheViteQueryPairs } from './stripViteCacheQuery'
import { verifyImportSpecifierRewrite } from './viteImportRewrite'

/** Plugin name registered at `enforce: 'post'` right before Vite's core post-transform tail. */
const VITE_TRANSFORM_OBSERVER_PLUGIN_NAME =
  'codebook:observe-pre-import-analysis'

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
      config?: { plugins?: readonly ViteObservedPluginEntry[] }
    }
  }
}

/** One cached pre-`vite:import-analysis` observation of a clean direct plain-JS client module. */
type ObservedPreImport = {
  preCode: string
  preHash: string
  bytes: number
}

/** Tells whether a plugin declares a hook-level `transform: { order: 'post' }` object that Vite runs after plain `transform` hooks regardless of array order. */
function hasPostOrderTransformHook(entry: ViteObservedPluginEntry): boolean {
  if (typeof entry.transform !== 'object' || entry.transform === null)
    return false
  return (entry.transform as { order?: unknown }).order === 'post'
}

/**
 * Verifies that `observerPlugin` appears once in `plugins`, only Vite's fixed core post-import tail follows it, and no non-core plugin uses a hook-level `transform: { order: 'post' }` that would run after `vite:import-analysis`.
 */
function isCleanClientPluginList(
  plugins: readonly ViteObservedPluginEntry[] | undefined,
  observerPlugin: object,
): boolean {
  if (!plugins || plugins.length === 0) return false
  let observerIndex = plugins.indexOf(observerPlugin)
  // Unit tests may pass synthetic plugin descriptors by name rather than the exact object reference.
  if (observerIndex < 0)
    observerIndex = plugins.findIndex(
      (entry) => entry?.name === VITE_TRANSFORM_OBSERVER_PLUGIN_NAME,
    )
  if (observerIndex < 0) return false
  const duplicateObserver = plugins.some(
    (entry, index) =>
      index !== observerIndex &&
      entry?.name === VITE_TRANSFORM_OBSERVER_PLUGIN_NAME,
  )
  if (duplicateObserver) return false
  const hasLateNonCoreHook = plugins.some((entry) => {
    const name = typeof entry?.name === 'string' ? entry.name : ''
    return (
      !VITE_CORE_POST_IMPORT_PLUGINS.has(name) &&
      hasPostOrderTransformHook(entry)
    )
  })
  if (hasLateNonCoreHook) return false
  const trailingNames = plugins
    .slice(observerIndex + 1)
    .map((entry) => (typeof entry?.name === 'string' ? entry.name : ''))
  return (
    trailingNames.includes('vite:import-analysis') &&
    trailingNames.every((name) => VITE_CORE_POST_IMPORT_PLUGINS.has(name))
  )
}

/** Resolves a filesystem path to its canonical real path, returning `undefined` when inaccessible. */
function safeRealpath(filePath: string): string | undefined {
  try {
    return realpathSync(filePath)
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

/** Resolves a clean client plain-JS module id to its canonical real path, returning `undefined` for SSR, virtual, query-modified, or non-raw-JS modules. */
function observableClientRawJsPath(
  id: string,
  environmentName: string | undefined,
  ssr: boolean | undefined,
): string | undefined {
  if (ssr === true || (environmentName ?? 'client') !== 'client')
    return undefined
  if (id.includes('\0') || nonCacheViteQueryPairs(id).length > 0)
    return undefined
  const cleanId = id.split('?', 1)[0]?.split('#', 1)[0] ?? id
  if (!VITE_RAW_JS_EXTENSIONS.includes(extname(cleanId).toLowerCase()))
    return undefined
  return safeRealpath(cleanId)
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
 * Builds the read-only Vite `enforce: 'post'` plugin and verifier that prove a direct plain-JS file's served body came from checked-out source altered exclusively by `vite:import-analysis` ESM specifier rewrites.
 *
 * Why it exists: external regex checks cannot prove which plugin rewrote a module or whether bare/`#` specifiers matched what Vite resolved. Observing `code` immediately before `vite:import-analysis` inside the owned launcher binds disk hash -> pre-import hash -> Vite's own ESTree `this.parse` AST -> `transformResult.code` hash. Called by `viteLauncher.ts` once per server.
 *
 * @returns The Vite plugin to register in `createServer` and `verifyModuleTransform` for answering `vite-module-transform-evidence` IPC queries.
 * @example
 * const observer = createViteTransformObserver()
 * // Register observer.plugin in Vite inlineConfig.plugins
 */
export function createViteTransformObserver() {
  let resolvedPlugins: readonly ViteObservedPluginEntry[] | undefined
  let configuredServer: ViteObservedServer | undefined
  let pluginParse: ((code: string) => unknown) | undefined
  let totalBytes = 0
  const observations = new Map<string, ObservedPreImport>()

  /** Inserts one pre-import observation while bounding total entries and byte retention (FIFO eviction). */
  const remember = (realFile: string, entry: ObservedPreImport): void => {
    const existing = observations.get(realFile)
    if (existing) {
      totalBytes -= existing.bytes
      observations.delete(realFile)
    }
    while (
      observations.size > 0 &&
      (observations.size >= VITE_OBSERVED_MODULE_LIMIT_COUNT ||
        totalBytes + entry.bytes > VITE_OBSERVED_MODULE_LIMIT_BYTES)
    ) {
      const oldestKey = observations.keys().next().value
      if (oldestKey === undefined) break
      const oldest = observations.get(oldestKey)
      observations.delete(oldestKey)
      totalBytes -= oldest?.bytes ?? 0
    }
    observations.set(realFile, entry)
    totalBytes += entry.bytes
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
    buildStart(this: { parse?: (code: string) => unknown }): void {
      if (typeof this.parse === 'function') pluginParse = this.parse.bind(this)
    },
    transform(
      this: {
        environment?: { name?: string }
        parse?: (code: string) => unknown
      },
      code: string,
      id: string,
      options?: { ssr?: boolean },
    ): null {
      const realFile = observableClientRawJsPath(
        id,
        this.environment?.name,
        options?.ssr,
      )
      if (realFile === undefined) return null
      if (pluginParse === undefined && typeof this.parse === 'function')
        pluginParse = this.parse.bind(this)
      const bytes = Buffer.byteLength(code)
      if (pluginParse === undefined || bytes > REPOSITORY_SOURCE_LIMIT_BYTES)
        return null
      remember(realFile, { preCode: code, preHash: sha256(code), bytes })
      return null
    },
  }

  /** Reads the finalized client plugin list (preferring `environments.client.config.plugins` after `resolveEnvironmentPlugins`). */
  const activeClientPlugins = ():
    readonly ViteObservedPluginEntry[] | undefined =>
    configuredServer?.environments?.client?.config?.plugins ??
    configuredServer?.config?.plugins ??
    resolvedPlugins

  /**
   * Answers one `vite-module-transform-evidence` IPC query against the live client module graph and cached pre-import observation.
   *
   * @param graph - Vite's client environment `moduleGraph`.
   * @param command - Validated IPC command from the extension.
   * @returns Verification verdict and 1-based `changedLines` when verified.
   */
  const verifyModuleTransform = (
    graph: ViteObservedModuleGraph | undefined,
    command: ViteModuleTransformEvidenceCommand,
  ): { verified: boolean; changedLines?: number[] } => {
    if (
      !pluginParse ||
      !isCleanClientPluginList(activeClientPlugins(), plugin) ||
      !isEligibleTransformQuery(command)
    )
      return { verified: false }
    const observed = observations.get(command.expectedRealPath)
    if (!observed || observed.preHash !== command.expectedPreHash)
      return { verified: false }
    const postCode = findMatchingClientModule(
      graph,
      command.modulePath,
      command.expectedRealPath,
    )?.transformResult?.code
    if (
      typeof postCode !== 'string' ||
      sha256(postCode) !== command.expectedPostHash
    )
      return { verified: false }
    const verified = verifyImportSpecifierRewrite(
      observed.preCode,
      postCode,
      pluginParse,
    )
    return verified.ok
      ? { verified: true, changedLines: verified.changedLines }
      : { verified: false }
  }

  return { plugin, verifyModuleTransform }
}
