import { openWithoutFollowing } from './openWithoutFollowing'
import { readUpToLimit } from './readUpToLimit'

/**
 * Reads a whole file through one open that follows no link and waits on no pipe, and never takes in more than the limit; why it exists: the Claude Code setup reads two files of other programs' making (its own record of the entry and Claude Code's configuration file), and neither read may hang on a pipe or allocate for a file that is far too large.
 * Called by `readClaudeConfigFile` in `claudeMcpEntry.ts` for Claude Code's configuration file (on the path with its links resolved first, because Codebook writes nothing there) and by the record read of the Claude Code setup ({@link readReceipt}, which follows no link). The status and the bytes both come from the one open file ({@link openWithoutFollowing}, {@link readUpToLimit}), so the limit applies to the file that is read, also when it grows after its status; the handle is closed in every case.
 * @param path - Absolute path of the file.
 * @param limitBytes - The largest size accepted.
 * @returns The bytes of a regular file within `limitBytes`; `undefined` for a pipe, a device or a folder, for a file larger than the limit (known at its status, or reached while it is read).
 * @throws What the open, the status or a read throws: `ENOENT` for a missing file, `ELOOP` for a link, `EACCES` for a file this user may not read. A caller that must tell a missing file from an unreadable one reads the error's `code`.
 * @example
 * await readRegularFileWithinLimit('/home/me/.claude.json', 67_108_864) // => <Buffer 7b 22 …>; undefined for a folder or a file of 70 MiB
 */
export async function readRegularFileWithinLimit(
  path: string,
  limitBytes: number,
): Promise<Buffer | undefined> {
  const file = await openWithoutFollowing(path)
  try {
    const status = await file.stat()
    // A pipe, a device or a folder is never read, and a file already larger than the limit is not read at all.
    if (!status.isFile() || status.size > limitBytes) return undefined
    return await readUpToLimit(file, status.size, limitBytes)
  } finally {
    // A handle that cannot be closed changes no answer.
    await file.close().catch(() => undefined)
  }
}
