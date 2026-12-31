import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { systemErrorCode } from './systemErrorCode'

/**
 * Resolves the links on the way to a folder that may not exist yet, so the folder has the same name before and after somebody makes it.
 * Called for the folder of Codex's `config.toml`, which Codex makes with its first entry.
 * @param folder - The absolute path of the folder.
 * @returns The real path of the nearest folder above that stands, with the missing names behind it; `folder` itself for a path that cannot be resolved for another reason.
 * @example await realPathOfFolder('/tmp/home/.codex') // => '/private/tmp/home/.codex' on macOS, whether or not .codex stands
 */
export async function realPathOfFolder(folder: string): Promise<string> {
  try {
    return await realpath(folder)
  } catch (error) {
    // The root of a file system always stands, so the way up ends.
    return systemErrorCode(error) === 'ENOENT' && dirname(folder) !== folder
      ? join(await realPathOfFolder(dirname(folder)), basename(folder))
      : folder
  }
}
