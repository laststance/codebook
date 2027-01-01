import { escapeRegExp } from './escapeRegExp'
import { folderInAddress } from './folderInAddress'

/**
 * Writes the pattern of the scripts that hold the modules of a Next server built by Turbopack, those of the Edge runtime included, for a breakpoint at the first line of each.
 * Called by {@link ChunkStarts}. The folder alone is named: Node names a script by its real path, which can begin otherwise than the path the run knows.
 * @param buildFolder - The folder Next builds into, relative to the application with `/` between its parts: `.next/dev`, or `.next` before Next 16.
 * @returns The source of a regular expression over the addresses the runtime gives its scripts.
 * @example new RegExp(chunkStartPatternOf('.next/dev')).test('file:///shop/.next/dev/server/chunks/ssr/_1p._.js') // => true
 */
export function chunkStartPatternOf(buildFolder: string): string {
  return `${escapeRegExp(`/${folderInAddress(buildFolder)}/server/`)}(?:edge/)?chunks/.*\\.js$`
}
