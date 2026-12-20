import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'

import { isFullPath } from './isFullPath'
import { isRecordedFileId } from './isRecordedFileId'
import type { RecordedFileId } from './recordedFileId'

/** Exact lowercase 64-character SHA-256 hex digest pattern. */
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/
/** Compact stage file basename written beside the skill folder (`.../skills/.codebook-stage-<uuid>.tmp`). */
const SKILL_STAGE_NAME_PATTERN = /^\.codebook-stage-[a-f0-9-]+\.tmp$/
/** Compact displacement file basename written beside the displaced file. */
const SKILL_DISPLACED_NAME_PATTERN = /^\.codebook-displaced-[a-f0-9-]+\.tmp$/
/** Compact same-volume retention basename written inside private storage (`retired-<uuid>.SKILL.md` or `retired-<uuid>.ref.md`). */
const SAME_VOLUME_RETIRED_NAME_PATTERN =
  /^retired-[a-f0-9-]+\.(?:SKILL|ref)\.md$/
/** Compact cross-volume retention basename written inside the skill directory (`.codebook-retired-<uuid>.tmp`). */
const CROSS_VOLUME_RETIRED_NAME_PATTERN = /^\.codebook-retired-[a-f0-9-]+\.tmp$/
/** Safe path segment pattern for relative paths inside the managed skill directory (no trailing dot for Win32 safety). */
const SAFE_RELATIVE_SEGMENT_PATTERN =
  /^[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_-])?$/
/** Relative path of the primary managed skill entry file. */
export const SKILL_ENTRY_RELATIVE_PATH = 'SKILL.md'
/** Filename of the separate versioned private reference-ownership receipt beside `receipt.json`. */
export const REFERENCES_RECEIPT_FILENAME = 'references-receipt.json'
/** Bounded transaction identifier pattern (UUID or safe non-empty ASCII token). */
const TRANSACTION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/

/** Exact content and inode identity of one managed file (entry or sibling reference). */
export type OwnedFileIdentity = {
  sha256: string
  device: RecordedFileId
  inode: RecordedFileId
}

/** One deployed sibling reference tracked inside `references-receipt.json`. */
export type DeployedReferenceEntry = OwnedFileIdentity & {
  /** Slash-separated relative path inside `codebook/` (for example `references/deepwiki.md`). */
  path: string
}

/** Separate versioned private ownership record for sibling `references/` files beside `receipt.json`. */
export type SkillReferencesReceipt = {
  schemaVersion: 1
  transactionId: string
  targetPath: string
  resolvedTargetPath?: string
  installed: boolean
  referenceMaxBytes: number
  files: readonly DeployedReferenceEntry[]
}

/** Recorded installation metadata shared across `receipt.json` and compact `schemaVersion: 2` journals. */
type CompactReceiptInstallation = {
  publisherPath?: string
  referencePaths?: readonly string[]
  referenceMaxBytes?: number
}

/** Compact owner metadata inside `schemaVersion: 2` journals without duplicating `targetPath` or `resolvedTargetPath`. */
export type CompactSkillOwnerMeta = {
  skillSha256: string
  skillVersion: string
  extensionVersion: string
  installed: boolean
  device: RecordedFileId
  inode: RecordedFileId
  transactionId?: string
} & CompactReceiptInstallation

/** Per-file setup operation discriminated union recorded in `PendingSkillV2`. */
export type SetupFileOperation =
  | {
      kind: 'add' | 'restore'
      path: string
      stagedName: string
      next: OwnedFileIdentity
    }
  | {
      kind: 'replace'
      path: string
      stagedName: string
      displacedName: string
      retiredName: string
      previous: OwnedFileIdentity
      next: OwnedFileIdentity
    }
  | {
      kind: 'keep'
      path: string
      current: OwnedFileIdentity
    }
  | {
      kind: 'remove'
      path: string
      displacedName: string
      retiredName: string
      previous: OwnedFileIdentity
    }

/** Multi-file setup journal written to `pending.json` at `schemaVersion: 2` so `0.2.187` refuses to consume it. */
export type PendingSkillV2 = {
  schemaVersion: 2
  transactionId: string
  targetPath: string
  resolvedTargetPath?: string
  sameVolume: boolean
  createdSkillDir: boolean
  createdReferencesDir: boolean
  skillVersion: string
  extensionVersion: string
  publisherPath?: string
  referencePaths?: readonly string[]
  referenceMaxBytes: number
  previousSkill?: CompactSkillOwnerMeta
  previousReferencesTransactionId?: string
  previousReferenceMaxBytes?: number
  operations: readonly SetupFileOperation[]
}

/** Per-file removal operation recorded in `PendingRemovalV2`. */
export type RemovalFileOperation = {
  path: string
  displacedName: string
  retiredName: string
  owner: OwnedFileIdentity
}

/** Multi-file removal journal written to `removal.json` at `schemaVersion: 2` so `0.2.187` refuses to consume it. */
export type PendingRemovalV2 = {
  schemaVersion: 2
  transactionId: string
  targetPath: string
  resolvedTargetPath?: string
  sameVolume: boolean
  owner: CompactSkillOwnerMeta
  referencesMaxBytes?: number
  operations: readonly RemovalFileOperation[]
}

/** Parameters identifying a record file for invalid-record refusal construction. */
type RecordValidationContext = {
  subject: string
  recordPath: string
  targetPath: string
  commandToRunAgain: string
  makeInvalidError: (
    subject: string,
    recordPath: string,
    targetPath: string,
    commandToRunAgain: string,
  ) => Error
}

/** Checks whether an unknown parsed JSON value is a non-null plain object record. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Throws the formatted invalid-record refusal for `context`. */
function failInvalidRecord(context: RecordValidationContext): never {
  throw context.makeInvalidError(
    context.subject,
    context.recordPath,
    context.targetPath,
    context.commandToRunAgain,
  )
}

/**
 * Checks whether a parsed journal claims `schemaVersion: 2`, routing it away from `schemaVersion: 1` parsers.
 *
 * @param value - Parsed JSON value from `pending.json` or `removal.json`.
 * @returns `true` only when `value` is an object with `schemaVersion === 2`.
 * @example
 * isSchemaVersion2Record({ schemaVersion: 2 }) // => true
 * isSchemaVersion2Record({ schemaVersion: 1 }) // => false
 */
export function isSchemaVersion2Record(value: unknown): boolean {
  return isPlainRecord(value) && value.schemaVersion === 2
}

/**
 * Validates a slash-separated relative path pointing to `SKILL.md` or a file strictly inside `references/`.
 *
 * @param relativePath - Candidate relative path string.
 * @param allowEntry - Whether `'SKILL.md'` itself is permitted in addition to `'references/<name>'`.
 * @returns `true` when safe and inside the managed skill directory.
 * @example
 * isValidManagedRelativePath('references/deepwiki.md', false) // => true
 * isValidManagedRelativePath('../escape.md', true)            // => false
 */
function isValidManagedRelativePath(
  relativePath: unknown,
  allowEntry: boolean,
): relativePath is string {
  if (typeof relativePath !== 'string' || relativePath.length === 0)
    return false
  if (allowEntry && relativePath === SKILL_ENTRY_RELATIVE_PATH) return true
  const segments = relativePath.split('/')
  if (segments.length !== 2 || segments[0] !== 'references') return false
  return SAFE_RELATIVE_SEGMENT_PATTERN.test(segments[1]!)
}

/**
 * Validates a transaction identifier recorded in receipts and `schemaVersion: 2` journals.
 *
 * @param value - Candidate transaction identifier.
 * @returns `true` when `value` matches {@link TRANSACTION_ID_PATTERN}.
 * @example
 * isValidTransactionId('550e8400-e29b-41d4-a716-446655440000') // => true
 */
export function isValidTransactionId(value: unknown): value is string {
  return typeof value === 'string' && TRANSACTION_ID_PATTERN.test(value)
}

/** Checks whether a string is a valid 64-character lowercase SHA-256 hex digest. */
function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_PATTERN.test(value)
}

/** Validates an exact {@link OwnedFileIdentity} object parsed from a receipt or journal. */
function parseOwnedFileIdentity(value: unknown): OwnedFileIdentity | undefined {
  if (!isPlainRecord(value)) return undefined
  if (
    !isSha256Hex(value.sha256) ||
    !isRecordedFileId(value.device) ||
    !isRecordedFileId(value.inode)
  )
    return undefined
  return {
    sha256: value.sha256,
    device: value.device,
    inode: value.inode,
  }
}

/** Validates a positive safe integer byte limit. */
function isPositiveByteLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Validates an optional canonical `resolvedTargetPath` field on a record. */
function parseOptionalResolvedTarget(
  record: Record<string, unknown>,
): { valid: true; resolvedTargetPath: string | undefined } | { valid: false } {
  if (
    !('resolvedTargetPath' in record) ||
    record.resolvedTargetPath === undefined
  )
    return { valid: true, resolvedTargetPath: undefined }
  if (
    typeof record.resolvedTargetPath === 'string' &&
    isFullPath(record.resolvedTargetPath)
  )
    return { valid: true, resolvedTargetPath: record.resolvedTargetPath }
  return { valid: false }
}

/** Strictly validates optional installation fields (`publisherPath`, `referencePaths`) on `PendingSkillV2`, rejecting malformed values. */
function parseStrictPendingInstallation(
  record: Record<string, unknown>,
): CompactReceiptInstallation | undefined {
  const result: CompactReceiptInstallation = {}
  if (record.publisherPath !== undefined) {
    if (typeof record.publisherPath !== 'string' || !record.publisherPath)
      return undefined
    result.publisherPath = record.publisherPath
  }
  if (record.referencePaths !== undefined) {
    const rawPaths = record.referencePaths
    if (
      !Array.isArray(rawPaths) ||
      rawPaths.length === 0 ||
      !rawPaths.every((entry) => isValidManagedRelativePath(entry, false)) ||
      !hasUniquePaths(rawPaths.map((path) => ({ path: String(path) })))
    )
      return undefined
    result.referencePaths = rawPaths.map(String)
  }
  return result
}

/** Extracts validated optional installation fields (`publisherPath`, `referencePaths`, `referenceMaxBytes`) from a record. */
function parseCompactInstallation(
  record: Record<string, unknown>,
): CompactReceiptInstallation {
  const result: CompactReceiptInstallation = {}
  if (typeof record.publisherPath === 'string')
    result.publisherPath = record.publisherPath
  const rawPaths = record.referencePaths
  const rawMaxBytes = record.referenceMaxBytes
  const validPaths =
    Array.isArray(rawPaths) &&
    rawPaths.length > 0 &&
    rawPaths.every((entry) => isValidManagedRelativePath(entry, false))
  if (validPaths && isPositiveByteLimit(rawMaxBytes)) {
    result.referencePaths = rawPaths.map(String)
    result.referenceMaxBytes = rawMaxBytes
  }
  return result
}

/** Checks required scalar fields on a compact owner metadata block. */
function hasCompactOwnerScalars(value: Record<string, unknown>): boolean {
  return (
    isSha256Hex(value.skillSha256) &&
    typeof value.skillVersion === 'string' &&
    typeof value.extensionVersion === 'string' &&
    typeof value.installed === 'boolean'
  )
}

/** Validates a compact owner metadata block inside `schemaVersion: 2` journals. */
function parseCompactSkillOwnerMeta(
  value: unknown,
): CompactSkillOwnerMeta | undefined {
  if (!isPlainRecord(value) || !hasCompactOwnerScalars(value)) return undefined
  if (!isRecordedFileId(value.device) || !isRecordedFileId(value.inode))
    return undefined
  const rawTx = value.transactionId
  if (rawTx !== undefined && !isValidTransactionId(rawTx)) return undefined
  return {
    skillSha256: String(value.skillSha256),
    skillVersion: String(value.skillVersion),
    extensionVersion: String(value.extensionVersion),
    installed: Boolean(value.installed),
    device: value.device,
    inode: value.inode,
    ...(rawTx !== undefined ? { transactionId: rawTx } : {}),
    ...parseCompactInstallation(value),
  }
}

/** Validates a stage basename against {@link SKILL_STAGE_NAME_PATTERN}. */
function isValidStageName(candidate: unknown): candidate is string {
  return (
    typeof candidate === 'string' && SKILL_STAGE_NAME_PATTERN.test(candidate)
  )
}

/** Validates a displacement basename against {@link SKILL_DISPLACED_NAME_PATTERN}. */
function isValidDisplacedName(candidate: unknown): candidate is string {
  return (
    typeof candidate === 'string' &&
    SKILL_DISPLACED_NAME_PATTERN.test(candidate)
  )
}

/** Validates a retired file basename against the journal's `sameVolume` flag. */
function isValidRetiredName(
  candidate: unknown,
  sameVolume: boolean,
): candidate is string {
  if (typeof candidate !== 'string') return false
  return sameVolume
    ? SAME_VOLUME_RETIRED_NAME_PATTERN.test(candidate)
    : CROSS_VOLUME_RETIRED_NAME_PATTERN.test(candidate)
}

/** Parses an `add` or `restore` operation entry from `PendingSkillV2`. */
function parseAddOrRestoreOp(
  value: Record<string, unknown>,
  path: string,
  kind: 'add' | 'restore',
): SetupFileOperation | undefined {
  const next = parseOwnedFileIdentity(value.next)
  return isValidStageName(value.stagedName) && next
    ? { kind, path, stagedName: value.stagedName, next }
    : undefined
}

/** Parses a `replace` operation entry from `PendingSkillV2`. */
function parseReplaceOp(
  value: Record<string, unknown>,
  path: string,
  sameVolume: boolean,
): SetupFileOperation | undefined {
  const previous = parseOwnedFileIdentity(value.previous)
  const next = parseOwnedFileIdentity(value.next)
  if (
    !isValidStageName(value.stagedName) ||
    !isValidDisplacedName(value.displacedName) ||
    !isValidRetiredName(value.retiredName, sameVolume) ||
    !previous ||
    !next
  )
    return undefined
  return {
    kind: 'replace',
    path,
    stagedName: value.stagedName,
    displacedName: value.displacedName,
    retiredName: value.retiredName,
    previous,
    next,
  }
}

/** Parses a `remove` operation entry from `PendingSkillV2`. */
function parseRemoveOp(
  value: Record<string, unknown>,
  path: string,
  sameVolume: boolean,
): SetupFileOperation | undefined {
  const previous = parseOwnedFileIdentity(value.previous)
  if (
    !isValidDisplacedName(value.displacedName) ||
    !isValidRetiredName(value.retiredName, sameVolume) ||
    !previous
  )
    return undefined
  return {
    kind: 'remove',
    path,
    displacedName: value.displacedName,
    retiredName: value.retiredName,
    previous,
  }
}

/** Validates one `SetupFileOperation` entry from a `PendingSkillV2` journal. */
function parseSetupFileOperation(
  value: unknown,
  sameVolume: boolean,
): SetupFileOperation | undefined {
  if (!isPlainRecord(value) || !isValidManagedRelativePath(value.path, true))
    return undefined
  if (value.kind === 'add' || value.kind === 'restore')
    return parseAddOrRestoreOp(value, value.path, value.kind)
  if (value.kind === 'replace')
    return parseReplaceOp(value, value.path, sameVolume)
  if (value.kind === 'keep') {
    const current = parseOwnedFileIdentity(value.current)
    return current ? { kind: 'keep', path: value.path, current } : undefined
  }
  if (value.kind === 'remove') {
    if (!isValidManagedRelativePath(value.path, false)) return undefined
    return parseRemoveOp(value, value.path, sameVolume)
  }
  return undefined
}

/** Validates one `RemovalFileOperation` entry from a `PendingRemovalV2` journal. */
function parseRemovalFileOperation(
  value: unknown,
  sameVolume: boolean,
): RemovalFileOperation | undefined {
  if (!isPlainRecord(value) || !isValidManagedRelativePath(value.path, true))
    return undefined
  const owner = parseOwnedFileIdentity(value.owner)
  if (
    !isValidDisplacedName(value.displacedName) ||
    !isValidRetiredName(value.retiredName, sameVolume) ||
    !owner
  )
    return undefined
  return {
    path: value.path,
    displacedName: value.displacedName,
    retiredName: value.retiredName,
    owner,
  }
}

/** Ensures an operation or file list contains case-insensitively unique relative paths. */
function hasUniquePaths(entries: readonly { path: string }[]): boolean {
  return (
    new Set(entries.map((entry) => entry.path.toLowerCase())).size ===
    entries.length
  )
}

/** Checks that all defined strings in `values` are case-insensitively unique. */
function areDefinedStringsUnique(
  values: readonly (string | undefined)[],
): boolean {
  const seen = new Set<string>()
  for (const value of values) {
    if (value === undefined) continue
    const key = value.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
  }
  return true
}

/** Ensures all staged, displaced, and retired basenames across operations are distinct. */
function hasUniqueOperationNames(
  operations: readonly (SetupFileOperation | RemovalFileOperation)[],
): boolean {
  return (
    areDefinedStringsUnique(
      operations.map((op) => ('stagedName' in op ? op.stagedName : undefined)),
    ) &&
    areDefinedStringsUnique(
      operations.map((op) =>
        'displacedName' in op ? op.displacedName : undefined,
      ),
    ) &&
    areDefinedStringsUnique(
      operations.map((op) =>
        'retiredName' in op ? op.retiredName : undefined,
      ),
    )
  )
}

/** Parses every deployed reference entry in `references-receipt.json`. */
function parseDeployedReferenceEntries(
  rawFiles: unknown,
  context: RecordValidationContext,
): DeployedReferenceEntry[] {
  if (!Array.isArray(rawFiles)) failInvalidRecord(context)
  const files: DeployedReferenceEntry[] = []
  for (const rawEntry of rawFiles) {
    if (
      !isPlainRecord(rawEntry) ||
      !isValidManagedRelativePath(rawEntry.path, false)
    )
      failInvalidRecord(context)
    const identity = parseOwnedFileIdentity(rawEntry)
    if (!identity) failInvalidRecord(context)
    files.push({ path: rawEntry.path, ...identity })
  }
  if (!hasUniquePaths(files)) failInvalidRecord(context)
  return files
}

/**
 * Parses and validates the separate versioned private `references-receipt.json` record.
 *
 * @param value - Parsed JSON object from `references-receipt.json`.
 * @param context - Validation context used to build an invalid-record error.
 * @returns Validated {@link SkillReferencesReceipt}.
 * @throws Invalid-record error when schema, target path, transaction ID, or file identities are invalid.
 * @example
 * parseSkillReferencesReceipt(raw, context)
 */
export function parseSkillReferencesReceipt(
  value: unknown,
  context: RecordValidationContext,
): SkillReferencesReceipt {
  if (!isPlainRecord(value)) failInvalidRecord(context)
  const resolved = parseOptionalResolvedTarget(value)
  if (
    value.schemaVersion !== 1 ||
    !isValidTransactionId(value.transactionId) ||
    value.targetPath !== context.targetPath ||
    typeof value.installed !== 'boolean' ||
    !isPositiveByteLimit(value.referenceMaxBytes) ||
    !resolved.valid
  )
    failInvalidRecord(context)
  const files = parseDeployedReferenceEntries(value.files, context)
  return {
    schemaVersion: 1,
    transactionId: value.transactionId,
    targetPath: context.targetPath,
    ...(resolved.resolvedTargetPath !== undefined
      ? { resolvedTargetPath: resolved.resolvedTargetPath }
      : {}),
    installed: value.installed,
    referenceMaxBytes: value.referenceMaxBytes,
    files,
  }
}

/** Checks scalar identity and directory-intent fields of `PendingSkillV2`. */
function hasPendingV2ScalarFields(
  value: Record<string, unknown>,
  targetPath: string,
): boolean {
  return (
    value.schemaVersion === 2 &&
    isValidTransactionId(value.transactionId) &&
    value.targetPath === targetPath &&
    typeof value.sameVolume === 'boolean' &&
    typeof value.createdSkillDir === 'boolean' &&
    typeof value.createdReferencesDir === 'boolean'
  )
}

/** Validates the scalar header fields of `PendingSkillV2`. */
function isValidPendingV2Header(
  value: Record<string, unknown>,
  targetPath: string,
): value is Record<string, unknown> & {
  transactionId: string
  sameVolume: boolean
  createdSkillDir: boolean
  createdReferencesDir: boolean
  skillVersion: string
  extensionVersion: string
  referenceMaxBytes: number
  operations: unknown[]
} {
  return (
    hasPendingV2ScalarFields(value, targetPath) &&
    typeof value.skillVersion === 'string' &&
    typeof value.extensionVersion === 'string' &&
    isPositiveByteLimit(value.referenceMaxBytes) &&
    Array.isArray(value.operations) &&
    value.operations.length > 0
  )
}

/** Parses optional previous-owner fields on `PendingSkillV2`. */
function parsePendingV2PreviousFields(
  value: Record<string, unknown>,
  context: RecordValidationContext,
): {
  previousSkill?: CompactSkillOwnerMeta
  previousReferencesTransactionId?: string
  previousReferenceMaxBytes?: number
} {
  const result: {
    previousSkill?: CompactSkillOwnerMeta
    previousReferencesTransactionId?: string
    previousReferenceMaxBytes?: number
  } = {}
  if (value.previousSkill !== undefined) {
    const parsed = parseCompactSkillOwnerMeta(value.previousSkill)
    if (!parsed) failInvalidRecord(context)
    result.previousSkill = parsed
  }
  if (value.previousReferencesTransactionId !== undefined) {
    if (!isValidTransactionId(value.previousReferencesTransactionId))
      failInvalidRecord(context)
    result.previousReferencesTransactionId =
      value.previousReferencesTransactionId
  }
  if (value.previousReferenceMaxBytes !== undefined) {
    if (!isPositiveByteLimit(value.previousReferenceMaxBytes))
      failInvalidRecord(context)
    result.previousReferenceMaxBytes = value.previousReferenceMaxBytes
  }
  return result
}

/**
 * Parses and validates a multi-file `schemaVersion: 2` setup journal (`pending.json`).
 *
 * @param value - Parsed JSON object from `pending.json`.
 * @param context - Validation context used to build an invalid-record error.
 * @returns Validated {@link PendingSkillV2}.
 * @throws Invalid-record error when any v2 field, basename, or operation entry is invalid.
 * @example
 * parsePendingSkillV2(raw, context)
 */
export function parsePendingSkillV2(
  value: unknown,
  context: RecordValidationContext,
): PendingSkillV2 {
  if (
    !isPlainRecord(value) ||
    !isValidPendingV2Header(value, context.targetPath)
  )
    failInvalidRecord(context)
  const resolved = parseOptionalResolvedTarget(value)
  if (!resolved.valid) failInvalidRecord(context)
  const previousFields = parsePendingV2PreviousFields(value, context)
  const operations: SetupFileOperation[] = []
  for (const rawOp of value.operations) {
    const parsedOp = parseSetupFileOperation(rawOp, value.sameVolume)
    if (!parsedOp) failInvalidRecord(context)
    operations.push(parsedOp)
  }
  const hasEntry = operations.some(
    (op) => op.path === SKILL_ENTRY_RELATIVE_PATH && op.kind !== 'remove',
  )
  const installation = parseStrictPendingInstallation(value)
  if (
    !hasUniquePaths(operations) ||
    !hasUniqueOperationNames(operations) ||
    !hasEntry ||
    !installation
  )
    failInvalidRecord(context)
  return {
    schemaVersion: 2,
    transactionId: value.transactionId,
    targetPath: context.targetPath,
    ...(resolved.resolvedTargetPath !== undefined
      ? { resolvedTargetPath: resolved.resolvedTargetPath }
      : {}),
    sameVolume: value.sameVolume,
    createdSkillDir: value.createdSkillDir,
    createdReferencesDir: value.createdReferencesDir,
    skillVersion: value.skillVersion,
    extensionVersion: value.extensionVersion,
    ...installation,
    referenceMaxBytes: value.referenceMaxBytes,
    ...previousFields,
    operations,
  }
}

/**
 * Parses and validates a multi-file `schemaVersion: 2` removal journal (`removal.json`).
 *
 * @param value - Parsed JSON object from `removal.json`.
 * @param context - Validation context used to build an invalid-record error.
 * @returns Validated {@link PendingRemovalV2}.
 * @throws Invalid-record error when any v2 field, basename, or operation entry is invalid.
 * @example
 * parsePendingRemovalV2(raw, context)
 */
export function parsePendingRemovalV2(
  value: unknown,
  context: RecordValidationContext,
): PendingRemovalV2 {
  if (!isPlainRecord(value)) failInvalidRecord(context)
  const resolved = parseOptionalResolvedTarget(value)
  const owner = parseCompactSkillOwnerMeta(value.owner)
  if (
    value.schemaVersion !== 2 ||
    !isValidTransactionId(value.transactionId) ||
    value.targetPath !== context.targetPath ||
    typeof value.sameVolume !== 'boolean' ||
    !owner ||
    !Array.isArray(value.operations) ||
    value.operations.length === 0 ||
    !resolved.valid ||
    (value.referencesMaxBytes !== undefined &&
      !isPositiveByteLimit(value.referencesMaxBytes))
  )
    failInvalidRecord(context)
  const operations: RemovalFileOperation[] = []
  for (const rawOp of value.operations) {
    const parsedOp = parseRemovalFileOperation(rawOp, value.sameVolume)
    if (!parsedOp) failInvalidRecord(context)
    operations.push(parsedOp)
  }
  if (!hasUniquePaths(operations) || !hasUniqueOperationNames(operations))
    failInvalidRecord(context)
  return {
    schemaVersion: 2,
    transactionId: value.transactionId,
    targetPath: context.targetPath,
    ...(resolved.resolvedTargetPath !== undefined
      ? { resolvedTargetPath: resolved.resolvedTargetPath }
      : {}),
    sameVolume: value.sameVolume,
    owner,
    ...(typeof value.referencesMaxBytes === 'number'
      ? { referencesMaxBytes: value.referencesMaxBytes }
      : {}),
    operations,
  }
}

/**
 * Resolves a validated relative managed path (`SKILL.md` or `references/<name>.md`) below a skill directory.
 *
 * @param baseSkillDirectory - Physical or logical `.../skills/codebook` directory.
 * @param relativePath - Slash-separated managed relative path.
 * @returns Platform-native absolute path.
 * @example
 * resolveManagedFilePath('/home/.claude/skills/codebook', 'references/deepwiki.md')
 */
export function resolveManagedFilePath(
  baseSkillDirectory: string,
  relativePath: string,
): string {
  if (!isValidManagedRelativePath(relativePath, true))
    throw new Error(`Invalid managed skill relative path: ${relativePath}`)
  return join(baseSkillDirectory, ...relativePath.split('/'))
}

/** Resolves a compact staged file basename inside `workingParent` (`.../skills`). */
export function resolveStagePath(
  workingParent: string,
  stagedName: string,
): string {
  if (!isValidStageName(stagedName))
    throw new Error(`Invalid managed skill stage filename: ${stagedName}`)
  return join(workingParent, stagedName)
}

/** Resolves a compact displacement basename beside the displaced file's directory (`codebook/` for `SKILL.md`, `codebook/references/` for references). */
export function resolveDisplacedPath(
  workingDirectory: string,
  relativePath: string,
  displacedName: string,
): string {
  if (!isValidDisplacedName(displacedName))
    throw new Error(
      `Invalid managed skill displacement filename: ${displacedName}`,
    )
  return join(
    dirname(resolveManagedFilePath(workingDirectory, relativePath)),
    displacedName,
  )
}

/** Resolves a compact retired file basename into private storage (`sameVolume: true`) or `workingDirectory` (`sameVolume: false`). */
export function resolveRetiredPath(
  receiptDirectory: string,
  workingDirectory: string,
  sameVolume: boolean,
  retiredName: string,
): string {
  if (!isValidRetiredName(retiredName, sameVolume))
    throw new Error(`Invalid managed skill retired filename: ${retiredName}`)
  return join(sameVolume ? receiptDirectory : workingDirectory, retiredName)
}

/** Creates a fresh compact displacement basename. */
export function createDisplacedName(): string {
  return `.codebook-displaced-${randomUUID()}.tmp`
}

/** Creates a fresh compact retired filename for same-volume private storage or cross-volume local retention. */
export function createRetiredName(
  sameVolume: boolean,
  relativePath: string,
): string {
  if (!sameVolume) return `.codebook-retired-${randomUUID()}.tmp`
  const suffix = relativePath === SKILL_ENTRY_RELATIVE_PATH ? 'SKILL' : 'ref'
  return `retired-${randomUUID()}.${suffix}.md`
}

/** Computes UTF-8 byte length of a JSON-serialized record before writing it to private storage. */
export function serializedRecordBytes(record: unknown): number {
  return Buffer.byteLength(JSON.stringify(record))
}
