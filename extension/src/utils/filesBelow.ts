import { opendir } from 'node:fs/promises'
import { join } from 'node:path'

import { DIRECTORY_READ_BUFFER_ENTRIES } from '../constants'

/** One entry of a folder that is searched. */
export type FoundEntry = {
  /** Its path below the folder, with forward slashes. */
  path: string
  /** Whether it is a link, which is told and never followed. */
  isLink: boolean
  /** Whether it is a folder; what stands in it comes later. */
  isFolder: boolean
}

/** Gives what stands in one folder as the system reads it, so a folder of any size can be left in the middle. One that is gone, or that this user may not read, has nothing in it: PHP runs as the same user. Called by {@link filesBelow}. */
async function* entriesOf(
  root: string,
  folder: string,
): AsyncGenerator<FoundEntry> {
  try {
    const opened = await opendir(join(root, folder), {
      bufferSize: DIRECTORY_READ_BUFFER_ENTRIES,
    })
    for await (const entry of opened) {
      const path = folder === '' ? entry.name : `${folder}/${entry.name}`
      const isLink = entry.isSymbolicLink()
      const isFolder = entry.isDirectory()
      // A pipe or a socket is none of the three, and whoever opened one would wait for its other end.
      if (isFolder || isLink || entry.isFile()) yield { path, isLink, isFolder }
    }
  } catch {
    // Nothing more of it can be read.
  }
}

/**
 * Lists what stands below a folder, that of a folder before that of the folders in it; within one folder in no order.
 *
 * Why it exists: what a Laravel application is made of stands in its files, wherever the project puts them, and a link could lead the search out of the project or round in a circle.
 * Called by {@link usesLaravelVite} for the PHP of the project, by {@link hasLaravelBuild} for the manifest of a build and by {@link sealLaravelPublicStop} for its built scripts. None may take a search that was cut for one that found nothing, so a caller with a limit gets every entry to count, folders too, and a stopped search throws.
 * @param root - The folder.
 * @param skipsFolder - Says of a folder, by its path below `root`, that nothing in it counts; it is not told.
 * @param signal - Ends the search, also where no file comes any more.
 * @yields Files, links and folders.
 * @throws The signal's reason once it is aborted.
 * @example for await (const { path } of filesBelow('/repo/public', () => false)) path // => 'index.php' and 'build', then 'build/manifest.json'
 */
export async function* filesBelow(
  root: string,
  skipsFolder: (path: string) => boolean,
  signal?: AbortSignal,
): AsyncGenerator<FoundEntry> {
  const waiting = ['']
  for (const folder of waiting) {
    signal?.throwIfAborted()
    for await (const entry of entriesOf(root, folder)) {
      signal?.throwIfAborted()
      if (entry.isFolder && skipsFolder(entry.path)) continue
      // The loop goes on with what is added here.
      if (entry.isFolder) waiting.push(entry.path)
      yield entry
    }
  }
}
