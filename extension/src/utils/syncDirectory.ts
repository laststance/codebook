import { constants as fsConstants } from 'node:fs'
import { open } from 'node:fs/promises'

import { systemErrorCode } from './systemErrorCode'

/** OS/filesystem error codes where `fsync` on a directory descriptor is unsupported on Windows. */
const WINDOWS_UNSUPPORTED_SYNC_CODES = new Set([
  'EINVAL',
  'EBADF',
  'EPERM',
  'EISDIR',
])

/** Error codes treated as unsupported directory `open` on Windows vs POSIX (never silencing POSIX `EPERM`, `ELOOP`, or `ENOTDIR`). */
function isUnsupportedDirOpenCode(code: string | undefined): boolean {
  if (code === undefined) return false
  if (process.platform === 'win32')
    return WINDOWS_UNSUPPORTED_SYNC_CODES.has(code)
  return code === 'EISDIR' || code === 'EINVAL'
}

/** Error codes treated as unsupported directory `handle.sync()` on Windows vs POSIX (propagating POSIX `EPERM` and `EBADF`). */
function isUnsupportedDirSyncCode(code: string | undefined): boolean {
  if (code === undefined) return false
  if (process.platform === 'win32')
    return WINDOWS_UNSUPPORTED_SYNC_CODES.has(code)
  return code === 'EINVAL'
}

/**
 * Flushes directory entry metadata to disk with POSIX `open(O_RDONLY | O_DIRECTORY | O_NOFOLLOW)` + `fsync`, atomically rejecting symlinks and non-directories without a `lstat`/`open` TOCTOU window and treating only OS-level unsupported-directory-fsync codes as a no-op.
 * Why it exists: atomic file renames and unlinks require parent-directory `fsync` barriers to survive power loss; called by {@link ensureDurableDirectory} and the `<studyId>.commit.json` commit protocol.
 * @param directoryPath - The directory whose entries should be flushed.
 * @throws Any real error (including POSIX `EPERM`, `EBADF`, `ELOOP`, or `ENOTDIR` on open/sync).
 * @example await syncDirectory('/storage/learning')
 */
export async function syncDirectory(directoryPath: string): Promise<void> {
  const openFlags =
    process.platform === 'win32'
      ? 'r'
      : fsConstants.O_RDONLY |
        (fsConstants.O_DIRECTORY ?? 0) |
        (fsConstants.O_NOFOLLOW ?? 0)
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(directoryPath, openFlags)
  } catch (error) {
    if (isUnsupportedDirOpenCode(systemErrorCode(error))) return
    throw error
  }
  try {
    await handle.sync()
  } catch (error) {
    if (isUnsupportedDirSyncCode(systemErrorCode(error))) return
    throw error
  } finally {
    await handle.close().catch(() => undefined)
  }
}
