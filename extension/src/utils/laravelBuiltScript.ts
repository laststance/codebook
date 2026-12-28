import { dirname, join, resolve } from 'node:path'

import { z } from 'zod'

import { DEFAULT_SOURCE_MAP_LIMITS } from '../sourceMapLimits'

import { readRepositoryBuildText } from './readRepositoryBuildText'
import { servedMapSchema } from './readViteServedModule'

/** A source map as Vite, webpack and esbuild write it; one in sections names no file here. */
const builtMapSchema = servedMapSchema.extend({
  sources: z.array(z.string().nullable()).min(1),
  sourceRoot: z.string().nullish(),
})

/** One place of a built script's map that names the source of a stop. */
export type BuiltScriptOfSource = {
  /** The script below `public/`, with forward slashes. */
  path: string
  javascript: string
  map: z.infer<typeof builtMapSchema>
  /** Which of the map's sources is the one that was asked for. */
  sourceIndex: number
}

/** The last comment by which a script names its map; one inside a string of `eval` begins no line. */
const MAP_COMMENT = /^\/\/[#@] sourceMappingURL=(\S+)[^\S\n]*$/gm

/** webpack's name for a file: `webpack://`, a name of the project or none, and the path from its folder, perhaps with the number of a part of the file. */
const WEBPACK_SOURCE = /^webpack:\/\/[^/]*\/(?:\.\/)?([^?]*)/

/** Reads the address by which a script names its map. @example mapReferenceOf('a()\n//# sourceMappingURL=app.js.map') // => 'app.js.map' */
export function mapReferenceOf(javascript: string): string | undefined {
  return [...javascript.matchAll(MAP_COMMENT)].at(-1)?.[1]
}

/** Decodes a map that stands in the script itself. */
function inlineMapText(reference: string): string {
  const comma = reference.indexOf(',')
  const data = reference.slice(comma + 1)
  return reference.slice(0, comma).endsWith(';base64')
    ? Buffer.from(data, 'base64').toString('utf8')
    : decodeURIComponent(data)
}

/** Reads the text of a script's map, from the script or from the file below `public/` that its address names, and tells the folder from which it names its sources: its own, and the script's for one that stands in the script. */
async function readMap(
  webRoot: string,
  scriptPath: string,
  reference: string,
  signal: AbortSignal,
): Promise<{ text: string; folder: string }> {
  if (reference.startsWith('data:'))
    return {
      text: inlineMapText(reference),
      folder: dirname(join(webRoot, scriptPath)),
    }
  const page = 'http://public.invalid'
  const address = new URL(reference, `${page}/${scriptPath}`)
  if (address.origin !== page) throw new Error('The map lies elsewhere.')
  const mapPath = decodeURIComponent(address.pathname).slice(1)
  return {
    text: await readRepositoryBuildText(
      webRoot,
      mapPath,
      DEFAULT_SOURCE_MAP_LIMITS.mapBytes,
      signal,
    ),
    folder: dirname(join(webRoot, mapPath)),
  }
}

/**
 * Finds the file that a map names, as the editor's debugger finds it: from the map's folder ({@link readMap}), and webpack's names from the project's.
 * @example sourcePathOf('../../../resources/js/app.js', '', '/repo/public/build/assets', '/repo') // => '/repo/resources/js/app.js'
 */
function sourcePathOf(
  source: string,
  sourceRoot: string,
  mapFolder: string,
  packageRoot: string,
): string {
  const named =
    sourceRoot === '' ? source : `${sourceRoot.replace(/\/$/, '')}/${source}`
  const ofWebpack = WEBPACK_SOURCE.exec(named)?.[1]
  return ofWebpack === undefined
    ? resolve(mapFolder, named)
    : resolve(packageRoot, ofWebpack)
}

/**
 * Looks in one script below `public/` for the code of a source file.
 *
 * Why it exists: a built script holds the code of many files, and only its source map says of which.
 * Called by {@link sealLaravelPublicStop} for each script.
 * @param input - The application's real folder, the script below `public/`, the real path of the source, and the signal of the run.
 * @returns Every place of its map that names the file, webpack can name one several times; none for a script without a readable map.
 * @example (await placesInBuiltScript({ packageRoot: '/repo', scriptPath: 'build/assets/app-DBhLsMjE.js', sourcePath: '/repo/resources/js/app.js', signal })).length // => 1
 */
export async function placesInBuiltScript({
  packageRoot,
  scriptPath,
  sourcePath,
  signal,
}: {
  packageRoot: string
  scriptPath: string
  sourcePath: string
  signal: AbortSignal
}): Promise<BuiltScriptOfSource[]> {
  const webRoot = join(packageRoot, 'public')
  try {
    const javascript = await readRepositoryBuildText(
      webRoot,
      scriptPath,
      DEFAULT_SOURCE_MAP_LIMITS.bundleBytes,
      signal,
    )
    const reference = mapReferenceOf(javascript)
    if (reference === undefined) return []
    const { text, folder } = await readMap(
      webRoot,
      scriptPath,
      reference,
      signal,
    )
    const map = builtMapSchema.parse(JSON.parse(text))
    return map.sources.flatMap((source, sourceIndex) =>
      source !== null &&
      sourcePathOf(source, map.sourceRoot ?? '', folder, packageRoot) ===
        sourcePath
        ? [{ path: scriptPath, javascript, map, sourceIndex }]
        : [],
    )
  } catch {
    signal.throwIfAborted()
    // Not one of the project's own, or a map that nobody could read either.
    return []
  }
}
