import { lstatSync } from 'node:fs'
import { rmdir } from 'node:fs/promises'
import { join } from 'node:path'

import { NEXT_TELEMETRY_FOLDER } from '../constants'

/**
 * Notes before a Next server starts whether its working folder has a `cache` folder, and gives the step that takes an empty new one away again.
 *
 * Why it exists: with `CI` set, which keeps Next from patching the learner's lockfile, each start and stop of `next dev` makes an empty `<working folder>/cache` for a telemetry store that is switched off, and it stood in the learner's project after every run.
 * Called by {@link launchDevelopmentServer} right before it spawns a Next server; the step runs once the server and its children have ended.
 * @param workingFolder - The folder the server is started in.
 * @returns The step. It uses `rmdir` alone, which refuses a folder that holds anything, and leaves whatever stood there before the start.
 * @example
 * const removeNewFolder = noteNextCacheFolder('/work/app')
 * // the server runs and ends
 * await removeNewFolder() // /work/app/cache is gone when it is new and empty
 */
export function noteNextCacheFolder(
  workingFolder: string,
): () => Promise<void> {
  const folder = join(workingFolder, NEXT_TELEMETRY_FOLDER)
  const wasThere = lstatSync(folder, { throwIfNoEntry: false }) !== undefined
  return async (): Promise<void> => {
    if (wasThere) return
    // It refuses a folder that something was written to and a file of that name, which both stay; an empty folder that cannot go keeps no run from its release.
    await rmdir(folder).catch(() => undefined)
  }
}
