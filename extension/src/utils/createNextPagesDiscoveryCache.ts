import { NEXT_PAGES_KEPT_MODULES_LIMIT_CHARS } from '../constants'

/** One chunk of the development build, decoded eval modules as one read of the run gave them, valid while the chunk keeps its generation. */
export type NextPagesChunkModules = {
  /** `<size>:<mtimeNs>` of the file on disk, or `served` for bytes the owned server served because no file existed. */
  generation: string
  /** The chunk's absolute path in the build (where a served chunk would be), named by the sealed bundle. */
  chunkPath: string
  /** SHA-256 of the chunk's text. */
  chunkHash: string
  /** The chunk's eval modules, decoded once ({@link evaluatedModuleTexts}). */
  moduleTexts: readonly string[]
  /** The server chunks the chunk's startup call requires ({@link serverChunkIdsRequiredBy}): ids under the server folder, empty for a chunk that starts nothing (every browser chunk). */
  requiredChunks: readonly string[]
}

/**
 * What one run's Pages discovery has read and spent: every stop of the run seals through it, so a chunk two stops share is read and decoded once, and {@link REPOSITORY_DISCOVERY_LIMIT_BYTES} and {@link REPOSITORY_DISCOVERY_TIMEOUT_MS} bound the run's total, not each stop's.
 * Created by {@link createNextPagesDiscoveryCache}; read and updated by {@link spendNextPagesDiscovery} and {@link readNextChunkModules}.
 */
export type NextPagesDiscoveryCache = {
  /** Bytes the run's Pages discovery has read so far, from disk or the owned server. */
  readBytes: number
  /** Milliseconds the run's Pages discovery has spent so far. */
  spentMs: number
  /** Decoded chunks by their path in the build folder, e.g. `static/chunks/pages/index.js`. */
  readonly chunks: Map<string, NextPagesChunkModules>
  /** The most characters of decoded modules that `chunks` holds; the oldest chunk goes first, and is read again when a stop asks for it. */
  readonly keptLimitChars: number
}

/**
 * Creates the empty discovery cache of one Pages run.
 * Called once per run by the Next run before it seals the first Pages stop; the same cache is handed to every {@link readPagesDevelopmentBundle} and {@link readNextServerOnlyReason} call of that run.
 * @param keptLimitChars - How much decoded text it holds; a test hands in its own.
 * @returns A cache with nothing read or spent.
 * @example
 * createNextPagesDiscoveryCache() // => { readBytes: 0, spentMs: 0, chunks: Map(0) {}, keptLimitChars: 134217728 }
 */
export function createNextPagesDiscoveryCache(
  keptLimitChars = NEXT_PAGES_KEPT_MODULES_LIMIT_CHARS,
): NextPagesDiscoveryCache {
  return { readBytes: 0, spentMs: 0, chunks: new Map(), keptLimitChars }
}
