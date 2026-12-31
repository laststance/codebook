import { fileURLToPath } from 'node:url'

/**
 * Reads a source of a Turbopack map as a path. Turbopack writes the project's files as `file://` addresses.
 * Called by {@link bundleOfTurbopackChunk} for the source of a pause and by {@link turbopackChunkFiles} for every source of a chunk.
 * @param source - The source as the map names it.
 * @param platform - The system whose paths are written; a test hands in another one.
 * @returns The absolute path; `undefined` for a source that is no file.
 * @example filePathOfSource('file:///shop/app/%5Bid%5D/page.tsx') // => '/shop/app/[id]/page.tsx'
 */
export function filePathOfSource(
  source: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!source?.startsWith('file://')) return undefined
  try {
    return fileURLToPath(source, { windows: platform === 'win32' })
  } catch {
    return undefined
  }
}
