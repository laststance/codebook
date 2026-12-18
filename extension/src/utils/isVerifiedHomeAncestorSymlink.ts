import type { BigIntStats } from 'node:fs'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'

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

/** Resolves `realHome`, validates `$HOME` ownership/mode, and decomposes `folderPath` into safe parent and leaf segments. */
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
  const logicalHome = resolve(homeRoot)
  const realHome = await realpath(logicalHome).catch(() => undefined)
  if (realHome === undefined) return undefined
  if (!(await isOwnedSafeDirectory(realHome, expectedUid))) return undefined
  const realHomeSegments = splitPosixSegments(realHome)
  const logicalHomeSegments = splitPosixSegments(logicalHome)
  const folderSegments = stripHomePrefix(
    folderPath,
    realHomeSegments,
    logicalHomeSegments,
  )
  const leafName = folderSegments?.[folderSegments.length - 1]
  if (
    !folderSegments ||
    leafName === undefined ||
    folderSegments.some((segment) => segment === '.' || segment === '..')
  )
    return undefined
  return {
    context: {
      realHome,
      realHomeSegments,
      logicalHomeSegments,
      expectedUid,
      hops: 0,
    },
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
 * Verifies whether a symlinked ancestor folder strictly above Codebook's managed skill folder may be traversed under `codebook.skill.allowHomeDirectorySymlinks`.
 *
 * Why it exists: dotfiles managers commonly symlink `~/.config`, `~/.cursor`, `~/.claude`, or `~/.gemini` to a dotfiles folder inside `$HOME` (Issue #460). This guard performs component-by-component POSIX resolution anchored at `realpath(homeRoot)` so every parent directory, symlink hop, intermediate directory, and canonical target stays strictly inside `$HOME`, owned by the current user, with non-world-writable real directories.
 * Called by `cursorSkillDeployment` ancestor checks only when opt-in `allowHomeDirectorySymlinks` is enabled; never called for the leaf `codebook` skill folder, `SKILL.md`, `references/*`, receipts, or VSIX paths.
 *
 * @param homeRoot - Logical home directory path.
 * @param folderPath - Ancestor directory path strictly above `.../skills/codebook`.
 * @param linkStats - `lstat(..., { bigint: true })` status of `folderPath`.
 * @param options - Optional platform / UID overrides for deterministic unit tests.
 * @returns
 * - `true`: POSIX host, `folderPath` sits inside `homeRoot` with safe owned parent directories, every symlink hop is owned by the current user and stays inside `$HOME` within {@link HOME_ANCESTOR_SYMLINK_MAX_HOPS}, and the resolved canonical target is a user-owned non-world-writable directory strictly inside `realpath(homeRoot)`
 * - `false`: Windows (`win32`), missing UID, non-symlink, unowned symlink/directory, world-writable directory (including `$HOME` or any parent of `folderPath`), bounce outside `$HOME`, dangling/looping symlink, non-directory target, `$HOME` itself, or target leaving `$HOME`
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
  const expectedUid = resolveExpectedUid(linkStats, options)
  if (expectedUid === undefined) return false
  const prepared = await prepareContainedWalk(homeRoot, folderPath, expectedUid)
  if (!prepared) return false
  const { context, parentSegments, leafName } = prepared
  // Verify the entire parent directory chain of folderPath (realHome down to dirname(folderPath)) first.
  const resolvedParent = await walkContainedSegments(
    context.realHome,
    parentSegments,
    context,
  )
  if (resolvedParent === undefined) return false
  const hopsBeforeLeaf = context.hops
  const resolvedTarget = await walkContainedSegments(
    resolvedParent,
    [leafName],
    context,
  )
  if (resolvedTarget === undefined || context.hops === hopsBeforeLeaf)
    return false
  return isInsideFolder(context.realHome, resolvedTarget)
}
