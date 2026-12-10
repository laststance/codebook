import { open } from 'node:fs/promises'

import { systemErrorCode } from './systemErrorCode'

/** OS/filesystem error codes where opening or fsyncing a directory is unsupported and treated as a graceful no-op (e.g., Windows). */
const UNSUPPORTED_DIR_SYNC_CODES = new Set([
  'EINVAL',
  'EBADF',
  'EPERM',
  'EISDIR',
])

/**
 * Flushes directory entry metadata to disk with POSIX `open` + `fsync`, treating only OS-level unsupported-directory-fsync codes (`EINVAL`, `EBADF`, `EPERM`, `EISDIR`) as a no-op.
 * Why it exists: atomic file renames and unlinks require parent-directory `fsync` barriers to survive power loss; called by {@link ensureDurableDirectory} and the `<studyId>.commit.json` commit protocol.
 * @param directoryPath - The directory whose entries should be flushed.
 * @throws Any error other than `EINVAL`, `EBADF`, `EPERM`, or `EISDIR`.
 * @example await syncDirectory('/storage/learning')
 */
export async function syncDirectory(directoryPath: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(directoryPath, 'r')
    await handle.sync()
  } catch (error) {
    const code = systemErrorCode(error)
    if (code !== undefined && UNSUPPORTED_DIR_SYNC_CODES.has(code)) return
    throw error
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
