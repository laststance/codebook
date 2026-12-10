import { lstat, mkdir } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'

import { PRIVATE_DIRECTORY_MODE } from '../constants'

import { syncDirectory } from './syncDirectory'

/** Process-wide cache of already-synced directory inodes (`dev:ino:path`), populated only after {@link syncDirectory} succeeds. */
const syncedDirectoryKeys = new Set<string>()

/** Says whether `target` equals or sits inside `stopAt`. */
function isInsideDurableRoot(
  target: string,
  stopAt: string | undefined,
): boolean {
  if (stopAt === undefined) return false
  const rel = relative(stopAt, target)
  return rel !== '..' && !rel.startsWith('..')
}

/** Collects ancestor directories top-down from `root` (or `dirname(target)`) through `target`. */
function directoryChain(target: string, durableRoot?: string): string[] {
  const chain: string[] = []
  const stopAt = durableRoot ? resolve(durableRoot) : undefined
  const insideRoot = isInsideDurableRoot(target, stopAt)
  let current = target
  while (true) {
    chain.push(current)
    const parent = dirname(current)
    if (parent === current) break
    if (insideRoot && current === stopAt) {
      // Also sync the parent of a newly created durableRoot once.
      chain.push(parent)
      break
    }
    if (!insideRoot && chain.length >= 2) break
    current = parent
  }
  return chain.reverse()
}

/**
 * Ensures `directoryPath` exists with private permissions and calls {@link syncDirectory} top-down from `durableRoot` through `directoryPath`, caching each directory only after its sync succeeds.
 * Why it exists: creating nested storage directories with `mkdir(..., { recursive: true })` leaves new directory entries unsynced until every created parent is flushed; called by {@link withStorageLock}, {@link LearningLibrary} and {@link RecordingStore}.
 * @param directoryPath - The storage directory to create and make durable.
 * @param durableRoot - Known-durable ancestor root to start syncing from; defaults to `dirname(directoryPath)`.
 * @example await ensureDurableDirectory('/storage/learning/recordings.v2/study-1', '/storage/learning')
 */
export async function ensureDurableDirectory(
  directoryPath: string,
  durableRoot?: string,
): Promise<void> {
  const target = resolve(directoryPath)
  await mkdir(target, { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
  for (const dir of directoryChain(target, durableRoot)) {
    const stat = await lstat(dir, { bigint: true }).catch(() => undefined)
    if (!stat?.isDirectory()) continue
    const cacheKey =
      stat.ino !== 0n ? `${stat.dev}:${stat.ino}:${dir}` : undefined
    if (cacheKey !== undefined && syncedDirectoryKeys.has(cacheKey)) continue
    await syncDirectory(dir)
    if (cacheKey !== undefined) syncedDirectoryKeys.add(cacheKey)
  }
}
