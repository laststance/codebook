import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'

import { EXTENSION_CONTEXT_SOURCES_LIMIT } from '../constants'

import type { MappedSources } from './listMappedSources'

/** Why a stop's source is not accepted; each cause has one fixed sentence. */
type MappedStopRefusalCause =
  | 'no-map'
  | 'not-listed'
  | 'unfollowed-load'
  | 'map-unusable'
  | 'sources-content-missing'
  | 'sources-content-differs'

/** A stop whose source is listed by a loaded chunk's map, with the text the build executed. */
interface ResolvedMappedStop {
  ok: true
  /** The project file's real path. */
  sourcePath: string
  /** SHA-256 of the file on disk, lowercase hex. */
  sha256: string
  /** The text the map embedded, which equals the file on disk. */
  executedText: string
  /** The source's name in the map, when it is counted from the bundler's folder and not from the map. */
  mapSource?: string
}

/** A refused stop for `STOP_FILE_NOT_LOADED`, with the project sources the context does list. */
interface RefusedMappedStop {
  ok: false
  cause: MappedStopRefusalCause
  /** One fixed sentence for the cause; it names the context, and the map or the load form where there is one. */
  message: string
  /** Up to {@link EXTENSION_CONTEXT_SOURCES_LIMIT} listed project sources, relative and sorted. */
  contextSources: readonly string[]
  /** How many project sources the context lists in all. */
  contextSourceCount: number
}

/** How the bundlers in use write source maps; the last sentence of a refusal that maps would settle. */
const SOURCE_MAP_ADVICE =
  "Switch source maps on in the project's build: --sourcemap for Vite, Rollup and esbuild, --devtool source-map for webpack and Rspack, --source-maps for Plasmo, sourceMap and inlineSources in tsconfig.json for tsc, or the same option in the bundler's configuration (build.arguments hands a flag to the script)."

/** Forward-slash path of `absolutePath` below `root`. */
function relativeName(root: string, absolutePath: string): string {
  return relative(root, absolutePath).split(sep).join('/')
}

/**
 * Lists the project sources a context's maps list, for the refusal that lets the chat correct a stop path.
 * Called by {@link resolveMappedStop} for every refusal.
 * @param mapped - The context's listed sources.
 * @param relativeTo - The folder the paths are made relative to; the project root by default, which is what a stop's `path` is relative to.
 * @returns The first {@link EXTENSION_CONTEXT_SOURCES_LIMIT} paths in sorted order and the total count.
 * @example
 * listContextSources(mapped) // => { sources: ['src/a.ts', 'src/b.ts'], count: 2 }
 */
function listContextSources(
  mapped: MappedSources,
  relativeTo: string = mapped.projectRoot,
): { sources: string[]; count: number } {
  const all = [...mapped.sources.keys()]
    .map((absolutePath) => relativeName(relativeTo, absolutePath))
    .sort()
  return {
    sources: all.slice(0, EXTENSION_CONTEXT_SOURCES_LIMIT),
    count: all.length,
  }
}

/** The sentence for a source that no usable map lists: a map that could not be read, a build without maps, a load form that is not followed, or none of these. */
function unlistedCause(
  mapped: MappedSources,
  stopPath: string,
): Pick<RefusedMappedStop, 'cause' | 'message'> {
  const context = mapped.context
  // A named map that was capped or malformed may have held the source, so it is named first.
  const unusable = mapped.unlisted.find((entry) => entry.kind !== 'no-map')
  if (unusable)
    return {
      cause: 'map-unusable',
      message: `Stop file ${stopPath} is not listed for the ${context} context, and the map ${unusable.map} lists nothing because ${unusable.reason}.`,
    }
  const unmapped = mapped.unlisted.find((entry) => entry.kind === 'no-map')
  // Without any map nothing is known of the original files, whatever else the context loads.
  if (unmapped && mapped.sources.size === 0)
    return {
      cause: 'no-map',
      message: `Stop file ${stopPath} is not listed for the ${context} context: ${unmapped.chunk} names no source map, so the original files behind it are not known. ${SOURCE_MAP_ADVICE}`,
    }
  const unfollowed = mapped.unfollowed[0]
  if (unfollowed)
    return {
      cause: 'unfollowed-load',
      message: `Stop file ${stopPath} is not listed for the ${context} context; ${unfollowed.path} loads code through a ${unfollowed.form}, which is not followed.`,
    }
  return {
    cause: 'not-listed',
    message: `Stop file ${stopPath} is not listed by any source map the ${context} context loads.${unmapped ? ` ${unmapped.chunk} names no source map.` : ''}`,
  }
}

/**
 * Decides whether a stop declared in a project source can run in a context, and fixes what its replay will show.
 * Why: a built extension's stop is valid only when a chunk its context loads has a map that lists the file and embeds the very text on disk, so a replay never shows code that did not run.
 * Called by the extension-source boundary for each stop, with {@link listMappedSources}'s answer for the stop's context.
 * @param options.stopPath - The stop's path relative to the project root.
 * @param options.mapped - What the stop's context loads, from {@link listMappedSources}.
 * @param options.relativeTo - The folder `contextSources` are relative to; defaults to the project root.
 * @returns
 * - `ok` with the real path, the file's SHA-256 and the executed text
 * - a refusal with the cause, one sentence and the sources the context does list
 * @example
 * await resolveMappedStop({ stopPath: 'src/App.tsx', mapped })
 * // => { ok: true, sourcePath: '/repo/app/src/App.tsx', sha256: '9f86…', executedText: 'export …' }
 */
export async function resolveMappedStop(options: {
  stopPath: string
  mapped: MappedSources
  relativeTo?: string
}): Promise<ResolvedMappedStop | RefusedMappedStop> {
  const { stopPath, mapped } = options
  const real = await realpath(resolve(mapped.projectRoot, stopPath)).catch(
    () => undefined,
  )
  const listed = real === undefined ? undefined : mapped.sources.get(real)
  const refuse = (
    refusal: Pick<RefusedMappedStop, 'cause' | 'message'>,
  ): RefusedMappedStop => {
    const context = listContextSources(mapped, options.relativeTo)
    return {
      ok: false,
      ...refusal,
      message: `${refusal.message} The ${mapped.context} context lists ${context.count} project source${context.count === 1 ? '' : 's'}.`,
      contextSources: context.sources,
      contextSourceCount: context.count,
    }
  }
  if (real === undefined || listed === undefined)
    return refuse(unlistedCause(mapped, stopPath))
  if (listed.conflictingMap !== undefined)
    return refuse({
      cause: 'sources-content-differs',
      message: `Stop file ${stopPath} embeds conflicting source text across ${listed.map} and ${listed.conflictingMap}, so the executed source cannot be confirmed.`,
    })
  if (listed.sourcesContent === undefined)
    return refuse({
      cause: 'sources-content-missing',
      message: `Stop file ${stopPath} is listed by ${listed.map}, but that map embeds no text for it, so the executed source cannot be confirmed. Make the build embed its sources in the map (inlineSources in tsconfig.json, or the bundler's own option).`,
    })
  // One read serves both the comparison and the hash, so the pinned hash is of the bytes that were compared.
  const bytes = await readFile(real).catch(() => undefined)
  if (bytes === undefined || bytes.toString('utf8') !== listed.sourcesContent)
    return refuse({
      cause: 'sources-content-differs',
      message: `Stop file ${stopPath} differs from the source the build embedded in ${listed.map}; the build's source differs from the file. Build again if the file changed since; if it did not, a step of the build (a TypeScript or Babel loader) rewrote it first and needs its own source maps switched on.`,
    })
  return {
    ok: true,
    sourcePath: real,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    executedText: listed.sourcesContent,
    ...(listed.mapSource === undefined ? {} : { mapSource: listed.mapSource }),
  }
}
