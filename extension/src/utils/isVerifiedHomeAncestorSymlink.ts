import type { BigIntStats } from 'node:fs'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import {
  HOME_ANCESTOR_SYMLINK_MAX_HOPS,
  POSIX_WORLD_WRITABLE_MODE_BIT,
} from '../constants'

import { isInsideFolder } from './isInsideFolder'

/** Injectable environment overrides for {@link isVerifiedHomeAncestorSymlink} tests. */
type HomeAncestorSymlinkCheckOptions = {
  /** Operating system platform; `win32` always returns `false`. Defaults to `process.platform`. */
  platform?: NodeJS.Platform
  /** Effective POSIX user id lookup; absent returns `false`. Defaults to `process.geteuid ?? process.getuid`. */
  getuid?: (() => number) | undefined
}

/**
 * Checks whether one existing real directory is non-symlink, owned by `expectedUid`, and not world-writable.
 *
 * @param directoryPath - Canonical directory path to verify.
 * @param expectedUid - Current POSIX effective user id as `bigint` (matching `BigIntStats.uid`).
 * @returns `true` only for a real non-symlink directory owned by `expectedUid` without the `o+w` bit.
 */
async function isOwnedSafeDirectory(
  directoryPath: string,
  expectedUid: bigint,
): Promise<boolean> {
  const stats = await lstat(directoryPath, { bigint: true }).catch(
    () => undefined,
  )
  if (!stats || stats.isSymbolicLink() || !stats.isDirectory()) return false
  if (stats.uid !== expectedUid) return false
  return (Number(stats.mode) & POSIX_WORLD_WRITABLE_MODE_BIT) === 0
}

/**
 * Verifies that every real directory from `realHome` down to `directoryPath` (inclusive) is owned by `expectedUid` and not world-writable.
 *
 * @param realHome - Canonical `$HOME` directory path.
 * @param directoryPath - Canonical directory path equal to or strictly inside `realHome`.
 * @param expectedUid - Current POSIX effective user id as `bigint`.
 * @returns `true` only when `realHome` and every component down to `directoryPath` pass {@link isOwnedSafeDirectory}.
 */
async function areDirectoriesOwnedAndSafe(
  realHome: string,
  directoryPath: string,
  expectedUid: bigint,
): Promise<boolean> {
  if (!(await isOwnedSafeDirectory(realHome, expectedUid))) return false
  const segments = relative(realHome, directoryPath).split(sep).filter(Boolean)
  let current = realHome
  for (const segment of segments) {
    current = join(current, segment)
    if (!(await isOwnedSafeDirectory(current, expectedUid))) return false
  }
  return true
}

/**
 * Resolves one symlink hop's next path relative to the real parent directory (matching POSIX kernel resolution) and ensures its parent remains inside `realHome` with safe ownership/permissions.
 *
 * @param currentPath - Current symlink path being followed.
 * @param realHome - Canonical `$HOME` directory path.
 * @param expectedUid - Current POSIX effective user id as `bigint`.
 * @returns The next path to inspect, or `undefined` if the link cannot be read or bounces outside `realHome` or through unsafe directories.
 */
async function resolveContainedHop(
  currentPath: string,
  realHome: string,
  expectedUid: bigint,
): Promise<string | undefined> {
  const linkTarget = await readlink(currentPath).catch(() => undefined)
  if (linkTarget === undefined) return undefined
  let nextPath: string
  if (isAbsolute(linkTarget)) {
    nextPath = linkTarget
  } else {
    const currentRealParent = await realpath(dirname(currentPath)).catch(
      () => undefined,
    )
    if (currentRealParent === undefined) return undefined
    nextPath = resolve(currentRealParent, linkTarget)
  }
  const nextRealParent = await realpath(dirname(nextPath)).catch(
    () => undefined,
  )
  if (
    nextRealParent === undefined ||
    (nextRealParent !== realHome && !isInsideFolder(realHome, nextRealParent))
  )
    return undefined
  if (
    !(await areDirectoriesOwnedAndSafe(realHome, nextRealParent, expectedUid))
  )
    return undefined
  return nextPath
}

/**
 * Verifies ownership and `$HOME` containment of every symlink hop starting from `startPath` without checking symlink mode bits (Linux ordinary symlinks always report `0o777`).
 *
 * @param startPath - Symlink path to follow step by step.
 * @param firstStats - `BigIntStats` already read for `startPath`.
 * @param realHome - Canonical `$HOME` directory path.
 * @param expectedUid - Current POSIX effective user id as `bigint`.
 * @returns `true` only when every symlink hop is owned by `expectedUid`, stays inside `realHome`, and terminates within {@link HOME_ANCESTOR_SYMLINK_MAX_HOPS}.
 */
async function areSymlinkHopsOwnedAndContained(
  startPath: string,
  firstStats: Pick<BigIntStats, 'isSymbolicLink' | 'uid'>,
  realHome: string,
  expectedUid: bigint,
): Promise<boolean> {
  let currentPath = startPath
  let currentStats: Pick<BigIntStats, 'isSymbolicLink' | 'uid'> | undefined =
    firstStats
  for (let hop = 0; hop < HOME_ANCESTOR_SYMLINK_MAX_HOPS; hop += 1) {
    if (!currentStats?.isSymbolicLink()) return currentStats !== undefined
    // Compare BigInt uid against BigInt(expectedUid); never test world-writable bits on symlink inodes.
    if (currentStats.uid !== expectedUid) return false
    const nextPath = await resolveContainedHop(
      currentPath,
      realHome,
      expectedUid,
    )
    if (nextPath === undefined) return false
    currentPath = nextPath
    currentStats = await lstat(currentPath, { bigint: true }).catch(
      () => undefined,
    )
  }
  return false
}

/**
 * Verifies whether a symlinked ancestor folder strictly above Codebook's managed skill folder may be traversed under `codebook.skill.allowHomeDirectorySymlinks`.
 *
 * Why it exists: dotfiles managers commonly symlink `~/.config`, `~/.cursor`, `~/.claude`, or `~/.gemini` to a dotfiles folder inside `$HOME` (Issue #460). This guard accepts only POSIX user-owned symlinks whose hop chain and canonical target stay inside `$HOME` with owned, non-world-writable directories.
 * Called by `cursorSkillDeployment` ancestor checks only when opt-in `allowHomeDirectorySymlinks` is enabled; never called for the leaf `codebook` skill folder, `SKILL.md`, `references/*`, receipts, or VSIX paths.
 *
 * @param homeRoot - Logical home directory path.
 * @param folderPath - Ancestor directory path strictly above `.../skills/codebook`.
 * @param linkStats - `lstat(..., { bigint: true })` status of `folderPath`.
 * @param options - Optional platform / UID overrides for deterministic unit tests.
 * @returns
 * - `true`: POSIX host, every symlink hop is owned by the current user and stays inside `realpath(homeRoot)`, and canonical target resolves strictly inside `realpath(homeRoot)` with every directory from `realHome` to target owned by the current user and not world-writable
 * - `false`: Windows (`win32`), missing UID, non-symlink, unowned symlink/directory, world-writable directory, bounce outside `$HOME`, dangling/looping symlink, non-directory target, `$HOME` itself, or target leaving `$HOME`
 * @example
 * ```ts
 * await isVerifiedHomeAncestorSymlink('/Users/dev', '/Users/dev/.config', await lstat('/Users/dev/.config', { bigint: true }))
 * // => true when ~/.config -> ~/dotfiles/.config and all directories are user-owned and not world-writable
 * ```
 */
export async function isVerifiedHomeAncestorSymlink(
  homeRoot: string,
  folderPath: string,
  linkStats: Pick<BigIntStats, 'isSymbolicLink' | 'uid'>,
  options?: HomeAncestorSymlinkCheckOptions,
): Promise<boolean> {
  const platform = options?.platform ?? process.platform
  if (platform === 'win32' || !linkStats.isSymbolicLink()) return false
  const getuid =
    options && 'getuid' in options
      ? options.getuid
      : (process.geteuid ?? process.getuid)
  const uid = getuid?.()
  if (uid === undefined) return false
  const expectedUid = BigInt(uid)
  const realHome = await realpath(homeRoot).catch(() => undefined)
  if (realHome === undefined) return false
  if (
    !(await areSymlinkHopsOwnedAndContained(
      folderPath,
      linkStats,
      realHome,
      expectedUid,
    ))
  )
    return false
  const resolvedTarget = await realpath(folderPath).catch(() => undefined)
  if (resolvedTarget === undefined) return false
  if (!isInsideFolder(realHome, resolvedTarget)) return false
  return areDirectoriesOwnedAndSafe(realHome, resolvedTarget, expectedUid)
}
