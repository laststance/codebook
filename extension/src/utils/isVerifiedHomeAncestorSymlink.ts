import type { BigIntStats } from 'node:fs'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'

import {
  HOME_ANCESTOR_SYMLINK_MAX_HOPS,
  POSIX_WORLD_WRITABLE_MODE_BIT,
} from '../constants'

import { isInsideFolder } from './isInsideFolder'

/** Injectable environment overrides for {@link resolveVerifiedHomeAncestorSymlink}, {@link isVerifiedHomeAncestorSymlink}, and {@link isVerifiedOwnedSafeDirectory}. */
type HomeAncestorSymlinkCheckOptions = {
  /** Operating system platform; `win32` always fails closed. Defaults to `process.platform`. */
  platform?: NodeJS.Platform
  /** Effective POSIX user id lookup; absent fails closed. Defaults to `process.geteuid ?? process.getuid`. */
  getuid?: (() => number) | undefined
}

/** Shared context threaded through component-by-component POSIX path resolution. */
type ContainedWalkContext = {
  /** Canonical `$HOME` directory path. */
  realHome: string
  /** Leading POSIX path segments of `realHome`. */
  realHomeSegments: readonly string[]
  /** Leading POSIX path segments of `resolve(homeRoot)`. */
  logicalHomeSegments: readonly string[]
  /** Current POSIX effective user id as `bigint`. */
  expectedUid: bigint
  /** Cumulative symlink hops followed during this verification call. */
  hops: number
}

const WORLD_WRITABLE_BIT = BigInt(POSIX_WORLD_WRITABLE_MODE_BIT)

/** Splits a POSIX path into non-empty path segments, stripping redundant and trailing slashes. */
function splitPosixSegments(posixPath: string): string[] {
  return posixPath.split('/').filter(Boolean)
}

/** Returns trailing segments when `segments` starts with `prefix`, else `undefined`. */
function remainderAfterPrefix(
  segments: readonly string[],
  prefix: readonly string[],
): string[] | undefined {
  if (segments.length < prefix.length) return undefined
  for (let i = 0; i < prefix.length; i += 1)
    if (segments[i] !== prefix[i]) return undefined
  return segments.slice(prefix.length)
}

/**
 * Strips either the canonical or logical `$HOME` prefix from a POSIX absolute path.
 * Any absolute path outside `$HOME` (such as `/tmp/...` or another user's home) returns `undefined`.
 */
function stripHomePrefix(
  absPath: string,
  realHomeSegments: readonly string[],
  logicalHomeSegments: readonly string[],
): string[] | undefined {
  if (!absPath.startsWith('/')) return undefined
  const segments = splitPosixSegments(absPath)
  return (
    remainderAfterPrefix(segments, realHomeSegments) ??
    remainderAfterPrefix(segments, logicalHomeSegments)
  )
}

/** Checks whether pre-read `BigIntStats` describe a real non-symlink directory owned by `expectedUid` without `o+w`. */
function isOwnedSafeDirectoryStats(
  stats: Pick<BigIntStats, 'isSymbolicLink' | 'isDirectory' | 'uid' | 'mode'>,
  expectedUid: bigint,
): boolean {
  if (stats.isSymbolicLink() || !stats.isDirectory()) return false
  if (stats.uid !== expectedUid) return false
  return (stats.mode & WORLD_WRITABLE_BIT) === 0n
}

/** Checks whether one real directory path is non-symlink, owned by `expectedUid`, and not world-writable. */
async function isOwnedSafeDirectory(
  directoryPath: string,
  expectedUid: bigint,
): Promise<boolean> {
  const stats = await lstat(directoryPath, { bigint: true }).catch(
    () => undefined,
  )
  return stats !== undefined && isOwnedSafeDirectoryStats(stats, expectedUid)
}

/** Reads the effective POSIX UID from overrides or `process.geteuid ?? process.getuid`. */
function readEffectiveUid(
  options?: HomeAncestorSymlinkCheckOptions,
): number | undefined {
  if (options && 'getuid' in options) return options.getuid?.()
  const lookup = process.geteuid ?? process.getuid
  return lookup?.()
}

/** Validates POSIX platform, caller symlink stats, and current effective UID; returns `expectedUid` or `undefined`. */
function resolveExpectedUid(
  linkStats: Pick<BigIntStats, 'isSymbolicLink' | 'uid'>,
  options?: HomeAncestorSymlinkCheckOptions,
): bigint | undefined {
  if ((options?.platform ?? process.platform) === 'win32') return undefined
  if (!linkStats.isSymbolicLink()) return undefined
  const uid = readEffectiveUid(options)
  if (uid === undefined) return undefined
  const expectedUid = BigInt(uid)
  // Check caller-supplied lstat uid upfront (never inspect mode bits on symlink inodes).
  return linkStats.uid === expectedUid ? expectedUid : undefined
}

/** Resolves `homeRoot` to a verified non-root owned safe directory and constructs the walk context. */
async function resolveSafeHomeContext(
  homeRoot: string,
  expectedUid: bigint,
): Promise<ContainedWalkContext | undefined> {
  const logicalHome = resolve(homeRoot)
  const realHome = await realpath(logicalHome).catch(() => undefined)
  if (realHome === undefined) return undefined
  if (!(await isOwnedSafeDirectory(realHome, expectedUid))) return undefined
  const realHomeSegments = splitPosixSegments(realHome)
  const logicalHomeSegments = splitPosixSegments(logicalHome)
  // Reject filesystem root `/` so empty home prefixes never widen containment to the entire filesystem.
  if (realHomeSegments.length === 0 || logicalHomeSegments.length === 0)
    return undefined
  return {
    realHome,
    realHomeSegments,
    logicalHomeSegments,
    expectedUid,
    hops: 0,
  }
}

/** Resolves `realHome`, validates `$HOME` ownership/mode (rejecting filesystem root `/`), and decomposes `folderPath` into safe parent and leaf segments. */
async function prepareContainedWalk(
  homeRoot: string,
  folderPath: string,
  expectedUid: bigint,
): Promise<
  | {
      context: ContainedWalkContext
      parentSegments: string[]
      leafName: string
    }
  | undefined
> {
  if (!isAbsolute(homeRoot) || !isAbsolute(folderPath)) return undefined
  const context = await resolveSafeHomeContext(homeRoot, expectedUid)
  if (!context) return undefined
  const folderSegments = stripHomePrefix(
    folderPath,
    context.realHomeSegments,
    context.logicalHomeSegments,
  )
  const leafName = folderSegments?.[folderSegments.length - 1]
  if (
    !folderSegments ||
    leafName === undefined ||
    folderSegments.some((segment) => segment === '.' || segment === '..')
  )
    return undefined
  return {
    context,
    parentSegments: folderSegments.slice(0, -1),
    leafName,
  }
}

/**
 * Validates one symlink hop and computes its replacement base directory and prepended raw segments
 * without lexical `path.resolve`, preserving exact POSIX kernel traversal order for `..` and nested symlinks.
 */
async function expandContainedSymlinkHop(
  candidate: string,
  stats: Pick<BigIntStats, 'uid'>,
  currentDir: string,
  context: ContainedWalkContext,
): Promise<{ nextDir: string; prependedSegments: string[] } | undefined> {
  context.hops += 1
  if (context.hops > HOME_ANCESTOR_SYMLINK_MAX_HOPS) return undefined
  // Compare BigInt uid against BigInt(expectedUid); never test world-writable bits on symlink inodes (Linux reports 0o777).
  if (stats.uid !== context.expectedUid) return undefined
  const linkTarget = await readlink(candidate).catch(() => undefined)
  if (!linkTarget) return undefined
  if (linkTarget.startsWith('/')) {
    const prependedSegments = stripHomePrefix(
      linkTarget,
      context.realHomeSegments,
      context.logicalHomeSegments,
    )
    if (!prependedSegments) return undefined
    return { nextDir: context.realHome, prependedSegments }
  }
  const prependedSegments = splitPosixSegments(linkTarget)
  if (prependedSegments.length === 0) return undefined
  return { nextDir: currentDir, prependedSegments }
}

/** Advances one raw POSIX path segment from `currentDir`, mutating `queue` when a verified symlink expands. */
async function stepContainedSegment(
  currentDir: string,
  segment: string,
  queue: string[],
  context: ContainedWalkContext,
): Promise<string | undefined> {
  if (segment === '.') return currentDir
  if (segment === '..')
    return currentDir === context.realHome ? undefined : dirname(currentDir)
  const candidate = join(currentDir, segment)
  const stats = await lstat(candidate, { bigint: true }).catch(() => undefined)
  if (!stats) return undefined
  if (stats.isSymbolicLink()) {
    const expanded = await expandContainedSymlinkHop(
      candidate,
      stats,
      currentDir,
      context,
    )
    if (!expanded) return undefined
    queue.unshift(...expanded.prependedSegments)
    return expanded.nextDir
  }
  return isOwnedSafeDirectoryStats(stats, context.expectedUid)
    ? candidate
    : undefined
}

/**
 * Walks raw POSIX segments component by component from `startDir`, enforcing:
 * - every real directory traversed is owned by `expectedUid` and not world-writable;
 * - every symlink hop is owned by `expectedUid`, counts toward `HOME_ANCESTOR_SYMLINK_MAX_HOPS`, and stays inside `$HOME`;
 * - `..` never steps above `realHome`, even transiently.
 */
async function walkContainedSegments(
  startDir: string,
  initialSegments: readonly string[],
  context: ContainedWalkContext,
): Promise<string | undefined> {
  let currentDir: string | undefined = startDir
  const queue = [...initialSegments]
  while (queue.length > 0 && currentDir !== undefined) {
    const segment = queue.shift()!
    currentDir = await stepContainedSegment(currentDir, segment, queue, context)
  }
  return currentDir
}

/**
 * Checks whether an existing real directory is non-symlink, owned by the current effective POSIX UID, and not world-writable.
 *
 * Why it exists: when an opted-in ancestor symlink is accepted, real descendant directories below it (such as `devin`, `devin/skills`, and existing `codebook`) must uphold the same ownership and non-world-writable guarantees.
 * Called by `cursorSkillDeployment` whenever a managed skill operation traverses an opted-in ancestor symlink.
 *
 * @param directoryPath - Real directory path to verify.
 * @param options - Optional platform / UID overrides for deterministic unit tests.
 * @returns `true` only on POSIX when `directoryPath` is a non-symlink directory owned by the current effective UID without `o+w`.
 * @example
 * ```ts
 * await isVerifiedOwnedSafeDirectory('/Users/dev/dotfiles/.config/devin/skills')
 * // => true for a user-owned 0o700 directory, false for 0o777 or foreign-owned directories
 * ```
 */
export async function isVerifiedOwnedSafeDirectory(
  directoryPath: string,
  options?: HomeAncestorSymlinkCheckOptions,
): Promise<boolean> {
  if ((options?.platform ?? process.platform) === 'win32') return false
  const uid = readEffectiveUid(options)
  if (uid === undefined) return false
  return isOwnedSafeDirectory(directoryPath, BigInt(uid))
}

/**
 * Resolves and verifies a symlinked ancestor folder strictly above Codebook's managed skill folder under `codebook.skill.allowHomeDirectorySymlinks`.
 *
 * Why it exists: returning the verified canonical target directory lets callers keep all subsequent file operations on the exact directory that passed verification and bind ownership receipts to it instead of re-resolving the symlink later.
 * Called by `cursorSkillDeployment` ancestor verification and {@link isVerifiedHomeAncestorSymlink}.
 *
 * @param homeRoot - Logical home directory path.
 * @param folderPath - Ancestor directory path strictly above `.../skills/codebook`.
 * @param linkStats - `lstat(..., { bigint: true })` status of `folderPath`.
 * @param options - Optional platform / UID overrides for deterministic unit tests.
 * @returns The verified canonical target directory strictly inside `realpath(homeRoot)`, or `undefined` if any security, ownership, permission, hop-limit, or containment check fails.
 * @example
 * ```ts
 * await resolveVerifiedHomeAncestorSymlink('/Users/dev', '/Users/dev/.config', await lstat('/Users/dev/.config', { bigint: true }))
 * // => '/Users/dev/dotfiles/.config'
 * ```
 */
export async function resolveVerifiedHomeAncestorSymlink(
  homeRoot: string,
  folderPath: string,
  linkStats: Pick<BigIntStats, 'isSymbolicLink' | 'uid'>,
  options?: HomeAncestorSymlinkCheckOptions,
): Promise<string | undefined> {
  const expectedUid = resolveExpectedUid(linkStats, options)
  if (expectedUid === undefined) return undefined
  const prepared = await prepareContainedWalk(homeRoot, folderPath, expectedUid)
  if (!prepared) return undefined
  const { context, parentSegments, leafName } = prepared
  // Verify the entire parent directory chain of folderPath (realHome down to dirname(folderPath)) first.
  const resolvedParent = await walkContainedSegments(
    context.realHome,
    parentSegments,
    context,
  )
  if (resolvedParent === undefined) return undefined
  const hopsBeforeLeaf = context.hops
  const resolvedTarget = await walkContainedSegments(
    resolvedParent,
    [leafName],
    context,
  )
  if (resolvedTarget === undefined || context.hops === hopsBeforeLeaf)
    return undefined
  if (!isInsideFolder(context.realHome, resolvedTarget)) return undefined
  // Confirm the OS kernel traverses folderPath to the exact same canonical directory (for example within macOS's 32-hop SYMLOOP_MAX) so the editor can read the deployed skill.
  return (await realpath(folderPath).catch(() => undefined)) === resolvedTarget
    ? resolvedTarget
    : undefined
}

/**
 * Boolean convenience wrapper around {@link resolveVerifiedHomeAncestorSymlink}.
 *
 * @param homeRoot - Logical home directory path.
 * @param folderPath - Ancestor directory path strictly above `.../skills/codebook`.
 * @param linkStats - `lstat(..., { bigint: true })` status of `folderPath`.
 * @param options - Optional platform / UID overrides for deterministic unit tests.
 * @returns `true` only when {@link resolveVerifiedHomeAncestorSymlink} returns a verified canonical directory strictly inside `realpath(homeRoot)`.
 * @example
 * ```ts
 * await isVerifiedHomeAncestorSymlink('/Users/dev', '/Users/dev/.config', await lstat('/Users/dev/.config', { bigint: true }))
 * // => true
 * ```
 */
export async function isVerifiedHomeAncestorSymlink(
  homeRoot: string,
  folderPath: string,
  linkStats: Pick<BigIntStats, 'isSymbolicLink' | 'uid'>,
  options?: HomeAncestorSymlinkCheckOptions,
): Promise<boolean> {
  return (
    (await resolveVerifiedHomeAncestorSymlink(
      homeRoot,
      folderPath,
      linkStats,
      options,
    )) !== undefined
  )
}
