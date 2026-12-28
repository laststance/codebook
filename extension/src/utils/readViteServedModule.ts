import { realpath } from 'node:fs/promises'
import { extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { z } from 'zod'

import {
  HTTP_REDIRECT_STATUS_END,
  HTTP_REDIRECT_STATUS_MIN,
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  REPOSITORY_MAP_LIMIT_BYTES,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  VITE_MODULE_FETCH_TIMEOUT_MS,
} from '../constants'
import type { OneBasedLine } from '../domainTypes'
import type { BundleSource } from '../repositoryBundle'
import type { RepositoryConfiguration } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { viteRefusal } from '../viteRefusals'

import type { LoadedModuleName } from './moduleLoadedInOtherCase'
import { readCappedBody } from './readCappedBody'
import { readRepositoryBuildText } from './readRepositoryBuildText'
import { isUnsupportedSplitSfcModuleUrl } from './sfcServedModuleUrl'
import { verifyViteServedSourceMatch } from './verifyViteServedSourceMatch'
import type { ViteImportRewriteVerifier } from './viteModuleTransformEvidence'
import { viteModuleUrl, type ViteModuleAddress } from './viteModuleUrl'

const INLINE_MAP =
  /^\/\/# sourceMappingURL=data:application\/json(?:;charset=utf-8)?;base64,([A-Za-z\d+/=]+)$/gm

/** The flat version 3 map a dev server serves, shared by the Vite and react-scripts seals, and widened by {@link placesInBuiltScript} for a build's. */
export const servedMapSchema = z.object({
  version: z.literal(3),
  file: z.string().optional(),
  sources: z.array(z.string()).min(1),
  sourcesContent: z.array(z.string().nullable()).optional(),
  names: z.array(z.string()).default([]),
  mappings: z.string().min(1),
  sourceRoot: z.literal('').optional(),
})

/** What the single inline map of a served module is: absent, unusable (with the problem) or a parsed flat version 3 map. */
type InlineServedMap =
  | { status: 'none'; count: number }
  | {
      status: 'invalid'
      problem: 'count' | 'oversized' | 'utf8' | 'schema'
      count: number
    }
  | { status: 'map'; map: z.infer<typeof servedMapSchema> }

/**
 * Reads the one inline source map of a served module without judging what it names.
 *
 * Why it exists: the seal of an app stop ({@link normalizeServedMap}) and the choice among a library's served modules ({@link selectViteLibraryCandidate}) must decode a served map the same way. Called by both.
 * @param javascript - The served module.
 * @returns `none` when the module has no inline map; `invalid` for several maps, an oversized or non-base64 map, non-UTF-8 JSON, or a map that is not a flat version 3 map; otherwise the parsed map.
 * @example
 * readInlineServedMap('export {}\n') // => { status: 'none', count: 0 }
 */
export function readInlineServedMap(javascript: string): InlineServedMap {
  const encodedMaps = [...javascript.matchAll(INLINE_MAP)]
  const count = encodedMaps.length
  if (count === 0) return { status: 'none', count }
  if (count !== 1) return { status: 'invalid', problem: 'count', count }
  const encoded = encodedMaps[0]![1]!
  const mapBytes = Buffer.from(encoded, 'base64')
  if (
    mapBytes.byteLength > REPOSITORY_MAP_LIMIT_BYTES ||
    mapBytes.toString('base64') !== encoded
  )
    return { status: 'invalid', problem: 'oversized', count }
  // Non-UTF-8 or non-JSON bytes are a coded refusal, not a raw TypeError/SyntaxError
  let mapJson: unknown
  try {
    mapJson = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(mapBytes),
    )
  } catch {
    return { status: 'invalid', problem: 'utf8', count }
  }
  const parsed = servedMapSchema.safeParse(mapJson)
  return parsed.success
    ? { status: 'map', map: parsed.data }
    : { status: 'invalid', problem: 'schema', count }
}

/**
 * Words why a served module's inline map is unusable, for the seal's refusal.
 * @param inline - A reading that is not a map.
 * @param url - The module's address.
 * @returns The sentence, without a final period.
 * @example
 * inlineMapProblem({ status: 'invalid', problem: 'count', count: 2 }, 'http://127.0.0.1:1/a.js') // => 'http://127.0.0.1:1/a.js has 2 inline source maps, not exactly one'
 */
function inlineMapProblem(
  inline: Exclude<InlineServedMap, { status: 'map' }>,
  url: string,
): string {
  if (inline.status === 'none')
    return `${url} has no inline source map that leads back to the file: a Vite plugin or a setting of the project rewrote the file and gave none`
  if (inline.problem === 'count')
    return `${url} has ${inline.count} inline source maps, not exactly one`
  if (inline.problem === 'oversized')
    return `the inline map of ${url} is oversized or malformed`
  return inline.problem === 'utf8'
    ? `the inline source map of ${url} is not valid UTF-8 JSON`
    : `the inline map of ${url} is not a flat version 3 map`
}

/** Ends a seal with the `VITE_SEAL_FAILED` refusal that names the stop, the reason and the fix; the optional way out replaces the generic advice for a refusal that has its own. */
type Refuse = (reason: string, wayOut?: string) => never

/** The path prefix under which Vite serves a file outside the app's root by its absolute path. */
const VITE_FS_PREFIX = '/@fs/'

/** Reads a map's source entry as the absolute path of a file that exists, which is how Vite before 4.2 names a compiled file; `undefined` for any other entry. */
async function existingAbsoluteFile(
  source: string,
): Promise<string | undefined> {
  return isAbsolute(source)
    ? realpath(source).catch(() => undefined)
    : undefined
}

/**
 * Resolves one entry of a served map's `sources` to an absolute path of the package, or an absolute address for another origin; a malformed escape ends the seal through `refuse`.
 * An entry that resolves to `/@fs/<absolute path>` (a workspace library's file, served outside the app's root) is that absolute path, as the browser's debugger maps it; so is an entry that is the absolute path of a file that exists, as Vite before 4.2 writes it.
 */
export async function absoluteSourceOf(
  source: string,
  moduleUrl: string,
  packageRoot: string,
  refuse: Refuse,
): Promise<string> {
  // An entry that cannot be parsed as a URL is a refusal, not a raw TypeError
  let resolved: URL
  try {
    resolved = new URL(source, moduleUrl)
  } catch {
    return refuse(
      `the inline map of ${moduleUrl} has the source entry ${JSON.stringify(source)}, which is not a valid URL`,
    )
  }
  if (resolved.protocol === 'file:') return fileURLToPath(resolved)
  // The absolute path of a Windows file reads as an address of its own, with the drive as the protocol.
  if (resolved.origin !== new URL(moduleUrl).origin)
    return (await existingAbsoluteFile(source)) ?? resolved.href
  // A malformed escape in the entry is a refusal, not a raw URIError
  let decoded: string
  try {
    decoded = decodeURIComponent(resolved.pathname)
  } catch {
    return refuse(
      `the inline map of ${moduleUrl} has the source entry ${JSON.stringify(source)}, which is not a valid URL path`,
    )
  }
  // `/@fs/<absolute>` names the file by its absolute path; a Windows drive keeps no leading slash.
  const path = decoded.startsWith(VITE_FS_PREFIX)
    ? decoded.slice(VITE_FS_PREFIX.length - 1).replace(/^\/([A-Za-z]:\/)/, '$1')
    : join(packageRoot, ...decoded.split('/'))
  return realpath(path).catch(
    async () => (await existingAbsoluteFile(source)) ?? path,
  )
}

/** Names why a response is not a servable module; `undefined` when it is. */
function servedProblemOf(response: Response, url: string): string | undefined {
  if (
    response.status >= HTTP_REDIRECT_STATUS_MIN &&
    response.status < HTTP_REDIRECT_STATUS_END
  )
    return `${url} redirects (status ${response.status}) and Codebook follows no redirect`
  if (!response.ok) return `${url} answered status ${response.status}`
  const contentType = response.headers.get('content-type') ?? ''
  if (!/javascript/i.test(contentType))
    return `${url} is served as ${contentType || 'no content type'}, not JavaScript`
  return undefined
}

/**
 * Fetches the module the owned server serves at an address: owned origin only, no redirect, JavaScript only, body capped.
 * @param address - The served address of the stop's file.
 * @param signal - The run's cancellation.
 * @param refuse - Ends the seal with a sentence.
 * @returns The served text, unchanged.
 */
export async function fetchServedModule(
  address: ViteModuleAddress,
  signal: AbortSignal,
  refuse: Refuse,
): Promise<string> {
  const response = await fetch(address.url, {
    redirect: 'manual',
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(VITE_MODULE_FETCH_TIMEOUT_MS),
    ]),
  }).catch((error: unknown) => {
    signal.throwIfAborted()
    return refuse(
      `the server did not answer ${address.url} (${error instanceof Error ? error.name : 'error'})`,
    )
  })
  const problem = servedProblemOf(response, address.url)
  if (problem) {
    await response.body?.cancel()
    return refuse(problem)
  }
  const text = await readCappedBody(
    response,
    REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  ).catch((error: unknown) => {
    signal.throwIfAborted()
    if (
      error instanceof TypeError &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
    )
      return refuse(`${address.url} is not valid UTF-8`)
    return refuse(
      `the server stopped answering while sending ${address.url} (${error instanceof Error ? error.name : 'error'})`,
    )
  })
  if (text === undefined)
    return refuse(
      `${address.url} exceeds ${REPOSITORY_JAVASCRIPT_LIMIT_BYTES} bytes`,
    )
  return text
}

/** Proof binding a pre-verified direct plain-JS import rewrite from {@link selectViteLibraryCandidate} to the exact file and byte hashes entering {@link normalizeServedMap}. */
export type VerifiedImportRewriteProof = Readonly<{
  realPath: string
  sourceHash: string
  javascriptHash: string
}>

/** Optional launcher-verified raw-JS import-rewrite options passed into {@link normalizeServedMap}. */
type NormalizeServedMapOptions = Readonly<{
  /** Inclusive 1-based line range of the stop's citation; required when invoking `verifyImportRewrite`. */
  citationRange?: { startLine: OneBasedLine; endLine: OneBasedLine }
  /** Launcher IPC verifier for direct unbuilt plain-JS modules; omitted for packed or built modules. */
  verifyImportRewrite?: ViteImportRewriteVerifier
  /** Bound proof token from {@link selectViteLibraryCandidate} when this exact module already passed import-rewrite verification. */
  preVerifiedImportRewrite?: VerifiedImportRewriteProof
  /** Run cancellation signal forwarded so timeout conversion never hides abort. */
  signal?: AbortSignal
  /** True only for direct unpacked `.svelte` modules eligible for confirmed top-level `<style>` HMR matching. */
  allowSvelteHmr?: boolean
  /** The path the map names the stop's file by from here on, when the page loaded it in another letter case; its real path otherwise. */
  loadedPath?: string
}>

/** Tells whether a pre-verified proof token matches the exact real file, source text, and served JavaScript bytes. */
function matchesPreVerifiedProof(
  proof: VerifiedImportRewriteProof | undefined,
  realPath: string,
  sourceText: string,
  javascript: string,
): boolean {
  return (
    proof !== undefined &&
    proof.realPath === realPath &&
    proof.sourceHash === sha256(sourceText) &&
    proof.javascriptHash === sha256(javascript)
  )
}

/** Extracts the served URL path + query (without origin or fragment) from an owned module URL. */
function modulePathOfUrl(url: string): string {
  const parsed = new URL(url)
  return `${parsed.pathname}${parsed.search}`
}

/** Refuses served text that is not the file's: a stop on lines Vite itself rewrote (or a Svelte dev `<style>` moved) when `citation-line-shifted`, else a file that a plugin or an edit changed. */
function refuseRetainedSourceMismatch(
  reason: 'citation-line-shifted' | 'unverified-transform',
  address: ViteModuleAddress,
  refuse: Refuse,
): never {
  if (reason === 'citation-line-shifted') {
    const isSvelte = extname(address.realPath).toLowerCase() === '.svelte'
    refuse(
      isSvelte
        ? `the inline map of ${address.url} carries a Svelte dev <style> HMR shift on the stop's citation lines, which shifts columns on that line`
        : `Vite itself rewrote or moved the lines of the stop's citation in ${address.url} (it writes addresses into imports and puts import.meta.env and import.meta.hot before the first line) and gives no source map for that`,
      isSvelte
        ? 'Move the stop to an executable statement line outside the shifted </style> line, then start again.'
        : 'Move the stop to a statement without an import below the first line, then start again. When Vite 4 moved every line below an import written over several lines, stop in another module.',
    )
  }
  refuse(
    `Vite serves ${address.url} with source text that differs from the file: most likely a Vite plugin rewrote this file without a source map, so the executed code is not the file on disk; a file edited after the dev server transformed it gives the same result`,
    // This refusal's stop is already in a supported file, so the generic advice to move it does not apply.
    "Stop in a module the plugin leaves alone, or turn the plugin off with its own development switch, then start again; if you edited the file after the run's dev server started, save it unchanged and start again.",
  )
}

/** Verifies a non-identical `sourcesContent` entry against Vite import-rewrite or Svelte dev `<style>` HMR rules, refusing on mismatch or timeout. */
async function verifyRetainedSourceOrRefuse(params: {
  retained: string
  sourceText: string
  javascript: string
  map: { sources: readonly string[]; mappings: string }
  address: ViteModuleAddress
  refuse: Refuse
  options?: NormalizeServedMapOptions
}): Promise<void> {
  const { retained, sourceText, javascript, map, address, refuse, options } =
    params
  if (
    retained === sourceText ||
    matchesPreVerifiedProof(
      options?.preVerifiedImportRewrite,
      address.realPath,
      sourceText,
      javascript,
    )
  )
    return
  if (!options?.citationRange)
    refuseRetainedSourceMismatch('unverified-transform', address, refuse)
  const verdict = await verifyViteServedSourceMatch({
    retained,
    sourceText,
    javascript,
    sourceCount: map.sources.length,
    mappings: map.mappings,
    modulePath: modulePathOfUrl(address.url),
    realPath: address.realPath,
    citationRange: options.citationRange,
    verifyImportRewrite: options.verifyImportRewrite,
    allowSvelteHmr: options.allowSvelteHmr,
  }).catch((error: unknown) => {
    options.signal?.throwIfAborted()
    if (error instanceof WaitTimeoutError)
      return refuse(
        `verifying Vite's import rewrite for ${address.url} timed out`,
      )
    throw error
  })
  if (verdict.kind === 'mismatch')
    refuseRetainedSourceMismatch(verdict.reason, address, refuse)
}

/**
 * Reads the one inline map of a served module and normalizes it for the bundle verifier: every `sources` entry becomes an absolute path, the stop's own file appears exactly once, and its retained text equals the workspace file (or passes launcher-verified direct plain-JS import-specifier rewrite or Svelte dev `<style>` HMR matching).
 * @param javascript - The served module.
 * @param address - The served address and real path of the stop's file.
 * @param sourceText - The workspace file's text.
 * @param packageRoot - The package root.
 * @param refuse - Ends the seal with a sentence.
 * @param options - Optional citation range and launcher import-rewrite verification options.
 * @returns The normalized map as JSON text.
 */
export async function normalizeServedMap(
  javascript: string,
  address: ViteModuleAddress,
  sourceText: string,
  packageRoot: string,
  refuse: Refuse,
  options?: NormalizeServedMapOptions,
): Promise<string> {
  if (isUnsupportedSplitSfcModuleUrl(address.url))
    refuse(
      `${address.url} is a split single-file component sub-module, which Codebook does not seal`,
      'Use an inline <script> / <script setup> (JS or TS) and HTML <template> in the .svelte or .vue file, or move the stop to a separate JS/TS module.',
    )
  const inline = readInlineServedMap(javascript)
  if (inline.status !== 'map')
    return refuse(inlineMapProblem(inline, address.url))
  const { map } = inline
  const sources = await Promise.all(
    map.sources.map((entry) =>
      absoluteSourceOf(entry, address.url, packageRoot, refuse),
    ),
  )
  const matches = sources.flatMap((entry, index) =>
    entry === address.realPath ? [index] : [],
  )
  if (matches.length !== 1)
    refuse(
      `the inline map of ${address.url} does not name the stop's file exactly once`,
    )
  const retained = map.sourcesContent?.[matches[0]!]
  // Without retained text nothing proves the JavaScript came from the file on disk
  if (retained === null || retained === undefined)
    refuse(
      `the inline map of ${address.url} carries no source text for the stop's file`,
    )
  await verifyRetainedSourceOrRefuse({
    retained,
    sourceText,
    javascript,
    map,
    address,
    refuse,
    options,
  })
  return JSON.stringify({
    ...map,
    file: map.file ?? '',
    sourceRoot: '',
    sources: sources.map((entry, index) =>
      index === matches[0] ? (options?.loadedPath ?? entry) : entry,
    ),
    sourcesContent: sources.map((_, index) =>
      index === matches[0] ? sourceText : (map.sourcesContent?.[index] ?? ''),
    ),
  })
}

/**
 * Seals one declared stop from the module the owned Vite dev server serves for its file: the served bytes unchanged and their inline map normalized to absolute originals.
 *
 * Why it exists: the executed bytes are checked against these served bytes before the click, so the seal is of what the browser will run. Called by the Vite adapter's `readBundle` once per stop, after the server is ready and before the browser opens.
 * It fetches only from the owned origin, follows no redirect, caps the body, and refuses a missing, non-JavaScript, map-less or foreign module with a sentence naming the file, line and address.
 *
 * @param packageRoot - The package root.
 * @param ownedOrigin - The origin the ready server reported.
 * @param source - The declared stop's source (path, line and the hash the article accepted).
 * @param signal - Ends the read when the run is cancelled.
 * @param packageRelativePath - The stop file's path below `packageRoot`, below `packageRoot` (the adapter maps a nested app's repository-relative `source.path`; a root run passes `source.path`). Messages keep naming `source.path`.
 * @param citationEndLine - The last line of the stop's citation; its own line by default.
 * @param verifyImportRewrite - The launcher's proof for a plain JavaScript module whose imports Vite rewrote.
 * @param loadedAs - The name the page loaded the file under in another letter case ({@link moduleLoadedInOtherCase}): the module is then read from that address and named by that path, as the debugger names it.
 * @returns The bundle in the shape {@link readDevelopmentBundle} returns, with the discovery measurements.
 * @throws `VITE_SEAL_FAILED` for each refusal; a plain error when the source differs from the accepted article.
 * @example
 * const { bundle } = await readViteServedModule('/repo', 'http://127.0.0.1:3010', stop.source, signal, stop.source.path)
 */
export async function readViteServedModule(
  packageRoot: string,
  ownedOrigin: string,
  source: RepositoryConfiguration['source'],
  signal: AbortSignal,
  packageRelativePath: string,
  citationEndLine: number = source.line,
  verifyImportRewrite?: ViteImportRewriteVerifier,
  loadedAs?: LoadedModuleName,
) {
  const started = performance.now()
  const refuse: Refuse = (
    reason,
    wayOut = 'Move the stop to a JavaScript, TypeScript, .svelte, or .vue file under the package root that the entry page loads.',
  ) => {
    throw viteRefusal(
      'VITE_SEAL_FAILED',
      `Declared stop ${source.path}:${source.line} cannot be sealed: ${reason}. ${wayOut}`,
    )
  }
  const sourceText = await readRepositoryBuildText(
    packageRoot,
    join(packageRoot, packageRelativePath),
    REPOSITORY_SOURCE_LIMIT_BYTES,
    signal,
  )
  if (sha256(sourceText) !== source.hash)
    throw new Error('Selected source differs from the accepted article')
  const onDisk = await viteModuleUrl(
    packageRoot,
    packageRelativePath,
    ownedOrigin,
  ).catch((error: unknown) =>
    refuse(error instanceof Error ? error.message : String(error)),
  )
  // Vite writes the asked name into the module and its map, so each spelling has bytes of its own.
  const address = { ...onDisk, url: loadedAs?.url ?? onDisk.url }
  const sourcePath = loadedAs?.path ?? onDisk.realPath
  const javascript = await fetchServedModule(address, signal, refuse)
  const sourceMap = await normalizeServedMap(
    javascript,
    address,
    sourceText,
    packageRoot,
    refuse,
    {
      citationRange: { startLine: source.line, endLine: citationEndLine },
      verifyImportRewrite,
      allowSvelteHmr: true,
      signal,
      loadedPath: loadedAs?.path,
    },
  )
  const bundle: BundleSource = {
    sourcePath,
    mapSource: sourcePath,
    scriptUrl: address.url,
    source: sourceText,
    javascript,
    sourceMap,
    chunkPath: '',
    chunkHash: sha256(javascript),
    strictCommentPositions: true,
  }
  return {
    bundle,
    discovery: {
      readBytes: Buffer.byteLength(javascript),
      durationMs: performance.now() - started,
      candidates: [address.url],
      manifestHash: sha256(javascript),
    },
  }
}
