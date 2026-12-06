import { stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join, sep } from 'node:path'

import { isCommandStartable } from './isCommandStartable'

/**
 * Tells whether two paths lead to one file, by the device and the inode number a status reports through links.
 * @param first - A path.
 * @param second - Another path.
 * @returns `true` when both lead to the same file; `false` when they lead to different files or either cannot be looked at.
 * @example await leadsToSameFile('/opt/homebrew/bin/node', '/opt/homebrew/Cellar/node/24.1.0/bin/node') // => true while the link points there
 */
async function leadsToSameFile(
  first: string,
  second: string,
): Promise<boolean> {
  try {
    const [firstStatus, secondStatus] = await Promise.all([
      stat(first, { bigint: true }),
      stat(second, { bigint: true }),
    ])
    return (
      firstStatus.dev === secondStatus.dev &&
      firstStatus.ino === secondStatus.ino
    )
  } catch {
    return false
  }
}

/**
 * Finds the path at which the learner's `node` stands, links not resolved, for an entry that must keep working after a Node upgrade.
 * Why it exists: the Node that passed the version check reports its real path (`process.execPath`, resolved through every link), and a Homebrew, nvm, fnm, volta or asdf install keeps that file in a versioned folder, so an entry that names it breaks at the next upgrade and the editor shows nothing for a server that cannot start. The path the learner's `node` was found at (a link that follows the upgrade) is the one to hand out, but only when it leads to the very file the check ran on.
 * Called by the Antigravity setup after its Node lookup, for the command of the entry the learner pastes.
 * @param configuredExecutable - The `codebook.nodeExecutable` setting: an absolute path, or a bare name that is looked up in `searchPath` the way a start would (`node` by default).
 * @param verifiedExecutable - The real path of the Node that passed the version check.
 * @param searchPath - The folders a bare name is looked up in, separated as `PATH` is; the process's own `PATH` by default.
 * @returns The path `configuredExecutable` leads to, links kept, when it leads to the same file as `verifiedExecutable`; otherwise `verifiedExecutable` (a shim that starts another program, no place found, a relative path).
 * @example await findStableNodePath('node', '/opt/homebrew/Cellar/node/24.1.0/bin/node', '/opt/homebrew/bin:/usr/bin') // => '/opt/homebrew/bin/node'
 * @example await findStableNodePath('/Users/me/.volta/bin/node', '/Users/me/.volta/tools/image/node/24.1.0/bin/node') // => '/Users/me/.volta/tools/image/node/24.1.0/bin/node', because the shim is another file
 */
export async function findStableNodePath(
  configuredExecutable: string,
  verifiedExecutable: string,
  searchPath: string | undefined = process.env.PATH,
): Promise<string> {
  // A relative spelling depends on the folder the editor was opened from, so it never names a stable place.
  const candidates = isAbsolute(configuredExecutable)
    ? [configuredExecutable]
    : configuredExecutable.includes(sep)
      ? []
      : (searchPath ?? '')
          .split(delimiter)
          .filter((folder) => isAbsolute(folder))
          .map((folder) => join(folder, configuredExecutable))
  // The first place whose file can be started is the one a start would run.
  for (const candidate of candidates) {
    if (!(await isCommandStartable(candidate))) continue
    return (await leadsToSameFile(candidate, verifiedExecutable))
      ? candidate
      : verifiedExecutable
  }
  return verifiedExecutable
}
