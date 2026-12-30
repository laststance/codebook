import { StudyError } from '../errors'

/**
 * Pins one hash for each file of a run, and refuses a file that changed between two reads of the preparation: it can be read as the surface, as a stop's source and as the page behind the popup.
 * Called by {@link resolveChromeExtensionRun} for each run that it resolves.
 * @param files - Each file's real path with the hash of the bytes that were read.
 * @throws `SOURCE_CHANGED` for one path with two hashes.
 * @example pinHashes([['/repo/popup.html', 'ab…'], ['/repo/popup.js', 'cd…']]) // => { '/repo/popup.html': 'ab…', '/repo/popup.js': 'cd…' }
 */
export function pinHashes(
  files: readonly (readonly [path: string, hash: string])[],
): Record<string, string> {
  const pinned: Record<string, string> = {}
  for (const [path, hash] of files) {
    if (pinned[path] !== undefined && pinned[path] !== hash)
      throw new StudyError(
        'SOURCE_CHANGED',
        'A file changed while preparing the extension run; start a new run so every pinned hash matches what is served.',
      )
    pinned[path] = hash
  }
  return pinned
}
