import { realpath } from 'node:fs/promises'

import { z } from 'zod'

import { REPOSITORY_MAP_LIMIT_BYTES } from '../constants'

import { filePathsOfSource } from './filePathsOfSource'
import { readRepositoryBuildText } from './readRepositoryBuildText'
import { turbopackFileOf } from './readTurbopackChunk'

/** The part of a chunk's map that names its files. */
const sourcesSchema = z.object({
  sections: z.array(
    z.object({ map: z.object({ sources: z.array(z.string().nullable()) }) }),
  ),
})

/**
 * Lists the files whose code a chunk holds, as the map beside it names them.
 *
 * Why it exists: the server is held at the first line of every chunk that it loads while a stop waits ({@link ChunkStarts}), a page loads dozens, and most hold none of the learner's files. This look decides whether the server goes on at once; it proves nothing about a pause.
 * Called at each such line, while the server stands.
 * @param scriptUrl - The chunk's address.
 * @param buildFolder - The folder Next builds into, absolute.
 * @param signal - Ends the read with the run.
 * @param readText - Reads one file whole; a test hands in its own.
 * @returns The absolute paths, for a script of the Edge runtime every one that its map can mean ({@link filePathsOfSource}); none for a chunk without a map of the known form, in which the debugger places no stop either.
 * @example await turbopackChunkFiles('file:///shop/.next/dev/server/chunks/ssr/_1p._.js', '/shop/.next/dev') // => ['/shop/app/orders/page.tsx', '/shop/lib/orders.ts']
 */
export async function turbopackChunkFiles(
  scriptUrl: string,
  buildFolder: string,
  signal?: AbortSignal,
  readText = readRepositoryBuildText,
): Promise<string[]> {
  try {
    const folder = await realpath(buildFolder)
    const file = turbopackFileOf(scriptUrl, folder)
    if (file.kind === 'refused') return []
    const mapText = await readText(
      folder,
      `${file.path}.map`,
      REPOSITORY_MAP_LIMIT_BYTES,
      signal,
    )
    return sourcesSchema
      .parse(JSON.parse(mapText))
      .sections.flatMap(({ map }) => map.sources)
      .flatMap((source) => filePathsOfSource(source ?? undefined, folder))
  } catch {
    signal?.throwIfAborted()
    // Next's own runtime has no map, and a rebuild may have taken the file away.
    return []
  }
}
