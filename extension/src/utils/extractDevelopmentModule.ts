import {
  REPOSITORY_DISCOVERY_TIMEOUT_MS,
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  REPOSITORY_MAP_LIMIT_BYTES,
} from '../constants'
import { mapSchema, type BundleSource } from '../repositoryBundle'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { sameScriptUrl } from './sameScriptUrl'

/** Extracts JSON string payloads without executing webpack code for pre-input acquisition by {@link readDevelopmentBundle}. @example extractDevelopmentModule(chunk, sourcePath, source, chunkPath, scriptUrl) */
export function extractDevelopmentModule(
  chunk: string,
  sourcePath: string,
  source: string,
  chunkPath: string,
  scriptUrl: string,
  deadline = performance.now() + REPOSITORY_DISCOVERY_TIMEOUT_MS,
): BundleSource | undefined {
  return selectEvaluatedModule(
    evaluatedModuleTexts(chunk, deadline, [scriptUrl]),
    { sourcePath, source, chunkPath, chunkHash: sha256(chunk) },
    scriptUrl,
    deadline,
  )
}

/**
 * Decodes the webpack eval literals of a built chunk into the module texts they would evaluate, without executing any of it.
 *
 * Why the wanted addresses: a page that imports an editor or a formatter has a chunk of 50 MB and more, in which each module stands twice, as code and in its map; only the one that is looked for is worth decoding.
 * Called by {@link extractDevelopmentModule} for one stop, by {@link readDevelopmentBundle} for the two server layers, and by {@link readNextChunkModules}, which keeps a Pages chunk's decoded modules for every stop of a run.
 * @param chunk - The built chunk's text, read within its limit.
 * @param deadline - The `performance.now()` time after which decoding stops.
 * @param scriptUrls - The addresses of the modules that are wanted; every module without it.
 * @returns The module texts, in chunk order (lazily, as a generator).
 * @throws When a literal is no JSON string, or the deadline passes.
 * @example
 * [...evaluatedModuleTexts('eval("work();");', performance.now() + 1000)] // => ['work();']
 */
export function* evaluatedModuleTexts(
  chunk: string,
  deadline: number,
  scriptUrls?: readonly string[],
): Generator<string> {
  // Scan the two webpack eval literal forms without recursive regexp matching on large chunks.
  for (const literal of webpackEvalLiterals(chunk)) {
    if (performance.now() >= deadline)
      throw new Error('Module discovery deadline exceeded')
    if (!scriptUrls || namesOneOf(literal, scriptUrls))
      yield JSON.parse(literal)
  }
}

/** An address that a module names, in the JSON string that holds the module: up to the escaped end of the line. */
const ESCAPED_SOURCE_URL = /\/\/# sourceURL=((?:[^\\"]|\\[^n])*)/g

/** Says whether the module in a literal names one of the addresses, without decoding the module. Called by {@link evaluatedModuleTexts}; {@link bundleOfEvaluatedModule} judges the decoded text. @example namesOneOf('"work();\\n//# sourceURL=webpack-internal:///./a.ts\\n"', ['webpack-internal:///./a.ts']) // => true */
function namesOneOf(literal: string, scriptUrls: readonly string[]): boolean {
  return [...literal.matchAll(ESCAPED_SOURCE_URL)].some(([, escaped]) => {
    // Next writes this placeholder into every module.
    if (escaped === '[module]') return false
    const address: string = JSON.parse(`"${escaped}"`)
    return scriptUrls.some((scriptUrl) => sameScriptUrl(scriptUrl, address))
  })
}

/** The error {@link selectEvaluatedModule} throws when one chunk holds the address twice; callers match on this class, not on the message. */
export class AmbiguousEvaluatedModuleError extends Error {
  constructor() {
    super('Ambiguous evaluated module')
    this.name = 'AmbiguousEvaluatedModuleError'
  }
}

/**
 * Picks the one evaluated module that carries a script address, as the sealed bundle of a cited original.
 * Called by {@link extractDevelopmentModule} and by the Pages readers ({@link readPagesDevelopmentBundle}, {@link readNextServerOnlyReason}) over a chunk's decoded modules.
 * @param moduleTexts - The decoded modules of one chunk ({@link evaluatedModuleTexts}).
 * @param identity - The cited original and the chunk the modules came from, as {@link bundleOfEvaluatedModule} takes it.
 * @param scriptUrl - The script address the module must carry as its effective `sourceURL`.
 * @param deadline - The `performance.now()` time after which the search stops.
 * @returns The sealed bundle, or `undefined` when no module of the chunk carries the address.
 * @throws When two modules carry the address, a module's identity or map is malformed, or the deadline passes.
 * @example
 * selectEvaluatedModule(texts, { sourcePath, source, chunkPath, chunkHash }, 'webpack-internal:///(pages-dir-browser)/./src/pages/index.tsx', deadline)?.scriptUrl
 * // => 'webpack-internal:///(pages-dir-browser)/./src/pages/index.tsx'
 */
export function selectEvaluatedModule(
  moduleTexts: Iterable<string>,
  identity: Pick<
    BundleSource,
    'sourcePath' | 'source' | 'chunkPath' | 'chunkHash'
  >,
  scriptUrl: string,
  deadline: number,
): BundleSource | undefined {
  const candidates: BundleSource[] = []
  for (const javascript of moduleTexts) {
    if (performance.now() >= deadline)
      throw new Error('Module discovery deadline exceeded')
    const bundle = bundleOfEvaluatedModule(javascript, identity, scriptUrl)
    if (bundle) candidates.push(bundle)
  }
  if (performance.now() >= deadline)
    throw new Error('Module discovery deadline exceeded')
  if (candidates.length > 1) throw new AmbiguousEvaluatedModuleError()
  return candidates[0]
}

/**
 * Reads one evaluated webpack module's text (its code, `sourceURL` and inline source map) as a sealed bundle of a cited original, for {@link extractDevelopmentModule} (each eval literal of a built chunk) and {@link ConfiguredBrowserRun}'s sealing of a runtime instance (the text a runtime reports for a script it parsed).
 * A loader that wraps the file (`@sentry/nextjs`) leaves the map of its own step in the text; webpack writes the map of the evaluated text after it, so the last map is read ({@link lastInlineSourceMapOf}).
 * An instance of another webpack layer of a declared stop's module is accepted only as the same original: its inline map must name the exact source path, and the caller's verifier ({@link createBundleVerifier}) refuses a map whose retained original differs from the frozen text. Its generated code may differ from the sealed instance's, which is why it carries its own map; pass the stop's sealed bundle as `identity` and the announced address as `scriptUrl`.
 * @param javascript - The evaluated module text.
 * @param identity - The cited original and the chunk it was acquired from, kept as the bundle's identity: `sourcePath` is the original's absolute path, `source` its frozen text, `chunkPath` the built chunk and `chunkHash` that chunk's SHA-256. One object typed from {@link BundleSource}, so a caller cannot swap the four strings.
 * @param scriptUrl - The script address the module must carry as its effective `sourceURL`.
 * @returns The bundle, or `undefined` when the module carries another script address.
 * @throws When the module's script identity is ambiguous, its last inline map is missing, malformed or over its byte limit, or that map does not name the exact original.
 * @example
 * ```ts
 * bundleOfEvaluatedModule(text, { sourcePath: '/repo/auth.ts', source, chunkPath, chunkHash }, 'webpack-internal:///(middleware)/./auth.ts')
 * ```
 */
export function bundleOfEvaluatedModule(
  javascript: string,
  identity: Pick<
    BundleSource,
    'sourcePath' | 'source' | 'chunkPath' | 'chunkHash'
  >,
  scriptUrl: string,
): BundleSource | undefined {
  const { sourcePath, source, chunkPath, chunkHash } = identity
  const urls = [...javascript.matchAll(/^\/\/# sourceURL=(.+)$/gm)]
  if (!urls.some((url) => sameScriptUrl(scriptUrl, url[1]!))) return undefined
  if (Buffer.byteLength(javascript) > REPOSITORY_JAVASCRIPT_LIMIT_BYTES)
    throw new Error('Selected JavaScript module exceeds byte limit')
  // Next webpack emits a non-identifying placeholder before the effective final script URL.
  if (
    !sameScriptUrl(scriptUrl, urls.at(-1)![1]!) ||
    urls.slice(0, -1).some((url) => url[1] !== '[module]')
  )
    throw new Error('Module has ambiguous script identity')
  return {
    sourcePath,
    source,
    sourceMap: mapNamingOriginal(
      lastInlineSourceMapOf(javascript),
      sourcePath,
      scriptUrl,
    ),
    javascript,
    mapSource: sourcePath,
    scriptUrl,
    chunkPath,
    chunkHash,
  }
}

/**
 * Gives a module's inline map with the cited original named by its absolute path.
 *
 * Why it exists: Next names an original in its maps by absolute path since version 15; before, by webpack's own address of the module (`webpack://my-app/./app/page.tsx?1a2b`: a namespace, the module's path and a hash). The address in the map is the original only when it names the very module the script address names. Called by {@link bundleOfEvaluatedModule}, so everything after it reads one form.
 * @param inlineMap - The map's JSON text as the module carries it.
 * @param sourcePath - The original's absolute path.
 * @param scriptUrl - The module's script address, e.g. `webpack-internal:///(rsc)/./app/page.tsx`.
 * @returns The text unchanged when it names the path; else the map with that one source renamed.
 * @throws When the map names the original in neither form, or is malformed.
 * @example mapNamingOriginal('{"version":3,"sources":["webpack://my-app/./app/page.tsx?1a2b"],…}', '/repo/app/page.tsx', 'webpack-internal:///(rsc)/./app/page.tsx') // => '{"version":3,"sources":["/repo/app/page.tsx"],…}'
 */
function mapNamingOriginal(
  inlineMap: string,
  sourcePath: string,
  scriptUrl: string,
): string {
  const map = mapSchema.parse(JSON.parse(inlineMap))
  if (map.sources.includes(sourcePath)) return inlineMap
  const modulePath =
    /^webpack-internal:\/\/\/(?:\([^)/]*\)\/)?(\.{1,2}\/.+)$/.exec(
      scriptUrl,
    )?.[1]
  const named = map.sources.findIndex(
    (source) =>
      modulePath !== undefined &&
      source.startsWith('webpack://') &&
      source.replace(/\?[^?/]*$/, '').endsWith(`/${modulePath}`),
  )
  if (named < 0)
    throw new Error('Selected module does not name the exact original')
  return JSON.stringify({
    ...map,
    sources: map.sources.map((source, index) =>
      index === named ? sourcePath : source,
    ),
  })
}

/** An inline source map as webpack, Vite and tsx write it, on a line of its own; group 1 is the encoded map. */
const INLINE_MAP_PATTERN =
  /^\/\/# sourceMappingURL=data:application\/json(?:;charset=utf-8)?;base64,([A-Za-z\d+/=]+)$/gm

/** Every source map comment, whatever map it names and whether or not it can be read. */
const MAP_COMMENT_PATTERN = /^[ \t]*\/[/*][#@][ \t]*sourceMappingURL=/gm

/**
 * Decodes the one inline source map of an evaluated module.
 *
 * Why it exists: the App Router library seal ({@link sealAppLibraryStop}) and the seals of Node's and Vite's modules ({@link bundleOfExecutedNodeModule}, {@link bundleOfViteServerModule}) read a module's own map, and there a second map says that something else rewrote the text.
 * @param javascript - The evaluated module text.
 * @returns The map's JSON text.
 * @throws When the module has no inline map or several, the map exceeds its byte limit or its encoding is malformed.
 * @example inlineSourceMapOf(moduleText) // => '{"version":3,…}'
 */
export function inlineSourceMapOf(javascript: string): string {
  const encodedMaps = [...javascript.matchAll(INLINE_MAP_PATTERN)]
  if (encodedMaps.length !== 1)
    throw new Error('Module has missing or ambiguous inline maps')
  return decodeInlineMap(encodedMaps[0]![1]!)
}

/**
 * Decodes the last inline source map of an evaluated webpack module: the one that belongs to the evaluated text.
 *
 * Why it exists: `@sentry/nextjs` wraps a page's module and leaves the map of that step as a comment in the text; webpack then writes its own map after it, and a runtime reads the last one too. Called by {@link bundleOfEvaluatedModule}, whose verifier refuses a map that keeps another text of the file.
 * @param javascript - The evaluated module text.
 * @returns The map's JSON text.
 * @throws When the text holds no inline map, when another source map comment follows the last one that can be read (an earlier map never stands in for it), when the map exceeds its byte limit or when its encoding is malformed.
 * @example lastInlineSourceMapOf(`${wrappedText}\n//# sourceMappingURL=data:…A\n//# sourceURL=[module]\n//# sourceMappingURL=data:…B\n`) // => the text of map B
 */
function lastInlineSourceMapOf(javascript: string): string {
  const lastMap = [...javascript.matchAll(INLINE_MAP_PATTERN)].at(-1)
  const lastComment = [...javascript.matchAll(MAP_COMMENT_PATTERN)].at(-1)
  if (!lastMap || !lastComment || lastComment.index > lastMap.index)
    throw new Error('Module has a missing or malformed last inline map')
  return decodeInlineMap(lastMap[1]!)
}

/** Decodes the base64 text of an inline map within its byte limit, for {@link inlineSourceMapOf} and {@link lastInlineSourceMapOf}. @example decodeInlineMap('e30=') // => '{}' */
function decodeInlineMap(encodedMap: string): string {
  const mapBytes = Buffer.from(encodedMap, 'base64')
  if (mapBytes.byteLength > REPOSITORY_MAP_LIMIT_BYTES)
    throw new Error('Inline map exceeds byte limit')
  if (mapBytes.toString('base64') !== encodedMap)
    throw new Error('Inline map encoding is malformed')
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    mapBytes,
  )
}

/** Finds the quote that ends a string literal: the first one with an even number of backslashes before it. Called by {@link webpackEvalLiterals}. @example endOfLiteral('"a\\"b" + c', 1) // => 5 */
function endOfLiteral(chunk: string, from: number): number {
  for (
    let end = chunk.indexOf('"', from);
    end !== -1;
    end = chunk.indexOf('"', end + 1)
  ) {
    let backslashes = 0
    while (chunk[end - 1 - backslashes] === '\\') backslashes++
    if (backslashes % 2 === 0) return end
  }
  return -1
}

/** Scans large webpack chunks for {@link evaluatedModuleTexts} without executing payloads or recursive regexp matching. @example [...webpackEvalLiterals('eval("work()");')] // => ['"work()"'] */
function* webpackEvalLiterals(chunk: string): Generator<string> {
  const trustedTypesPrefix = '__webpack_require__.ts('
  let offset = 0
  while ((offset = chunk.indexOf('eval(', offset)) !== -1) {
    offset += 5
    const trustedTypes = chunk.startsWith(trustedTypesPrefix, offset)
    if (trustedTypes) offset += trustedTypesPrefix.length
    if (chunk[offset] !== '"') continue
    const start = offset,
      end = endOfLiteral(chunk, start + 1)
    // Nothing after a string without an end can be a module.
    if (end === -1) return
    offset = end + 1
    if (chunk[offset] !== ')' || (trustedTypes && chunk[offset + 1] !== ')'))
      continue
    yield chunk.slice(start, offset)
    offset += trustedTypes ? 2 : 1
  }
}
