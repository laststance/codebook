import { dirname, resolve } from 'node:path'

import { z } from 'zod'

import {
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  VITE_MAP_PROOF_FIELD,
} from '../constants'
import type { ZeroBasedLine } from '../domainTypes'
import { mapSchema, type BundleSource } from '../repositoryBundle'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { inlineSourceMapOf } from './extractDevelopmentModule'
import { isRanLineOfSource } from './isRanLineOfSource'
import { isSameExistingFile } from './isSameExistingFile'
import { viteServerScriptPathOf } from './viteServerScriptPathOf'

/** What {@link bundleOfViteServerModule} seals: one module the Vite dev server ran in its own process. */
interface ViteServerModule {
  /** The script text (`Debugger.getScriptSource`). */
  scriptSource: string
  /** The address the script was announced under: the module's absolute path. */
  scriptUrl: string
  /** The stop file's real path. */
  stopPath: string
  /** The stop file's text. */
  sourceText: string
  /** The declared `source.hash` (SHA-256 of the stop file's text). */
  declaredHash: string
  /** The zero-based line of the script the server is paused on. */
  pausedLine: ZeroBasedLine
}

/** The outcome of {@link bundleOfViteServerModule}. */
type ViteServerModuleSeal =
  | { kind: 'bundle'; bundle: BundleSource }
  | {
      kind: 'refused'
      reason: 'source-unverifiable' | 'source-drift'
      detail: string
    }

/** What the launcher wrote beside the map: how many lines the module runner put before the module, and how many line breaks the module has ({@link proveServerSourceMaps}). */
const proofSchema = z.object({
  [VITE_MAP_PROOF_FIELD]: z.object({
    addedLines: z.number().int().nonnegative(),
    moduleLines: z.number().int().nonnegative(),
  }),
})

/** What a plugin is known to add after the last line of a server module, exactly as it writes it. */
const KNOWN_ADDED_ENDS: readonly RegExp[] = [
  // `@solidjs/vite-plugin`, for every module it renders on the server.
  /^\nexport const \$\$moduleUrl = "(?:[^"\\\n]|\\.)*";\n$/,
]

/** Reads the executed script's own inline map and its proof, or says why there is none to read. @example executedMapOf('export {}').detail // => 'Module has missing or ambiguous inline maps' */
function executedMapOf(scriptSource: string):
  | {
      map: ReturnType<typeof mapSchema.parse>
      proof?: z.infer<typeof proofSchema>[typeof VITE_MAP_PROOF_FIELD]
    }
  | { detail: string } {
  if (Buffer.byteLength(scriptSource) > REPOSITORY_JAVASCRIPT_LIMIT_BYTES)
    return { detail: 'Script exceeds byte limit' }
  try {
    const written: unknown = JSON.parse(inlineSourceMapOf(scriptSource))
    const parsed = mapSchema.safeParse(written)
    return parsed.success &&
      parsed.data.sources.length === parsed.data.sourcesContent.length
      ? {
          map: parsed.data,
          proof: proofSchema.safeParse(written).data?.[VITE_MAP_PROOF_FIELD],
        }
      : { detail: 'Map is not a flat V3 map with sourcesContent' }
  } catch (error) {
    // No inline map, several, or a malformed one: an external map is never read.
    return { detail: error instanceof Error ? error.message : 'Bad map' }
  }
}

/**
 * Tells whether a map is shifted by exactly the lines that stand before the module in the text that ran.
 *
 * Why it exists: a map without that shift holds the right source text and still names another line than the one that ran, and nothing inside the map tells. The lines before the module are counted here in the executed text (all of them up to the module's end, less the module's own), and must be those the map was shifted by. Called by {@link bundleOfViteServerModule}.
 * @example isMapShiftedByWrapper('(async function anonymous(a\n) {\nwork()\n//# sourceURL=/a.js…', { mappings: ';;AAAA' }, { addedLines: 2, moduleLines: 0 }) // => true
 */
function isMapShiftedByWrapper(
  scriptSource: string,
  map: { mappings: string },
  proof: { addedLines: number; moduleLines: number } | undefined,
): boolean {
  const moduleEnd = scriptSource.lastIndexOf('\n//# sourceURL=')
  if (proof === undefined || moduleEnd < 0) return false
  const linesBeforeEnd = scriptSource.slice(0, moduleEnd).split('\n').length - 1
  return (
    linesBeforeEnd - proof.moduleLines === proof.addedLines &&
    map.mappings.startsWith(';'.repeat(proof.addedLines))
  )
}

/**
 * Tells whether the text a map keeps is the declared file, whole and unchanged, with nothing after it but an end a plugin is known to add ({@link KNOWN_ADDED_ENDS}).
 * Every line of the file then keeps its number and its text, so a position in the file is a position in what ran. Any other end may be code of another version of the file.
 * @example isDeclaredFile('a()\n\nexport const $$moduleUrl = "src/a.ts";\n', 'a()\n') // => true
 */
function isDeclaredFile(retained: string, sourceText: string): boolean {
  if (retained === sourceText) return true
  if (!retained.startsWith(sourceText)) return false
  const added = retained.slice(sourceText.length)
  return KNOWN_ADDED_ENDS.some((end) => end.test(added))
}

/**
 * Seals the module a pause in the Vite dev server's process executed as a bundle {@link createBundleVerifier} accepts, or refuses it.
 *
 * Why it exists: a server stop is proven by what ran, never by the file on disk. Vite's module runner evaluates each server module as one script that carries the module's own inline map, whose text of the source must be the declared file. Called by the run's seal at the pause ({@link ConfiguredBrowserRun}).
 * @param module - The executed script, its address and the declared stop file.
 * @returns A bundle, or a refusal: `source-unverifiable` when no map ties the script to the file or nothing proves that the map belongs to the lines that ran, or the paused line holds other words than its source line, `source-drift` when the map's text is not the declared file.
 * @example
 * const seal = bundleOfViteServerModule({ scriptSource, scriptUrl: '/repo/src/db.ts', stopPath: '/repo/src/db.ts', sourceText, declaredHash, pausedLine: 17 })
 * if (seal.kind === 'bundle') createBundleVerifier(seal.bundle)
 */
export function bundleOfViteServerModule(
  module: ViteServerModule,
): ViteServerModuleSeal {
  const { scriptSource, scriptUrl, stopPath, sourceText, declaredHash } = module
  const executed = executedMapOf(scriptSource)
  if ('detail' in executed)
    return {
      kind: 'refused',
      reason: 'source-unverifiable',
      detail: executed.detail,
    }
  const { map, proof } = executed
  const scriptPath = viteServerScriptPathOf(scriptUrl)
  // Vite names a source relative to the module it belongs to.
  const sources = map.sources.map((source) =>
    resolve(dirname(scriptPath), source),
  )
  const matches = sources.flatMap((source, index) =>
    isSameExistingFile(source, stopPath) ? [index] : [],
  )
  if (matches.length !== 1)
    return {
      kind: 'refused',
      reason: 'source-unverifiable',
      detail: 'Map does not name the stop file exactly once',
    }
  if (
    sha256(sourceText) !== declaredHash ||
    !isDeclaredFile(map.sourcesContent[matches[0]!]!, sourceText)
  )
    return {
      kind: 'refused',
      reason: 'source-drift',
      detail: 'Executed source differs from the declared source',
    }
  if (!isMapShiftedByWrapper(scriptSource, map, proof))
    return {
      kind: 'refused',
      reason: 'source-unverifiable',
      detail: 'Nothing proves that the map belongs to the lines that ran',
    }
  if (
    !isRanLineOfSource({
      scriptSource,
      map,
      sourceIndex: matches[0]!,
      sourceText,
      line: module.pausedLine,
    })
  )
    return {
      kind: 'refused',
      reason: 'source-unverifiable',
      detail: 'The line that ran does not hold the words of its source line',
    }
  return {
    kind: 'bundle',
    bundle: {
      sourcePath: stopPath,
      source: sourceText,
      sourceMap: JSON.stringify({
        ...map,
        sources: sources.map((source, index) =>
          index === matches[0] ? stopPath : source,
        ),
        sourcesContent: map.sourcesContent.map((content, index) =>
          index === matches[0] ? sourceText : content,
        ),
      }),
      javascript: scriptSource,
      mapSource: stopPath,
      scriptUrl,
      chunkPath: scriptPath,
      chunkHash: sha256(scriptSource),
      strictCommentPositions: true,
    },
  }
}
