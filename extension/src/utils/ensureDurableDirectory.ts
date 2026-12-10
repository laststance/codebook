import { lstat, mkdir } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

import { PRIVATE_DIRECTORY_MODE } from '../constants'

import { syncDirectory } from './syncDirectory'
import { systemErrorCode } from './systemErrorCode'

/** Process-wide cache of already-synced directory inodes (`dev:ino:path`), populated only after {@link syncDirectory} succeeds. */
const syncedDirectoryKeys = new Set<string>()

/** Says whether `target` equals or sits inside `stopAt`. */
function isInsideDurableRoot(
  target: string,
  stopAt: string | undefined,
): boolean {
  if (stopAt === undefined) return false
  const rel = relative(stopAt, target)
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  )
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

/** Walks upward from `target` before `mkdir` to record every missing directory and the first already-existing parent whose directory entry will change. */
async function collectMissingDirectories(
  target: string,
): Promise<{ existingParent: string | undefined; createdDirs: string[] }> {
  const missing: string[] = []
  let current = target
  while (true) {
    const stat = await lstat(current).catch((error) => {
      if (systemErrorCode(error) === 'ENOENT') return undefined
      throw error
    })
    if (stat !== undefined) {
      return {
        existingParent: missing.length > 0 ? current : undefined,
        createdDirs: missing.reverse(),
      }
    }
    missing.push(current)
    const parent = dirname(current)
    if (parent === current)
      return { existingParent: undefined, createdDirs: missing.reverse() }
    current = parent
  }
}

/** Combines `directoryChain` and newly created directories top-down without duplicates. */
function orderedDirsToSync(
  baseChain: readonly string[],
  existingParent: string | undefined,
  createdDirs: readonly string[],
): string[] {
  const combined = new Set<string>()
  if (existingParent !== undefined) combined.add(existingParent)
  for (const dir of baseChain) combined.add(dir)
  for (const dir of createdDirs) combined.add(dir)
  return [...combined].sort((left, right) => left.length - right.length)
}

/**
 * Ensures `directoryPath` exists with private permissions and calls {@link syncDirectory} top-down from `durableRoot` (and any existing parent receiving new subdirectories) through `directoryPath`, caching each directory only after its sync succeeds and bypassing the cache whenever `mkdir` inserted new child entries.
 * Why it exists: creating nested storage directories with `mkdir(..., { recursive: true })` leaves new directory entries unsynced until every created parent and its already-existing parent are flushed; called by {@link withStorageLock}, {@link LearningLibrary} and {@link RecordingStore}.
 * @param directoryPath - The storage directory to create and make durable.
 * @param durableRoot - Known-durable ancestor root to start syncing from; defaults to `dirname(directoryPath)`.
 * @example await ensureDurableDirectory('/storage/learning/recordings.v2/study-1', '/storage/learning')
 */
export async function ensureDurableDirectory(
  directoryPath: string,
  durableRoot?: string,
): Promise<void> {
  const target = resolve(directoryPath)
  const { existingParent, createdDirs } =
    await collectMissingDirectories(target)
  await mkdir(target, { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
  const forceSync = new Set<string>(createdDirs)
  if (existingParent !== undefined) forceSync.add(existingParent)
  const dirs = orderedDirsToSync(
    directoryChain(target, durableRoot),
    existingParent,
    createdDirs,
  )
  for (const dir of dirs) {
    const stat = await lstat(dir, { bigint: true })
    if (!stat.isDirectory()) {
      if (forceSync.has(dir))
        throw new Error(`Durable storage path is not a directory: ${dir}.`)
      continue
    }
    const cacheKey =
      stat.ino !== 0n ? `${stat.dev}:${stat.ino}:${dir}` : undefined
    if (
      !forceSync.has(dir) &&
      cacheKey !== undefined &&
      syncedDirectoryKeys.has(cacheKey)
    )
      continue
    await syncDirectory(dir)
    if (cacheKey !== undefined) syncedDirectoryKeys.add(cacheKey)
  }
}
