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

/** How the deployed sibling references stand relative to `references-receipt.json` and this installation. */
type ManagedReferencesState =
  'missing-receipt' | 'current' | 'outdated' | 'newer' | 'changed'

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

/**
 * Verifies one deployed reference file against its `references-receipt.json` entry within the bounded read cap.
 *
 * @param entry - Recorded reference path, inode, and digest.
 * @param workingDirectory - Verified physical `.../skills/codebook` directory.
 * @param logicalDirectory - Logical user-facing `.../skills/codebook` directory.
 * @param recordedMaxBytes - Maximum byte limit recorded in `references-receipt.json`.
 * @param runtime - Bounded file inspection callbacks.
 * @returns `true` when the file still matches its receipted identity; `false` when missing, replaced, or edited.
 * @throws When the deployed reference path holds a symlink or non-regular file.
 * @example
 * await isDeployedReferenceUnedited(entry, '/home/.claude/skills/codebook', '/home/.claude/skills/codebook', 46_080, runtime)
 */
async function isDeployedReferenceUnedited(
  entry: DeployedReferenceEntry,
  workingDirectory: string,
  logicalDirectory: string,
  recordedMaxBytes: number,
  runtime: ReferenceInspectionRuntime,
): Promise<boolean> {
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
  if (look.kind === 'missing' || look.kind === 'replaced') return false
  if (look.kind === 'too-large') {
    // Past the 1 MiB read cap: reject immediately if the file also exceeds the receipt's own limit.
    if (look.leastBytes > BigInt(recordedMaxBytes)) return false
    const status = await runtime.inspectedPath(physicalPath)
    return Boolean(status?.isFile() && isSameFileId(entry.inode, status.ino))
  }
  return (
    isSameFileId(entry.inode, look.status.ino) &&
    runtime.sha256(look.bytes) === entry.sha256
  )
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
export async function inspectManagedSkillReferences(
  workingDirectory: string,
  logicalDirectory: string,
  referencesReceipt: SkillReferencesReceipt | undefined,
  packagedReferences: readonly PackagedReferenceDigest[],
  isNewerInstallation: boolean,
  runtime: ReferenceInspectionRuntime,
): Promise<ManagedReferencesState> {
  if (!referencesReceipt?.installed)
    return isNewerInstallation ? 'newer' : 'missing-receipt'
  if (referencesReceipt.files.length > 0) {
    const physicalRefsDir = join(workingDirectory, 'references')
    const logicalRefsDir = join(logicalDirectory, 'references')
    const dirStatus = await runtime.inspectedPath(physicalRefsDir)
    if (!dirStatus) return 'changed'
    await runtime.assertReferencesDirectory(
      physicalRefsDir,
      logicalRefsDir,
      dirStatus,
    )
  }
  for (const entry of referencesReceipt.files) {
    const isIntact = await isDeployedReferenceUnedited(
      entry,
      workingDirectory,
      logicalDirectory,
      referencesReceipt.referenceMaxBytes,
      runtime,
    )
    if (!isIntact) return 'changed'
  }
  if (
    doDeployedReferencesMatchPackaged(
      referencesReceipt.files,
      packagedReferences,
    )
  )
    return 'current'
  return isNewerInstallation ? 'newer' : 'outdated'
}
