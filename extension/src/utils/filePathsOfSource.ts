import { posix, win32 } from 'node:path'

import { filePathOfSource } from './filePathOfSource'

/** How Turbopack names the project's files in the maps of the Edge runtime's scripts before Next 16.5: from its root on, without saying where that is (measured with 15.5.9 to 16.2.12; every other map has whole paths). */
const PROJECT_SOURCE = 'turbopack:///[project]/'

/** Lists a folder and every one above it, the nearest first: Turbopack's root is one of them, since it holds the build folder. @example foldersFrom('/work/shop', posix) // => ['/work/shop', '/work', '/'] */
function foldersFrom(folder: string, path: typeof posix): string[] {
  const above = path.dirname(folder)
  return above === folder ? [folder] : [folder, ...foldersFrom(above, path)]
}

/**
 * Reads a source of a Turbopack map as the files that it can be.
 *
 * Why it exists: a source of the Edge runtime names no root, so each folder around the build can be the one it begins at. Which one it is nobody has to know: the caller looks for the file of a stop among them, and compares its text with the one in the map.
 * Called by {@link bundleOfTurbopackChunk} for the source of a pause and by {@link turbopackChunkFiles} for every source of a chunk.
 * @param source - The source as the map names it.
 * @param buildFolder - The folder Next builds into, absolute.
 * @param platform - The system whose paths are written; a test hands in another one.
 * @returns The absolute paths; none for a source that is no file of the project.
 * @example
 * filePathsOfSource('file:///shop/middleware.ts', '/shop/.next') // => ['/shop/middleware.ts']
 * filePathsOfSource('turbopack:///[project]/middleware.ts', '/shop/.next') // => ['/shop/.next/middleware.ts', '/shop/middleware.ts', '/middleware.ts']
 */
export function filePathsOfSource(
  source: string | undefined,
  buildFolder: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const file = filePathOfSource(source, platform)
  if (file !== undefined) return [file]
  if (!source?.startsWith(PROJECT_SOURCE)) return []
  const path = platform === 'win32' ? win32 : posix
  return foldersFrom(buildFolder, path).map((folder) =>
    path.join(folder, source.slice(PROJECT_SOURCE.length)),
  )
}

/**
 * Writes for js-debug where the files of stops stand that a map names from Turbopack's root on: one entry for each folder that can be the root, without a wildcard, so no other source is led anywhere.
 * Called by {@link ConfiguredBrowserRun} when it attaches to the server of a Turbopack run.
 * @param files - The files of the server's stops, absolute.
 * @param packageRoot - The application's folder, absolute.
 * @returns js-debug's `sourceMapPathOverrides`.
 * @example projectSourceOverrides(['/work/shop/middleware.ts'], '/work/shop')
 * // => { 'turbopack:///[project]/middleware.ts': '/work/shop/middleware.ts', 'turbopack:///[project]/shop/middleware.ts': '/work/shop/middleware.ts', … }
 */
export function projectSourceOverrides(
  files: readonly string[],
  packageRoot: string,
  path: typeof posix = process.platform === 'win32' ? win32 : posix,
): Record<string, string> {
  return Object.fromEntries(
    files.flatMap((file) =>
      foldersFrom(packageRoot, path).flatMap((folder) => {
        const name = path.relative(folder, file)
        return name.startsWith('..')
          ? []
          : [[PROJECT_SOURCE + name.replaceAll('\\', '/'), file] as const]
      }),
    ),
  )
}
