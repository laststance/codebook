import type { BigIntStats } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'

import { LINKED_FILE_REREAD_ATTEMPTS_MAX } from '../constants'

import { openWithoutFollowing } from './openWithoutFollowing'
import { readUpToLimit } from './readUpToLimit'
import { systemErrorCode } from './systemErrorCode'

/** Why a path that exists gave no bytes: this user may not read it (`no-read-right`), it is no regular file (`not-regular`), it is larger than the limit (`too-large`), it kept leading to another file (a link repointed, a file replaced by a rename) every time the whole read was repeated (`changed`), or it could not be taken in for another reason, one that vanished after its resolution included (`failed`). */
export type LinkedFileRefusal =
  'no-read-right' | 'not-regular' | 'too-large' | 'changed' | 'failed'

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

/** The `read` answer of {@link LinkedFileRead}, which {@link readResolvedFile} gives and {@link refusalIfRetargeted} checks. */
type FileRead = Extract<LinkedFileRead, { status: 'read' }>

/**
 * Names a file by the device and the inode number of its status, the identity every answer of this module carries; called by {@link readResolvedFile} for the open file and by {@link refusalIfRetargeted} for the file the path leads to afterwards, so the two are compared in one spelling.
 * @param status - A status read with `{ bigint: true }`, because an inode number can be larger than a `number` holds exactly.
 * @returns `<device>:<inode>` as decimal digits.
 * @example fileIdOf(await lstat('/data/dotfiles/claude.json', { bigint: true })) // => '16777230:9786241'
 */
const fileIdOf = (status: BigIntStats): string => `${status.dev}:${status.ino}`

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
      fileId: fileIdOf(status),
      bytes,
    }
  } finally {
    // A handle that cannot be closed changes no answer.
    await file.close().catch(() => undefined)
  }
}

/**
 * Checks, once the bytes are read, that the path still leads to the file that was read; called by {@link readOnce} before it hands the bytes out.
 * Why it exists: a dotfiles update can repoint a link at the path, or replace the file it points to, between the first resolution and the end of the read, and the bytes of the file that was opened would then be taken for what the path declares now. The path is resolved again and the file it resolves to is looked at without following a link; both must be the real path and the identity of the file that was read.
 * @param path - The path as the caller spells it.
 * @param read - What {@link readResolvedFile} read.
 * @returns `undefined` when the path still leads to the file that was read; `changed` when it leads to another real path or to another file at the same real path (replaced by a rename), which {@link readLinkedFileWithinLimit} answers by reading again; `failed` when it leads to nothing; the refusal of {@link refusalOfFailure} when the check itself is refused (a folder that may no longer be entered).
 * @example await refusalIfRetargeted('/home/me/.mcp.json', { status: 'read', target: '/data/a.json', fileId: '16777230:9786241', bytes }) // => undefined, or 'changed' once the link points at '/data/b.json'
 */
async function refusalIfRetargeted(
  path: string,
  read: FileRead,
): Promise<LinkedFileRefusal | undefined> {
  try {
    const target = await realpath(path)
    if (target !== read.target) return 'changed'
    const status = await lstat(target, { bigint: true })
    return fileIdOf(status) === read.fileId ? undefined : 'changed'
  } catch (error) {
    // Nothing stands at the path any more (`ENOENT` too, because the file was there while it was read), or it cannot be looked at: no answer.
    return refusalOfFailure(error)
  }
}

/**
 * Resolves a path, reads the file it leads to once, and checks that the path still leads to that file; called by {@link readLinkedFileWithinLimit} for each attempt of the whole read.
 * @param path - The path as the caller spells it; a link at it is followed for the read.
 * @param limitBytes - The largest size accepted.
 * @returns See {@link LinkedFileRead}; `refused` as `changed` when only the check after the read found that the path leads to another file by then.
 * @example await readOnce('/home/me/.claude.json', 67_108_864) // => { status: 'read', target: '/data/dotfiles/claude.json', fileId: '16777230:9786241', bytes: <Buffer 7b 22 …> }
 */
async function readOnce(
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
  let read: LinkedFileRead
  try {
    read = await readResolvedFile(target, limitBytes)
  } catch (error) {
    // The path resolved, so a failure now (a vanished file included) is no answer and never reads as absent.
    return { status: 'refused', refusal: refusalOfFailure(error) }
  }
  // A refusal needs no second look: it hands out no bytes.
  if (read.status !== 'read') return read
  const refusal = await refusalIfRetargeted(path, read)
  return refusal === undefined ? read : { status: 'refused', refusal }
}

/**
 * Reads a file of another program through a link at its path, within a size limit, and tells what stands there as a value, never as a throw.
 * Why it exists: Claude Code's configuration file, a `.mcp.json` in the home folder and the managed files of an organization are kept by dotfiles tools as links, and Codebook only reads them (it writes nothing there), so the path is resolved (`realpath`) and the resolved path is opened once without following a link ({@link openWithoutFollowing}), which refuses a link swapped in after the resolution. Status and bytes come from that one open file ({@link readUpToLimit}), so the limit and the returned identity belong to the file that was read.
 * Called by `readClaudeJsonFile` in `claudeMcpEntry.ts`. Only a path that does not resolve because nothing is there (`ENOENT`) is `absent`; a file that vanishes between the resolution and the open is `refused` (`failed`), so a caller never reads a file that was there as one that is not.
 * The path is resolved again after the read ({@link refusalIfRetargeted}): a path that leads to another file by then (a link repointed, a file replaced) never has the bytes of the old file handed out as what the path declares now. Claude Code replaces `.claude.json` by a rename at every write, so such a change is often benign: the whole read is repeated up to {@link LINKED_FILE_REREAD_ATTEMPTS_MAX} more times, and a file that still changes is `refused` (`changed`). A file that is gone by the check is `refused` (`failed`) at once, with no repeat.
 * @param path - The path as the caller spells it; a link at it is followed for the read.
 * @param limitBytes - The largest size accepted.
 * @returns See {@link LinkedFileRead}.
 * @example await readLinkedFileWithinLimit('/home/me/.claude.json', 67_108_864) // => { status: 'read', target: '/data/dotfiles/claude.json', fileId: '16777230:9786241', bytes: <Buffer 7b 22 …> }
 */
export async function readLinkedFileWithinLimit(
  path: string,
  limitBytes: number,
): Promise<LinkedFileRead> {
  let read = await readOnce(path, limitBytes)
  // Only a change found by the check after the read is worth another read; every other answer is final.
  for (
    let rereads = 0;
    rereads < LINKED_FILE_REREAD_ATTEMPTS_MAX &&
    read.status === 'refused' &&
    read.refusal === 'changed';
    rereads += 1
  )
    read = await readOnce(path, limitBytes)
  return read
}
