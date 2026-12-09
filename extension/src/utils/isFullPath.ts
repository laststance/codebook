import * as nodePath from 'node:path'

/**
 * Says whether a path names where it starts, so it reads one file whatever the process's current drive and folder: on Linux and macOS a path from `/`; on Windows one from a drive with its separator (`C:\`) or from a network share (`\\server\share\`). A Windows path from `\` alone starts at whatever drive is current, and `C:name` in that drive's current folder, so neither names one installation.
 *
 * Called by the reconnect's look at a newer Codebook's receipt (`isRecordedInstallationUnusable` in `cursorSkillDeployment.ts`) before it looks up the publisher path that receipt records or opens the reference files below it: a path that is not full is looked up nowhere.
 * @param path - The path as recorded.
 * @param pathApi - The path rules of the system the path belongs to: this system's, unless a test passes `path.win32` or `path.posix`.
 * @returns `true` for a full path that names its start; `false` for a relative path, and on Windows for one from `\` alone or from a drive without a separator.
 * @example
 * isFullPath('C:\\Users\\ada\\ext\\publish-wiki.mjs', path.win32) // => true
 * isFullPath('\\Users\\ada\\ext\\publish-wiki.mjs', path.win32) // => false
 * isFullPath('/Users/ada/ext/publish-wiki.mjs', path.posix) // => true
 */
export function isFullPath(
  path: string,
  pathApi: Pick<typeof nodePath, 'isAbsolute' | 'parse' | 'sep'> = nodePath,
): boolean {
  if (!pathApi.isAbsolute(path)) return false
  // Only Windows has paths absolute to the current drive: there the root must name a drive or a share and end with a separator.
  if (pathApi.sep === '/') return true
  const { root } = pathApi.parse(path)
  return root.length > 1 && /[\\/]$/.test(root)
}
