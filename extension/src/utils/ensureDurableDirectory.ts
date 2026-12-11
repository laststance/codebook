import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

import { PRIVATE_DIRECTORY_MODE } from '../constants'

import { describeNoStorageFolder } from './describeNoStorageFolder'
import { syncDirectory } from './syncDirectory'
import { systemErrorCode } from './systemErrorCode'

/** Process-wide cache of already-synced directory inodes (`dev:ino:path`), populated only after {@link syncDirectory} succeeds. */
const syncedDirectoryKeys = new Set<string>()
/** Maps resolved directory paths to their last cached key so creating a child entry invalidates the parent's cache before `mkdir`. */
const syncedKeyByPath = new Map<string, string>()
/** Monotonic counter incremented on every directory creation batch so a concurrent sync cannot clear a newer mutation's pending marker. */
let directoryMutationGeneration = 0
/** Latest mutation generation requiring a flush for each directory path, cleared only when a sync covers that exact generation. */
const pendingSyncGeneration = new Map<string, number>()

/** Marks directories needing a flush at a fresh mutation generation and invalidates any cached clean state before `mkdir` mutates their entries. */
function markPendingSync(dirs: Iterable<string>): void {
  directoryMutationGeneration += 1
  for (const dir of dirs) {
    pendingSyncGeneration.set(dir, directoryMutationGeneration)
    const cachedKey = syncedKeyByPath.get(dir)
    if (cachedKey !== undefined) {
      syncedDirectoryKeys.delete(cachedKey)
      syncedKeyByPath.delete(dir)
    }
  }
}

/** Collects every pending-sync directory that is an ancestor of (or equal to) `target`. */
function pendingAncestorsOf(target: string): string[] {
  const matches: string[] = []
  for (const pending of pendingSyncGeneration.keys()) {
    if (isInsideDurableRoot(target, pending)) matches.push(pending)
  }
  return matches
}

/** Clears pending sync markers only if no newer mutation generation arrived during the flush, then caches `cacheKey` only when clean. */
function completeDirectorySync(
  dir: string,
  resolvedPath: string,
  dirGen: number | undefined,
  resolvedGen: number | undefined,
  cacheKey: string | undefined,
): void {
  if (dirGen !== undefined && pendingSyncGeneration.get(dir) === dirGen)
    pendingSyncGeneration.delete(dir)
  if (
    resolvedGen !== undefined &&
    pendingSyncGeneration.get(resolvedPath) === resolvedGen
  )
    pendingSyncGeneration.delete(resolvedPath)
  const stillPending =
    pendingSyncGeneration.has(dir) || pendingSyncGeneration.has(resolvedPath)
  if (!stillPending && cacheKey !== undefined) {
    syncedDirectoryKeys.add(cacheKey)
    syncedKeyByPath.set(dir, cacheKey)
    syncedKeyByPath.set(resolvedPath, cacheKey)
  }
}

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

/** Combines `directoryChain`, newly created directories, and any still-pending ancestor directories top-down without duplicates. */
function orderedDirsToSync(
  baseChain: readonly string[],
  existingParent: string | undefined,
  createdDirs: readonly string[],
  pendingAncestors: readonly string[],
): string[] {
  const combined = new Set<string>()
  if (existingParent !== undefined) combined.add(existingParent)
  for (const dir of baseChain) combined.add(dir)
  for (const dir of createdDirs) combined.add(dir)
  for (const dir of pendingAncestors) combined.add(dir)
  return [...combined].sort((left, right) => left.length - right.length)
}

/** Resolves a directory candidate to its concrete sync path and stat: rejects symlinks/non-directories at `target`, in `createdSet`, or inside `durableRoot`, while resolving symlinked external parents (e.g. macOS `/tmp -> /private/tmp`) via `realpath`. */
async function resolveSyncTarget(
  dir: string,
  mustBeRealDir: boolean,
  forceSync: boolean,
): Promise<
  { path: string; stat: Awaited<ReturnType<typeof lstat>> } | undefined
> {
  const stat = await lstat(dir, { bigint: true })
  if (stat.isDirectory()) return { path: dir, stat }
  if (mustBeRealDir)
    throw new Error(`Durable storage path is not a directory: ${dir}.`)
  if (!stat.isSymbolicLink()) return undefined
  const realDir = await realpath(dir)
  const realStat = await lstat(realDir, { bigint: true })
  if (realStat.isDirectory()) return { path: realDir, stat: realStat }
  if (forceSync)
    throw new Error(`Durable storage path is not a directory: ${realDir}.`)
  return undefined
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
  syncDir: (dir: string) => Promise<void> = syncDirectory,
): Promise<void> {
  const target = resolve(directoryPath)
  const stopAt = durableRoot ? resolve(durableRoot) : undefined
  const { existingParent, createdDirs } =
    await collectMissingDirectories(target)
  const newlyDirty: string[] = [...createdDirs]
  if (existingParent !== undefined) newlyDirty.push(existingParent)
  if (newlyDirty.length > 0) markPendingSync(newlyDirty)
  await mkdir(target, { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
  // Publish a fresh generation AFTER mkdir finishes so no concurrent sync started before mkdir completed can clear this mutation's marker.
  if (newlyDirty.length > 0) markPendingSync(newlyDirty)
  const pendingAncestors = pendingAncestorsOf(target)
  const createdSet = new Set<string>(createdDirs)
  const forceSync = new Set<string>([...newlyDirty, ...pendingAncestors])
  const dirs = orderedDirsToSync(
    directoryChain(target, durableRoot),
    existingParent,
    createdDirs,
    pendingAncestors,
  )
  for (const dir of dirs) {
    const mustBeRealDir =
      dir === target || createdSet.has(dir) || isInsideDurableRoot(dir, stopAt)
    const resolved = await resolveSyncTarget(
      dir,
      mustBeRealDir,
      forceSync.has(dir),
    )
    if (!resolved) continue
    const cacheKey =
      resolved.stat.ino !== 0n
        ? `${resolved.stat.dev}:${resolved.stat.ino}:${resolved.path}`
        : undefined
    if (
      !forceSync.has(dir) &&
      cacheKey !== undefined &&
      syncedDirectoryKeys.has(cacheKey)
    )
      continue
    const dirGen = pendingSyncGeneration.get(dir)
    const resolvedGen = pendingSyncGeneration.get(resolved.path)
    await syncDir(resolved.path)
    completeDirectorySync(dir, resolved.path, dirGen, resolvedGen, cacheKey)
  }
}

/**
 * Ensures a private storage folder exists durably and refuses any symlink or non-directory at `directoryPath` using {@link describeNoStorageFolder}.
 * Why it exists: {@link withStorageLock} and {@link RecordingStore} share identical non-directory refusal semantics so learners see actionable guidance rather than generic filesystem or sync errors.
 * @param subject - Storage folder label ("Learning storage" or "Recording root").
 * @param directoryPath - The storage folder to create and flush.
 * @param durableRoot - Optional known-durable ancestor root to flush from.
 * @throws An Error worded by {@link describeNoStorageFolder} when a symlink or non-directory stands at `directoryPath`, or any underlying creation/sync failure.
 * @example await ensureDurableStorageFolder('Recording root', '/storage/learning/recordings.v3', '/storage/learning')
 */
export async function ensureDurableStorageFolder(
  subject: string,
  directoryPath: string,
  durableRoot?: string,
): Promise<void> {
  const refusedCreation: unknown = await ensureDurableDirectory(
    directoryPath,
    durableRoot,
  ).then(
    () => undefined,
    (error: unknown) => error,
  )
  const standing = await lstat(directoryPath).catch(() => undefined)
  if (standing && !standing.isDirectory())
    throw new Error(describeNoStorageFolder(subject, directoryPath, standing))
  if (refusedCreation !== undefined) throw refusedCreation
}
