import { lstat, open } from 'node:fs/promises'

import { systemErrorCode } from './systemErrorCode'

/** OS/filesystem error codes where `fsync` on a directory descriptor is unsupported on Windows. */
const WINDOWS_UNSUPPORTED_SYNC_CODES = new Set([
  'EINVAL',
  'EBADF',
  'EPERM',
  'EISDIR',
])

/** Error codes treated as unsupported directory `open('r')` on Windows vs POSIX (never silencing POSIX `EPERM`). */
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
 * Flushes directory entry metadata to disk with POSIX `open` + `fsync`, verifying real directory identity on POSIX so symlinks are never followed and treating only OS-level unsupported-directory-fsync codes as a no-op.
 * Why it exists: atomic file renames and unlinks require parent-directory `fsync` barriers to survive power loss; called by {@link ensureDurableDirectory} and the `<studyId>.commit.json` commit protocol.
 * @param directoryPath - The directory whose entries should be flushed.
 * @throws Any real error (including POSIX `EPERM` or `EBADF` on open/sync, or a non-directory/symlink path).
 * @example await syncDirectory('/storage/learning')
 */
export async function syncDirectory(directoryPath: string): Promise<void> {
  if (process.platform !== 'win32') {
    const stat = await lstat(directoryPath)
    if (!stat.isDirectory())
      throw new Error(`Cannot sync non-directory path: ${directoryPath}.`)
  }
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(directoryPath, 'r')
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
