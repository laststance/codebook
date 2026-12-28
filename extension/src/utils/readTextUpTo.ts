import { open } from 'node:fs/promises'

/**
 * Reads a text file of the project that a search came across, unless it is longer than the search reads.
 *
 * Why it exists: a search below a Laravel application meets files of any size, and one that cannot be read ends no search.
 * Called by {@link usesLaravelVite} for the PHP of the project and by {@link hasLaravelBuild} for the manifest of a build.
 * @param path - The file; links are followed.
 * @param limitBytes - The most it may hold.
 * @returns Its text; nothing for one that is longer or cannot be read.
 * @example await readTextUpTo('/repo/public/build/manifest.json', 8_388_608) // => '{"resources/js/app.js":{"file":"assets/app-a1.js"}}'
 */
export async function readTextUpTo(
  path: string,
  limitBytes: number,
): Promise<string | undefined> {
  const handle = await open(path, 'r').catch(() => undefined)
  if (!handle) return undefined
  try {
    const { size } = await handle.stat()
    return size > limitBytes ? undefined : await handle.readFile('utf8')
  } catch {
    return undefined
  } finally {
    await handle.close()
  }
}
