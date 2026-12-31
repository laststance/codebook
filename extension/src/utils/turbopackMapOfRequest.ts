import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { REPOSITORY_MAP_LIMIT_BYTES, TURBOPACK_PAGE_ASSETS } from '../constants'

import { readRepositoryBuildText } from './readRepositoryBuildText'
import { turbopackFileOf } from './readTurbopackChunk'

/** How long after a script its map can be written: Turbopack writes the two side by side, mostly within 12 ms, and 0.4 s apart for 14 MB (260 pairs of Next 15.5.9 to 16.5.3, 2027-01-01). */
const WRITTEN_TOGETHER_MS = 1_000
/** How often it is looked at whether the map has come. */
const WRITTEN_POLL_MS = 25

/** Whether a request asks for the map of a script of Next's build; a file of the application's own that is called so is asked for by the page alone, with its cookies. @example isMapOfPageRequest('/_next/static/chunks/_1p._.js.map') // => true, and false for '/reports/export.js.map' */
export const isMapOfPageRequest = (path: string): boolean =>
  /^\/[^?#]*\.js\.map$/.test(path) && path.includes(TURBOPACK_PAGE_ASSETS)

/** Gives when a script was written. Turbopack's own runtime has a name of its own in front, which its map lacks: `turbopack-_1p._.js` beside `_1p._.js.map`. */
const scriptWrittenAtMs = async (scriptPath: string): Promise<number> => {
  const { mtimeMs } = await stat(scriptPath).catch(() =>
    stat(join(dirname(scriptPath), `turbopack-${basename(scriptPath)}`)),
  )
  return mtimeMs
}

/**
 * Waits while a build has written a script and not yet its map, which then is not there, or is the one of the build before.
 * A map that stays older is right: Turbopack leaves it where its content is the same (seen with 16.0.11 at a second start, whose script was three hours younger). Called by {@link turbopackMapOfRequest}.
 * @throws When the script is not there, or the run ends.
 */
async function waitUntilWritten(
  mapPath: string,
  signal?: AbortSignal,
): Promise<void> {
  const scriptPath = mapPath.slice(0, -'.map'.length)
  for (;;) {
    const [mapMs, scriptMs] = await Promise.all([
      stat(mapPath).then(
        ({ mtimeMs }) => mtimeMs,
        () => 0,
      ),
      scriptWrittenAtMs(scriptPath),
    ])
    // A script from another clock can lie ahead of this one.
    const scriptAgeMs = Math.abs(Date.now() - scriptMs)
    if (mapMs >= scriptMs || scriptAgeMs >= WRITTEN_TOGETHER_MS) return
    await sleep(WRITTEN_POLL_MS, undefined, { signal })
  }
}

/**
 * Reads the map that a request asks for from the build folder, as Next's server would send it: Next sends the file as it stands there (compared with 15.5.9 and 16.5.3).
 * Called by {@link mapBesideHeldServer} while that server sends nothing.
 * @param path - The path of the request, as it was sent.
 * @param buildFolder - The folder Next builds into, absolute.
 * @param signal - Ends the read with the run.
 * @returns The map's text; `undefined` for everything that is no map of the build, which is the server's to answer.
 * @example await turbopackMapOfRequest('/_next/static/chunks/_1p._.js.map', '/shop/.next/dev') // => '{"version":3,"sections":[…'
 */
export async function turbopackMapOfRequest(
  path: string,
  buildFolder: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!isMapOfPageRequest(path)) return undefined
  try {
    const folder = await realpath(buildFolder)
    const file = turbopackFileOf(`http://localhost${path}`, folder)
    if (file.kind === 'refused') return undefined
    await waitUntilWritten(file.path, signal)
    return await readRepositoryBuildText(
      folder,
      file.path,
      REPOSITORY_MAP_LIMIT_BYTES,
      signal,
    )
  } catch {
    // Not there: the server knows.
    return undefined
  }
}
