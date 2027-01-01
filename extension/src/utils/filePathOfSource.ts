import { fileURLToPath } from 'node:url'

/**
 * Reads a source of a Turbopack map as a path. Turbopack writes the project's files as `file://` addresses, but for the Edge runtime of older versions.
 * Called by {@link filePathsOfSource}.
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
