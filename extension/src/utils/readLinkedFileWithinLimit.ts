import { realpath } from 'node:fs/promises'

import { openWithoutFollowing } from './openWithoutFollowing'
import { readUpToLimit } from './readUpToLimit'
import { systemErrorCode } from './systemErrorCode'

/** Why a path that exists gave no bytes: this user may not read it (`no-read-right`), it is no regular file (`not-regular`), it is larger than the limit (`too-large`), or it could not be taken in for another reason, one that vanished after its resolution included (`failed`). */
export type LinkedFileRefusal =
  'no-read-right' | 'not-regular' | 'too-large' | 'failed'

/**
 * What {@link readLinkedFileWithinLimit} found.
 * - `absent`: nothing stands at the path (also a link to nothing).
 * - `refused`: something stands there that gave no bytes, and why.
 * - `read`: the regular file the path leads to, with its real path, the identity of the file that was opened (device and inode number) and its bytes.
 */
type LinkedFileRead =
  | { status: 'absent' }
  | { status: 'refused'; refusal: LinkedFileRefusal }
  | { status: 'read'; target: string; fileId: string; bytes: Buffer }

/**
 * Sorts a failed system call into the reason a caller words, so no caller reads error codes of its own.
 * Called by {@link readLinkedFileWithinLimit} for the failure of the resolution and of the open, and by `dropInFileNames` in `claudeMcpEntry.ts` for the failed listing of a folder.
 * @param error - What the call threw.
 * @returns `no-read-right` for `EACCES` and `EPERM`, `not-regular` for `EISDIR` and `ENOTREG`, `failed` for every other failure (a missing file too, because the caller reaches this only for a file that was there a moment before).
 * @example refusalOfFailure(Object.assign(new Error('denied'), { code: 'EACCES' })) // => 'no-read-right'
 */
export function refusalOfFailure(error: unknown): LinkedFileRefusal {
  const code = systemErrorCode(error)
  if (code === 'EACCES' || code === 'EPERM') return 'no-read-right'
  if (code === 'EISDIR' || code === 'ENOTREG') return 'not-regular'
  return 'failed'
}

/**
 * Reads an opened path's file once, within the limit, and names the file by the device and the inode number of the open file itself; called by {@link readLinkedFileWithinLimit} with a path whose links are already resolved.
 * @param target - The resolved path.
 * @param limitBytes - The largest size accepted.
 * @returns The read, or the refusal for a pipe, a device or a folder (`not-regular`) and for a file larger than the limit at its status or while it is read (`too-large`).
 * @throws What the open, the status or a read throws.
 * @example await readResolvedFile('/data/dotfiles/claude.json', 1_048_576) // => { status: 'read', target: '/data/dotfiles/claude.json', fileId: '16777230:9786241', bytes: <Buffer …> }
 */
async function readResolvedFile(
  target: string,
  limitBytes: number,
): Promise<LinkedFileRead> {
  const file = await openWithoutFollowing(target)
  try {
    const status = await file.stat({ bigint: true })
    // A pipe, a device or a folder is never read.
    if (!status.isFile()) return { status: 'refused', refusal: 'not-regular' }
    if (status.size > BigInt(limitBytes))
      return { status: 'refused', refusal: 'too-large' }
    const bytes = await readUpToLimit(file, Number(status.size), limitBytes)
    // The byte past the limit arrived: the file grew after its status.
    if (bytes === undefined) return { status: 'refused', refusal: 'too-large' }
    return {
      status: 'read',
      target,
      fileId: `${status.dev}:${status.ino}`,
      bytes,
    }
  } finally {
    // A handle that cannot be closed changes no answer.
    await file.close().catch(() => undefined)
  }
}

/**
 * Reads a file of another program through a link at its path, within a size limit, and tells what stands there as a value, never as a throw.
 * Why it exists: Claude Code's configuration file, a `.mcp.json` in the home folder and the managed files of an organization are kept by dotfiles tools as links, and Codebook only reads them (it writes nothing there), so the path is resolved (`realpath`) and the resolved path is opened once without following a link ({@link openWithoutFollowing}), which refuses a link swapped in after the resolution. Status and bytes come from that one open file ({@link readUpToLimit}), so the limit and the returned identity belong to the file that was read.
 * Called by `readClaudeJsonFile` in `claudeMcpEntry.ts`. Only a path that does not resolve because nothing is there (`ENOENT`) is `absent`; a file that vanishes between the resolution and the open is `refused` (`failed`), so a caller never reads a file that was there as one that is not.
 * @param path - The path as the caller spells it; a link at it is followed for the read.
 * @param limitBytes - The largest size accepted.
 * @returns See {@link LinkedFileRead}.
 * @example await readLinkedFileWithinLimit('/home/me/.claude.json', 67_108_864) // => { status: 'read', target: '/data/dotfiles/claude.json', fileId: '16777230:9786241', bytes: <Buffer 7b 22 …> }
 */
export async function readLinkedFileWithinLimit(
  path: string,
  limitBytes: number,
): Promise<LinkedFileRead> {
  let target: string
  try {
    target = await realpath(path)
  } catch (error) {
    // Only a path with nothing behind it holds no file; every other failure of the resolution is no answer.
    return systemErrorCode(error) === 'ENOENT'
      ? { status: 'absent' }
      : { status: 'refused', refusal: refusalOfFailure(error) }
  }
  try {
    return await readResolvedFile(target, limitBytes)
  } catch (error) {
    // The path resolved, so a failure now (a vanished file included) is no answer and never reads as absent.
    return { status: 'refused', refusal: refusalOfFailure(error) }
  }
}
