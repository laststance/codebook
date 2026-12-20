import type { BigIntStats } from 'node:fs'
import { join } from 'node:path'

import { SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES } from '../constants'

import { isSameFileId } from './isSameFileId'
import {
  resolveManagedFilePath,
  type DeployedReferenceEntry,
  type SkillReferencesReceipt,
} from './skillReferenceRecords'

/** Result of reading one managed file without following symlinks and within a byte bound. */
export type BoundedSkillFileLook =
  | { kind: 'read'; bytes: Buffer; status: BigIntStats }
  | { kind: 'too-large'; leastBytes: bigint }
  | { kind: 'missing' }
  | { kind: 'link' }
  | { kind: 'not-regular' }
  | { kind: 'replaced' }

/** Packaged reference digest used to detect whether deployed references match the running installation. */
type PackagedReferenceDigest = {
  path: string
  sha256: string
}

/** How the deployed sibling references stand relative to `references-receipt.json` and this installation, carrying the affected logical path on `'changed'`. */
export type ManagedReferencesState =
  | { kind: 'missing-receipt' }
  | { kind: 'current' }
  | { kind: 'outdated' }
  | { kind: 'newer' }
  | { kind: 'changed'; path: string }

/** Minimal filesystem and error-wording callbacks supplied by `cursorSkillDeployment` so every open flows through `lookAtSkillFile`. */
type ReferenceInspectionRuntime = {
  inspectedPath: (path: string) => Promise<BigIntStats | undefined>
  lookAtFile: (path: string, maxBytes: number) => Promise<BoundedSkillFileLook>
  sha256: (bytes: Buffer) => string
  assertReferencesDirectory: (
    physicalDir: string,
    logicalDir: string,
    status: BigIntStats,
  ) => Promise<void>
  describeUnreadLinkOrNonRegular: (
    kind: 'link' | 'not-regular',
    logicalPath: string,
  ) => string
}

/** Result of verifying one deployed reference file against `references-receipt.json`. */
type DeployedReferenceCheck =
  'verified' | 'unhashed-within-newer-limit' | 'changed'

/** Checks whether an oversized (`> 1 MiB`) deployed reference from a newer installation still fits its recorded limit and inode. */
async function checkOversizedNewerReference(
  physicalPath: string,
  entry: DeployedReferenceEntry,
  leastBytes: bigint,
  recordedMaxBytes: number,
  isNewerInstallation: boolean,
  runtime: ReferenceInspectionRuntime,
): Promise<DeployedReferenceCheck> {
  if (!isNewerInstallation || leastBytes > BigInt(recordedMaxBytes))
    return 'changed'
  const status = await runtime.inspectedPath(physicalPath)
  return status?.isFile() &&
    status.size <= BigInt(recordedMaxBytes) &&
    isSameFileId(entry.inode, status.ino)
    ? 'unhashed-within-newer-limit'
    : 'changed'
}

/**
 * Verifies one deployed reference file against its `references-receipt.json` entry within the bounded read cap.
 *
 * @param entry - Recorded reference path, inode, and digest.
 * @param workingDirectory - Verified physical `.../skills/codebook` directory.
 * @param logicalDirectory - Logical user-facing `.../skills/codebook` directory.
 * @param recordedMaxBytes - Maximum byte limit recorded in `references-receipt.json`.
 * @param isNewerInstallation - Whether a newer extension version wrote the receipt.
 * @param runtime - Bounded file inspection callbacks.
 * @returns `'verified'` when exact hash/inode match, `'unhashed-within-newer-limit'` only for a newer installation's >1 MiB file still within its recorded limit, or `'changed'`.
 * @throws When the deployed reference path holds a symlink or non-regular file.
 * @example
 * await checkDeployedReference(entry, '/home/.claude/skills/codebook', '/home/.claude/skills/codebook', 46_080, false, runtime)
 */
async function checkDeployedReference(
  entry: DeployedReferenceEntry,
  workingDirectory: string,
  logicalDirectory: string,
  recordedMaxBytes: number,
  isNewerInstallation: boolean,
  runtime: ReferenceInspectionRuntime,
): Promise<DeployedReferenceCheck> {
  const physicalPath = resolveManagedFilePath(workingDirectory, entry.path)
  const logicalPath = resolveManagedFilePath(logicalDirectory, entry.path)
  const readCap = Math.min(
    recordedMaxBytes,
    SKILL_REFERENCE_RECORDED_LIMIT_CAP_BYTES,
  )
  const look = await runtime.lookAtFile(physicalPath, readCap)
  if (look.kind === 'link' || look.kind === 'not-regular')
    throw new Error(
      runtime.describeUnreadLinkOrNonRegular(look.kind, logicalPath),
    )
  if (look.kind === 'missing' || look.kind === 'replaced') return 'changed'
  if (look.kind === 'too-large')
    return checkOversizedNewerReference(
      physicalPath,
      entry,
      look.leastBytes,
      recordedMaxBytes,
      isNewerInstallation,
      runtime,
    )
  return isSameFileId(entry.inode, look.status.ino) &&
    runtime.sha256(look.bytes) === entry.sha256
    ? 'verified'
    : 'changed'
}

/**
 * Compares the deployed reference set recorded in `references-receipt.json` with this installation's packaged references.
 *
 * @param receiptFiles - Deployed references recorded in `references-receipt.json`.
 * @param packagedReferences - References packaged in the running extension.
 * @returns `true` when the exact set of relative paths and SHA-256 digests matches.
 * @example
 * doDeployedReferencesMatchPackaged(receipt.files, packaged.references)
 */
function doDeployedReferencesMatchPackaged(
  receiptFiles: readonly DeployedReferenceEntry[],
  packagedReferences: readonly PackagedReferenceDigest[],
): boolean {
  if (receiptFiles.length !== packagedReferences.length) return false
  const byPath = new Map(
    receiptFiles.map((entry) => [entry.path, entry.sha256]),
  )
  return packagedReferences.every(
    (packaged) => byPath.get(packaged.path) === packaged.sha256,
  )
}

/**
 * Inspects deployed sibling `references/` files during reconnect verification without acquiring the storage lock.
 *
 * @param workingDirectory - Verified physical `.../skills/codebook` directory.
 * @param logicalDirectory - Logical user-facing `.../skills/codebook` directory.
 * @param referencesReceipt - Validated `references-receipt.json`, or `undefined` when absent.
 * @param packagedReferences - Packaged reference paths and digests from this extension build.
 * @param isNewerInstallation - Whether `receipt.json` was written by a newer extension version.
 * @param runtime - Bounded file inspection callbacks.
 * @returns Classification of the deployed sibling references.
 * @throws When `references/` or any deployed reference path holds a symlink, non-regular file, or unsafe directory.
 * @example
 * await inspectManagedSkillReferences(workingDir, logicalDir, refsReceipt, packagedRefs, false, runtime)
 */
/** Checks every deployed reference file in `referencesReceipt`, flagging the affected logical path on `'changed'` and whether any newer >1 MiB file went unhashed. */
async function verifyDeployedReferenceFiles(
  workingDirectory: string,
  logicalDirectory: string,
  referencesReceipt: SkillReferencesReceipt,
  packagedByPath: ReadonlyMap<string, string>,
  isNewerInstallation: boolean,
  runtime: ReferenceInspectionRuntime,
): Promise<
  | { kind: 'changed'; path: string }
  | { kind: 'all-verified' }
  | { kind: 'has-unhashed' }
> {
  let anyUnhashed = false
  for (const entry of referencesReceipt.files) {
    const logicalPath = resolveManagedFilePath(logicalDirectory, entry.path)
    const verdict = await checkDeployedReference(
      entry,
      workingDirectory,
      logicalDirectory,
      referencesReceipt.referenceMaxBytes,
      isNewerInstallation,
      runtime,
    )
    if (verdict === 'changed') return { kind: 'changed', path: logicalPath }
    if (verdict === 'unhashed-within-newer-limit') {
      // A >1 MiB file cannot match this installation's <=46,080-byte packaged reference digest.
      if (packagedByPath.get(entry.path) === entry.sha256)
        return { kind: 'changed', path: logicalPath }
      anyUnhashed = true
    }
  }
  return anyUnhashed ? { kind: 'has-unhashed' } : { kind: 'all-verified' }
}

export async function inspectManagedSkillReferences(
  workingDirectory: string,
  logicalDirectory: string,
  referencesReceipt: SkillReferencesReceipt | undefined,
  packagedReferences: readonly PackagedReferenceDigest[],
  isNewerInstallation: boolean,
  expectsReferencesReceipt: boolean,
  runtime: ReferenceInspectionRuntime,
): Promise<ManagedReferencesState> {
  const logicalRefsDir = join(logicalDirectory, 'references')
  if (!referencesReceipt?.installed) {
    if (expectsReferencesReceipt)
      return { kind: 'changed', path: logicalRefsDir }
    return isNewerInstallation ? { kind: 'newer' } : { kind: 'missing-receipt' }
  }
  if (referencesReceipt.files.length > 0) {
    const physicalRefsDir = join(workingDirectory, 'references')
    const dirStatus = await runtime.inspectedPath(physicalRefsDir)
    if (!dirStatus) return { kind: 'changed', path: logicalRefsDir }
    await runtime.assertReferencesDirectory(
      physicalRefsDir,
      logicalRefsDir,
      dirStatus,
    )
  }
  const packagedByPath = new Map(
    packagedReferences.map((item) => [item.path, item.sha256]),
  )
  const filesVerdict = await verifyDeployedReferenceFiles(
    workingDirectory,
    logicalDirectory,
    referencesReceipt,
    packagedByPath,
    isNewerInstallation,
    runtime,
  )
  if (filesVerdict.kind === 'changed') return filesVerdict
  if (
    filesVerdict.kind === 'all-verified' &&
    doDeployedReferencesMatchPackaged(
      referencesReceipt.files,
      packagedReferences,
    )
  )
    return { kind: 'current' }
  return isNewerInstallation ? { kind: 'newer' } : { kind: 'outdated' }
}
