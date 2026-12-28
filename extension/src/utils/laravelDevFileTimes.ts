import { statSync } from 'node:fs'
import { join } from 'node:path'

import { LARAVEL_FONTS_FILE, LARAVEL_HOT_FILE } from '../constants'

/** When each file that a dev server of a Laravel project writes was last written, by its name; one that is not there is left out. */
export type LaravelDevFileTimes = Readonly<Record<string, number>>

/**
 * Reads when `public/hot` and the fonts manifest were last written.
 *
 * Why it exists: whether a dev server of the learner answers is asked in the extension, and the plugin overwrites the files a moment later in Vite's process. A file with another time by then was written in between, whatever it holds: a server that starts anew can write the very address a dead one had left.
 * Called by the adapter of a Laravel page right before it asks `public/hot` for the last time, and by {@link ForeignDevFiles} right before the plugin writes.
 *
 * @param packageRoot - The application's folder.
 * @returns The times in milliseconds.
 * @example laravelDevFileTimes('/repo') // => { 'public/hot': 1798400000000.5 }
 */
export function laravelDevFileTimes(packageRoot: string): LaravelDevFileTimes {
  return Object.fromEntries(
    [LARAVEL_HOT_FILE, LARAVEL_FONTS_FILE].flatMap((name) => {
      try {
        return [[name, statSync(join(packageRoot, name)).mtimeMs]]
      } catch {
        // Nothing there, or nothing that can be read.
        return []
      }
    }),
  )
}
