import { openWithoutFollowing } from './openWithoutFollowing'
import { readUpToLimit } from './readUpToLimit'

/**
 * Reads a whole file through one open that follows no link and waits on no pipe, and never takes in more than the limit; why it exists: the Claude Code setup reads Codebook's own record of the entry from a path a learner can replace with a link or a pipe, and that read may neither follow the link nor hang on the pipe, nor allocate for a file that is far too large.
 * Called by `readRecordBytes` in `claudeMcpEntry.ts`, for the record read of the Claude Code setup ({@link readReceipt}, which follows no link). Claude Code's own configuration file is read by {@link readLinkedFileWithinLimit} instead, which resolves a link at its path first because Codebook writes nothing there. The status and the bytes both come from the one open file ({@link openWithoutFollowing}, {@link readUpToLimit}), so the limit applies to the file that is read, also when it grows after its status; the handle is closed in every case.
 * @param path - Absolute path of the file.
 * @param limitBytes - The largest size accepted.
 * @returns The bytes of a regular file within `limitBytes`; `undefined` for a pipe, a device or a folder, for a file larger than the limit (known at its status, or reached while it is read).
 * @throws What the open, the status or a read throws: `ENOENT` for a missing file, `ELOOP` for a link, `EACCES` for a file this user may not read. A caller that must tell a missing file from an unreadable one reads the error's `code`.
 * @example
 * await readRegularFileWithinLimit('/storage/claude-mcp/entry.json', 16_384) // => <Buffer 7b 22 …>; undefined for a folder or a file of 20 KiB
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
