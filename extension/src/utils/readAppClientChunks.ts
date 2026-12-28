import { z } from 'zod'

import {
  REPOSITORY_DISCOVERY_CANDIDATE_LIMIT,
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
} from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'

import type { resolveNextClientManifest } from './resolveNextClientManifest'

const clientManifestSchema = z.object({
  clientModules: z.record(
    z.string(),
    z.object({ chunks: z.array(z.string()) }),
  ),
})

/** Reads one bounded file of the development build, by its path in the build folder. */
type BuildTextReader = (path: string, limit: number) => Promise<string>

/**
 * Reads the client chunks an App Router entry route's client reference manifest lists, without evaluating the manifest.
 *
 * Why it exists: the app's own browser stop ({@link readDevelopmentBundle}) and a browser stop in a workspace library ({@link sealAppLibraryStop}) search the same set, the `.js` chunks of `globalThis.__RSC_MANIFEST[<route key>]`. Called by both.
 * @param read - Reads a file of the development build.
 * @param route - The route's manifest key and client reference manifest path ({@link resolveNextClientManifest}).
 * @returns The distinct `.js` chunk files, as paths in the build folder named as on disk ({@link chunkFileOf}: a dynamic route's `[id]`, where the manifest writes `%5Bid%5D`), and the SHA-256 of the manifest text.
 * @throws `Unsupported selected-route client manifest` for a manifest without exactly one assignment of the route's key; `Application chunk count exceeds contract`; `No declared selected-route client chunks`; the reader's failures.
 * @example
 * await readAppClientChunks(read, { key: '/page', path: 'server/app/page_client-reference-manifest.js' })
 * // => { candidates: ['static/chunks/app/page.js'], manifestHash: '9f2c…' }
 * await readAppClientChunks(read, { key: '/orders/[id]/edit/page', path: 'server/app/orders/[id]/edit/page_client-reference-manifest.js' })
 * // => { candidates: ['static/chunks/app/orders/[id]/edit/page.js'], manifestHash: '4b1d…' }
 */
export async function readAppClientChunks(
  read: BuildTextReader,
  route: ReturnType<typeof resolveNextClientManifest>,
): Promise<{ candidates: string[]; manifestHash: string }> {
  const manifest = await read(route.path, REPOSITORY_JAVASCRIPT_LIMIT_BYTES),
    marker = `globalThis.__RSC_MANIFEST[${JSON.stringify(route.key)}]=`
  if (manifest.split(marker).length !== 2)
    throw new Error('Unsupported selected-route client manifest')
  const parsed = clientManifestSchema.parse(
      JSON.parse(manifest.split(marker)[1]!.trim().replace(/;$/, '')),
    ),
    candidates = new Set<string>()
  // The selected source may belong to any client entry; no repository component name chooses the search scope.
  for (const module of Object.values(parsed.clientModules))
    for (const entry of module.chunks) {
      // An entry is a chunk id or the path Next serves a chunk at; only a `.js` file is read, under its name on disk.
      const chunkFile = chunkFileOf(entry)
      if (chunkFile.endsWith('.js')) {
        candidates.add(chunkFile)
        if (candidates.size > REPOSITORY_DISCOVERY_CANDIDATE_LIMIT)
          throw new Error('Application chunk count exceeds contract')
      }
    }
  if (!candidates.size)
    throw new Error('No declared selected-route client chunks')
  return { candidates: [...candidates], manifestHash: sha256(manifest) }
}

/**
 * Names the file in the build folder that one chunk entry of a client reference manifest stands for; called by {@link readAppClientChunks} for each entry.
 *
 * Why it exists: Next writes a chunk entry as the URL path it serves the chunk at, each segment URI-encoded (`encodeURIPath`) and followed by `?dpl=<id>` when a deployment id is set, while the file keeps the route folder's own name. So a dynamic route's `[id]` reads `%5Bid%5D` in the manifest, and reading that name from disk fails with `ENOENT`.
 * Next 13.5's first releases write both in one entry, `<chunk id>:<path>`; later ones list the id and the path one after the other.
 * @param entry - One entry of a client module's `chunks`: a chunk id, or the path a chunk is served at below `/_next/`.
 * @returns The entry's path without its query, each segment decoded; a segment that is no valid encoding (a name written unencoded, with a lone `%`) stays as written.
 * @example
 * chunkFileOf('static/chunks/app/orders/%5Bid%5D/edit/page.js?dpl=dpl_1') // => 'static/chunks/app/orders/[id]/edit/page.js'
 * chunkFileOf('static/chunks/app/100%/page.js') // => 'static/chunks/app/100%/page.js'
 * chunkFileOf('app/page:static/chunks/app/page.js') // => 'static/chunks/app/page.js'
 */
function chunkFileOf(entry: string): string {
  const [servedPath = ''] = entry.split('?', 1)
  return servedPath
    .replace(/^(?!static\/)[^?]*?:(?=static\/)/, '')
    .split('/')
    .map((segment) => {
      // A segment that is no valid encoding, such as a folder name's lone `%` written unencoded, is read as written.
      try {
        return decodeURIComponent(segment)
      } catch {
        return segment
      }
    })
    .join('/')
}
