import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'

import {
  CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
  PRIVATE_DIRECTORY_MODE,
} from '../constants'

import { atomicPrivateWrite } from './atomicPrivateWrite'
import { describeRefusedSkillLink } from './describeRefusedSkillLink'
import { describeUnopenedMovedFile } from './describeUnopenedMovedFile'
import type { BoundedSkillFileLook } from './inspectManagedSkillReferences'
import { isSameFileId } from './isSameFileId'
import { recordedFileId } from './recordedFileId'
import {
  assertJournalReferencesDirectory,
  boundedReadLimitFor,
  buildCommittedReferencesReceipt,
  buildCommittedSkillReceipt,
  cleanOwnedStageFile,
  commitSetupReceipts,
  compactOwnerMetaOf,
  matchesOwnedBoundedFile,
  operationPathsOf,
  removeEmptyManagedDirectory,
  removePartialPublication,
  restoreDisplacedFileSafely,
  retireDisplacedManagedFile,
  singleFailedRollbackError,
  tryMatchesDisplacedIdentity,
  undoMoveOfChangedManagedFile,
  unlinkOwnedViaQuarantine,
  type PackagedSkillBundle,
  type SkillReceiptRecord,
  type SkillTransactionRuntime,
  type TransactionDestination,
  type UnresolvedRollbackItem,
} from './skillReferenceHelpers'
import {
  SKILL_ENTRY_RELATIVE_PATH,
  createDisplacedName,
  createRetiredName,
  resolveManagedFilePath,
  serializedRecordBytes,
  type DeployedReferenceEntry,
  type OwnedFileIdentity,
  type PendingSkillV2,
  type SetupFileOperation,
  type SkillReferencesReceipt,
} from './skillReferenceRecords'
import { SET_UP_AI_CHAT_COMMAND, startOverBy } from './startOverBy'
import { systemErrorCode } from './systemErrorCode'
import { unopenedFileCode } from './unopenedFileCode'

/** Planned single-file action before staging bytes to disk. */
type PlannedFileAction =
  | { kind: 'add' | 'restore'; path: string; bytes: Buffer; sha256: string }
  | {
      kind: 'replace'
      path: string
      bytes: Buffer
      sha256: string
      previous: OwnedFileIdentity
      previousBytes?: Buffer
    }
  | { kind: 'keep'; path: string; current: OwnedFileIdentity }
  | { kind: 'remove'; path: string; previous: OwnedFileIdentity }

/** Result of planning a multi-file setup transaction. */
type SetupPlanOutcome =
  | { kind: 'current' }
  | {
      kind: 'plan'
      actions: readonly PlannedFileAction[]
      status: 'installed' | 'updated' | 'restored'
      entryBackupBytes: Buffer | undefined
    }

/** Validates that `referencesReceipt` grants setup ownership over an existing reference file at `logicalPath`. */
function assertReferenceReceiptAllowsExisting(
  priorEntry: DeployedReferenceEntry | undefined,
  referencesReceipt: SkillReferencesReceipt | undefined,
  logicalPath: string,
  runtime: SkillTransactionRuntime,
): DeployedReferenceEntry {
  if (!referencesReceipt)
    throw new Error(runtime.describeUnownedReference(logicalPath))
  if (!referencesReceipt.installed)
    throw new Error(
      priorEntry
        ? runtime.describeSkillBackAfterRemoval(logicalPath)
        : runtime.describeUnownedReference(logicalPath),
    )
  if (!priorEntry)
    throw new Error(runtime.describeUnownedReference(logicalPath))
  return priorEntry
}

/** Verifies an existing live reference file against its recorded owner, throwing the exact setup refusal on conflict or edit. */
async function assertOwnedExistingReference(params: {
  look: Exclude<BoundedSkillFileLook, { kind: 'missing' }>
  livePath: string
  logicalPath: string
  priorEntry: DeployedReferenceEntry | undefined
  referencesReceipt: SkillReferencesReceipt | undefined
  runtime: SkillTransactionRuntime
}): Promise<DeployedReferenceEntry> {
  const {
    look,
    livePath,
    logicalPath,
    priorEntry,
    referencesReceipt,
    runtime,
  } = params
  if (
    look.kind === 'link' ||
    look.kind === 'not-regular' ||
    look.kind === 'replaced'
  )
    throw new Error(runtime.describeUnreadSetup(look.kind, logicalPath))
  const owned = assertReferenceReceiptAllowsExisting(
    priorEntry,
    referencesReceipt,
    logicalPath,
    runtime,
  )
  if (look.kind === 'too-large') {
    const status = await runtime.inspectedPath(livePath)
    throw new Error(
      status && isSameFileId(owned.inode, status.ino)
        ? runtime.describeSkillEditedAfterSetup(logicalPath)
        : runtime.describeSkillReplacedAfterSetup(logicalPath),
    )
  }
  if (!isSameFileId(owned.inode, look.status.ino))
    throw new Error(runtime.describeSkillReplacedAfterSetup(logicalPath))
  if (runtime.sha256(look.bytes) !== owned.sha256)
    throw new Error(runtime.describeSkillEditedAfterSetup(logicalPath))
  return owned
}

/** Validates an inspected packaged reference target during setup planning and returns its planned action. */
async function planOnePackagedReference(params: {
  packagedRef: { path: string; bytes: Buffer; sha256: string }
  priorEntry: DeployedReferenceEntry | undefined
  referencesReceipt: SkillReferencesReceipt | undefined
  destination: TransactionDestination
  runtime: SkillTransactionRuntime
}): Promise<{ action: PlannedFileAction; wasMissingPrior: boolean }> {
  const { packagedRef, priorEntry, referencesReceipt, destination, runtime } =
    params
  const livePath = resolveManagedFilePath(
    destination.workingDirectory,
    packagedRef.path,
  )
  const logicalPath = resolveManagedFilePath(
    destination.logicalDirectory,
    packagedRef.path,
  )
  const readLimit = boundedReadLimitFor(
    packagedRef.path,
    referencesReceipt?.referenceMaxBytes,
    runtime.skillReferenceMaxBytes,
  )
  const look = await runtime.lookAtFile(livePath, readLimit)
  if (look.kind === 'missing') {
    const kind = priorEntry ? 'restore' : 'add'
    return {
      action: {
        kind,
        path: packagedRef.path,
        bytes: packagedRef.bytes,
        sha256: packagedRef.sha256,
      },
      wasMissingPrior: Boolean(priorEntry && referencesReceipt?.installed),
    }
  }
  const verified = await assertOwnedExistingReference({
    look,
    livePath,
    logicalPath,
    priorEntry,
    referencesReceipt,
    runtime,
  })
  if (verified.sha256 === packagedRef.sha256)
    return {
      action: { kind: 'keep', path: packagedRef.path, current: verified },
      wasMissingPrior: false,
    }
  return {
    action: {
      kind: 'replace',
      path: packagedRef.path,
      bytes: packagedRef.bytes,
      sha256: packagedRef.sha256,
      previous: verified,
    },
    wasMissingPrior: false,
  }
}

/** Validates any previously deployed reference no longer shipped in `packaged.references` and plans its safe removal. */
async function planRetiredReferences(params: {
  packagedPaths: ReadonlySet<string>
  referencesReceipt: SkillReferencesReceipt | undefined
  destination: TransactionDestination
  runtime: SkillTransactionRuntime
}): Promise<PlannedFileAction[]> {
  const { packagedPaths, referencesReceipt, destination, runtime } = params
  if (!referencesReceipt?.installed) return []
  const actions: PlannedFileAction[] = []
  for (const priorEntry of referencesReceipt.files) {
    if (packagedPaths.has(priorEntry.path)) continue
    const livePath = resolveManagedFilePath(
      destination.workingDirectory,
      priorEntry.path,
    )
    const logicalPath = resolveManagedFilePath(
      destination.logicalDirectory,
      priorEntry.path,
    )
    const readLimit = boundedReadLimitFor(
      priorEntry.path,
      referencesReceipt.referenceMaxBytes,
      runtime.skillReferenceMaxBytes,
    )
    const look = await runtime.lookAtFile(livePath, readLimit)
    if (look.kind === 'missing') continue
    const verified = await assertOwnedExistingReference({
      look,
      livePath,
      logicalPath,
      priorEntry,
      referencesReceipt,
      runtime,
    })
    actions.push({ kind: 'remove', path: priorEntry.path, previous: verified })
  }
  return actions
}

/** Plans the `SKILL.md` entry operation and optional backup bytes. */
function planEntryAction(params: {
  skillReceipt: SkillReceiptRecord | undefined
  currentEntry: { bytes: Buffer } | undefined
  packaged: PackagedSkillBundle
}): {
  action: PlannedFileAction
  entryBackupBytes: Buffer | undefined
  wasMissingPrior: boolean
} {
  const { skillReceipt, currentEntry, packaged } = params
  if (currentEntry && skillReceipt) {
    const entryOwner: OwnedFileIdentity = {
      sha256: skillReceipt.skillSha256,
      device: skillReceipt.device,
      inode: skillReceipt.inode,
    }
    if (skillReceipt.skillSha256 === packaged.sha256)
      return {
        action: {
          kind: 'keep',
          path: SKILL_ENTRY_RELATIVE_PATH,
          current: entryOwner,
        },
        entryBackupBytes: undefined,
        wasMissingPrior: false,
      }
    return {
      action: {
        kind: 'replace',
        path: SKILL_ENTRY_RELATIVE_PATH,
        bytes: packaged.bytes,
        sha256: packaged.sha256,
        previous: entryOwner,
        previousBytes: currentEntry.bytes,
      },
      entryBackupBytes: currentEntry.bytes,
      wasMissingPrior: false,
    }
  }
  const kind = skillReceipt ? 'restore' : 'add'
  return {
    action: {
      kind,
      path: SKILL_ENTRY_RELATIVE_PATH,
      bytes: packaged.bytes,
      sha256: packaged.sha256,
    },
    entryBackupBytes: undefined,
    wasMissingPrior: Boolean(skillReceipt),
  }
}

/**
 * Plans all per-file operations (`references/*.md` first, `SKILL.md` last) after validating ownership of every live file.
 *
 * @param params - Verified destination, current receipts, entry inspection result, and packaged bundle.
 * @returns Either `{ kind: 'current' }` when all files and receipts match, or a concrete ordered plan.
 * @example
 * await planSetupTransaction({ ... })
 */
export async function planSetupTransaction(params: {
  destination: TransactionDestination
  skillReceipt: SkillReceiptRecord | undefined
  referencesReceipt: SkillReferencesReceipt | undefined
  currentEntry: { bytes: Buffer } | undefined
  packaged: PackagedSkillBundle
  runtime: SkillTransactionRuntime
}): Promise<SetupPlanOutcome> {
  const {
    destination,
    skillReceipt,
    referencesReceipt,
    currentEntry,
    packaged,
    runtime,
  } = params
  const physicalRefsDir = join(destination.workingDirectory, 'references')
  const existingRefsDir = await runtime.inspectedPath(physicalRefsDir)
  if (existingRefsDir)
    await runtime.assertReferencesDirectory(
      physicalRefsDir,
      join(destination.logicalDirectory, 'references'),
      existingRefsDir,
      SET_UP_AI_CHAT_COMMAND,
    )
  const priorRefsByPath = new Map(
    (referencesReceipt?.files ?? []).map((entry) => [entry.path, entry]),
  )
  const actions: PlannedFileAction[] = []
  let wasMissingPriorFile = false
  for (const packagedRef of packaged.references) {
    const planned = await planOnePackagedReference({
      packagedRef,
      priorEntry: priorRefsByPath.get(packagedRef.path),
      referencesReceipt,
      destination,
      runtime,
    })
    actions.push(planned.action)
    if (planned.wasMissingPrior) wasMissingPriorFile = true
  }
  const packagedPaths = new Set(packaged.references.map((ref) => ref.path))
  actions.push(
    ...(await planRetiredReferences({
      packagedPaths,
      referencesReceipt,
      destination,
      runtime,
    })),
  )
  const entryPlan = planEntryAction({ skillReceipt, currentEntry, packaged })
  actions.push(entryPlan.action)
  if (entryPlan.wasMissingPrior) wasMissingPriorFile = true
  const allKept = actions.every((action) => action.kind === 'keep')
  const hasStaleRetiredReceiptEntry = Boolean(
    referencesReceipt?.files.some((entry) => !packagedPaths.has(entry.path)),
  )
  if (
    allKept &&
    !hasStaleRetiredReceiptEntry &&
    skillReceipt?.installed &&
    referencesReceipt?.installed
  )
    return { kind: 'current' }
  const hasPriorReceipt = Boolean(skillReceipt || referencesReceipt)
  const status = !hasPriorReceipt
    ? 'installed'
    : !currentEntry || wasMissingPriorFile
      ? 'restored'
      : 'updated'
  return {
    kind: 'plan',
    actions,
    status,
    entryBackupBytes: entryPlan.entryBackupBytes,
  }
}

/** Stages one planned action into `workingParent` and converts it into a compact `SetupFileOperation`. */
async function stageOnePlannedAction(params: {
  action: PlannedFileAction
  sameVolume: boolean
  workingParent: string
  runtime: SkillTransactionRuntime
  stagedPaths: string[]
}): Promise<SetupFileOperation> {
  const { action, sameVolume, workingParent, runtime, stagedPaths } = params
  if (action.kind === 'keep') return action
  if (action.kind === 'remove')
    return {
      kind: 'remove',
      path: action.path,
      displacedName: createDisplacedName(),
      retiredName: createRetiredName(sameVolume, action.path),
      previous: action.previous,
    }
  const stagedPath = await runtime.writeStage(workingParent, action.bytes)
  stagedPaths.push(stagedPath)
  const stagedStat = await runtime.fs.lstat(stagedPath, { bigint: true })
  const next: OwnedFileIdentity = {
    sha256: action.sha256,
    device: recordedFileId(stagedStat.dev),
    inode: recordedFileId(stagedStat.ino),
  }
  const stagedName = basename(stagedPath)
  if (action.kind === 'replace')
    return {
      kind: 'replace',
      path: action.path,
      stagedName,
      displacedName: createDisplacedName(),
      retiredName: createRetiredName(sameVolume, action.path),
      previous: action.previous,
      next,
    }
  return { kind: action.kind, path: action.path, stagedName, next }
}

/** Stages bytes for every `add | restore | replace` action and constructs compact `SetupFileOperation` entries. */
async function stagePlannedOperations(params: {
  actions: readonly PlannedFileAction[]
  sameVolume: boolean
  workingParent: string
  runtime: SkillTransactionRuntime
}): Promise<{
  operations: SetupFileOperation[]
  stagedPaths: string[]
}> {
  const { actions, sameVolume, workingParent, runtime } = params
  const operations: SetupFileOperation[] = []
  const stagedPaths: string[] = []
  try {
    for (const action of actions) {
      operations.push(
        await stageOnePlannedAction({
          action,
          sameVolume,
          workingParent,
          runtime,
          stagedPaths,
        }),
      )
    }
    return { operations, stagedPaths }
  } catch (error) {
    for (const stagedPath of stagedPaths)
      await runtime.fs.unlink(stagedPath).catch(() => undefined)
    throw error
  }
}

/** Pre-checks serialized sizes of `pending.json`, `receipt.json`, and `references-receipt.json` before changing live files. */
function assertSetupRecordsFitLimit(
  pending: PendingSkillV2,
  runtime: SkillTransactionRuntime,
): void {
  const records = [
    pending,
    buildCommittedSkillReceipt(pending),
    buildCommittedReferencesReceipt(pending),
  ]
  const overLimit = records.some(
    (record) =>
      serializedRecordBytes(record) > CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
  )
  if (!overLimit) return
  if (pending.previousSkill)
    throw new Error(runtime.describeUpdateRecordTooLarge())
  throw new Error(
    `Storage limit exceeded (${CURSOR_SKILL_RECEIPT_LIMIT_BYTES} bytes); existing data was retained.`,
  )
}

/** Ensures `codebook/` and `codebook/references/` exist as verified real directories on the same volume as `workingParent`. */
async function ensureSameVolumeTargetDirectories(
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  await runtime.ensureLeafSkillDirectory()
  const physicalRefsDir = join(destination.workingDirectory, 'references')
  if (!(await runtime.inspectedPath(physicalRefsDir))) {
    await runtime.fs
      .mkdir(physicalRefsDir, { mode: PRIVATE_DIRECTORY_MODE })
      .catch((error: unknown) => {
        if (systemErrorCode(error) !== 'EEXIST') throw error
      })
  }
  const refsStatus = await runtime.inspectedPath(physicalRefsDir)
  if (!refsStatus)
    throw new Error(
      `Codebook could not create skill references folder: ${join(destination.logicalDirectory, 'references')}.`,
    )
  await runtime.assertReferencesDirectory(
    physicalRefsDir,
    join(destination.logicalDirectory, 'references'),
    refsStatus,
    SET_UP_AI_CHAT_COMMAND,
  )
  const parentDev = (
    await runtime.fs.lstat(destination.workingParent, { bigint: true })
  ).dev
  const dirDev = (
    await runtime.fs.lstat(destination.workingDirectory, { bigint: true })
  ).dev
  if (dirDev !== parentDev || refsStatus.dev !== parentDev)
    throw new Error(
      `Codebook cannot stage ${runtime.hostLabel} skill files across different volumes (${destination.logicalDirectory}). Keep the skill folder and its references folder on the same volume, then run ${SET_UP_AI_CHAT_COMMAND} again.`,
    )
}

/** Removes any newly created empty directories recorded by an uncommitted setup transaction. */
async function removeCreatedEmptyDirectories(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: Pick<SkillTransactionRuntime, 'fs' | 'inspectedPath'>,
): Promise<void> {
  if (pending.createdReferencesDir)
    await removeEmptyManagedDirectory(
      join(destination.workingDirectory, 'references'),
      runtime,
    )
  if (pending.createdSkillDir)
    await removeEmptyManagedDirectory(destination.workingDirectory, runtime)
}

/** Bounded read limit for checking a previously deployed `op.previous` file (honoring its prior recorded size limit). */
function previousReadLimitFor(
  pending: PendingSkillV2,
  relativePath: string,
  runtime: SkillTransactionRuntime,
): number | undefined {
  return boundedReadLimitFor(
    relativePath,
    pending.previousReferenceMaxBytes ?? pending.referenceMaxBytes,
    runtime.skillReferenceMaxBytes,
  )
}

/** Checks whether a staged path is confirmed to hold foreign bytes (returning `false` for own stages and for unreadable stages so diagnostics never mislabel an unreadable own stage). */
async function isForeignStageForDiagnostic(
  op: Extract<SetupFileOperation, { kind: 'add' | 'restore' | 'replace' }>,
  stagedPath: string,
  pending: PendingSkillV2,
  runtime: SkillTransactionRuntime,
): Promise<boolean> {
  const limit = boundedReadLimitFor(
    op.path,
    pending.referenceMaxBytes,
    runtime.skillReferenceMaxBytes,
  )
  try {
    return !(await matchesOwnedBoundedFile(stagedPath, op.next, limit, runtime))
  } catch (error) {
    // Never mislabel an unreadable stage as a foreign file in diagnostic messages.
    return !unopenedFileCode(error)
  }
}

/** Builds a refusal suffix naming any non-owned staged files that remain on disk beside `pending.json`. */
async function setupRecordWayOut(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
  skipPaths: ReadonlySet<string> = new Set(),
): Promise<string> {
  const wayOut = startOverBy(destination.pendingPath)
  const lingering: string[] = []
  for (const op of pending.operations) {
    if (
      skipPaths.has(op.path) ||
      (op.kind !== 'add' && op.kind !== 'restore' && op.kind !== 'replace')
    )
      continue
    const { stagedPath } = operationPathsOf(destination, pending.sameVolume, op)
    if (!stagedPath || !(await runtime.inspectedPath(stagedPath))) continue
    if (!(await isForeignStageForDiagnostic(op, stagedPath, pending, runtime)))
      continue
    lingering.push(stagedPath)
  }
  if (lingering.length === 0) return wayOut
  return `${wayOut} What stands under the staged name ${lingering.join(', ')} is not the file Codebook wrote there; Codebook left it, so look at it before you delete it.`
}

/** Retires all displaced files for a committed setup transaction. */
async function retireAllSetupDisplacements(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  const wayOut = await setupRecordWayOut(pending, destination, runtime)
  for (const op of pending.operations) {
    if (op.kind !== 'replace' && op.kind !== 'remove') continue
    const { displacedPath, retiredPath } = operationPathsOf(
      destination,
      pending.sameVolume,
      op,
    )
    if (!displacedPath || !retiredPath) continue
    const limit = previousReadLimitFor(pending, op.path, runtime)
    await retireDisplacedManagedFile(
      displacedPath,
      retiredPath,
      op.previous,
      limit,
      wayOut,
      runtime,
    )
  }
}

/** Cleans all owned stage files of a settled setup transaction after commit or rollback. */
async function cleanSetupStages(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
  skipPaths: ReadonlySet<string> = new Set(),
): Promise<void> {
  for (const op of pending.operations) {
    if (skipPaths.has(op.path)) continue
    if (op.kind !== 'add' && op.kind !== 'restore' && op.kind !== 'replace')
      continue
    const { livePath, stagedPath } = operationPathsOf(
      destination,
      pending.sameVolume,
      op,
    )
    if (!stagedPath) continue
    const limit = boundedReadLimitFor(
      op.path,
      pending.referenceMaxBytes,
      runtime.skillReferenceMaxBytes,
    )
    await cleanOwnedStageFile(livePath, stagedPath, op.next, limit, runtime)
  }
}

/** Retracts a partial publication while `stagedPath` still exists, preserving concurrent learner edits. */
async function rollbackStagedPublication(params: {
  relativePath: string
  livePath: string
  stagedPath: string
  next: OwnedFileIdentity
  limit: number | undefined
  runtime: SkillTransactionRuntime
  unresolved: UnresolvedRollbackItem[]
}): Promise<boolean> {
  const {
    relativePath,
    livePath,
    stagedPath,
    next,
    limit,
    runtime,
    unresolved,
  } = params
  const removal = await removePartialPublication(
    livePath,
    stagedPath,
    next,
    limit,
    runtime,
  )
  if (typeof removal === 'object') {
    unresolved.push({
      kind: 'kept',
      relativePath,
      livePath,
      displacedPath: removal.quarantinePath,
      keepStage: true,
      reason: `changed file preserved at ${removal.quarantinePath} after ${livePath} was replaced during rollback`,
    })
    return false
  }
  if (removal === 'unopened') {
    unresolved.push({
      kind: 'unopened',
      relativePath,
      livePath,
      displacedPath: stagedPath,
      keepStage: true,
      reason: describeUnopenedMovedFile(
        `The ${runtime.hostLabel} skill`,
        livePath,
        stagedPath,
        SET_UP_AI_CHAT_COMMAND,
      ),
    })
    return false
  }
  if (
    removal === 'preserved-edit' &&
    (await runtime.dropSecondNameOfOneFile(livePath, stagedPath)) === 'unopened'
  ) {
    unresolved.push({
      kind: 'unopened',
      relativePath,
      livePath,
      displacedPath: stagedPath,
      keepStage: true,
      reason: describeUnopenedMovedFile(
        `The ${runtime.hostLabel} skill`,
        livePath,
        stagedPath,
        SET_UP_AI_CHAT_COMMAND,
      ),
    })
    return false
  }
  return true
}

/** Shared parameters for rolling back a displaced file during uncommitted setup recovery. */
type DisplacedTargetRollbackParams = {
  relativePath: string
  livePath: string
  displacedPath: string
  retiredPath: string
  previous: OwnedFileIdentity
  limit: number | undefined
  runtime: SkillTransactionRuntime
  unresolved: UnresolvedRollbackItem[]
}

/** Retires `displacedPath` while `livePath` holds a distinct file, recording `'retire-failed'` (or `'unopened'`) instead of aborting rollback. */
async function retireOrKeepDisplacedTarget(
  params: DisplacedTargetRollbackParams,
): Promise<void> {
  const {
    relativePath,
    livePath,
    displacedPath,
    retiredPath,
    previous,
    limit,
    runtime,
    unresolved,
  } = params
  try {
    await retireDisplacedManagedFile(
      displacedPath,
      retiredPath,
      previous,
      limit,
      '',
      runtime,
    )
  } catch (error) {
    unresolved.push({
      kind: unopenedFileCode(error) ? 'unopened' : 'retire-failed',
      relativePath,
      livePath,
      displacedPath,
      reason: error instanceof Error ? error.message : String(error),
      cause: error,
    })
  }
}

/** Drops `displacedPath` when it is already hard-linked to `livePath` (e.g. after a post-`link()` crash), retiring only when `livePath` holds a distinct file. */
async function settleExistingLiveAndDisplaced(
  params: DisplacedTargetRollbackParams,
): Promise<void> {
  const { relativePath, livePath, displacedPath, runtime, unresolved } = params
  const dropped = await runtime.dropSecondNameOfOneFile(livePath, displacedPath)
  if (dropped === 'dropped') return
  if (dropped === 'unopened') {
    unresolved.push({
      kind: 'unopened',
      relativePath,
      livePath,
      displacedPath,
      reason: describeUnopenedMovedFile(
        `The ${runtime.hostLabel} skill`,
        livePath,
        displacedPath,
        SET_UP_AI_CHAT_COMMAND,
      ),
    })
    return
  }
  await retireOrKeepDisplacedTarget(params)
}

/** Attempts to undo displacement of a changed file and records any unresolved outcome. */
async function undoChangedDisplacedTarget(
  params: DisplacedTargetRollbackParams,
): Promise<void> {
  const { relativePath, livePath, displacedPath, runtime, unresolved } = params
  const undone = await undoMoveOfChangedManagedFile(
    livePath,
    displacedPath,
    SET_UP_AI_CHAT_COMMAND,
    runtime,
  )
  if (undone.kind === 'kept')
    unresolved.push({
      kind: 'kept',
      relativePath,
      livePath,
      displacedPath,
      reason: `displaced file preserved at ${displacedPath} while ${livePath} holds another file`,
    })
  else if (undone.kind === 'unopened' || undone.kind === 'refused-link')
    unresolved.push({
      kind: undone.kind,
      relativePath,
      livePath,
      displacedPath,
      reason: undone.reason,
      cause: undone.cause,
    })
}

/** Restores or settles a displaced prior file during uncommitted rollback. */
async function rollbackDisplacedTarget(
  params: DisplacedTargetRollbackParams,
): Promise<void> {
  const {
    relativePath,
    livePath,
    displacedPath,
    retiredPath,
    previous,
    limit,
    runtime,
    unresolved,
  } = params
  if (!(await runtime.inspectedPath(displacedPath))) return
  const displacedMatchesPrevious = await tryMatchesDisplacedIdentity({
    relativePath,
    livePath,
    displacedPath,
    expected: previous,
    limit,
    commandToRunAgain: SET_UP_AI_CHAT_COMMAND,
    runtime,
    unresolved,
  })
  if (displacedMatchesPrevious === undefined) return
  if (!displacedMatchesPrevious) {
    await undoChangedDisplacedTarget(params)
    return
  }
  if (await runtime.inspectedPath(livePath)) {
    await settleExistingLiveAndDisplaced(params)
    return
  }
  const restored = await restoreDisplacedFileSafely(
    relativePath,
    livePath,
    displacedPath,
    retiredPath,
    previous,
    limit,
    SET_UP_AI_CHAT_COMMAND,
    runtime,
  )
  if (restored.kind === 'unresolved') unresolved.push(restored.item)
}

/** Rolls back one operation while stages still exist, appending any unresolved restoration to `unresolved`. */
async function rollbackOneSetupOperation(params: {
  op: SetupFileOperation
  pending: PendingSkillV2
  destination: TransactionDestination
  runtime: SkillTransactionRuntime
  unresolved: UnresolvedRollbackItem[]
}): Promise<void> {
  const { op, pending, destination, runtime, unresolved } = params
  if (op.kind === 'keep') return
  const { livePath, stagedPath, displacedPath, retiredPath } = operationPathsOf(
    destination,
    pending.sameVolume,
    op,
  )
  const nextLimit = boundedReadLimitFor(
    op.path,
    pending.referenceMaxBytes,
    runtime.skillReferenceMaxBytes,
  )
  if (stagedPath && op.kind !== 'remove') {
    const canContinue = await rollbackStagedPublication({
      relativePath: op.path,
      livePath,
      stagedPath,
      next: op.next,
      limit: nextLimit,
      runtime,
      unresolved,
    })
    if (!canContinue) return
  }
  if (
    (op.kind === 'replace' || op.kind === 'remove') &&
    displacedPath &&
    retiredPath
  ) {
    const previousLimit = previousReadLimitFor(pending, op.path, runtime)
    await rollbackDisplacedTarget({
      relativePath: op.path,
      livePath,
      displacedPath,
      retiredPath,
      previous: op.previous,
      limit: previousLimit,
      runtime,
      unresolved,
    })
  }
}

/** Cleans one staged file during rollback, capturing unopened-file errors into `unresolved` instead of aborting sibling stages. */
async function cleanOneRollbackStage(
  op: Extract<SetupFileOperation, { kind: 'add' | 'restore' | 'replace' }>,
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
  unresolved: UnresolvedRollbackItem[],
): Promise<void> {
  const { livePath, stagedPath } = operationPathsOf(
    destination,
    pending.sameVolume,
    op,
  )
  if (!stagedPath) return
  const limit = boundedReadLimitFor(
    op.path,
    pending.referenceMaxBytes,
    runtime.skillReferenceMaxBytes,
  )
  try {
    await cleanOwnedStageFile(livePath, stagedPath, op.next, limit, runtime)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const isUnopened =
      Boolean(unopenedFileCode(error)) ||
      message.includes('could not be opened')
    const isQuarantined = message.includes('was preserved at ')
    if (!isUnopened && !isQuarantined) throw error
    unresolved.push({
      kind: isUnopened ? 'unopened' : 'kept',
      relativePath: op.path,
      livePath,
      displacedPath: stagedPath,
      keepStage: true,
      reason: message,
      cause: error,
    })
  }
}

/** Cleans non-kept stages during rollback, capturing unopened stage errors into `unresolved` instead of aborting remaining stages. */
async function cleanRollbackStagesSafely(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
  keepStagePaths: ReadonlySet<string>,
  unresolved: UnresolvedRollbackItem[],
): Promise<void> {
  for (const op of pending.operations) {
    if (
      keepStagePaths.has(op.path) ||
      (op.kind !== 'add' && op.kind !== 'restore' && op.kind !== 'replace')
    )
      continue
    await cleanOneRollbackStage(op, pending, destination, runtime, unresolved)
  }
}

/** Rolls back an uncommitted multi-file setup in reverse publish order (`SKILL.md` first, references after), cleaning stages only AFTER rollback completes. */
async function rollbackUncommittedSetup(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<UnresolvedRollbackItem[]> {
  const unresolved: UnresolvedRollbackItem[] = []
  // Roll back in reverse order so SKILL.md is retracted before references.
  for (const op of [...pending.operations].reverse()) {
    await rollbackOneSetupOperation({
      op,
      pending,
      destination,
      runtime,
      unresolved,
    })
  }
  const keepStagePaths = new Set(
    unresolved
      .filter((item) => item.keepStage)
      .map((item) => item.relativePath),
  )
  await cleanRollbackStagesSafely(
    pending,
    destination,
    runtime,
    keepStagePaths,
    unresolved,
  )
  return unresolved
}

/** Formats an error reporting every unresolved restoration path while keeping `pending.json` intact. */
async function buildUnresolvedSetupError(
  unresolved: readonly UnresolvedRollbackItem[],
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<Error> {
  const first = unresolved[0]!
  if (unresolved.length === 1 && first.kind === 'refused-link') {
    return first.code
      ? new Error(
          describeRefusedSkillLink(
            first.livePath,
            first.code,
            first.displacedPath,
            runtime.hostLabel,
          ),
          { cause: first.cause },
        )
      : new Error(first.reason, { cause: first.cause })
  }
  if (unresolved.length === 1 && first.kind === 'unopened')
    return new Error(first.reason, { cause: first.cause })
  const keepStagePaths = new Set(
    unresolved
      .filter((item) => item.keepStage)
      .map((item) => item.relativePath),
  )
  const wayOut = await setupRecordWayOut(
    pending,
    destination,
    runtime,
    keepStagePaths,
  )
  const directFailure = singleFailedRollbackError(unresolved, wayOut)
  if (directFailure) return directFailure
  if (unresolved.length === 1 && first.kind === 'kept') {
    return new Error(
      `${runtime.hostLabel} skill changed during an interrupted setup: ${first.livePath}. Codebook preserved it and its recovery record. The file Codebook had moved away is kept as ${first.displacedPath}.${wayOut}`,
      { cause: first.cause },
    )
  }
  const details = unresolved
    .map((item) => `${item.relativePath}: ${item.reason}`)
    .join('; ')
  return new Error(
    `${runtime.hostLabel} skill setup could not finish restoring all previous files; Codebook preserved its recovery record (${destination.pendingPath}) and every displaced file: ${details}.${wayOut}`,
    { cause: first.cause },
  )
}

/** Returns the logical path of the first operation whose live file does not match its post-publication state, or `undefined` when all match. */
async function firstUnpublishedLogicalPath(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<string | undefined> {
  for (const op of pending.operations) {
    const { livePath, logicalPath } = operationPathsOf(
      destination,
      pending.sameVolume,
      op,
    )
    const limit = boundedReadLimitFor(
      op.path,
      pending.referenceMaxBytes,
      runtime.skillReferenceMaxBytes,
    )
    if (op.kind === 'remove') {
      if (await runtime.inspectedPath(livePath)) return logicalPath
      continue
    }
    const expected = op.kind === 'keep' ? op.current : op.next
    if (!(await matchesOwnedBoundedFile(livePath, expected, limit, runtime)))
      return logicalPath
  }
  return undefined
}

/** Checks whether every existing displaced file from `replace`/`remove` operations still matches `op.previous` before allowing uncommitted recovery to cross the commit boundary. */
async function areDisplacedPriorTargetsIntact(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<boolean> {
  for (const op of pending.operations) {
    if (op.kind !== 'replace' && op.kind !== 'remove') continue
    const { displacedPath } = operationPathsOf(
      destination,
      pending.sameVolume,
      op,
    )
    if (!displacedPath || !(await runtime.inspectedPath(displacedPath)))
      continue
    const limit = previousReadLimitFor(pending, op.path, runtime)
    if (
      !(await matchesOwnedBoundedFile(
        displacedPath,
        op.previous,
        limit,
        runtime,
      ))
    )
      return false
  }
  return true
}

/** Checks whether `receipt.json` matches `pending`'s expected pre-transaction `SKILL.md` state. */
function doesSkillReceiptMatchPrevious(
  pending: PendingSkillV2,
  skillReceipt: SkillReceiptRecord | undefined,
): boolean {
  if (!pending.previousSkill) return !skillReceipt || !skillReceipt.installed
  if (!skillReceipt) return false
  return (
    skillReceipt.skillSha256 === pending.previousSkill.skillSha256 &&
    skillReceipt.installed === pending.previousSkill.installed &&
    BigInt(skillReceipt.inode) === BigInt(pending.previousSkill.inode)
  )
}

/** Checks whether the durable receipts match `pending`'s expected pre-transaction state before allowing uncommitted recovery. */
function doReceiptsMatchPreviousState(
  pending: PendingSkillV2,
  skillReceipt: SkillReceiptRecord | undefined,
  referencesReceipt: SkillReferencesReceipt | undefined,
): boolean {
  if (!doesSkillReceiptMatchPrevious(pending, skillReceipt)) return false
  if (pending.previousReferencesTransactionId)
    return (
      referencesReceipt?.transactionId ===
      pending.previousReferencesTransactionId
    )
  return !skillReceipt || !referencesReceipt || !referencesReceipt.installed
}

/** Finishes cleanup of a setup transaction that has already crossed its durable commit boundary (cleaning stages before retiring displacements). */
async function finishCommittedSetupCleanup(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  await cleanSetupStages(pending, destination, runtime)
  await retireAllSetupDisplacements(pending, destination, runtime)
  await runtime.fs.unlink(destination.pendingPath)
}

/** Rolls back an uncommitted setup, throwing with preserved recovery state if any restoration fails, else removing created empty folders and `pending.json`. */
async function finishUncommittedRollback(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  const unresolved = await rollbackUncommittedSetup(
    pending,
    destination,
    runtime,
  )
  if (unresolved.length > 0)
    throw await buildUnresolvedSetupError(
      unresolved,
      pending,
      destination,
      runtime,
    )
  await removeCreatedEmptyDirectories(pending, destination, runtime)
  await runtime.fs.unlink(destination.pendingPath)
}

/**
 * Recovers an interrupted `schemaVersion: 2` setup transaction (`pending.json`) using its durable `transactionId` commit boundary.
 *
 * @param pending - Validated `PendingSkillV2` journal.
 * @param destination - Verified transaction destination paths.
 * @param runtime - Bounded filesystem and wording callbacks.
 * @example
 * await recoverSetupTransactionV2(pendingV2, destination, runtime)
 */
export async function recoverSetupTransactionV2(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  await assertJournalReferencesDirectory(
    pending.operations,
    destination,
    SET_UP_AI_CHAT_COMMAND,
    runtime,
  )
  const skillReceipt = await runtime.readSkillReceipt(SET_UP_AI_CHAT_COMMAND)
  const referencesReceipt = await runtime.readReferencesReceipt(
    SET_UP_AI_CHAT_COMMAND,
  )
  const isCommitted =
    skillReceipt?.transactionId === pending.transactionId ||
    referencesReceipt?.transactionId === pending.transactionId
  if (isCommitted) {
    // Past durable commit boundary: never roll back and never touch live files (preserves learner edits).
    if (
      skillReceipt?.transactionId !== pending.transactionId ||
      referencesReceipt?.transactionId !== pending.transactionId
    )
      await commitSetupReceipts(destination, pending)
    await finishCommittedSetupCleanup(pending, destination, runtime)
    return
  }
  if (!doReceiptsMatchPreviousState(pending, skillReceipt, referencesReceipt)) {
    throw new Error(
      `${runtime.hostLabel} skill setup recovery found a receipt that matches neither the prior nor the pending transaction; Codebook preserved all files and ${destination.pendingPath}.${await setupRecordWayOut(pending, destination, runtime)}`,
    )
  }
  // Classify ALL targets (and verify displaced prior files remain unedited) before touching any stage.
  if (
    (await firstUnpublishedLogicalPath(pending, destination, runtime)) ===
      undefined &&
    (await areDisplacedPriorTargetsIntact(pending, destination, runtime))
  ) {
    await commitSetupReceipts(destination, pending)
    await finishCommittedSetupCleanup(pending, destination, runtime)
    return
  }
  await finishUncommittedRollback(pending, destination, runtime)
}

/** Formats the right changed-during-update sentence for a managed file that changed before or during displacement. */
async function sentenceForChangedDuringUpdate(
  livePath: string,
  logicalPath: string,
  previous: OwnedFileIdentity,
  maxBytes: number | undefined,
  runtime: SkillTransactionRuntime,
): Promise<string> {
  const look = await runtime.lookAtFile(livePath, maxBytes)
  if (look.kind === 'missing')
    return runtime.describeSkillRemovedDuringSetup(logicalPath)
  if (look.kind === 'read' && isSameFileId(previous.inode, look.status.ino))
    return runtime.describeSkillEditedDuringSetup(logicalPath)
  if (look.kind === 'too-large') {
    const status = await runtime.inspectedPath(livePath)
    if (status && isSameFileId(previous.inode, status.ino))
      return runtime.describeSkillEditedDuringSetup(logicalPath)
  }
  return runtime.describeSkillChangedDuringSetup(logicalPath)
}

/** Rolls back an uncommitted setup and throws `primaryError` once rollback finishes cleanly. */
async function abortUncommittedSetup(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
  primaryError: Error,
): Promise<never> {
  await finishUncommittedRollback(pending, destination, runtime)
  throw primaryError
}

/** Checks that a file slated for or just moved by `op` still matches `op.previous`; rolls back first on mismatch so the refusal classifies what stands at `livePath` afterward. */
async function assertOwnedPriorTargetOrAbort(params: {
  pending: PendingSkillV2
  destination: TransactionDestination
  op: Extract<SetupFileOperation, { kind: 'replace' | 'remove' }>
  pathToCheck: string
  livePath: string
  logicalPath: string
  runtime: SkillTransactionRuntime
}): Promise<void> {
  const {
    pending,
    destination,
    op,
    pathToCheck,
    livePath,
    logicalPath,
    runtime,
  } = params
  const limit = previousReadLimitFor(pending, op.path, runtime)
  if (await matchesOwnedBoundedFile(pathToCheck, op.previous, limit, runtime))
    return
  // Roll back first so a displaced changed file returns to `livePath` before classifying edited vs replaced vs removed.
  await finishUncommittedRollback(pending, destination, runtime)
  const message = await sentenceForChangedDuringUpdate(
    livePath,
    logicalPath,
    op.previous,
    limit,
    runtime,
  )
  throw new Error(message)
}

/** Verifies every pre-existing target slated for displacement still matches its receipted bytes before any `rename()`. */
async function assertPreDisplacementTargetsUnchanged(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  for (const op of pending.operations) {
    if (op.kind !== 'replace' && op.kind !== 'remove') continue
    const { livePath, logicalPath } = operationPathsOf(
      destination,
      pending.sameVolume,
      op,
    )
    await assertOwnedPriorTargetOrAbort({
      pending,
      destination,
      op,
      pathToCheck: livePath,
      livePath,
      logicalPath,
      runtime,
    })
  }
}

/** Displaces every `replace` and `remove` target, aborting and rolling back if any moved file changed between check and rename. */
async function displaceSetupTargets(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  for (const op of pending.operations) {
    if (op.kind !== 'replace' && op.kind !== 'remove') continue
    const { livePath, logicalPath, displacedPath } = operationPathsOf(
      destination,
      pending.sameVolume,
      op,
    )
    if (!displacedPath) continue
    try {
      await runtime.fs.rename(livePath, displacedPath)
    } catch (error) {
      const primary =
        systemErrorCode(error) === 'ENOENT'
          ? new Error(runtime.describeSkillRemovedDuringSetup(logicalPath), {
              cause: error,
            })
          : error instanceof Error
            ? error
            : new Error(String(error))
      await abortUncommittedSetup(pending, destination, runtime, primary)
    }
    await assertOwnedPriorTargetOrAbort({
      pending,
      destination,
      op,
      pathToCheck: displacedPath,
      livePath,
      logicalPath,
      runtime,
    })
  }
}

/** Formats the primary failure for a refused hard-link publication attempt. */
function buildPublishLinkFailure(
  error: unknown,
  logicalPath: string,
  runtime: SkillTransactionRuntime,
): Error {
  const code = systemErrorCode(error)
  if (!code) return error instanceof Error ? error : new Error(String(error))
  if (code === 'EEXIST')
    return new Error(runtime.describeSkillChangedDuringSetup(logicalPath), {
      cause: error,
    })
  return new Error(
    describeRefusedSkillLink(logicalPath, code, undefined, runtime.hostLabel),
    { cause: error },
  )
}

/** Publishes all `add | restore | replace` operations in planned order (`references/*.md` first, `SKILL.md` last). */
async function publishSetupTargets(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  for (const op of pending.operations) {
    if (op.kind !== 'add' && op.kind !== 'restore' && op.kind !== 'replace')
      continue
    const { livePath, logicalPath, stagedPath } = operationPathsOf(
      destination,
      pending.sameVolume,
      op,
    )
    if (!stagedPath) continue
    try {
      await runtime.fs.link(stagedPath, livePath)
    } catch (error) {
      await abortUncommittedSetup(
        pending,
        destination,
        runtime,
        buildPublishLinkFailure(error, logicalPath, runtime),
      )
    }
  }
}

/** Verifies every live target matches its expected post-publication identity before crossing the durable commit boundary. */
async function verifyPublishedSetupTargets(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  const changedLogicalPath = await firstUnpublishedLogicalPath(
    pending,
    destination,
    runtime,
  )
  if (changedLogicalPath !== undefined)
    await abortUncommittedSetup(
      pending,
      destination,
      runtime,
      new Error(
        runtime.describePublishedSkillChangedDuringSetup(changedLogicalPath),
      ),
    )
}

/** Aborts an uncommitted setup if an opted-in ancestor symlink was repointed mid-operation. */
async function assertSetupDestinationStillMatches(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  if (await runtime.isDestinationUnchanged(SET_UP_AI_CHAT_COMMAND)) return
  await abortUncommittedSetup(
    pending,
    destination,
    runtime,
    new Error(
      `${runtime.hostLabel} skill destination changed during setup: ${destination.targetPath} no longer points to ${destination.resolvedTargetPath}. Codebook changed no file. Run ${SET_UP_AI_CHAT_COMMAND} again.`,
    ),
  )
}

/** Stages files, validates all three record budgets, and writes `pending.json` before creating directories or moving live files. */
async function prepareAndRecordPendingSetup(params: {
  destination: TransactionDestination
  skillReceipt: SkillReceiptRecord | undefined
  referencesReceipt: SkillReferencesReceipt | undefined
  plan: Extract<SetupPlanOutcome, { kind: 'plan' }>
  packaged: PackagedSkillBundle
  runtime: SkillTransactionRuntime
}): Promise<PendingSkillV2> {
  const {
    destination,
    skillReceipt,
    referencesReceipt,
    plan,
    packaged,
    runtime,
  } = params
  const receiptDirStat = await runtime.fs.lstat(destination.receiptDirectory, {
    bigint: true,
  })
  const parentStat = await runtime.fs.lstat(destination.workingParent, {
    bigint: true,
  })
  const sameVolume = receiptDirStat.dev === parentStat.dev
  const createdSkillDir = !(await runtime.inspectedPath(
    destination.workingDirectory,
  ))
  const createdReferencesDir = !(await runtime.inspectedPath(
    join(destination.workingDirectory, 'references'),
  ))
  const { operations, stagedPaths } = await stagePlannedOperations({
    actions: plan.actions,
    sameVolume,
    workingParent: destination.workingParent,
    runtime,
  })
  const pending: PendingSkillV2 = {
    schemaVersion: 2,
    transactionId: randomUUID(),
    targetPath: destination.targetPath,
    ...(destination.resolvedTargetPath !== undefined
      ? { resolvedTargetPath: destination.resolvedTargetPath }
      : {}),
    sameVolume,
    createdSkillDir,
    createdReferencesDir,
    skillVersion: packaged.version,
    extensionVersion: runtime.extensionVersion,
    publisherPath: packaged.publisherPath,
    referencePaths: packaged.referencePaths,
    referenceMaxBytes: packaged.referenceMaxBytes,
    ...(skillReceipt?.installed
      ? { previousSkill: compactOwnerMetaOf(skillReceipt) }
      : {}),
    ...(referencesReceipt?.installed
      ? {
          previousReferencesTransactionId: referencesReceipt.transactionId,
          previousReferenceMaxBytes: referencesReceipt.referenceMaxBytes,
        }
      : {}),
    operations,
  }
  try {
    assertSetupRecordsFitLimit(pending, runtime)
    await atomicPrivateWrite(
      destination.pendingPath,
      pending,
      CURSOR_SKILL_RECEIPT_LIMIT_BYTES,
    )
  } catch (error) {
    for (const stagedPath of stagedPaths)
      await runtime.fs.unlink(stagedPath).catch(() => undefined)
    throw error
  }
  return pending
}

/** Cleans strictly verified own stages, newly created empty directories, and `pending.json` when target directory preparation fails before any live file was moved or published (never touching `livePath` and never deleting unreadable or altered stages). */
async function cleanupPreMutationSetup(
  pending: PendingSkillV2,
  destination: TransactionDestination,
  runtime: SkillTransactionRuntime,
): Promise<void> {
  const stagedOps = pending.operations.filter(
    (
      op,
    ): op is Extract<
      SetupFileOperation,
      { kind: 'add' | 'restore' | 'replace' }
    > => op.kind === 'add' || op.kind === 'restore' || op.kind === 'replace',
  )
  let anyStageLeft = false
  for (const op of stagedOps) {
    const { stagedPath } = operationPathsOf(destination, pending.sameVolume, op)
    if (!stagedPath || !(await runtime.inspectedPath(stagedPath))) continue
    const limit = boundedReadLimitFor(
      op.path,
      pending.referenceMaxBytes,
      runtime.skillReferenceMaxBytes,
    )
    const outcome = await unlinkOwnedViaQuarantine(
      stagedPath,
      op.next,
      limit,
      runtime,
    ).catch(() => ({ kind: 'unopened' as const }))
    if (outcome.kind !== 'removed' && outcome.kind !== 'absent')
      anyStageLeft = true
  }
  await removeCreatedEmptyDirectories(pending, destination, runtime)
  if (!anyStageLeft)
    await runtime.fs.unlink(destination.pendingPath).catch(() => undefined)
}

/**
 * Executes a planned multi-file `schemaVersion: 2` setup transaction under the storage lock.
 *
 * @param params - Verified destination, current receipts, planned actions, packaged bundle, and runtime hooks.
 * @returns Completed setup status (`installed | updated | restored`).
 * @example
 * await executeSetupTransactionV2({ ... })
 */
export async function executeSetupTransactionV2(params: {
  destination: TransactionDestination
  skillReceipt: SkillReceiptRecord | undefined
  referencesReceipt: SkillReferencesReceipt | undefined
  plan: Extract<SetupPlanOutcome, { kind: 'plan' }>
  packaged: PackagedSkillBundle
  runtime: SkillTransactionRuntime
}): Promise<'installed' | 'updated' | 'restored'> {
  const { destination, skillReceipt, plan, runtime } = params
  if (plan.entryBackupBytes && skillReceipt)
    await runtime.ensureBackupCopy(
      destination.receiptDirectory,
      skillReceipt.skillSha256,
      plan.entryBackupBytes,
    )
  const pending = await prepareAndRecordPendingSetup(params)
  // Create target directories only AFTER pending.json records directory creation intent; clean up without touching livePath on failure.
  try {
    await ensureSameVolumeTargetDirectories(destination, runtime)
  } catch (error) {
    await cleanupPreMutationSetup(pending, destination, runtime)
    throw error
  }
  await assertPreDisplacementTargetsUnchanged(pending, destination, runtime)
  await assertSetupDestinationStillMatches(pending, destination, runtime)
  await displaceSetupTargets(pending, destination, runtime)
  await assertSetupDestinationStillMatches(pending, destination, runtime)
  await publishSetupTargets(pending, destination, runtime)
  await verifyPublishedSetupTargets(pending, destination, runtime)
  // Durable commit boundary: write references-receipt.json first, then receipt.json.
  await commitSetupReceipts(destination, pending)
  await finishCommittedSetupCleanup(pending, destination, runtime)
  return plan.status
}
