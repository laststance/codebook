import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Reads the `package.json` of a Laravel application.
 *
 * Why it exists: an application without one builds no scripts, and one whose file is broken may; the two are told apart.
 * Called by {@link usesLaravelVite}, {@link hasLaravelVitePlugin} and {@link chooseLaravelScripts}.
 * @param folder - The application's folder.
 * @returns What it holds, `undefined` for one that is not there, `null` for one that says nothing readable.
 * @example await readLaravelManifest('/repo') // => { devDependencies: { 'laravel-vite-plugin': '^3.1' } }
 */
export async function readLaravelManifest(folder: string): Promise<unknown> {
  const text = await readFile(join(folder, 'package.json'), 'utf8').catch(
    () => undefined,
  )
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
