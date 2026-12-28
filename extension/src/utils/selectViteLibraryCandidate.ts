import { extname } from 'node:path'

import {
  VITE_LIBRARY_READ_CONCURRENCY_COUNT,
  VITE_LIBRARY_WALK_DEADLINE_MS,
  VITE_RAW_JS_EXTENSIONS,
} from '../constants'
import type { OneBasedLine } from '../domainTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { ViteLibraryBuildUnmappedCause } from '../viteLibraryRefusals'

import { ownedModuleUrl } from './ownedModuleUrl'
import {
  absoluteSourceOf,
  readInlineServedMap,
  type VerifiedImportRewriteProof,
} from './readViteServedModule'
import { isUnsupportedSplitSfcModuleUrl } from './sfcServedModuleUrl'
import { sourceMapMappedPositions } from './sourceMapMappedPositions'
import { nonCacheViteQueryPairs } from './stripViteCacheQuery'
import { verifyViteServedSourceMatch } from './verifyViteServedSourceMatch'
import type { ViteLibraryModules } from './viteLibraryModules'
import type { ViteImportRewriteVerifier } from './viteModuleTransformEvidence'

/** Where Codebook gets the modules of one library for one page generation: the launcher's list of served module addresses and the served text of each. */
export type ViteLibraryModuleSource = Readonly<{
  /** The walk's answer (memoized per page generation by the caller). */
  list: () => Promise<ViteLibraryModules>
  /** The served text of one listed address; the caller fetches it from the owned origin only. */
  read: (modulePath: string) => Promise<string>
}>

/** The stop a library module must carry: its real file, the checked-out text and the lines that may bind. */
type ViteLibraryStopFile = Readonly<{
  /** The stop file's real (symlink-free) absolute path. */
  realPath: string
  /** The checked-out file's text. */
  text: string
  /** The one-based declared stop line. */
  line: OneBasedLine
  /** The one-based last line of the stop's citation. */
  citationEndLine: number
}>

/** Why the library's modules cannot give exactly one sealed module for a stop: the `details` the refusal carries. */
export type ViteLibraryRefusalFacts =
  | {
      reason: 'library-build-unmapped'
      cause: Exclude<ViteLibraryBuildUnmappedCause, 'lazy-import'>
    }
  | { reason: 'library-build-stale' }
  | { reason: 'library-not-in-build'; candidates: string[] }

/** The outcome of {@link selectViteLibraryCandidate}. */
export type ViteLibrarySelection =
  | {
      kind: 'selected'
      modulePath: string
      javascript: string
      /** Bound proof token when the selected direct raw-JS library module was already verified as changed by Vite's own import analysis alone, so {@link normalizeServedMap} need not repeat the IPC check. */
      verifiedImportRewrite?: VerifiedImportRewriteProof
      /** True when the selected direct unpacked `.svelte` library module matched via confirmed top-level `<style>` HMR insertion. */
      verifiedSvelteHmr?: boolean
    }
  | { kind: 'refused'; facts: ViteLibraryRefusalFacts }

/** What one listed module says about the stop file. */
type ModuleReading = {
  modulePath: string
  javascript: string
  /** `none`: no inline map; `malformed`: a map that cannot be read; `read`: a map with its named entries. */
  state: 'none' | 'malformed' | 'read'
  /** How many entries of the map's `sources` resolve to the stop file. */
  namedCount: number
  /** Whether a named entry carries no `sourcesContent`. */
  lacksContent: boolean
  /** Whether a named entry's `sourcesContent` differs from the checked-out file for a built or packed module. */
  differsFromDisk: boolean
  /** Whether a direct raw-JS or unpacked SFC module (whose served real file equals the stop file) had an unverified source transformation or split SFC sub-module form. */
  unverifiedDirectTransform: boolean
  /** Whether the module passed through launcher-verified ESM import-specifier rewrite matching. */
  verifiedImportRewrite: boolean
  /** Whether the module passed through confirmed top-level `.svelte` `<style>` HMR matching. */
  verifiedSvelteHmr: boolean
  /** Whether the map has a segment for the declared line or a later line of the citation (also true when the scan could not read the whole map). */
  mapsLine: boolean
}

/** Thrown by the source resolver when a map entry is not a URL path; the module's map then counts as malformed. */
class MalformedMapEntry extends Error {}

/** Resolves the served module path itself to a real filesystem path; returns `undefined` when it is not a direct local file URL. */
async function resolveDirectServedFile(
  modulePath: string,
  moduleUrl: string,
  appRoot: string,
): Promise<string | undefined> {
  try {
    return await absoluteSourceOf(modulePath, moduleUrl, appRoot, () => {
      throw new MalformedMapEntry()
    })
  } catch (error) {
    if (error instanceof MalformedMapEntry) return undefined
    throw error
  }
}

/** Tells whether a served library module is a direct unbuilt plain-JS file matching `stopRealPath` with a launcher verifier available. */
function isDirectRawJsLibraryModule(
  servedRealPath: string | undefined,
  stopRealPath: string,
  verifyImportRewrite: ViteImportRewriteVerifier | undefined,
): boolean {
  return (
    servedRealPath === stopRealPath &&
    VITE_RAW_JS_EXTENSIONS.includes(extname(stopRealPath).toLowerCase()) &&
    verifyImportRewrite !== undefined
  )
}

/** Tells whether a served library module is a direct unpacked `.svelte` file eligible for confirmed top-level `<style>` HMR matching. */
function isDirectSvelteLibraryModule(
  servedRealPath: string | undefined,
  stopRealPath: string,
  allowDirectSvelteHmr: boolean | undefined,
): boolean {
  return (
    Boolean(allowDirectSvelteHmr) &&
    servedRealPath === stopRealPath &&
    extname(stopRealPath).toLowerCase() === '.svelte'
  )
}

/** Evaluates retained source equality (with optional direct raw-JS import-rewrite or direct unpacked `.svelte` HMR fallback) for all entries of one served module naming `stop.realPath`. */
async function evaluateNamedContents(request: {
  named: readonly number[]
  map: {
    sources: readonly string[]
    sourcesContent?: readonly (string | null)[]
    mappings: string
  }
  modulePath: string
  moduleUrl: string
  javascript: string
  stop: ViteLibraryStopFile
  appRoot: string
  verifyImportRewrite?: ViteImportRewriteVerifier
  allowDirectSvelteHmr?: boolean
}): Promise<{
  differsFromDisk: boolean
  unverifiedDirectTransform: boolean
  verifiedImportRewrite: boolean
  verifiedSvelteHmr: boolean
}> {
  const { named, map, stop } = request
  // Reject split or transformed SFC sub-modules (`?vue&type=script&lang.tsx`, `?svelte&type=style`, etc.) BEFORE the exact-content shortcut so split script modules never qualify via the library route.
  if (isUnsupportedSplitSfcModuleUrl(request.modulePath))
    return {
      differsFromDisk: false,
      unverifiedDirectTransform: true,
      verifiedImportRewrite: false,
      verifiedSvelteHmr: false,
    }
  const mismatchIndices = named.filter(
    (index) => map.sourcesContent?.[index] !== stop.text,
  )
  if (mismatchIndices.length === 0)
    return {
      differsFromDisk: false,
      unverifiedDirectTransform: false,
      verifiedImportRewrite: false,
      verifiedSvelteHmr: false,
    }
  const servedRealPath = await resolveDirectServedFile(
    request.modulePath,
    request.moduleUrl,
    request.appRoot,
  )
  const directRawJs = isDirectRawJsLibraryModule(
    servedRealPath,
    stop.realPath,
    request.verifyImportRewrite,
  )
  const directSvelte = isDirectSvelteLibraryModule(
    servedRealPath,
    stop.realPath,
    request.allowDirectSvelteHmr,
  )
  // Only a direct unbuilt plain-JS module or an unpacked direct `.svelte` module leaves the stale-build path; built dist/ files, packed libraries, and unbuilt TS/JSX/Vue stay `library-build-stale`.
  if (!directRawJs && !directSvelte)
    return {
      differsFromDisk: true,
      unverifiedDirectTransform: false,
      verifiedImportRewrite: false,
      verifiedSvelteHmr: false,
    }
  return evaluateDirectLibraryTransform(request, directRawJs, directSvelte)
}

/** Maps a direct-module source-match result into the content-verdict flags for `ModuleReading`. */
function contentVerdictOfDirectMatch(
  kind:
    'exact' | 'verified-import-rewrite' | 'verified-svelte-hmr' | 'mismatch',
): {
  differsFromDisk: boolean
  unverifiedDirectTransform: boolean
  verifiedImportRewrite: boolean
  verifiedSvelteHmr: boolean
} {
  return {
    differsFromDisk: false,
    unverifiedDirectTransform: kind === 'mismatch',
    verifiedImportRewrite: kind === 'verified-import-rewrite',
    verifiedSvelteHmr: kind === 'verified-svelte-hmr',
  }
}

/** Verifies whether a direct unpacked library module's retained source matches disk through import-rewrite or Svelte dev `<style>` HMR verification. */
async function evaluateDirectLibraryTransform(
  request: {
    named: readonly number[]
    map: {
      sources: readonly string[]
      sourcesContent?: readonly (string | null)[]
      mappings: string
    }
    modulePath: string
    javascript: string
    stop: ViteLibraryStopFile
    verifyImportRewrite?: ViteImportRewriteVerifier
  },
  directRawJs: boolean,
  directSvelte: boolean,
) {
  const { named, map, stop } = request
  // Query variants (`?raw`, `?url`, `?worker`) on a direct module are transformed by Vite rather than stale builds: refuse as `unverified-transform` without invoking IPC or advising a rebuild.
  const retained =
    named.length === 1 &&
    nonCacheViteQueryPairs(request.modulePath).length === 0
      ? map.sourcesContent?.[named[0]!]
      : undefined
  if (typeof retained !== 'string')
    return contentVerdictOfDirectMatch('mismatch')
  const match = await verifyViteServedSourceMatch({
    retained,
    sourceText: stop.text,
    javascript: request.javascript,
    sourceCount: map.sources.length,
    mappings: map.mappings,
    modulePath: request.modulePath,
    realPath: stop.realPath,
    citationRange: { startLine: stop.line, endLine: stop.citationEndLine },
    verifyImportRewrite: directRawJs ? request.verifyImportRewrite : undefined,
    allowSvelteHmr: directSvelte,
  })
  return contentVerdictOfDirectMatch(match.kind)
}

/**
 * Reads one served library module's inline map and what it says about the stop file.
 *
 * Why it exists: the choice among a library's served modules needs, per module, whether its map names the stop file, with which text, and whether it maps the stop's lines. Called by {@link selectViteLibraryCandidate} for every listed module.
 * @param modulePath - The module's served path, as the walk listed it.
 * @param moduleUrl - The module's absolute address on the owned origin; map entries resolve against it.
 * @param javascript - The served text.
 * @param stop - The stop file.
 * @param appRoot - The Vite app's root, which a root-relative map entry resolves below.
 * @param verifyImportRewrite - Optional launcher IPC verifier for direct plain-JS workspace libraries.
 * @returns The reading.
 * @example
 * await readLibraryModule('/@fs/r/packages/core/dist/esm/a.js', 'http://127.0.0.1:4321/@fs/r/packages/core/dist/esm/a.js', text, stop, '/r/examples/app')
 */
async function readLibraryModule(
  modulePath: string,
  moduleUrl: string,
  javascript: string,
  stop: ViteLibraryStopFile,
  appRoot: string,
  verifyImportRewrite?: ViteImportRewriteVerifier,
  allowDirectSvelteHmr?: boolean,
): Promise<ModuleReading> {
  const base = {
    modulePath,
    javascript,
    namedCount: 0,
    lacksContent: false,
    differsFromDisk: false,
    unverifiedDirectTransform: false,
    verifiedImportRewrite: false,
    verifiedSvelteHmr: false,
    mapsLine: false,
  }
  const inline = readInlineServedMap(javascript)
  if (inline.status === 'none') return { ...base, state: 'none' }
  if (inline.status === 'invalid') return { ...base, state: 'malformed' }
  const { map } = inline
  try {
    const sources = await Promise.all(
      map.sources.map((entry) =>
        absoluteSourceOf(entry, moduleUrl, appRoot, () => {
          throw new MalformedMapEntry()
        }),
      ),
    )
    const named = sources.flatMap((entry, index) =>
      entry === stop.realPath ? [index] : [],
    )
    const lacksContent = named.some(
      (index) =>
        map.sourcesContent?.[index] === null ||
        map.sourcesContent?.[index] === undefined,
    )
    const contentVerdict =
      named.length > 0 && !lacksContent
        ? await evaluateNamedContents({
            named,
            map,
            modulePath,
            moduleUrl,
            javascript,
            stop,
            appRoot,
            verifyImportRewrite,
            allowDirectSvelteHmr,
          })
        : {
            differsFromDisk: false,
            unverifiedDirectTransform: false,
            verifiedImportRewrite: false,
            verifiedSvelteHmr: false,
          }
    return {
      ...base,
      state: 'read',
      namedCount: named.length,
      lacksContent,
      ...contentVerdict,
      mapsLine: named.some((index) =>
        mapsDeclaredLine(map.mappings, index, stop),
      ),
    }
  } catch (error) {
    if (error instanceof MalformedMapEntry)
      return { ...base, state: 'malformed' }
    throw error
  }
}

/** Tells whether a map has a segment for the declared line or a later line of the citation; a scan that could not read the whole map cannot prove the absence, so it counts as mapped. */
function mapsDeclaredLine(
  mappings: string,
  sourceIndex: number,
  stop: ViteLibraryStopFile,
): boolean {
  try {
    const scan = sourceMapMappedPositions(
      mappings,
      sourceIndex,
      stop.line,
      stop.citationEndLine,
    )
    return scan.positions.length > 0 || !scan.complete
  } catch {
    // A mapping that cannot be decoded is not a usable segment.
    return false
  }
}

/** Builds a `library-build-unmapped` refusal with the given cause. */
function unmappedLibrary(
  cause: Exclude<ViteLibraryBuildUnmappedCause, 'lazy-import'>,
): ViteLibrarySelection {
  return { kind: 'refused', facts: { reason: 'library-build-unmapped', cause } }
}

/** Applies rows 7 to 10 of the decision table to the modules whose maps name the stop file. */
function judgeNamedReadings(
  named: readonly ModuleReading[],
): ViteLibrarySelection | { kind: 'candidate'; reading: ModuleReading } {
  // Row 7: a map names the file without its text.
  if (named.some((reading) => reading.lacksContent))
    return unmappedLibrary('no-content')
  // Row 8: a built or packed map carries other text than the file on disk.
  if (named.some((reading) => reading.differsFromDisk))
    return { kind: 'refused', facts: { reason: 'library-build-stale' } }
  // Row 8b: a direct unbuilt raw-JS or unpacked SFC file had an unverified Vite transformation, split SFC sub-module, or citation-line import/HMR shift.
  if (named.some((reading) => reading.unverifiedDirectTransform))
    return unmappedLibrary('unverified-transform')
  const candidates = named.filter((reading) => reading.mapsLine)
  // Row 9: one map names the file twice, or several modules map the line.
  if (named.some((reading) => reading.namedCount > 1) || candidates.length > 1)
    return notInBuild(
      (candidates.length > 1 ? candidates : named).map(
        (reading) => reading.modulePath,
      ),
    )
  // Row 10: the maps name the file but none maps the line.
  if (candidates.length === 0) return unmappedLibrary('no-line')
  return { kind: 'candidate', reading: candidates[0]! }
}

/**
 * Applies rows 4 to 10 of the decision table to the readings of the library's served modules, in order; the first row that holds is the refusal.
 * @param readings - One reading per listed module.
 * @returns The refusal facts, or the single candidate reading.
 * @example
 * judgeReadings([]) // => { kind: 'refused', facts: { reason: 'library-build-unmapped', cause: 'no-map' } }
 */
function judgeReadings(
  readings: readonly ModuleReading[],
): ViteLibrarySelection | { kind: 'candidate'; reading: ModuleReading } {
  // Row 4: no listed module has an inline map.
  if (readings.every((reading) => reading.state === 'none'))
    return unmappedLibrary('no-map')
  // Row 5: some map cannot be read.
  if (readings.some((reading) => reading.state === 'malformed'))
    return unmappedLibrary('malformed')
  const named = readings.filter((reading) => reading.namedCount > 0)
  // Row 6: no map names the stop file.
  if (named.length === 0) return unmappedLibrary('no-map')
  return judgeNamedReadings(named)
}

/** Tells whether the readings hold no module with the stop's file and line, which a longer walk could still find. Called by {@link selectViteLibraryCandidate}. @example isStopLineMissing(judgeReadings([])) // => true */
function isStopLineMissing(judged: ReturnType<typeof judgeReadings>): boolean {
  return (
    judged.kind === 'refused' &&
    judged.facts.reason === 'library-build-unmapped' &&
    (judged.facts.cause === 'no-map' || judged.facts.cause === 'no-line')
  )
}

/** Builds the row 9 refusal for the given module addresses. */
function notInBuild(candidates: string[]): ViteLibrarySelection {
  return {
    kind: 'refused',
    facts: { reason: 'library-not-in-build', candidates },
  }
}

/**
 * Reads every listed module through `readOne`, a few at a time, in the listed order, and gives up when one total deadline passes.
 *
 * Why it exists: each module fetch has its own timeout, so many of them one after another could take minutes before a refusal; all reads of one selection share one bound. Called by {@link selectViteLibraryCandidate}.
 * @param modules - The listed modules: each path on the owned server with its absolute address.
 * @param deadlineMs - The total time allowed.
 * @param readOne - Reads one module.
 * @returns The readings in listed order, or `undefined` when the deadline passed first.
 * @throws The first failure of a read.
 * @example
 * await readAllWithin([{ modulePath: '/a.js', url: 'http://127.0.0.1:4321/a.js' }], 15_000, readOne) // => [reading]
 */
async function readAllWithin(
  modules: readonly { modulePath: string; url: string }[],
  deadlineMs: number,
  readOne: (module: {
    modulePath: string
    url: string
  }) => Promise<ModuleReading>,
): Promise<ModuleReading[] | undefined> {
  const readings: ModuleReading[] = []
  let next = 0
  // Aborted by the deadline or by the first failed read.
  const stopReading = new AbortController()
  // Each worker takes the next unread module until none is left or reading was stopped.
  const worker = async (): Promise<void> => {
    while (!stopReading.signal.aborted && next < modules.length) {
      const index = next++
      try {
        readings[index] = await readOne(modules[index]!)
      } catch (error) {
        // The first failure ends the other workers' remaining reads; the race already rejects with this error.
        stopReading.abort()
        throw error
      }
    }
  }
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<'deadline'>((resolve) => {
    timer = setTimeout(() => {
      stopReading.abort()
      resolve('deadline')
    }, deadlineMs)
  })
  try {
    const finished = Promise.all(
      Array.from(
        {
          length: Math.min(VITE_LIBRARY_READ_CONCURRENCY_COUNT, modules.length),
        },
        worker,
      ),
    ).then(() => 'done' as const)
    return (await Promise.race([finished, deadline])) === 'deadline'
      ? undefined
      : readings
  } finally {
    clearTimeout(timer)
  }
}

/** Says why the page has no module of the library: Vite bundled the library into a dependency of its own, or the page reaches none. Called by {@link selectViteLibraryCandidate} for a walk that saw the whole graph. */
function noModuleRefusal(isPrebundled: boolean): ViteLibrarySelection {
  return isPrebundled
    ? {
        kind: 'refused',
        facts: { reason: 'library-build-unmapped', cause: 'prebundled' },
      }
    : notInBuild([])
}

/**
 * Chooses the one served module of a workspace library that a nested Vite app's page loads and whose inline map names the stop file, or says why there is none.
 *
 * Why it exists: Vite serves a library's built module with the build's own map folded in, so the module the browser runs for a library line is found by its map, not by its address. Called by {@link sealViteLibraryStop} once per library stop, after the launcher's walk listed the library's modules.
 * @param request - `source` (the walk and the served texts), `stop` (the file), `ownedOrigin` (the addresses' origin) and `appRoot` (the Vite app's root).
 * @returns `selected` with the module's served path and text when exactly one module's map names the stop file and maps its line; `refused` with the facts of the first table row that holds.
 * @throws When the walk or a module read fails (the caller words it).
 * @example
 * const result = await selectViteLibraryCandidate({ source, stop, ownedOrigin: 'http://127.0.0.1:4321', appRoot })
 * result.kind // => 'selected'
 */
export async function selectViteLibraryCandidate(request: {
  source: ViteLibraryModuleSource
  stop: ViteLibraryStopFile
  ownedOrigin: string
  appRoot: string
  /** The total time for all module reads of this selection; defaults to {@link VITE_LIBRARY_WALK_DEADLINE_MS}. */
  deadlineMs?: number
  /** Launcher IPC verifier for direct unbuilt raw-JS workspace library files; omitted for packed library runs. */
  verifyImportRewrite?: ViteImportRewriteVerifier
  /** True only for unpacked workspace libraries eligible for direct `.svelte` dev `<style>` HMR matching; false/omitted for packed libraries. */
  allowDirectSvelteHmr?: boolean
}): Promise<ViteLibrarySelection> {
  const walk = await request.source.list()
  // Row 2: the walk ended at a bound, so what is not in the list may still be served. What is in it is judged all the same.
  const cut =
    walk.bound === undefined
      ? undefined
      : unmappedLibrary(walk.bound === 'deadline' ? 'deadline' : 'bound')
  // A listed path that is not a path on the owned server is no library module.
  const modules = walk.modules.flatMap((modulePath) => {
    const url = ownedModuleUrl(request.ownedOrigin, modulePath)
    return url === undefined ? [] : [{ modulePath, url }]
  })
  if (modules.length === 0) return cut ?? noModuleRefusal(walk.optimizedLibrary)
  const readings = await readAllWithin(
    modules,
    request.deadlineMs ?? VITE_LIBRARY_WALK_DEADLINE_MS,
    async ({ modulePath, url }) =>
      readLibraryModule(
        modulePath,
        url,
        await request.source.read(modulePath),
        request.stop,
        request.appRoot,
        request.verifyImportRewrite,
        request.allowDirectSvelteHmr,
      ),
  )
  // Row 2 again: the reads together passed the deadline, so the list was not fully read.
  if (readings === undefined)
    return {
      kind: 'refused',
      facts: { reason: 'library-build-unmapped', cause: 'deadline' },
    }
  const judged = judgeReadings(readings)
  // A module that carries the file and its line may be among those the walk did not reach.
  if (cut && isStopLineMissing(judged)) return cut
  return judged.kind === 'candidate'
    ? {
        kind: 'selected',
        modulePath: judged.reading.modulePath,
        javascript: judged.reading.javascript,
        ...(judged.reading.verifiedImportRewrite
          ? {
              verifiedImportRewrite: {
                realPath: request.stop.realPath,
                sourceHash: sha256(request.stop.text),
                javascriptHash: sha256(judged.reading.javascript),
              },
            }
          : {}),
        ...(judged.reading.verifiedSvelteHmr
          ? { verifiedSvelteHmr: true }
          : {}),
      }
    : judged
}
