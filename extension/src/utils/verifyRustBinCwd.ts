import { statSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'

import { StudyError } from '../errors'

import { isInsideFolder } from './isInsideFolder'
import { type LldbRunProfile, lldbRunWordsOf } from './lldbRunWords'

/** Filesystem identity of a verified directory (`dev` and `ino`; excludes `mtimeNs`/`size` so creating build outputs inside the directory does not read as replacement). */
export type DirectoryIdentity = {
  readonly dev: bigint
  readonly ino: bigint
}

/** A folder of the repository as it was declared, and the directory it led to when the learner was asked. */
export type DeclaredFolder = {
  readonly declaredPath: string
  readonly realPath: string
  /** `undefined` for a directory that could not be read: it never counts as unchanged. */
  readonly identity: DirectoryIdentity | undefined
}

/** Verified runtime working directory for a `rust-bin` run. */
export type CheckedRustBinCwd = {
  readonly declaredPath: string
  readonly realPath: string
  readonly identity: DirectoryIdentity
}

/**
 * Reads the `{ dev, ino }` identity of an existing directory synchronously, following symlinks.
 *
 * @param directoryPath - Path to inspect.
 * @returns The directory's `{ dev, ino }` identity, or `undefined` if missing, unreadable, or not a directory.
 * @example readDirectoryIdentity('/repo') // => { dev: 16777232n, ino: 123456n }
 */
export function readDirectoryIdentity(
  directoryPath: string,
): DirectoryIdentity | undefined {
  try {
    const info = statSync(directoryPath, { bigint: true })
    if (!info.isDirectory()) return undefined
    return { dev: info.dev, ino: info.ino }
  } catch {
    return undefined
  }
}

/**
 * Checks synchronously whether `directoryPath` still names the same existing directory as `expected`.
 *
 * Why it exists: lets `LldbDebugAdapter` re-verify the approved working folder immediately before forwarding the sealed DAP `launch` without async races.
 * Called by {@link InlineLldbDebugAdapter} before forwarding `launch`.
 *
 * @param directoryPath - Canonical working directory path passed to DAP `launch.cwd`.
 * @param expected - Identity recorded when the working folder was approved.
 * @returns `true` only when the path is still an existing directory with matching `{ dev, ino }`.
 * @example isUnchangedDirectory('/repo', expected) // => true
 */
export function isUnchangedDirectory(
  directoryPath: string,
  expected: DirectoryIdentity,
): boolean {
  const current = readDirectoryIdentity(directoryPath)
  return (
    current !== undefined &&
    current.dev === expected.dev &&
    current.ino === expected.ino
  )
}

/** Returns `true` when `realPath` is `workspaceRoot` itself or strictly inside `workspaceRoot`. */
function isWorkspaceOrDescendant(
  workspaceRoot: string,
  realPath: string,
): boolean {
  return realPath === workspaceRoot || isInsideFolder(workspaceRoot, realPath)
}

/**
 * Resolves and verifies that a declared repository-relative `cwd` exists as a directory inside `workspaceRoot` (or `workspaceRoot` itself for `"."`), returning its canonical path and `{ dev, ino }` identity.
 *
 * Why it exists: prevents symlink escapes or non-directory working folders before learner confirmation, and captures the filesystem identity needed to detect directory replacement before build and launch.
 * Called by {@link planRustBinExecution}, {@link planBashScriptExecution} and {@link planPhpTestExecution}.
 *
 * @param workspaceRoot - Canonical repository root.
 * @param declaredCwd - Declared `cwd` (`"."` or repository-relative POSIX path).
 * @param refusalCode - The profile's code for a refused declaration.
 * @returns Verified {@link CheckedRustBinCwd}.
 * @throws `refusalCode` (`reason: 'cwd-invalid'`, `sideEffects: 'none'`).
 * @example await verifyRustBinCwd('/repo', '.') // => { declaredPath: '.', realPath: '/repo', identity: { ... } }
 */
export async function verifyRustBinCwd(
  workspaceRoot: string,
  declaredCwd: string,
  refusalCode:
    | 'RUST_BIN_SOURCE_REFUSED'
    | 'BASH_SCRIPT_SOURCE_REFUSED'
    | 'PHP_TEST_SOURCE_REFUSED' = 'RUST_BIN_SOURCE_REFUSED',
): Promise<CheckedRustBinCwd> {
  const candidate =
    declaredCwd === '.' ? workspaceRoot : resolve(workspaceRoot, declaredCwd)
  const realPath = await realpath(candidate).catch(() => undefined)
  if (!realPath || !isWorkspaceOrDescendant(workspaceRoot, realPath))
    throw new StudyError(
      refusalCode,
      `Working folder "${declaredCwd}" does not resolve inside the opened repository.`,
      undefined,
      undefined,
      undefined,
      { reason: 'cwd-invalid', path: declaredCwd, sideEffects: 'none' },
    )
  const info = await stat(realPath, { bigint: true }).catch(() => undefined)
  if (!info || !info.isDirectory())
    throw new StudyError(
      refusalCode,
      `Working folder "${declaredCwd}" is not an existing directory.`,
      undefined,
      undefined,
      undefined,
      { reason: 'cwd-invalid', path: declaredCwd, sideEffects: 'none' },
    )
  return {
    declaredPath: declaredCwd,
    realPath,
    identity: { dev: info.dev, ino: info.ino },
  }
}

/**
 * Says whether a declared folder still leads to the directory that was approved: not when a link on the way was turned, or the directory was replaced.
 * Called by {@link assertRustBinCwdUnchanged} for `cwd` and by {@link assertCargoFolderUnchanged} for the folder Cargo runs in.
 *
 * @param workspaceRoot - Canonical repository root.
 * @param expected - The approved folder.
 * @returns Whether it is the same directory, inside the repository.
 * @example await isDeclaredFolderUnchanged('/repo', plan.cwd) // => true
 */
export async function isDeclaredFolderUnchanged(
  workspaceRoot: string,
  { declaredPath, realPath, identity }: DeclaredFolder,
): Promise<boolean> {
  const current = await realpath(resolve(workspaceRoot, declaredPath)).catch(
    () => undefined,
  )
  return (
    current === realPath &&
    identity !== undefined &&
    isWorkspaceOrDescendant(workspaceRoot, current) &&
    isUnchangedDirectory(current, identity)
  )
}

/** Stage at which runtime `cwd` identity is rechecked so refusal wording and `sideEffects` reflect whether Cargo already compiled. */
type RustBinCwdRecheckStage = 'pre-build' | 'post-build'

/**
 * Re-verifies that the original `declaredCwd` still resolves to the exact canonical path and `{ dev, ino }` identity approved at planning time.
 *
 * Why it exists: detects symlink swaps or directory replacement between planning, learner confirmation, build, and debugger launch.
 * Called by {@link OwnedRustBinRun} after confirmation (`'pre-build'`) and right before debugger launch (`'post-build'`).
 *
 * @param workspaceRoot - Canonical repository root.
 * @param expected - The approved {@link CheckedRustBinCwd}.
 * @param stage - `'pre-build'` before Cargo runs (`sideEffects: 'none'`) or `'post-build'` after compilation (`sideEffects: 'partial'`).
 * @throws `RUST_BIN_FAILED` (`reason: 'cwd-changed'`) when the path moved, left the repository, or no longer names the same directory inode.
 * @example await assertRustBinCwdUnchanged('/repo', plan.cwd, 'post-build')
 */
export async function assertRustBinCwdUnchanged(
  workspaceRoot: string,
  expected: CheckedRustBinCwd,
  stage: RustBinCwdRecheckStage = 'pre-build',
): Promise<void> {
  if (!(await isDeclaredFolderUnchanged(workspaceRoot, expected))) {
    const isPostBuild = stage === 'post-build'
    throw new StudyError(
      'RUST_BIN_FAILED',
      isPostBuild
        ? `Working folder "${expected.declaredPath}" changed after it was approved; Cargo already compiled the binary, so Codebook did not start it. Start a new run.`
        : `Working folder "${expected.declaredPath}" changed after it was approved; nothing was built or started. Start a new run.`,
      undefined,
      undefined,
      undefined,
      {
        reason: 'cwd-changed',
        path: expected.declaredPath,
        sideEffects: isPostBuild ? 'partial' : 'none',
      },
    )
  }
}

/**
 * Creates the `RUST_BIN_FAILED` (`reason: 'cwd-changed'`) error emitted when `cwdIdentity` drifts right before DAP `launch` is forwarded (after Cargo already compiled the binary).
 * Called by {@link VscodeRustLldbDebugger} when the LLDB adapter refuses launch on `cwd-changed`.
 *
 * @returns `StudyError` with code `'RUST_BIN_FAILED'` and `{ reason: 'cwd-changed', sideEffects: 'partial' }`.
 * @param profile - The run's profile; a Bash or a PHP run built nothing before.
 * @example rustBinCwdChangedError().details?.sideEffects // => 'partial'
 */
export function rustBinCwdChangedError(profile?: LldbRunProfile): StudyError {
  if (profile === 'bash-script' || profile === 'php-test') {
    const { failureCode, subject } = lldbRunWordsOf(profile)
    return new StudyError(
      failureCode,
      `Working folder changed after it was approved, so Codebook did not start the ${subject}. Start a new run.`,
      undefined,
      undefined,
      undefined,
      { reason: 'cwd-changed', sideEffects: 'none' },
    )
  }
  return new StudyError(
    'RUST_BIN_FAILED',
    'Working folder changed after it was approved; Cargo already compiled the binary, so Codebook did not start it. Start a new run.',
    undefined,
    undefined,
    undefined,
    { reason: 'cwd-changed', sideEffects: 'partial' },
  )
}
