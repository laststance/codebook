import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import type {
  link as fsLink,
  lstat as fsLstat,
  mkdir as fsMkdir,
  rename as fsRename,
  rmdir as fsRmdir,
  unlink as fsUnlink,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'

import {
  CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
  SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES,
} from '../constants'

import { atomicPrivateWrite } from './atomicPrivateWrite'
import { describeRefusedLinkBack } from './describeRefusedLinkBack'
import { describeUnopenedMovedFile } from './describeUnopenedMovedFile'
import type { dropSecondNameOfMovedFile } from './dropSecondNameOfMovedFile'
import type { dropSecondNameOfOneFile } from './dropSecondNameOfOneFile'
import type { BoundedSkillFileLook } from './inspectManagedSkillReferences'
import { isSameFileId } from './isSameFileId'
import {
  REFERENCES_RECEIPT_FILENAME,
  SKILL_ENTRY_RELATIVE_PATH,
  resolveDisplacedPath,
  resolveManagedFilePath,
  resolveRetiredPath,
  resolveStagePath,
  type CompactSkillOwnerMeta,
  type DeployedReferenceEntry,
  type OwnedFileIdentity,
  type PendingRemovalV2,
  type PendingSkillV2,
  type SetupFileOperation,
  type SkillReferencesReceipt,
} from './skillReferenceRecords'
import { SET_UP_AI_CHAT_COMMAND } from './startOverBy'
import { systemErrorCode } from './systemErrorCode'
import { unopenedFileCode } from './unopenedFileCode'

/** Common shape of `receipt.json` shared between `cursorSkillDeployment` and v2 transaction helpers. */
export type SkillReceiptRecord = CompactSkillOwnerMeta & {
  schemaVersion: 1
  targetPath: string
  resolvedTargetPath?: string
}

/** Verified logical and physical destination coordinates for one managed skill operation. */
export type TransactionDestination = {
  targetPath: string
  logicalDirectory: string
  workingDirectory: string
  workingTargetPath: string
  workingParent: string
  resolvedTargetPath: string | undefined
  receiptDirectory: string
  receiptPath: string
  referencesReceiptPath: string
  pendingPath: string
  removalPath: string
}

/** Words what changed on the way to the skill, for the refusals of a setup and a removal that found it right before they moved a file. @example describeChangedDestination(destination) // => '/home/me/.config/… no longer points to /home/me/dotfiles/work/…' */
export function describeChangedDestination({
  targetPath,
  resolvedTargetPath,
}: TransactionDestination): string {
  return resolvedTargetPath === undefined
    ? `a folder on the way to ${targetPath} was replaced`
    : `${targetPath} no longer points to ${resolvedTargetPath}`
}

/** Packaged skill entry and sibling references prepared from the running extension installation. */
export type PackagedSkillBundle = {
  bytes: Buffer
  version: string
  sha256: string
  publisherPath: string
  referencePaths: readonly string[]
  referenceMaxBytes: number
  references: readonly {
    path: string
    bytes: Buffer
    sha256: string
  }[]
}

/** Unresolved restoration or conflict collected while rolling back a multi-file transaction. */
export type UnresolvedRollbackItem = {
  kind: 'refused-link' | 'kept' | 'retire-failed' | 'read-failed' | 'unopened'
  relativePath: string
  livePath: string
  displacedPath: string
  reason: string
  keepStage?: boolean
  code?: string
  cause?: unknown
}

/** Filesystem operations passed from `cursorSkillDeployment` so test seams on `node:fs/promises` cover every multi-file step. */
export type SkillFileSystemOps = {
  link: typeof fsLink
  lstat: typeof fsLstat
  mkdir: typeof fsMkdir
  rename: typeof fsRename
  rmdir: typeof fsRmdir
  unlink: typeof fsUnlink
}

/** Filesystem, locking, and error-wording hooks provided by `cursorSkillDeployment` so every open flows through `lookAtSkillFile` and `writeStagedBytes`. */
export type SkillTransactionRuntime = {
  hostLabel: string
  removalCommand: string
  extensionVersion: string
  skillReferenceMaxBytes: number
  fs: SkillFileSystemOps
  dropSecondNameOfOneFile: typeof dropSecondNameOfOneFile
  dropSecondNameOfMovedFile: typeof dropSecondNameOfMovedFile
  inspectedPath: (path: string) => Promise<BigIntStats | undefined>
  lookAtFile: (path: string, maxBytes?: number) => Promise<BoundedSkillFileLook>
  sha256: (bytes: Buffer) => string
  writeStage: (directory: string, bytes: Buffer) => Promise<string>
  ensureBackupCopy: (
    receiptDirectory: string,
    skillSha256: string,
    bytes: Buffer,
  ) => Promise<void>
  assertReferencesDirectory: (
    physicalDir: string,
    logicalDir: string,
    status: BigIntStats,
    commandToRunAgain: string,
  ) => Promise<void>
  ensureLeafSkillDirectory: () => Promise<void>
  isDestinationUnchanged: (commandToRunAgain: string) => Promise<boolean>
  /** Refuses when the folders above the skill lead elsewhere by now; missing folders are no refusal, because a removal can have taken them. */
  assertRecoveryDestination: (commandToRunAgain: string) => Promise<void>
  readSkillReceipt: (
    commandToRunAgain: string,
  ) => Promise<SkillReceiptRecord | undefined>
  readReferencesReceipt: (
    commandToRunAgain: string,
  ) => Promise<SkillReferencesReceipt | undefined>
  describeUnreadSetup: (
    kind: 'link' | 'not-regular' | 'replaced',
    logicalPath: string,
  ) => string
  describeUnreadRemoval: (
    kind: 'link' | 'not-regular' | 'replaced',
    logicalPath: string,
  ) => string
  describeUpdateRecordTooLarge: () => string
  describeSkillEditedAfterSetup: (logicalPath: string) => string
  describeSkillReplacedAfterSetup: (logicalPath: string) => string
  describeSkillBackAfterRemoval: (logicalPath: string) => string
  describeSkillEditedBeforeRemoval: (logicalPath: string) => string
  describeSkillReplacedBeforeRemoval: (logicalPath: string) => string
  describeSkillChangedDuringSetup: (logicalPath: string) => string
  describeSkillEditedDuringSetup: (logicalPath: string) => string
  describeSkillRemovedDuringSetup: (logicalPath: string) => string
  describePublishedSkillChangedDuringSetup: (logicalPath: string) => string
  describeSkillChangedDuringRemoval: (logicalPath: string) => string
  describeUnownedReference: (logicalPath: string) => string
}

/**
 * Returns the bounded read limit for a managed relative path: unbounded for `SKILL.md` (matching existing edit-detection behavior) and strictly capped for every sibling reference.
 *
 * @param relativePath - `'SKILL.md'` or `'references/<name>.md'`.
 * @param recordedMaxBytes - Limit recorded in a receipt or journal, if any.
 * @param defaultMaxBytes - Current build's `SKILL_REFERENCE_MAX_BYTES`.
 * @returns Maximum byte count for `lookAtFile`, or `undefined` for `SKILL.md`.
 * @example
 * boundedReadLimitFor('references/deepwiki.md', 46_080, 46_080) // => 46080
 */
export function boundedReadLimitFor(
  relativePath: string,
  recordedMaxBytes: number | undefined,
  defaultMaxBytes: number,
): number | undefined {
  if (relativePath === SKILL_ENTRY_RELATIVE_PATH) return undefined
  return Math.min(
    recordedMaxBytes ?? defaultMaxBytes,
    SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES,
  )
}

/**
 * Verifies that `filePath` opens as the exact regular file matching `owner`'s inode and SHA-256 within `maxBytes`, and that the path still names the same inode afterward.
 *
 * @param filePath - Physical file path to inspect.
 * @param owner - Expected inode and SHA-256 identity.
 * @param maxBytes - Optional read cap (required for references).
 * @param runtime - Bounded filesystem hooks.
 * @returns `true` only when exact inode and SHA-256 match.
 */
export async function matchesOwnedBoundedFile(
  filePath: string,
  owner: Pick<OwnedFileIdentity, 'inode' | 'sha256'>,
  maxBytes: number | undefined,
  runtime: Pick<
    SkillTransactionRuntime,
    'lookAtFile' | 'sha256' | 'inspectedPath'
  >,
): Promise<boolean> {
  const look = await runtime.lookAtFile(filePath, maxBytes)
  if (look.kind !== 'read' || !isSameFileId(owner.inode, look.status.ino))
    return false
  return (
    runtime.sha256(look.bytes) === owner.sha256 &&
    (await runtime.inspectedPath(filePath))?.ino === look.status.ino
  )
}

/**
 * Retires a displaced owned file into private storage (or cross-volume local retention) and verifies its retained bytes match `owner`.
 */
export async function retireDisplacedManagedFile(
  displacedPath: string,
  retiredPath: string,
  owner: Pick<OwnedFileIdentity, 'inode' | 'sha256'>,
  maxBytes: number | undefined,
  wayOut: string,
  runtime: Pick<
    SkillTransactionRuntime,
    'hostLabel' | 'fs' | 'inspectedPath' | 'lookAtFile' | 'sha256'
  >,
): Promise<void> {
  const displaced = await runtime.inspectedPath(displacedPath)
  const retired = await runtime.inspectedPath(retiredPath)
  if (displaced && retired)
    throw new Error(
      `${runtime.hostLabel} skill displacement and private retention both exist; Codebook preserved both for inspection: ${displacedPath} and ${retiredPath}.${wayOut}`,
    )
  if (displaced) await runtime.fs.rename(displacedPath, retiredPath)
  if (
    (await runtime.inspectedPath(retiredPath)) &&
    !(await matchesOwnedBoundedFile(retiredPath, owner, maxBytes, runtime))
  )
    throw new Error(
      `The displaced ${runtime.hostLabel} skill changed; Codebook retained its actual bytes privately for recovery as ${retiredPath}.${wayOut}`,
    )
}

/**
 * Undoes a move of a non-owned file back to `livePath` without overwriting anything at `livePath`, returning `'unopened'` instead of throwing early so callers finish settling stages and other operations.
 */
export async function undoMoveOfChangedManagedFile(
  livePath: string,
  displacedPath: string,
  commandToRunAgain: string,
  runtime: Pick<
    SkillTransactionRuntime,
    'hostLabel' | 'dropSecondNameOfMovedFile'
  >,
): Promise<
  | { kind: 'dropped' | 'kept' }
  | { kind: 'unopened' | 'refused-link'; reason: string; cause?: unknown }
> {
  try {
    const undoing = await runtime.dropSecondNameOfMovedFile(
      livePath,
      displacedPath,
      (code) =>
        describeRefusedLinkBack(
          `The ${runtime.hostLabel} skill`,
          livePath,
          code,
          displacedPath,
          commandToRunAgain,
        ),
    )
    if (undoing === 'unopened')
      return {
        kind: 'unopened',
        reason: describeUnopenedMovedFile(
          `The ${runtime.hostLabel} skill`,
          livePath,
          displacedPath,
          commandToRunAgain,
        ),
      }
    return { kind: undoing }
  } catch (error) {
    return {
      kind: 'refused-link',
      reason: error instanceof Error ? error.message : String(error),
      cause: error,
    }
  }
}

/** Drops `livePath` while `stagedPath` still exists on the same inode, never blindly unlinking a concurrently replaced `livePath`. */
async function dropPartialViaStage(
  stagedPath: string,
  livePath: string,
  runtime: Pick<
    SkillTransactionRuntime,
    'dropSecondNameOfOneFile' | 'inspectedPath'
  >,
): Promise<'removed' | 'absent' | 'preserved-edit' | 'unopened'> {
  try {
    const drop = await runtime.dropSecondNameOfOneFile(stagedPath, livePath)
    if (drop === 'dropped') return 'removed'
    if (drop === 'unopened') return 'unopened'
    // `not-one-file`: livePath was replaced or unlinked concurrently; never unlink it blindly.
    return (await runtime.inspectedPath(livePath)) ? 'preserved-edit' : 'absent'
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') return 'absent'
    if (unopenedFileCode(error)) return 'unopened'
    throw error
  }
}

/** Outcome of isolating an owned file under a unique sibling name before verifying and unlinking it. */
type QuarantinedUnlinkResult =
  | { kind: 'removed' }
  | { kind: 'absent' }
  | { kind: 'preserved-edit' }
  | { kind: 'unopened' }
  | { kind: 'quarantined'; quarantinePath: string }

/** Outcome of retracting a partially published live file before stages are cleaned. */
type PartialPublicationRemovalOutcome =
  | 'removed'
  | 'absent'
  | 'preserved-edit'
  | 'unopened'
  | { kind: 'quarantined'; quarantinePath: string }

/** Restores a quarantined file back to `targetPath` without overwriting a newer file, keeping `quarantinePath` intact when restoration cannot complete. */
async function restoreQuarantinedFile(
  targetPath: string,
  quarantinePath: string,
  restoredKind: 'preserved-edit' | 'unopened',
  runtime: Pick<SkillTransactionRuntime, 'fs' | 'dropSecondNameOfOneFile'>,
): Promise<
  | { kind: 'preserved-edit' | 'unopened' }
  | { kind: 'quarantined'; quarantinePath: string }
> {
  const linked = await runtime.fs
    .link(quarantinePath, targetPath)
    .then(() => true)
    .catch(() => false)
  if (!linked) return { kind: 'quarantined', quarantinePath }
  const dropped = await runtime
    .dropSecondNameOfOneFile(targetPath, quarantinePath)
    .catch(() => 'not-one-file' as const)
  return dropped === 'dropped'
    ? { kind: restoredKind }
    : { kind: 'quarantined', quarantinePath }
}

/** Re-verifies an already-isolated quarantine file and either unlinks it when verified owned or restores/keeps it without deletion. */
async function verifyAndSettleQuarantinedFile(
  targetPath: string,
  quarantinePath: string,
  expected: OwnedFileIdentity,
  maxBytes: number | undefined,
  runtime: Pick<
    SkillTransactionRuntime,
    'fs' | 'dropSecondNameOfOneFile' | 'inspectedPath' | 'lookAtFile' | 'sha256'
  >,
): Promise<QuarantinedUnlinkResult> {
  let matchesQuarantined: boolean
  try {
    matchesQuarantined = await matchesOwnedBoundedFile(
      quarantinePath,
      expected,
      maxBytes,
      runtime,
    )
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') return { kind: 'absent' }
    if (unopenedFileCode(error)) {
      return restoreQuarantinedFile(
        targetPath,
        quarantinePath,
        'unopened',
        runtime,
      )
    }
    await restoreQuarantinedFile(
      targetPath,
      quarantinePath,
      'preserved-edit',
      runtime,
    ).catch(() => undefined)
    throw error
  }
  if (!matchesQuarantined) {
    return restoreQuarantinedFile(
      targetPath,
      quarantinePath,
      'preserved-edit',
      runtime,
    )
  }
  await runtime.fs.unlink(quarantinePath).catch((error: unknown) => {
    if (systemErrorCode(error) !== 'ENOENT') throw error
  })
  return { kind: 'removed' }
}

/**
 * Removes an owned file only after atomically moving it to a unique sibling quarantine name and re-verifying its inode and SHA-256 there, so a concurrent atomic save at `targetPath` is never unlinked.
 *
 * @param targetPath - Candidate file path to verify and remove.
 * @param expected - Recorded device, inode, and SHA-256 identity of Codebook's file.
 * @param maxBytes - Optional read ceiling for sibling references.
 * @param runtime - Filesystem and bounded inspection hooks.
 * @returns Whether the file was removed, absent, restored as an edit, unopened, or preserved at `quarantinePath`.
 * @example
 * await unlinkOwnedViaQuarantine(livePath, op.next, limit, runtime)
 */
export async function unlinkOwnedViaQuarantine(
  targetPath: string,
  expected: OwnedFileIdentity,
  maxBytes: number | undefined,
  runtime: Pick<
    SkillTransactionRuntime,
    'fs' | 'dropSecondNameOfOneFile' | 'inspectedPath' | 'lookAtFile' | 'sha256'
  >,
): Promise<QuarantinedUnlinkResult> {
  // Check ownership in place first so already-edited files are never even temporarily moved.
  let matchesInitial: boolean
  try {
    matchesInitial = await matchesOwnedBoundedFile(
      targetPath,
      expected,
      maxBytes,
      runtime,
    )
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') return { kind: 'absent' }
    if (unopenedFileCode(error)) return { kind: 'unopened' }
    throw error
  }
  if (!matchesInitial) return { kind: 'preserved-edit' }
  const quarantinePath = join(
    dirname(targetPath),
    `.codebook-quarantine-${randomUUID()}.tmp`,
  )
  try {
    await runtime.fs.rename(targetPath, quarantinePath)
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') return { kind: 'absent' }
    if (unopenedFileCode(error)) return { kind: 'unopened' }
    throw error
  }
  return verifyAndSettleQuarantinedFile(
    targetPath,
    quarantinePath,
    expected,
    maxBytes,
    runtime,
  )
}

/** Removes `livePath` when its stage disappeared externally by isolating it under a unique sibling quarantine name before re-verifying exact inode + SHA-256. */
async function unlinkPartialWithoutStage(
  livePath: string,
  nextIdentity: OwnedFileIdentity,
  maxBytes: number | undefined,
  runtime: Pick<
    SkillTransactionRuntime,
    'fs' | 'dropSecondNameOfOneFile' | 'inspectedPath' | 'lookAtFile' | 'sha256'
  >,
): Promise<PartialPublicationRemovalOutcome> {
  const outcome = await unlinkOwnedViaQuarantine(
    livePath,
    nextIdentity,
    maxBytes,
    runtime,
  )
  return outcome.kind === 'quarantined' ? outcome : outcome.kind
}

/**
 * Removes a partially published live file safely during rollback **before** stages are cleaned.
 */
export async function removePartialPublication(
  livePath: string,
  stagedPath: string,
  nextIdentity: OwnedFileIdentity,
  maxBytes: number | undefined,
  runtime: Pick<
    SkillTransactionRuntime,
    'fs' | 'dropSecondNameOfOneFile' | 'inspectedPath' | 'lookAtFile' | 'sha256'
  >,
): Promise<PartialPublicationRemovalOutcome> {
  if (!(await runtime.inspectedPath(livePath))) return 'absent'
  let matchesNext: boolean
  try {
    matchesNext = await matchesOwnedBoundedFile(
      livePath,
      nextIdentity,
      maxBytes,
      runtime,
    )
  } catch (error) {
    if (unopenedFileCode(error)) return 'unopened'
    throw error
  }
  if (!matchesNext) return 'preserved-edit'
  if (await runtime.inspectedPath(stagedPath))
    return dropPartialViaStage(stagedPath, livePath, runtime)
  return unlinkPartialWithoutStage(livePath, nextIdentity, maxBytes, runtime)
}

/** Retires `displacedPath` into `retiredPath` during rollback, capturing failures as `'retire-failed'` (or `'unopened'`) so sibling rollback ops still finish and the real `retiredPath` error is preserved. */
async function retireDisplacedOrKeepUnresolved(params: {
  relativePath: string
  livePath: string
  displacedPath: string
  retiredPath: string
  owner: OwnedFileIdentity
  maxBytes: number | undefined
  runtime: Pick<
    SkillTransactionRuntime,
    'hostLabel' | 'fs' | 'inspectedPath' | 'lookAtFile' | 'sha256'
  >
}): Promise<
  | { kind: 'learner-present' }
  | { kind: 'unresolved'; item: UnresolvedRollbackItem }
> {
  const {
    relativePath,
    livePath,
    displacedPath,
    retiredPath,
    owner,
    maxBytes,
    runtime,
  } = params
  try {
    await retireDisplacedManagedFile(
      displacedPath,
      retiredPath,
      owner,
      maxBytes,
      '',
      runtime,
    )
    return { kind: 'learner-present' }
  } catch (error) {
    return {
      kind: 'unresolved',
      item: {
        kind: unopenedFileCode(error) ? 'unopened' : 'retire-failed',
        relativePath,
        livePath,
        displacedPath,
        reason: error instanceof Error ? error.message : String(error),
        cause: error,
      },
    }
  }
}

/** Settles `displacedPath` when `dropSecondNameOfOneFile(livePath, displacedPath)` returns `'not-one-file'` after a concurrent change. */
async function settlePostLinkDivergence(params: {
  relativePath: string
  livePath: string
  displacedPath: string
  retiredPath: string
  owner: OwnedFileIdentity
  maxBytes: number | undefined
  runtime: Pick<
    SkillTransactionRuntime,
    'hostLabel' | 'fs' | 'inspectedPath' | 'lookAtFile' | 'sha256'
  >
}): Promise<
  | { kind: 'restored' }
  | { kind: 'learner-present' }
  | { kind: 'unresolved'; item: UnresolvedRollbackItem }
> {
  const {
    relativePath,
    livePath,
    displacedPath,
    retiredPath,
    owner,
    maxBytes,
    runtime,
  } = params
  if (!(await runtime.inspectedPath(displacedPath))) return { kind: 'restored' }
  if (await runtime.inspectedPath(livePath)) {
    return retireDisplacedOrKeepUnresolved({
      relativePath,
      livePath,
      displacedPath,
      retiredPath,
      owner,
      maxBytes,
      runtime,
    })
  }
  return {
    kind: 'unresolved',
    item: {
      kind: 'kept',
      relativePath,
      livePath,
      displacedPath,
      reason: `displaced file preserved at ${displacedPath} after ${livePath} changed during restoration`,
    },
  }
}

/** Builds an `'unopened'` rollback item naming `livePath` and `displacedPath` for `commandToRunAgain`. */
function unopenedMovedRollbackItem(
  relativePath: string,
  livePath: string,
  displacedPath: string,
  hostLabel: string,
  commandToRunAgain: string,
  cause?: unknown,
): { kind: 'unresolved'; item: UnresolvedRollbackItem } {
  return {
    kind: 'unresolved',
    item: {
      kind: 'unopened',
      relativePath,
      livePath,
      displacedPath,
      reason: describeUnopenedMovedFile(
        `The ${hostLabel} skill`,
        livePath,
        displacedPath,
        commandToRunAgain,
      ),
      ...(cause !== undefined ? { cause } : {}),
    },
  }
}

/** Drops `displacedPath` after `link()` or when `EEXIST` occurs on a pre-existing hard link to the same inode, retiring only when `livePath` is a different file. */
async function settleLiveAndDisplacedPair(params: {
  relativePath: string
  livePath: string
  displacedPath: string
  retiredPath: string
  owner: OwnedFileIdentity
  maxBytes: number | undefined
  commandToRunAgain: string
  runtime: Pick<
    SkillTransactionRuntime,
    | 'hostLabel'
    | 'fs'
    | 'dropSecondNameOfOneFile'
    | 'inspectedPath'
    | 'lookAtFile'
    | 'sha256'
  >
}): Promise<
  | { kind: 'restored' }
  | { kind: 'learner-present' }
  | { kind: 'unresolved'; item: UnresolvedRollbackItem }
> {
  const {
    relativePath,
    livePath,
    displacedPath,
    retiredPath,
    owner,
    maxBytes,
    commandToRunAgain,
    runtime,
  } = params
  let dropped: 'dropped' | 'not-one-file' | 'unopened'
  try {
    dropped = await runtime.dropSecondNameOfOneFile(livePath, displacedPath)
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') return { kind: 'restored' }
    if (unopenedFileCode(error))
      return unopenedMovedRollbackItem(
        relativePath,
        livePath,
        displacedPath,
        runtime.hostLabel,
        commandToRunAgain,
        error,
      )
    throw error
  }
  if (dropped === 'dropped') return { kind: 'restored' }
  if (dropped === 'unopened')
    return unopenedMovedRollbackItem(
      relativePath,
      livePath,
      displacedPath,
      runtime.hostLabel,
      commandToRunAgain,
    )
  return settlePostLinkDivergence({
    relativePath,
    livePath,
    displacedPath,
    retiredPath,
    owner,
    maxBytes,
    runtime,
  })
}

/**
 * Restores a displaced owned file back to `livePath` during rollback without aborting settlement of other files on hard-link or retirement failures.
 */
export async function restoreDisplacedFileSafely(
  relativePath: string,
  livePath: string,
  displacedPath: string,
  retiredPath: string,
  owner: OwnedFileIdentity,
  maxBytes: number | undefined,
  commandToRunAgain: string,
  runtime: Pick<
    SkillTransactionRuntime,
    | 'hostLabel'
    | 'fs'
    | 'dropSecondNameOfOneFile'
    | 'inspectedPath'
    | 'lookAtFile'
    | 'sha256'
  >,
): Promise<
  | { kind: 'restored' }
  | { kind: 'learner-present' }
  | { kind: 'unresolved'; item: UnresolvedRollbackItem }
> {
  try {
    await runtime.fs.link(displacedPath, livePath)
  } catch (error) {
    const code = systemErrorCode(error)
    if (code === 'EEXIST')
      return settleLiveAndDisplacedPair({
        relativePath,
        livePath,
        displacedPath,
        retiredPath,
        owner,
        maxBytes,
        commandToRunAgain,
        runtime,
      })
    return {
      kind: 'unresolved',
      item: {
        kind: 'refused-link',
        relativePath,
        livePath,
        displacedPath,
        reason: `hard link back to ${livePath} failed (${code || 'unknown error'}); previous copy preserved at ${displacedPath}`,
        ...(code ? { code } : {}),
        cause: error,
      },
    }
  }
  return settleLiveAndDisplacedPair({
    relativePath,
    livePath,
    displacedPath,
    retiredPath,
    owner,
    maxBytes,
    commandToRunAgain,
    runtime,
  })
}

/**
 * Removes an owned stage file safely after commit or rollback: drops it as a second hard link of an in-place edited target or unlinks it when its bytes still match `next`.
 */
export async function cleanOwnedStageFile(
  livePath: string,
  stagedPath: string,
  nextIdentity: OwnedFileIdentity,
  maxBytes: number | undefined,
  runtime: Pick<
    SkillTransactionRuntime,
    | 'hostLabel'
    | 'fs'
    | 'dropSecondNameOfOneFile'
    | 'inspectedPath'
    | 'lookAtFile'
    | 'sha256'
  >,
  commandToRunAgain = SET_UP_AI_CHAT_COMMAND,
): Promise<void> {
  if (!(await runtime.inspectedPath(stagedPath))) return
  const dropped = await runtime.dropSecondNameOfOneFile(livePath, stagedPath)
  if (dropped === 'dropped') return
  if (dropped === 'unopened')
    throw new Error(
      describeUnopenedMovedFile(
        `The ${runtime.hostLabel} skill`,
        livePath,
        stagedPath,
        commandToRunAgain,
      ),
    )
  const outcome = await unlinkOwnedViaQuarantine(
    stagedPath,
    nextIdentity,
    maxBytes,
    runtime,
  )
  if (outcome.kind === 'unopened')
    throw new Error(
      describeUnopenedMovedFile(
        `The ${runtime.hostLabel} skill`,
        livePath,
        stagedPath,
        commandToRunAgain,
      ),
    )
  if (outcome.kind === 'quarantined')
    throw new Error(
      `The staged ${runtime.hostLabel} skill file changed during cleanup and was preserved at ${outcome.quarantinePath}. Inspect it before running ${commandToRunAgain} again.`,
    )
}

/** Verifies `displacedPath` matches `expected` during rollback, pushing `'unopened'` or `'read-failed'` on failure so independent sibling rollbacks still complete before propagating. */
export async function tryMatchesDisplacedIdentity(params: {
  relativePath: string
  livePath: string
  displacedPath: string
  expected: OwnedFileIdentity
  limit: number | undefined
  commandToRunAgain: string
  runtime: Pick<
    SkillTransactionRuntime,
    'hostLabel' | 'inspectedPath' | 'lookAtFile' | 'sha256'
  >
  unresolved: UnresolvedRollbackItem[]
}): Promise<boolean | undefined> {
  const {
    relativePath,
    livePath,
    displacedPath,
    expected,
    limit,
    commandToRunAgain,
    runtime,
    unresolved,
  } = params
  try {
    return await matchesOwnedBoundedFile(
      displacedPath,
      expected,
      limit,
      runtime,
    )
  } catch (error) {
    if (unopenedFileCode(error)) {
      unresolved.push({
        kind: 'unopened',
        relativePath,
        livePath,
        displacedPath,
        reason: describeUnopenedMovedFile(
          `The ${runtime.hostLabel} skill`,
          livePath,
          displacedPath,
          commandToRunAgain,
        ),
        cause: error,
      })
    } else {
      unresolved.push({
        kind: 'read-failed',
        relativePath,
        livePath,
        displacedPath,
        reason: error instanceof Error ? error.message : String(error),
        cause: error,
      })
    }
    return undefined
  }
}

/** Formats a single `'retire-failed'` or `'read-failed'` rollback item with `wayOut`, or returns `undefined` for other shapes. */
export function singleFailedRollbackError(
  unresolved: readonly UnresolvedRollbackItem[],
  wayOut: string,
): Error | undefined {
  if (unresolved.length !== 1) return undefined
  const first = unresolved[0]!
  if (first.kind !== 'retire-failed' && first.kind !== 'read-failed')
    return undefined
  return new Error(`${first.reason}${wayOut}`, { cause: first.cause })
}

/**
 * Verifies `codebook/references` is a real safe directory whenever `operations` touches a reference path and the directory exists on disk.
 */
export async function assertJournalReferencesDirectory(
  operations: readonly { path: string }[],
  destination: TransactionDestination,
  commandToRunAgain: string,
  runtime: Pick<
    SkillTransactionRuntime,
    'inspectedPath' | 'assertReferencesDirectory'
  >,
): Promise<void> {
  if (!operations.some((op) => op.path !== SKILL_ENTRY_RELATIVE_PATH)) return
  const physicalRefsDir = join(destination.workingDirectory, 'references')
  const refsStatus = await runtime.inspectedPath(physicalRefsDir)
  if (!refsStatus) return
  await runtime.assertReferencesDirectory(
    physicalRefsDir,
    join(destination.logicalDirectory, 'references'),
    refsStatus,
    commandToRunAgain,
  )
}

/**
 * Removes an empty real managed directory (`references/` or `codebook/`), never calling `rmdir` on symlinks, junctions, or non-directories and ignoring non-empty or already-absent directories so user files survive untouched.
 */
export async function removeEmptyManagedDirectory(
  directory: string,
  runtime: Pick<SkillTransactionRuntime, 'inspectedPath'> & {
    fs: Pick<SkillFileSystemOps, 'rmdir'>
  },
): Promise<void> {
  const status = await runtime.inspectedPath(directory)
  if (!status || status.isSymbolicLink() || !status.isDirectory()) return
  await runtime.fs.rmdir(directory).catch((error: unknown) => {
    if (
      !['ENOTEMPTY', 'EEXIST', 'ENOENT', 'ENOTDIR'].includes(
        systemErrorCode(error),
      )
    )
      throw error
  })
}

/**
 * Extracts compact owner metadata from a full `receipt.json` record without duplicating `targetPath` or `resolvedTargetPath`.
 */
export function compactOwnerMetaOf(
  receipt: SkillReceiptRecord,
): CompactSkillOwnerMeta {
  return {
    skillSha256: receipt.skillSha256,
    skillVersion: receipt.skillVersion,
    extensionVersion: receipt.extensionVersion,
    installed: receipt.installed,
    device: receipt.device,
    inode: receipt.inode,
    ...(receipt.transactionId !== undefined
      ? { transactionId: receipt.transactionId }
      : {}),
    ...(receipt.publisherPath !== undefined
      ? { publisherPath: receipt.publisherPath }
      : {}),
    ...(receipt.referencePaths !== undefined &&
    receipt.referenceMaxBytes !== undefined
      ? {
          referencePaths: receipt.referencePaths,
          referenceMaxBytes: receipt.referenceMaxBytes,
        }
      : {}),
  }
}

/**
 * Reconstructs a full `receipt.json` record from `PendingSkillV2` after all operations pass verification or cross the durable commit boundary.
 */
export function buildCommittedSkillReceipt(
  pending: PendingSkillV2,
): SkillReceiptRecord {
  const entryOp = pending.operations.find(
    (op) => op.path === SKILL_ENTRY_RELATIVE_PATH,
  )
  const entryIdentity =
    entryOp && entryOp.kind === 'keep'
      ? entryOp.current
      : entryOp &&
          (entryOp.kind === 'add' ||
            entryOp.kind === 'restore' ||
            entryOp.kind === 'replace')
        ? entryOp.next
        : undefined
  if (!entryIdentity)
    throw new Error(
      `Invalid setup journal: missing ${SKILL_ENTRY_RELATIVE_PATH} operation.`,
    )
  return {
    schemaVersion: 1,
    targetPath: pending.targetPath,
    skillSha256: entryIdentity.sha256,
    skillVersion: pending.skillVersion,
    extensionVersion: pending.extensionVersion,
    installed: true,
    device: entryIdentity.device,
    inode: entryIdentity.inode,
    transactionId: pending.transactionId,
    ...(pending.publisherPath !== undefined
      ? { publisherPath: pending.publisherPath }
      : {}),
    ...(pending.referencePaths !== undefined
      ? {
          referencePaths: pending.referencePaths,
          referenceMaxBytes: pending.referenceMaxBytes,
        }
      : {}),
    ...(pending.resolvedTargetPath !== undefined
      ? { resolvedTargetPath: pending.resolvedTargetPath }
      : {}),
  }
}

/**
 * Reconstructs `references-receipt.json` from `PendingSkillV2` carrying every deployed sibling reference's identity and `pending.transactionId`.
 */
export function buildCommittedReferencesReceipt(
  pending: PendingSkillV2,
): SkillReferencesReceipt {
  const files: DeployedReferenceEntry[] = []
  for (const op of pending.operations) {
    if (op.path === SKILL_ENTRY_RELATIVE_PATH || op.kind === 'remove') continue
    const identity = op.kind === 'keep' ? op.current : op.next
    files.push({ path: op.path, ...identity })
  }
  return {
    schemaVersion: 1,
    transactionId: pending.transactionId,
    targetPath: pending.targetPath,
    ...(pending.resolvedTargetPath !== undefined
      ? { resolvedTargetPath: pending.resolvedTargetPath }
      : {}),
    installed: true,
    referenceMaxBytes: pending.referenceMaxBytes,
    files,
  }
}

/**
 * Writes both `references-receipt.json` (first, durable commit point) and `receipt.json` (second) for a verified setup transaction.
 */
export async function commitSetupReceipts(
  destination: TransactionDestination,
  pending: PendingSkillV2,
): Promise<{
  skillReceipt: SkillReceiptRecord
  referencesReceipt: SkillReferencesReceipt
}> {
  const referencesReceipt = buildCommittedReferencesReceipt(pending)
  const skillReceipt = buildCommittedSkillReceipt(pending)
  await atomicPrivateWrite(
    destination.referencesReceiptPath,
    referencesReceipt,
    CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
  )
  await atomicPrivateWrite(
    destination.receiptPath,
    skillReceipt,
    CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
  )
  return { skillReceipt, referencesReceipt }
}

/**
 * Builds the committed `installed: false` receipt payloads for a removal transaction so serialized budgets can be pre-checked before displacing files.
 */
export function buildRemovalReceipts(
  pending: PendingRemovalV2,
  existingReferencesReceipt: SkillReferencesReceipt | undefined,
): {
  nextSkillReceipt: SkillReceiptRecord
  nextReferencesReceipt: SkillReferencesReceipt | undefined
} {
  const nextReferencesReceipt: SkillReferencesReceipt | undefined =
    pending.referencesMaxBytes !== undefined &&
    existingReferencesReceipt?.installed
      ? {
          schemaVersion: 1,
          transactionId: pending.transactionId,
          targetPath: pending.targetPath,
          ...(pending.resolvedTargetPath !== undefined
            ? { resolvedTargetPath: pending.resolvedTargetPath }
            : {}),
          installed: false,
          referenceMaxBytes: existingReferencesReceipt.referenceMaxBytes,
          files: existingReferencesReceipt.files,
        }
      : undefined
  const nextSkillReceipt: SkillReceiptRecord = {
    schemaVersion: 1,
    targetPath: pending.targetPath,
    ...(pending.resolvedTargetPath !== undefined
      ? { resolvedTargetPath: pending.resolvedTargetPath }
      : {}),
    ...pending.owner,
    installed: false,
    transactionId: pending.transactionId,
  }
  return { nextSkillReceipt, nextReferencesReceipt }
}

/**
 * Writes `installed: false` to both `references-receipt.json` (only when active in this removal) and `receipt.json` with `pending.transactionId` for a verified removal transaction.
 */
export async function commitRemovalReceipts(
  destination: TransactionDestination,
  pending: PendingRemovalV2,
  existingReferencesReceipt: SkillReferencesReceipt | undefined,
): Promise<void> {
  const { nextSkillReceipt, nextReferencesReceipt } = buildRemovalReceipts(
    pending,
    existingReferencesReceipt,
  )
  if (nextReferencesReceipt) {
    await atomicPrivateWrite(
      destination.referencesReceiptPath,
      nextReferencesReceipt,
      CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
    )
  }
  await atomicPrivateWrite(
    destination.receiptPath,
    nextSkillReceipt,
    CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
  )
}

/**
 * Resolves the live, stage, displaced, and retired physical paths of one `SetupFileOperation` from compact basenames.
 */
export function operationPathsOf(
  destination: TransactionDestination,
  sameVolume: boolean,
  op: SetupFileOperation,
): {
  livePath: string
  logicalPath: string
  stagedPath: string | undefined
  displacedPath: string | undefined
  retiredPath: string | undefined
} {
  const livePath = resolveManagedFilePath(destination.workingDirectory, op.path)
  const logicalPath = resolveManagedFilePath(
    destination.logicalDirectory,
    op.path,
  )
  const stagedPath =
    op.kind === 'add' || op.kind === 'restore' || op.kind === 'replace'
      ? resolveStagePath(destination.workingParent, op.stagedName)
      : undefined
  const displacedPath =
    op.kind === 'replace' || op.kind === 'remove'
      ? resolveDisplacedPath(
          destination.workingDirectory,
          op.path,
          op.displacedName,
        )
      : undefined
  const retiredPath =
    op.kind === 'replace' || op.kind === 'remove'
      ? resolveRetiredPath(
          destination.receiptDirectory,
          destination.workingDirectory,
          sameVolume,
          op.retiredName,
        )
      : undefined
  return { livePath, logicalPath, stagedPath, displacedPath, retiredPath }
}

/**
 * Builds the `TransactionDestination` record for one host operation from verified physical and logical directories.
 */
export function buildTransactionDestination(params: {
  targetPath: string
  logicalDirectory: string
  workingDirectory: string
  workingTargetPath: string
  workingParent: string
  resolvedTargetPath: string | undefined
  receiptDirectory: string
}): TransactionDestination {
  return {
    ...params,
    receiptPath: join(params.receiptDirectory, 'receipt.json'),
    referencesReceiptPath: join(
      params.receiptDirectory,
      REFERENCES_RECEIPT_FILENAME,
    ),
    pendingPath: join(params.receiptDirectory, 'pending.json'),
    removalPath: join(params.receiptDirectory, 'removal.json'),
  }
}
