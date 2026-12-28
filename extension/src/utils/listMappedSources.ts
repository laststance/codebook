import { readFile, realpath } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'

import { EXTENSION_SOURCE_MAP_LIMIT_BYTES } from '../constants'

import { bundlerSourceOf } from './bundlerSourceOf'
import {
  discoverStaticLoads,
  type StaticLoadEntry,
  type UnfollowedLoad,
} from './discoverStaticLoads'
import { isInsideFolder } from './isInsideFolder'
import { readChunkSourceMap, type UnlistedMapKind } from './readChunkSourceMap'
import { resolveMapSource } from './resolveMapSource'

/** The places a stop can run in; the same names as a stop's `context`. */
type MappedSourceContext = 'page' | 'service-worker' | 'content-script'

/** One project source a loaded chunk's map lists. */
interface MappedSource {
  /** The first chunk that names the map, relative to the load root with forward slashes. */
  chunk: string
  /** Every loaded chunk in this context whose map listed this source, in load order. */
  chunks?: readonly string[]
  /** The map file relative to the load root, or the chunk itself for an embedded `data:` map. */
  map: string
  /** The text the build embedded for this source, or `undefined` when the map embeds none. */
  sourcesContent: string | undefined
  /** Set when two loaded chunks embed different `sourcesContent` for the same real source file. */
  conflictingMap?: string
  /** The name the map gives the source, when it is counted from the bundler's folder and not from the map. */
  mapSource?: string
}

/** A map (or chunk) that listed no sources, and why. */
interface UnlistedMap {
  /** The chunk, relative to the load root. */
  chunk: string
  /** The map file relative to the load root, or the chunk itself for an embedded map; the chunk's own name when no map was named. */
  map: string
  kind: UnlistedMapKind | 'no-map'
  reason: string
}

/** What one context's statically loaded chunks list. */
export interface MappedSources {
  context: MappedSourceContext
  /** Absolute real path of a source to the first loaded chunk's map that lists it (one with `sourcesContent` wins). Only sources inside the repository and outside `node_modules` are kept. */
  sources: ReadonlyMap<string, MappedSource>
  /** Chunks whose map listed nothing, in load order. */
  unlisted: readonly UnlistedMap[]
  /** Load forms the static-load discovery saw and did not follow. */
  unfollowed: readonly UnfollowedLoad[]
  /** Absolute real paths of the loaded files that name no map: each runs as it stands, so it is its own source. */
  unmappedFiles: ReadonlySet<string>
  /** The project root's real path, which a stop's path is relative to. */
  projectRoot: string
}

/** Whether a path below the repository runs through a `node_modules` folder. */
function isInNodeModules(
  repositoryRoot: string,
  absolutePath: string,
): boolean {
  return relative(repositoryRoot, absolutePath)
    .split(sep)
    .includes('node_modules')
}

/**
 * Finds the file a source name of a bundler stands for: below the project folder, where its build script runs, or below the repository, where a workspace tool may have started the bundler.
 * @returns The file's real path; `undefined` when neither holds it, or when the name is one of several modules made from the file and embeds another text than the file has (a part a loader cut out of it).
 */
async function findBundlerSource(
  source: string,
  text: string | undefined,
  roots: readonly string[],
): Promise<string | undefined> {
  const named = bundlerSourceOf(source)
  if (named === undefined) return undefined
  for (const root of roots) {
    const real = await realpath(resolve(root, named.path)).catch(
      () => undefined,
    )
    if (real === undefined) continue
    const isWholeFile =
      !named.isVariant ||
      (await readFile(real, 'utf8').catch(() => undefined)) === text
    return isWholeFile ? real : undefined
  }
  return undefined
}

/** Forward-slash path of `absolutePath` below `root`, for names a refusal quotes. */
function nameBelow(root: string, absolutePath: string): string {
  return relative(root, absolutePath).split(sep).join('/')
}

/** Merges one chunk's source-map entry into an existing mapped source, preserving chunk provenance and flagging conflicting `sourcesContent`. */
function mergeMappedSource(
  existing: MappedSource | undefined,
  chunk: string,
  mapName: string,
  text: string | undefined,
  mapSource: string | undefined,
): MappedSource {
  if (!existing) {
    return {
      chunk,
      chunks: [chunk],
      map: mapName,
      sourcesContent: text,
      ...(mapSource === undefined ? {} : { mapSource }),
    }
  }
  const prevChunks = existing.chunks ?? [existing.chunk]
  const chunks = prevChunks.includes(chunk)
    ? prevChunks
    : [...prevChunks, chunk]
  if (
    existing.sourcesContent !== undefined &&
    text !== undefined &&
    existing.sourcesContent !== text
  ) {
    return {
      ...existing,
      chunks,
      conflictingMap: existing.conflictingMap ?? mapName,
    }
  }
  if (existing.sourcesContent !== undefined || text === undefined)
    return { ...existing, chunks }
  return { ...existing, chunks, chunk, map: mapName, sourcesContent: text }
}

/**
 * Leads one source name of a map to its file: from the map's own folder first, else from the folder the bundler ran in.
 * Real paths are given, so a link or a differently cased folder still matches the stop's file.
 * @returns The path, and the name when only the bundler's folder led to a file (the debugger has to be told then); the path the map means when no file is there; `undefined` when the name means none.
 */
async function locateSource(
  source: string,
  text: string | undefined,
  options: {
    folder: string
    sourceRoot: string
    bundlerFolders: readonly string[]
  },
): Promise<{ path: string; mapSource?: string } | undefined> {
  const placed = resolveMapSource(options.folder, options.sourceRoot, source)
  const besideMap =
    placed === undefined
      ? undefined
      : await realpath(placed).catch(() => undefined)
  if (besideMap !== undefined) return { path: besideMap }
  const belowBundler =
    options.sourceRoot === ''
      ? await findBundlerSource(source, text, options.bundlerFolders)
      : undefined
  if (belowBundler !== undefined)
    return { path: belowBundler, mapSource: source }
  return placed === undefined ? undefined : { path: placed }
}

/** Adds the repository's sources of one map to `sources`; an existing entry stays unless it has no text and the new one has. */
async function addMapSources(
  sources: Map<string, MappedSource>,
  options: {
    repositoryRoot: string
    projectRoot: string
    map: {
      sources: readonly string[]
      sourceRoot: string
      sourcesContent: readonly (string | null)[] | undefined
    }
    folder: string
    chunk: string
    mapName: string
  },
): Promise<void> {
  const { repositoryRoot, projectRoot, map, folder } = options
  for (const [index, source] of map.sources.entries()) {
    const text = map.sourcesContent?.[index] ?? undefined
    const located = await locateSource(source, text, {
      folder,
      sourceRoot: map.sourceRoot,
      bundlerFolders: [projectRoot, repositoryRoot],
    })
    if (
      located === undefined ||
      !isInsideFolder(repositoryRoot, located.path) ||
      isInNodeModules(repositoryRoot, located.path)
    )
      continue
    sources.set(
      located.path,
      mergeMappedSource(
        sources.get(located.path),
        options.chunk,
        options.mapName,
        text,
        located.mapSource,
      ),
    )
  }
}

/**
 * Lists the repository's sources that the source maps of a context's statically loaded chunks name, whatever bundler wrote them.
 * Why: a built extension's files are bundles, so a stop declared in a source file is valid only when a chunk its context loads has a map that lists that file.
 * Called by the extension-source boundary once per context that declares a stop; {@link resolveMappedStop} reads its answer.
 * @param options.loadRoot - The build folder the extension is loaded from; static loads and map files must lie inside it.
 * @param options.repositoryRoot - The repository; only sources inside it and outside `node_modules` are listed, so a package beside the extension's counts too.
 * @param options.projectRoot - The project folder, where the build ran.
 * @param options.extensionId - The run's extension id, which decides which `chrome-extension://` urls the static-load discovery follows.
 * @param options.entry - The surface page's HTML or the service worker script, absolute inside the load root.
 * @param options.mapLimitBytes - The most bytes of one map to read; defaults to {@link EXTENSION_SOURCE_MAP_LIMIT_BYTES}.
 * @returns The listed sources, the chunks whose map listed nothing with the reason, the loaded files without a map, and the load forms discovery did not follow.
 * @example
 * await listMappedSources({ loadRoot, repositoryRoot, projectRoot, extensionId, entry: { kind: 'page', htmlPath: `${loadRoot}/options.html` } })
 * // => { context: 'page', sources: Map { '<project>/src/App.tsx' => { chunk: 'chunks/options.js', map: 'chunks/options.js.map', … } }, unlisted: [], unfollowed: [], projectRoot }
 */
export async function listMappedSources(options: {
  loadRoot: string
  repositoryRoot: string
  projectRoot: string
  extensionId: string
  entry: StaticLoadEntry
  mapLimitBytes?: number
}): Promise<MappedSources> {
  const { entry, extensionId } = options
  const loadRoot = await realpath(options.loadRoot)
  const repositoryRoot = await realpath(options.repositoryRoot)
  const projectRoot = await realpath(options.projectRoot)
  const limitBytes = options.mapLimitBytes ?? EXTENSION_SOURCE_MAP_LIMIT_BYTES
  // The load root is the extension root and the confinement root of the discovery: nothing outside the build counts as loaded.
  const loads = await discoverStaticLoads({
    extensionRoot: loadRoot,
    extensionId,
    entry,
  })
  const sources = new Map<string, MappedSource>()
  const unlisted: UnlistedMap[] = []
  const unmappedFiles = new Set<string>()
  // Maps are read one after another, so at most one map's text is in memory.
  for (const chunkPath of loads.reachable) {
    const chunk = nameBelow(loadRoot, chunkPath)
    const read = await readChunkSourceMap(chunkPath, loadRoot, limitBytes)
    if (read.status === 'none') {
      unmappedFiles.add(chunkPath)
      unlisted.push({
        chunk,
        map: chunk,
        kind: 'no-map',
        reason: 'it names no source map',
      })
    } else if (read.status === 'unlisted') {
      unlisted.push({
        chunk,
        map: nameBelow(loadRoot, read.location),
        kind: read.kind,
        reason: read.reason,
      })
    } else {
      await addMapSources(sources, {
        repositoryRoot,
        projectRoot,
        map: read.map,
        folder: read.folder,
        chunk,
        mapName: nameBelow(loadRoot, read.location),
      })
    }
  }
  const context: MappedSourceContext =
    entry.kind === 'page'
      ? 'page'
      : entry.kind === 'content-script'
        ? 'content-script'
        : 'service-worker'
  return {
    context,
    sources,
    unlisted,
    unfollowed: loads.unfollowed,
    unmappedFiles,
    projectRoot,
  }
}
