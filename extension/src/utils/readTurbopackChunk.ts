import { realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  REPOSITORY_MAP_LIMIT_BYTES,
  TURBOPACK_PAGE_ASSETS,
  TURBOPACK_SCRIPT_LIMIT_BYTES,
} from '../constants'

import { isInsideFolder } from './isInsideFolder'
import { isReactServerCopyUrl } from './isReactServerCopyUrl'
import { readRepositoryBuildText } from './readRepositoryBuildText'
import { refusedPause, type TurbopackRefusal } from './turbopackRefusal'

/** The last line of a chunk, which names its map: a file beside it, percent-encoded. */
const MAP_COMMENT = /\n\/\/# sourceMappingURL=([^\s/\\?#]+)\s*$/

/** Reads one part of an address as a file name, percent-decoded once; `undefined` for one that is no plain name. */
function fileNameOf(part: string): string | undefined {
  try {
    const name = decodeURIComponent(part)
    return /^\.{0,2}$|[/\\\0]/.test(name) ? undefined : name
  } catch {
    // Not percent-encoded as an address is.
    return undefined
  }
}

/** Reads the file name of the map that a script names in its last line; `undefined` when it names none beside it. */
const mapNameOf = (scriptText: string): string | undefined =>
  fileNameOf(MAP_COMMENT.exec(scriptText)?.[1] ?? '')

/** Gives the file behind an address of the page's: `/_next/<rest>` stands for `<rest>` in the build folder. A `basePath` or an `assetPrefix` of the application can stand in front. */
function pageFileOf(address: URL, buildFolder: string): string | undefined {
  const at = address.pathname.indexOf(TURBOPACK_PAGE_ASSETS)
  if (at < 0) return undefined
  const names = address.pathname
    .slice(at + TURBOPACK_PAGE_ASSETS.length)
    .split('/')
    .map(fileNameOf)
  return names.every((name) => name !== undefined)
    ? join(buildFolder, ...names)
    : undefined
}

/** Gives the file behind a `file://` address, under which the server runs its chunks. */
function serverFileOf(address: URL): string | undefined {
  try {
    return fileURLToPath(address)
  } catch {
    return undefined
  }
}

/** Reads an address as the path of a file: one of the page's or one of the server's; `undefined` for any other. */
function filePathOf(
  address: URL | null,
  buildFolder: string,
): string | undefined {
  if (address === null) return undefined
  return address.protocol === 'file:'
    ? serverFileOf(address)
    : pageFileOf(address, buildFolder)
}

/**
 * Leads from a script's address to its file in the build folder.
 * Called by {@link readTurbopackChunk} and {@link turbopackChunkFiles}.
 * @param scriptUrl - The address the script was announced under.
 * @param buildFolder - The build folder's real path.
 * @returns The file's path, or why the address leads to none.
 * @example turbopackFileOf('http://localhost:3000/_next/static/chunks/%5Broot%5D.js', '/shop/.next/dev') // => { kind: 'file', path: '/shop/.next/dev/static/chunks/[root].js' }
 */
export function turbopackFileOf(
  scriptUrl: string,
  buildFolder: string,
): { kind: 'file'; path: string } | TurbopackRefusal {
  if (isReactServerCopyUrl(scriptUrl))
    return refusedPause('react-stand-in', scriptUrl)
  const address = URL.parse(scriptUrl)
  // Next names a module that it sent alone behind the address of its chunk: `?id=<module>`.
  if (address?.searchParams.has('id'))
    return refusedPause('hot-update', scriptUrl)
  const path = filePathOf(address, buildFolder)
  if (path === undefined) return refusedPause('address-unknown', scriptUrl)
  return isInsideFolder(buildFolder, path)
    ? { kind: 'file', path }
    : refusedPause('outside-build-folder', scriptUrl)
}

/**
 * Reads the map of a Turbopack script from the build folder, and proves that it stands beside the text that ran.
 *
 * Why it exists: the server cannot be asked for a map while a stop holds it, and it writes chunks and maps anew whenever it compiles. So both files are read twice: the chunk has to be the script that ran, and neither may be replaced meanwhile. Turbopack writes the two one after the other, so {@link bundleOfTurbopackChunk} still compares their words.
 * Called by {@link TurbopackScripts} the first time a script of a Turbopack run is asked about.
 * @param script - The script's text and address, and the folder Next builds into.
 * @param signal - Ends the read with the run.
 * @param readText - Reads one file whole, through no link; a test hands in its own.
 * @returns The chunk's path and its map's text, or the reason why they prove nothing.
 * @throws What the signal was aborted with.
 * @example
 * const files = await readTurbopackChunk({ scriptText, scriptUrl, buildFolder: '/shop/.next/dev' }, signal)
 * if (files.kind === 'files') files.chunkPath // => '/shop/.next/dev/static/chunks/_1p2oo7lb-b5ej._.js'
 */
export async function readTurbopackChunk(
  {
    scriptText,
    scriptUrl,
    buildFolder,
  }: { scriptText: string; scriptUrl: string; buildFolder: string },
  signal?: AbortSignal,
  readText = readRepositoryBuildText,
): Promise<
  { kind: 'files'; chunkPath: string; mapText: string } | TurbopackRefusal
> {
  try {
    const folder = await realpath(buildFolder)
    const file = turbopackFileOf(scriptUrl, folder)
    if (file.kind === 'refused') return file
    const chunkPath = file.path
    const mapName = mapNameOf(scriptText)
    if (mapName === undefined)
      return refusedPause('map-not-named', `${scriptUrl} names no map`)
    const mapPath = join(dirname(chunkPath), mapName)
    const readBoth = (): Promise<[chunkText: string, mapText: string]> =>
      Promise.all([
        readText(folder, chunkPath, TURBOPACK_SCRIPT_LIMIT_BYTES, signal),
        readText(folder, mapPath, REPOSITORY_MAP_LIMIT_BYTES, signal),
      ])
    const [chunkText, mapText] = await readBoth()
    const [chunkTextAfter, mapTextAfter] = await readBoth()
    return chunkText === scriptText &&
      chunkTextAfter === scriptText &&
      mapTextAfter === mapText
      ? { kind: 'files', chunkPath, mapText }
      : refusedPause('chunk-replaced', `${chunkPath} was built anew`)
  } catch (error) {
    signal?.throwIfAborted()
    return refusedPause('files-unreadable', String(error))
  }
}
