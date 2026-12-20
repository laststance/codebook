import { realpathSync } from 'node:fs'
import { extname } from 'node:path'

import {
  REPOSITORY_SOURCE_LIMIT_BYTES,
  VITE_CACHE_BUSTING_QUERY_PARAMS,
  VITE_OBSERVED_MODULE_LIMIT_BYTES,
  VITE_OBSERVED_MODULE_LIMIT_COUNT,
  VITE_RAW_JS_EXTENSIONS,
} from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { ViteModuleTransformEvidenceCommand } from '../viteLauncherProtocol'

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

/** One cached pre-`vite:import-analysis` observation of a clean direct plain-JS client module. */
type ObservedPreImport = {
  preCode: string
  preHash: string
  bytes: number
  parse: (code: string) => unknown
}

/** Tells whether a served module URL carries any query parameter outside {@link VITE_CACHE_BUSTING_QUERY_PARAMS} (`?raw`, `?url`, `?worker`, etc.). */
function hasMeaningChangingQuery(modulePath: string): boolean {
  const queryIndex = modulePath.indexOf('?')
  if (queryIndex === -1) return false
  const rawQuery = modulePath.slice(queryIndex + 1).split('#', 1)[0] ?? ''
  if (rawQuery === '') return false
  const allowed = new Set<string>(VITE_CACHE_BUSTING_QUERY_PARAMS)
  for (const pair of rawQuery.split('&')) {
    if (pair === '') continue
    const key = pair.split('=', 1)[0] ?? ''
    if (!allowed.has(key)) return true
  }
  return false
}

/** Safely resolves canonical real path of a file path, returning `undefined` on error. */
function safeRealpath(filePath: string): string | undefined {
  try {
    return realpathSync(filePath)
  } catch {
    return undefined
  }
}

/** Checks whether a resolved Vite client module node points at `expectedRealPath`. */
function matchNodeRealPath(
  node: ViteObservedModuleNode | undefined,
  expectedRealPath: string,
): ViteObservedModuleNode | undefined {
  if (!node?.file) return undefined
  return safeRealpath(node.file) === expectedRealPath ? node : undefined
}

/**
 * Resolves a client module node from Vite's module graph and confirms its real file equals `expectedRealPath`.
 *
 * Why it exists: prevents a built `dist/` module or virtual/query module from matching a checked-out source path. Called by {@link createViteTransformObserver}.
 */
function findMatchingClientModule(
  graph: ViteObservedModuleGraph | undefined,
  modulePath: string,
  expectedRealPath: string,
): ViteObservedModuleNode | undefined {
  if (!graph) return undefined
  const byUrl = graph.urlToModuleMap?.get(modulePath)
  if (byUrl !== undefined) return matchNodeRealPath(byUrl, expectedRealPath)
  // Cache-busted URLs (`?t=…`, `?v=…`, `?import`) may be indexed under their base path or canonical file id.
  const basePath = modulePath.split('?', 1)[0] ?? modulePath
  if (basePath !== modulePath) {
    const byBaseUrl = graph.urlToModuleMap?.get(basePath)
    if (byBaseUrl !== undefined)
      return matchNodeRealPath(byBaseUrl, expectedRealPath)
  }
  return matchNodeRealPath(
    graph.getModuleById?.(expectedRealPath),
    expectedRealPath,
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
  let postPluginsClean = false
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
    configResolved(config: { plugins?: readonly { name?: unknown }[] }): void {
      const names = (config.plugins ?? []).map((entry) =>
        typeof entry?.name === 'string' ? entry.name : '',
      )
      const observerIndex = names.indexOf(VITE_TRANSFORM_OBSERVER_PLUGIN_NAME)
      if (observerIndex < 0) {
        postPluginsClean = false
        return
      }
      const trailing = names.slice(observerIndex + 1)
      postPluginsClean =
        trailing.includes('vite:import-analysis') &&
        trailing.every((name) => VITE_CORE_POST_IMPORT_PLUGINS.has(name))
    },
    transform(
      this: {
        environment?: { name?: string }
        parse?: (code: string) => unknown
      },
      code: string,
      id: string,
    ): null {
      // Only observe clean direct client `.js`/`.mjs`/`.cjs` files without queries or virtual prefixes.
      if ((this.environment?.name ?? 'client') !== 'client') return null
      if (id.includes('\0') || id.includes('?')) return null
      if (!VITE_RAW_JS_EXTENSIONS.includes(extname(id))) return null
      if (typeof this.parse !== 'function') return null
      const bytes = Buffer.byteLength(code)
      if (bytes > REPOSITORY_SOURCE_LIMIT_BYTES) return null
      const realFile = safeRealpath(id)
      if (realFile === undefined) return null
      remember(realFile, {
        preCode: code,
        preHash: sha256(code),
        bytes,
        parse: this.parse.bind(this),
      })
      return null
    },
  }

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
    if (!postPluginsClean) return { verified: false }
    if (!VITE_RAW_JS_EXTENSIONS.includes(extname(command.expectedRealPath)))
      return { verified: false }
    if (hasMeaningChangingQuery(command.modulePath)) return { verified: false }
    const observed = observations.get(command.expectedRealPath)
    if (!observed || observed.preHash !== command.expectedPreHash)
      return { verified: false }
    const mod = findMatchingClientModule(
      graph,
      command.modulePath,
      command.expectedRealPath,
    )
    const postCode = mod?.transformResult?.code
    if (typeof postCode !== 'string') return { verified: false }
    if (sha256(postCode) !== command.expectedPostHash)
      return { verified: false }
    const verified = verifyImportSpecifierRewrite(
      observed.preCode,
      postCode,
      observed.parse,
    )
    if (!verified.ok) return { verified: false }
    return { verified: true, changedLines: verified.changedLines }
  }

  return { plugin, verifyModuleTransform }
}
