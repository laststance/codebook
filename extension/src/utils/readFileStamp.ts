import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'

/** Reads a file's status with exact numbers: `stat` of `node:fs/promises`, or the one the caller's own module imported. */
type ReadExactStatus = (
  path: string,
  options: { bigint: true },
) => Promise<Pick<BigIntStats, 'ino' | 'mtimeNs' | 'size'>>

/**
 * Names one file by its inode number, its modification time in nanoseconds and its size, so a caller can tell later whether the same file is still there unchanged without reading it.
 *
 * All three are read exactly: a number would round an inode number above 2^53, which a file id on NTFS can be.
 * Called by {@link readWikiWatchStamp} for the Wiki manifest and each receipt it watches, and by {@link createBunTestReadinessCheck} for the usable Bun it remembers.
 * @param path - The file; a link is followed to the file it names.
 * @param readStatus - Reads the status; `stat` unless the caller passes the one its own module imported.
 * @returns
 * - `'<ino>:<mtimeNs>:<size>'` for a file whose status could be read
 * - `undefined` when it is missing or cannot be read
 * @example
 * await readFileStamp('/Users/learner/.bun/bin/bun') // => '41203398:1790000000123456789:61734320'
 * await readFileStamp('/no/such/file')              // => undefined
 */
export async function readFileStamp(
  path: string,
  readStatus: ReadExactStatus = stat,
): Promise<string | undefined> {
  const fileStat = await readStatus(path, { bigint: true }).catch(
    () => undefined,
  )
  return fileStat
    ? `${fileStat.ino}:${fileStat.mtimeNs}:${fileStat.size}`
    : undefined
}
