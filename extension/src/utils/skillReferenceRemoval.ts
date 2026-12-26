import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { CURSOR_SKILL_RECEIPT_LIMIT_BYTES } from '../constants'

import { atomicPrivateWrite } from './atomicPrivateWrite'
import { isSameFileId } from './isSameFileId'
import {
  assertJournalReferencesDirectory,
  boundedReadLimitFor,
  buildRemovalReceipts,
  commitRemovalReceipts,
  compactOwnerMetaOf,
  describeChangedDestination,
  matchesOwnedBoundedFile,
  removeEmptyManagedDirectory,
  restoreDisplacedFileSafely,
  retireDisplacedManagedFile,
  singleFailedRollbackError,
  tryMatchesDisplacedIdentity,
  undoMoveOfChangedManagedFile,
  type SkillFileSystemOps,
  type SkillReceiptRecord,
  type SkillTransactionRuntime,
  type TransactionDestination,
  type UnresolvedRollbackItem,
} from './skillReferenceHelpers'
import {
  SKILL_ENTRY_RELATIVE_PATH,
  createDisplacedName,
  createRetiredName,
  resolveDisplacedPath,
  resolveManagedFilePath,
  resolveRetiredPath,
  serializedRecordBytes,
  type OwnedFileIdentity,
  type PendingRemovalV2,
  type RemovalFileOperation,
  type SkillReferencesReceipt,
} from './skillReferenceRecords'
import { startOverBy } from './startOverBy'
import { systemErrorCode } from './systemErrorCode'

/** Verified present owned file slated for removal. */
type PlannedRemovalTarget = {
  path: string
  owner: OwnedFileIdentity
}

/** Validates one owned file (`SKILL.md` or a receipted reference) during removal planning. */
async function inspectOwnedRemovalFile(params: {
  relativePath: string
  owner: OwnedFileIdentity
  recordedMaxBytes: number | undefined
  destination: TransactionDestination
  runtime: SkillTransactionRuntime
}): Promise<PlannedRemovalTarget | undefined> {
  const { relativePath, owner, recordedMaxBytes, destination, runtime } = params
  const livePath = resolveManagedFilePath(
    destination.workingDirectory,
    relativePath,
  )
  const logicalPath = resolveManagedFilePath(
    destination.logicalDirectory,
    relativePath,
  )
  const readLimit = boundedReadLimitFor(
    relativePath,
    recordedMaxBytes,
    runtime.skillReferenceMaxBytes,
  )
  const look = await runtime.lookAtFile(livePath, readLimit)
  if (look.kind === 'missing') return undefined
  if (
    look.kind === 'link' ||
    look.kind === 'not-regular' ||
    look.kind === 'replaced'
  )
    throw new Error(runtime.describeUnreadRemoval(look.kind, logicalPath))
  if (look.kind === 'too-large') {
    const status = await runtime.inspectedPath(livePath)
    throw new Error(
      status && isSameFileId(owner.inode, status.ino)
        ? runtime.describeSkillEditedBeforeRemoval(logicalPath)
        : runtime.describeSkillReplacedBeforeRemoval(logicalPath),
    )
  }
  if (!isSameFileId(owner.inode, look.status.ino))
    throw new Error(runtime.describeSkillReplacedBeforeRemoval(logicalPath))
  if (runtime.sha256(look.bytes) !== owner.sha256)
    throw new Error(runtime.describeSkillEditedBeforeRemoval(logicalPath))
  return { path: relativePath, owner }
}

/**
 * Inspects every owned managed file (`SKILL.md` when installed + every receipted reference when installed) and returns the present ones slated for removal.
 *
 * @param params - Verified destination, receipts, and bounded runtime hooks.
 * @returns Ordered list of present owned targets (`SKILL.md` first, then present references).
 * @example
 * await planRemovalTargets({ ... })
 */
export async function planRemovalTargets(params: {
  destination: TransactionDestination
  skillReceipt: SkillReceiptRecord | undefined
  referencesReceipt: SkillReferencesReceipt | undefined
  runtime: SkillTransactionRuntime
}): Promise<PlannedRemovalTarget[]> {
  const { destination, skillReceipt, referencesReceipt, runtime } = params
  const targets: PlannedRemovalTarget[] = []
  if (skillReceipt?.installed) {
    const entryTarget = await inspectOwnedRemovalFile({
      relativePath: SKILL_ENTRY_RELATIVE_PATH,
      owner: {
        sha256: skillReceipt.skillSha256,
        device: skillReceipt.device,
        inode: skillReceipt.inode,
      },
      recordedMaxBytes: undefined,
      destination,
      runtime,
    })
    if (entryTarget) targets.push(entryTarget)
  }
  if (referencesReceipt?.installed && referencesReceipt.files.length > 0) {
    const physicalRefsDir = join(destination.workingDirectory, 'references')
    const refsDirStatus = await runtime.inspectedPath(physicalRefsDir)
    if (refsDirStatus) {
      await runtime.assertReferencesDirectory(
        physicalRefsDir,
        join(destination.logicalDirectory, 'references'),
        refsDirStatus,
        runtime.removalCommand,
      )
      for (const entry of referencesReceipt.files) {
        const refTarget = await inspectOwnedRemovalFile({
          relativePath: entry.path,
          owner: entry,
          recordedMaxBytes: referencesReceipt.referenceMaxBytes,
          destination,
          runtime,
        })
        if (refTarget) targets.push(refTarget)
      }
    }
  }
  return targets
}

/** Removes empty `references/` (only when references were managed) and `codebook/` directories after removal completes. */
async function removeEmptyManagedSkillFolders(
  workingDirectory: string,
  removeReferencesDir: boolean,
  runtime: Pick<SkillTransactionRuntime, 'inspectedPath'> & {
    fs: Pick<SkillFileSystemOps, 'rmdir'>
  },
): Promise<void> {
  if (removeReferencesDir)
    await removeEmptyManagedDirectory(
      join(workingDirectory, 'references'),
      runtime,
    )
  await removeEmptyManagedDirectory(workingDirectory, runtime)
}

/** Marks receipts `installed: false` and removes empty folders when every managed target is already absent. */
export async function finishMissingRemovalV2(params: {
  destination: TransactionDestination
  skillReceipt: SkillReceiptRecord | undefined
  referencesReceipt: SkillReferencesReceipt | undefined
  runtime: Pick<SkillTransactionRuntime, 'inspectedPath'> & {
    fs: Pick<SkillFileSystemOps, 'rmdir'>
  }
}): Promise<{ sha256?: string; version?: string }> {
  const { destination, skillReceipt, referencesReceipt, runtime } = params
  const transactionId = randomUUID()
  if (referencesReceipt?.installed) {
    await atomicPrivateWrite(
      destination.referencesReceiptPath,
      { ...referencesReceipt, installed: false, transactionId },
      CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
    )
  }
  if (skillReceipt?.installed) {
    await atomicPrivateWrite(
      destination.receiptPath,
      { ...skillReceipt, installed: false, transactionId },
      CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
    )
  }
  await removeEmptyManagedSkillFolders(
    destination.workingDirectory,
    Boolean(referencesReceipt?.installed),
    runtime,
  )
  return {
    ...(skillReceipt ? { sha256: skillReceipt.skillSha256 } : {}),
    ...(skillReceipt ? { version: skillReceipt.skillVersion } : {}),
  }
}

/** Retires every displaced file recorded in `PendingRemovalV2`. */
async function retireRemovalDisplacements(
  pending: PendingRemovalV2,
  destination: TransactionDestination,
  commandToRunAgain: string,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  const wayOut = startOverBy(destination.removalPath, commandToRunAgain)
  for (const op of pending.operations) {
    const displacedPath = resolveDisplacedPath(
      destination.workingDirectory,
      op.path,
      op.displacedName,
    )
    const retiredPath = resolveRetiredPath(
      destination.receiptDirectory,
      destination.workingDirectory,
      pending.sameVolume,
      op.retiredName,
    )
    const limit = boundedReadLimitFor(
      op.path,
      pending.referencesMaxBytes,
      runtime.skillReferenceMaxBytes,
    )
    await retireDisplacedManagedFile(
      displacedPath,
      retiredPath,
      op.owner,
      limit,
      wayOut,
      runtime,
    )
  }
}

/** Restores one displaced removal operation, pushing any unresolved item into `unresolved`. */
async function restoreOneDisplacedRemovalOp(params: {
  op: RemovalFileOperation
  pending: PendingRemovalV2
  destination: TransactionDestination
  commandToRunAgain: string
  runtime: SkillTransactionRuntime
  unresolved: UnresolvedRollbackItem[]
}): Promise<void> {
  const { op, pending, destination, commandToRunAgain, runtime, unresolved } =
    params
  const livePath = resolveManagedFilePath(destination.workingDirectory, op.path)
  const displacedPath = resolveDisplacedPath(
    destination.workingDirectory,
    op.path,
    op.displacedName,
  )
  const retiredPath = resolveRetiredPath(
    destination.receiptDirectory,
    destination.workingDirectory,
    pending.sameVolume,
    op.retiredName,
  )
  if (!(await runtime.inspectedPath(displacedPath))) return
  const limit = boundedReadLimitFor(
    op.path,
    pending.referencesMaxBytes,
    runtime.skillReferenceMaxBytes,
  )
  const isOwned = await tryMatchesDisplacedIdentity({
    relativePath: op.path,
    livePath,
    displacedPath,
    expected: op.owner,
    limit,
    commandToRunAgain,
    runtime,
    unresolved,
  })
  if (isOwned === undefined) return
  if (isOwned && !(await runtime.inspectedPath(livePath))) {
    const restored = await restoreDisplacedFileSafely(
      op.path,
      livePath,
      displacedPath,
      retiredPath,
      op.owner,
      limit,
      commandToRunAgain,
      runtime,
    )
    if (restored.kind === 'unresolved') unresolved.push(restored.item)
    return
  }
  const undone = await undoMoveOfChangedManagedFile(
    livePath,
    displacedPath,
    commandToRunAgain,
    runtime,
  )
  if (undone.kind === 'kept')
    unresolved.push({
      kind: 'kept',
      relativePath: op.path,
      livePath,
      displacedPath,
      reason: `displaced file preserved at ${displacedPath} while ${livePath} holds another file`,
    })
  else if (undone.kind === 'unopened' || undone.kind === 'refused-link')
    unresolved.push({
      kind: undone.kind,
      relativePath: op.path,
      livePath,
      displacedPath,
      reason: undone.reason,
      cause: undone.cause,
    })
}

/** Restores all already-displaced files during an aborted or partially displaced removal, returning any unresolved items. */
async function restoreDisplacedRemovalOperations(
  operations: readonly RemovalFileOperation[],
  pending: PendingRemovalV2,
  destination: TransactionDestination,
  commandToRunAgain: string,
  runtime: SkillTransactionRuntime,
): Promise<UnresolvedRollbackItem[]> {
  const unresolved: UnresolvedRollbackItem[] = []
  for (const op of [...operations].reverse()) {
    await restoreOneDisplacedRemovalOp({
      op,
      pending,
      destination,
      commandToRunAgain,
      runtime,
      unresolved,
    })
  }
  return unresolved
}

/** Formats unresolved removal restoration items into an Error keeping `removal.json` intact. */
function unresolvedRemovalError(
  prefix: string,
  unresolved: readonly UnresolvedRollbackItem[],
  removalPath: string,
  commandToRunAgain: string,
  hostLabel: string,
): Error {
  const first = unresolved[0]!
  const wayOut = startOverBy(removalPath, commandToRunAgain)
  if (unresolved.length === 1 && first.kind === 'kept')
    return new Error(
      `${hostLabel} skill changed during interrupted removal: ${first.livePath}. Codebook preserved it and the displaced file (${first.displacedPath}).${wayOut}`,
    )
  if (unresolved.length === 1 && first.kind === 'unopened')
    return new Error(first.reason, { cause: first.cause })
  const directFailure = singleFailedRollbackError(unresolved, wayOut)
  if (directFailure) return directFailure
  if (unresolved.length === 1 && first.kind === 'refused-link')
    return first.code
      ? new Error(
          `${hostLabel} skill removal could not restore ${first.livePath}: ${first.reason}.${wayOut}`,
          { cause: first.cause },
        )
      : new Error(first.reason, { cause: first.cause })
  const details = unresolved
    .map((item) => `${item.relativePath}: ${item.reason}`)
    .join('; ')
  return new Error(`${prefix}: ${details}.${wayOut}`)
}

/** Inspects all operations of an uncommitted `PendingRemovalV2` to classify whether removal is changed, fully displaced, or partial. */
async function inspectPendingRemovalState(
  pending: PendingRemovalV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<{
  anyChanged: boolean
  allLiveAbsent: boolean
  anyDisplaced: boolean
}> {
  let anyChanged = false
  let allLiveAbsent = true
  let anyDisplaced = false
  for (const op of pending.operations) {
    const livePath = resolveManagedFilePath(
      destination.workingDirectory,
      op.path,
    )
    const displacedPath = resolveDisplacedPath(
      destination.workingDirectory,
      op.path,
      op.displacedName,
    )
    const limit = boundedReadLimitFor(
      op.path,
      pending.referencesMaxBytes,
      runtime.skillReferenceMaxBytes,
    )
    const liveExists = Boolean(await runtime.inspectedPath(livePath))
    const displacedExists = Boolean(await runtime.inspectedPath(displacedPath))
    if (liveExists) allLiveAbsent = false
    if (displacedExists) anyDisplaced = true
    const liveChanged =
      liveExists &&
      !(await matchesOwnedBoundedFile(livePath, op.owner, limit, runtime))
    const displacedChanged =
      displacedExists &&
      !(await matchesOwnedBoundedFile(displacedPath, op.owner, limit, runtime))
    if (liveChanged || displacedChanged) anyChanged = true
  }
  return { anyChanged, allLiveAbsent, anyDisplaced }
}

/** Finishes retirement, empty-folder cleanup, and journal deletion for a completed removal transaction. */
async function finishCompletedRemovalCleanup(
  pending: PendingRemovalV2,
  destination: TransactionDestination,
  commandToRunAgain: string,
  runtime: SkillTransactionRuntime,
): Promise<{ owner: PendingRemovalV2['owner']; completed: true }> {
  await retireRemovalDisplacements(
    pending,
    destination,
    commandToRunAgain,
    runtime,
  )
  const hadManagedReferences =
    pending.referencesMaxBytes !== undefined ||
    pending.operations.some((op) => op.path !== SKILL_ENTRY_RELATIVE_PATH)
  await removeEmptyManagedSkillFolders(
    destination.workingDirectory,
    hadManagedReferences,
    runtime,
  )
  await runtime.fs.unlink(destination.removalPath)
  return { owner: pending.owner, completed: true }
}

/** Completes a removal that stopped after it took every file away. The way to the skill is checked after the recovery's last read and before its first change: a removal must not answer `removed` for a path that names another profile by then. */
async function finishRecoveredRemoval(params: {
  pending: PendingRemovalV2
  destination: TransactionDestination
  commandToRunAgain: string
  /** The references receipt when the receipts still have to say `installed: false`; absent when they do. */
  receiptsToCommit?: { referencesReceipt: SkillReferencesReceipt | undefined }
  runtime: SkillTransactionRuntime
}): Promise<{ owner: PendingRemovalV2['owner']; completed: true }> {
  const { pending, destination, commandToRunAgain, runtime } = params
  await runtime.assertRecoveryDestination(commandToRunAgain)
  if (params.receiptsToCommit)
    await commitRemovalReceipts(
      destination,
      pending,
      params.receiptsToCommit.referencesReceipt,
    )
  return finishCompletedRemovalCleanup(
    pending,
    destination,
    commandToRunAgain,
    runtime,
  )
}

/** Restores displaced removal operations, throwing a detailed refusal if any file could not be restored, otherwise unlinking `removal.json`. */
async function restoreAndDropRemovalJournal(params: {
  pending: PendingRemovalV2
  destination: TransactionDestination
  commandToRunAgain: string
  errorPrefix: string
  runtime: SkillTransactionRuntime
}): Promise<void> {
  const { pending, destination, commandToRunAgain, errorPrefix, runtime } =
    params
  const unresolved = await restoreDisplacedRemovalOperations(
    pending.operations,
    pending,
    destination,
    commandToRunAgain,
    runtime,
  )
  if (unresolved.length > 0)
    throw unresolvedRemovalError(
      errorPrefix,
      unresolved,
      destination.removalPath,
      commandToRunAgain,
      runtime.hostLabel,
    )
  await runtime.fs.unlink(destination.removalPath)
}

/** Recovers an uncommitted `PendingRemovalV2` after inspecting live and displaced files. */
async function recoverUncommittedRemovalV2(params: {
  pending: PendingRemovalV2
  destination: TransactionDestination
  commandToRunAgain: string
  skillReceipt: SkillReceiptRecord | undefined
  referencesReceipt: SkillReferencesReceipt | undefined
  runtime: SkillTransactionRuntime
}): Promise<
  { owner: PendingRemovalV2['owner']; completed: boolean } | undefined
> {
  const {
    pending,
    destination,
    commandToRunAgain,
    skillReceipt,
    referencesReceipt,
    runtime,
  } = params
  const state = await inspectPendingRemovalState(pending, destination, runtime)
  if (state.anyChanged) {
    await restoreAndDropRemovalJournal({
      pending,
      destination,
      commandToRunAgain,
      errorPrefix: `${runtime.hostLabel} skill changed during interrupted removal; Codebook preserved all files and its recovery record`,
      runtime,
    })
    return undefined
  }
  if (state.allLiveAbsent && state.anyDisplaced)
    return finishRecoveredRemoval({
      pending,
      destination,
      commandToRunAgain,
      receiptsToCommit: { referencesReceipt },
      runtime,
    })
  if (state.allLiveAbsent) {
    if (skillReceipt?.installed || referencesReceipt?.installed)
      throw new Error(
        `Removed ${runtime.hostLabel} skill is missing before its receipt was updated; Codebook preserved the recovery record.${startOverBy(destination.removalPath, commandToRunAgain)}`,
      )
    return finishRecoveredRemoval({
      pending,
      destination,
      commandToRunAgain,
      runtime,
    })
  }
  await restoreAndDropRemovalJournal({
    pending,
    destination,
    commandToRunAgain,
    errorPrefix: `${runtime.hostLabel} skill interrupted removal could not restore all displaced files; Codebook preserved its recovery record`,
    runtime,
  })
  return { owner: pending.owner, completed: false }
}

/** Says whether a removal passed its commit before it stopped: one receipt with its transaction id says `installed: false`. */
function hasCommittedReceipt(
  pending: PendingRemovalV2,
  skillReceipt: SkillReceiptRecord | undefined,
  referencesReceipt: SkillReferencesReceipt | undefined,
): boolean {
  return [skillReceipt, referencesReceipt].some(
    (receipt) =>
      receipt?.transactionId === pending.transactionId && !receipt.installed,
  )
}

/** Says whether a committed removal stopped between its two receipts, so one of them still has to be written. */
function lacksCommittedReceipt(
  pending: PendingRemovalV2,
  skillReceipt: SkillReceiptRecord | undefined,
  referencesReceipt: SkillReferencesReceipt | undefined,
): boolean {
  if (skillReceipt?.transactionId !== pending.transactionId) return true
  return Boolean(
    pending.referencesMaxBytes !== undefined &&
    referencesReceipt?.installed &&
    referencesReceipt.transactionId !== pending.transactionId,
  )
}

/**
 * Recovers an interrupted `schemaVersion: 2` removal journal (`removal.json`) using its durable `transactionId` commit boundary.
 *
 * @param pending - Validated `PendingRemovalV2` journal.
 * @param destination - Verified transaction destination paths.
 * @param commandToRunAgain - Command title named in refusal messages.
 * @param runtime - Bounded filesystem and wording callbacks.
 * @returns `{ owner, completed }` when recovered cleanly, or `undefined` after undoing a removal whose file changed.
 * @example
 * await recoverRemovalTransactionV2(pendingRemovalV2, destination, removalCommand, runtime)
 */
export async function recoverRemovalTransactionV2(
  pending: PendingRemovalV2,
  destination: TransactionDestination,
  commandToRunAgain: string,
  runtime: SkillTransactionRuntime,
): Promise<
  { owner: PendingRemovalV2['owner']; completed: boolean } | undefined
> {
  await assertJournalReferencesDirectory(
    pending.operations,
    destination,
    commandToRunAgain,
    runtime,
  )
  const skillReceipt = await runtime.readSkillReceipt(commandToRunAgain)
  const referencesReceipt =
    await runtime.readReferencesReceipt(commandToRunAgain)
  if (hasCommittedReceipt(pending, skillReceipt, referencesReceipt)) {
    return finishRecoveredRemoval({
      pending,
      destination,
      commandToRunAgain,
      receiptsToCommit: lacksCommittedReceipt(
        pending,
        skillReceipt,
        referencesReceipt,
      )
        ? { referencesReceipt }
        : undefined,
      runtime,
    })
  }
  return recoverUncommittedRemovalV2({
    pending,
    destination,
    commandToRunAgain,
    skillReceipt,
    referencesReceipt,
    runtime,
  })
}

/** Builds a fallback owner block when `0.2.187` removed `SKILL.md` (`receipt.installed === false`) while references remain owned. */
function removalOwnerMeta(
  skillReceipt: SkillReceiptRecord | undefined,
  referencesReceipt: SkillReferencesReceipt | undefined,
  extensionVersion: string,
): PendingRemovalV2['owner'] {
  if (skillReceipt) return compactOwnerMetaOf(skillReceipt)
  const firstRef = referencesReceipt?.files[0]
  return {
    skillSha256: firstRef?.sha256 ?? '0'.repeat(64),
    skillVersion: '0.0.0',
    extensionVersion,
    installed: false,
    device: firstRef?.device ?? 0,
    inode: firstRef?.inode ?? 0,
  }
}

/** Rolls back already-displaced removal files and throws either the preserved-recovery error or `primaryError` after unlinking `removal.json`. */
async function abortDisplacedRemoval(params: {
  displacedSoFar: readonly RemovalFileOperation[]
  pending: PendingRemovalV2
  destination: TransactionDestination
  errorPrefix: string
  primaryError: Error
  runtime: SkillTransactionRuntime
}): Promise<never> {
  const {
    displacedSoFar,
    pending,
    destination,
    errorPrefix,
    primaryError,
    runtime,
  } = params
  const unresolved = await restoreDisplacedRemovalOperations(
    displacedSoFar,
    pending,
    destination,
    runtime.removalCommand,
    runtime,
  )
  if (unresolved.length > 0)
    throw unresolvedRemovalError(
      errorPrefix,
      unresolved,
      destination.removalPath,
      runtime.removalCommand,
      runtime.hostLabel,
    )
  await runtime.fs.unlink(destination.removalPath)
  throw primaryError
}

/** Displaces each removal target and rolls back every displacement if any `rename` fails or a target changed between check and rename. */
async function displaceRemovalTargets(
  pending: PendingRemovalV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  const displacedSoFar: RemovalFileOperation[] = []
  for (const op of pending.operations) {
    const livePath = resolveManagedFilePath(
      destination.workingDirectory,
      op.path,
    )
    const logicalPath = resolveManagedFilePath(
      destination.logicalDirectory,
      op.path,
    )
    const displacedPath = resolveDisplacedPath(
      destination.workingDirectory,
      op.path,
      op.displacedName,
    )
    try {
      await runtime.fs.rename(livePath, displacedPath)
    } catch (error) {
      const primaryError =
        systemErrorCode(error) === 'ENOENT'
          ? new Error(runtime.describeSkillChangedDuringRemoval(logicalPath), {
              cause: error,
            })
          : error instanceof Error
            ? error
            : new Error(String(error))
      await abortDisplacedRemoval({
        displacedSoFar,
        pending,
        destination,
        errorPrefix: `${runtime.hostLabel} skill removal failed at ${logicalPath} and could not restore all displaced files; Codebook preserved its recovery record`,
        primaryError,
        runtime,
      })
    }
    displacedSoFar.push(op)
    const limit = boundedReadLimitFor(
      op.path,
      pending.referencesMaxBytes,
      runtime.skillReferenceMaxBytes,
    )
    if (await matchesOwnedBoundedFile(displacedPath, op.owner, limit, runtime))
      continue
    await abortDisplacedRemoval({
      displacedSoFar,
      pending,
      destination,
      errorPrefix: `${runtime.hostLabel} skill changed during interrupted removal: ${logicalPath}. Codebook preserved it and its recovery record`,
      primaryError: new Error(
        runtime.describeSkillChangedDuringRemoval(logicalPath),
      ),
      runtime,
    })
  }
}

/** Pre-checks serialized sizes of `removal.json` and the committed removal receipts before displacing any live file. */
function assertRemovalRecordsFitLimit(
  pending: PendingRemovalV2,
  referencesReceipt: SkillReferencesReceipt | undefined,
): void {
  const { nextSkillReceipt, nextReferencesReceipt } = buildRemovalReceipts(
    pending,
    referencesReceipt,
  )
  const records: unknown[] = [pending, nextSkillReceipt]
  if (nextReferencesReceipt) records.push(nextReferencesReceipt)
  if (
    records.some(
      (record) =>
        serializedRecordBytes(record) > CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
    )
  )
    throw new Error(
      `Storage limit exceeded (${CURSOR_SKILL_RECEIPT_LIMIT_BYTES} bytes); existing data was retained.`,
    )
}

/**
 * Executes a planned multi-file `schemaVersion: 2` removal transaction under the storage lock.
 *
 * @param params - Verified destination, current receipts, planned targets, and bounded runtime hooks.
 * @returns Removed metadata (`sha256`, `version`).
 * @example
 * await executeRemovalTransactionV2({ ... })
 */
export async function executeRemovalTransactionV2(params: {
  destination: TransactionDestination
  skillReceipt: SkillReceiptRecord | undefined
  referencesReceipt: SkillReferencesReceipt | undefined
  targets: readonly PlannedRemovalTarget[]
  runtime: SkillTransactionRuntime
}): Promise<{ sha256?: string; version?: string }> {
  const { destination, skillReceipt, referencesReceipt, targets, runtime } =
    params
  const receiptDirStat = await runtime.fs.lstat(destination.receiptDirectory, {
    bigint: true,
  })
  const workingDirStat = await runtime.fs.lstat(destination.workingDirectory, {
    bigint: true,
  })
  const sameVolume = receiptDirStat.dev === workingDirStat.dev
  const physicalRefsDir = join(destination.workingDirectory, 'references')
  const refsStat = await runtime.inspectedPath(physicalRefsDir)
  if (
    refsStat &&
    targets.some((target) => target.path !== SKILL_ENTRY_RELATIVE_PATH) &&
    refsStat.dev !== workingDirStat.dev
  ) {
    throw new Error(
      `Codebook cannot remove ${runtime.hostLabel} skill references across different volumes (${join(destination.logicalDirectory, 'references')}).`,
    )
  }
  const operations: RemovalFileOperation[] = targets.map((target) => ({
    path: target.path,
    displacedName: createDisplacedName(),
    retiredName: createRetiredName(sameVolume, target.path),
    owner: target.owner,
  }))
  const pending: PendingRemovalV2 = {
    schemaVersion: 2,
    transactionId: randomUUID(),
    targetPath: destination.targetPath,
    ...(destination.resolvedTargetPath !== undefined
      ? { resolvedTargetPath: destination.resolvedTargetPath }
      : {}),
    sameVolume,
    owner: removalOwnerMeta(
      skillReceipt,
      referencesReceipt,
      runtime.extensionVersion,
    ),
    ...(referencesReceipt?.installed
      ? { referencesMaxBytes: referencesReceipt.referenceMaxBytes }
      : {}),
    operations,
  }
  assertRemovalRecordsFitLimit(pending, referencesReceipt)
  await atomicPrivateWrite(
    destination.removalPath,
    pending,
    CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
  )
  if (!(await runtime.isDestinationUnchanged(runtime.removalCommand))) {
    await runtime.fs.unlink(destination.removalPath).catch(() => undefined)
    throw new Error(
      `${runtime.hostLabel} skill destination changed during removal: ${describeChangedDestination(destination)}. Codebook did not remove it and left it in place. Run ${runtime.removalCommand} again.`,
    )
  }
  await displaceRemovalTargets(pending, destination, runtime)
  await commitRemovalReceipts(destination, pending, referencesReceipt)
  await finishCompletedRemovalCleanup(
    pending,
    destination,
    runtime.removalCommand,
    runtime,
  )
  return {
    ...(skillReceipt ? { sha256: skillReceipt.skillSha256 } : {}),
    ...(skillReceipt ? { version: skillReceipt.skillVersion } : {}),
  }
}
