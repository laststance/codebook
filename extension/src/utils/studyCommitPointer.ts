import type { BigIntStats, Stats } from 'node:fs'
import { lstat, readdir, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { z } from 'zod'

import {
  MAX_RECORDING_CONTEXT_BYTES,
  MAX_STUDY_ARCHIVE_BYTES,
  READABLE_STUDY_VERSION,
  RECORDING_CONTEXT_FILE,
  RECORDING_STORAGE_FORMATS,
  STUDY_METADATA_LIMIT_BYTES,
  STUDY_STORAGE_FORMATS,
} from '../constants'
import type { StudyId, WorkspaceKey } from '../domainTypes'
import {
  EvidenceIntegrityError,
  NewerStudyFormatError,
  StudyError,
} from '../errors'
import { studyIdSchema } from '../legacyStudySchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { repositoryHashSchema } from '../sourceSchemas'

import { assertMonotonicPointerCommit } from './assertMonotonicPointerCommit'
import { atomicPrivateWrite } from './atomicPrivateWrite'
import { openWithoutFollowing } from './openWithoutFollowing'
import { readBoundedFile } from './readBoundedFile'
import { syncDirectory } from './syncDirectory'
import { systemErrorCode } from './systemErrorCode'

/** Suffix of an atomic checkpoint commit pointer stored in the learning directory. */
const STUDY_COMMIT_POINTER_SUFFIX = '.commit.json'

/** Maximum size of a `<studyId>.commit.json` file. */
const STUDY_COMMIT_POINTER_LIMIT_BYTES = 16_384

/** Retained archive copy inside a recording folder when a defensive context withholding keeps `previousContext` readable against its committed hash. */
export const RECORDING_VERIFIED_ARCHIVE_FILE = 'verified-archive.json'

/** Matches staged context files written inside a recording folder prior to pointer commit. */
export const STAGED_CONTEXT_FILE_PATTERN =
  /^context\.staged\.(0|[1-9]\d*)\.json$/

/** Matches staged study archive or metadata files written in the learning directory prior to pointer commit. */
export const STAGED_STUDY_FILE_PATTERN =
  /^(.+)\.staged\.(0|[1-9]\d*)\.(archive|meta)\.json$/

/** Matches ASCII control characters disallowed in plain filenames. */
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/

const safeBasenameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (name) =>
      name !== '.' &&
      name !== '..' &&
      !name.includes('/') &&
      !name.includes('\\') &&
      !CONTROL_CHAR_PATTERN.test(name) &&
      basename(name) === name,
    {
      message: 'Use a plain filename without path separators.',
    },
  )

const recordingSubdirSchema = z.string().refine((value) => {
  const parts = value.split('/')
  if (parts.length !== 2) return false
  return (
    RECORDING_STORAGE_FORMATS.some((format) => format.directory === parts[0]) &&
    studyIdSchema.safeParse(parts[1]).success
  )
}, 'Use a valid recording directory relative path.')

/** Says whether all optional fields in one pointer group are either all present or all absent. */
function isAllPresentOrAbsent(values: readonly unknown[]): boolean {
  const firstPresent = values[0] !== undefined
  return values.every((value) => (value !== undefined) === firstPresent)
}

/** Returns the expected canonical archive and optional metadata filenames for `(studyId, studyVersion)`. */
function expectedStudyFilesOf(
  studyId: StudyId,
  studyVersion: number,
): { archiveFile: string; metadataFile: string | undefined } {
  const storage = STUDY_STORAGE_FORMATS.find(
    (format) => format.version === studyVersion,
  )
  if (!storage) {
    return {
      archiveFile: `${studyId}.study.v${studyVersion}.json`,
      metadataFile: `${studyId}.study.meta.v${studyVersion}.json`,
    }
  }
  return {
    archiveFile: `${studyId}${storage.archiveSuffix}`,
    metadataFile: storage.metadataSuffix
      ? `${studyId}${storage.metadataSuffix}`
      : undefined,
  }
}

/** Validates that every filename in a commit pointer matches the exact study identity, version, and revision. */
function isCommitPointerFilenamesValid(pointer: {
  studyId: StudyId
  revision: number
  studyVersion: number
  archiveFile: string
  stagedArchiveFile: string
  metadataFile?: string
  stagedMetadataFile?: string
  contextFile?: string
  stagedContextFile?: string
}): boolean {
  const expected = expectedStudyFilesOf(pointer.studyId, pointer.studyVersion)
  if (
    pointer.archiveFile !== expected.archiveFile ||
    pointer.stagedArchiveFile !==
      `${pointer.studyId}.staged.${pointer.revision}.archive.json`
  )
    return false
  if (
    pointer.metadataFile !== undefined &&
    (expected.metadataFile === undefined ||
      pointer.metadataFile !== expected.metadataFile ||
      pointer.stagedMetadataFile !==
        `${pointer.studyId}.staged.${pointer.revision}.meta.json`)
  )
    return false
  return (
    pointer.contextFile === undefined ||
    (pointer.contextFile === RECORDING_CONTEXT_FILE &&
      pointer.stagedContextFile === `context.staged.${pointer.revision}.json`)
  )
}

/** Says whether the pointer's optional context fields appear together and pair with `recordingDirectory`. */
function isCommitPointerContextGroupValid(pointer: {
  recordingDirectory?: string
  contextFile?: string
  stagedContextFile?: string
  contextHash?: string
}): boolean {
  return (
    isAllPresentOrAbsent([
      pointer.contextFile,
      pointer.stagedContextFile,
      pointer.contextHash,
    ]) &&
    (pointer.contextFile === undefined ||
      pointer.recordingDirectory !== undefined)
  )
}

/** Says whether the pointer's optional verified-archive fields appear together, pair with `recordingDirectory`, and never coexist with `contextFile`. */
function isCommitPointerVerifiedGroupValid(pointer: {
  recordingDirectory?: string
  contextFile?: string
  verifiedArchiveFile?: string
  verifiedArchiveHash?: string
}): boolean {
  const fieldsPaired =
    isAllPresentOrAbsent([
      pointer.verifiedArchiveFile,
      pointer.verifiedArchiveHash,
    ]) &&
    (pointer.verifiedArchiveFile === undefined ||
      pointer.recordingDirectory !== undefined)
  return (
    fieldsPaired &&
    (pointer.contextFile === undefined ||
      pointer.verifiedArchiveFile === undefined)
  )
}

/** Says whether the pointer's optional `recordingDirectory` is used by context or verified archive and belongs to `studyId`. */
function isCommitPointerRecordingDirValid(pointer: {
  studyId: StudyId
  recordingDirectory?: string
  contextFile?: string
  verifiedArchiveFile?: string
}): boolean {
  if (pointer.recordingDirectory === undefined) return true
  const used =
    pointer.contextFile !== undefined ||
    pointer.verifiedArchiveFile !== undefined
  return used && pointer.recordingDirectory.split('/')[1] === pointer.studyId
}

/** Validates cross-field invariants of a {@link StudyCommitPointer}. */
function validateCommitPointer(
  pointer: {
    studyId: StudyId
    revision: number
    studyVersion: number
    archiveFile: string
    stagedArchiveFile: string
    metadataFile?: string
    stagedMetadataFile?: string
    metadataHash?: string
    recordingDirectory?: string
    contextFile?: string
    stagedContextFile?: string
    contextHash?: string
    verifiedArchiveFile?: string
    verifiedArchiveHash?: string
  },
  context: z.RefinementCtx,
): void {
  const expected = expectedStudyFilesOf(pointer.studyId, pointer.studyVersion)
  const metadataGroupOk =
    isAllPresentOrAbsent([
      pointer.metadataFile,
      pointer.stagedMetadataFile,
      pointer.metadataHash,
    ]) &&
    (expected.metadataFile === undefined || pointer.metadataFile !== undefined)
  const checks: [boolean, string][] = [
    [
      isCommitPointerFilenamesValid(pointer),
      'Commit pointer filenames must match studyId, studyVersion, and revision.',
    ],
    [
      metadataGroupOk,
      'Metadata commit pointer fields must appear together and be present for checkpointed formats.',
    ],
    [
      isCommitPointerContextGroupValid(pointer) &&
        isCommitPointerVerifiedGroupValid(pointer) &&
        isCommitPointerRecordingDirValid(pointer),
      'Recording commit pointer fields must be consistent and match studyId.',
    ],
  ]
  for (const [valid, message] of checks)
    if (!valid) context.addIssue({ code: 'custom', message })
}

/** Durable atomic commit record linking staged and canonical checkpoint files for one study. */
const studyCommitPointerSchema = z
  .strictObject({
    version: z.literal(1),
    studyId: studyIdSchema,
    workspaceKey: repositoryHashSchema,
    revision: z.number().int().nonnegative(),
    studyVersion: z.number().int().positive(),
    archiveFile: safeBasenameSchema,
    stagedArchiveFile: safeBasenameSchema,
    archiveHash: repositoryHashSchema,
    archiveByteLength: z.number().int().nonnegative(),
    metadataFile: safeBasenameSchema.optional(),
    stagedMetadataFile: safeBasenameSchema.optional(),
    metadataHash: repositoryHashSchema.optional(),
    recordingDirectory: recordingSubdirSchema.optional(),
    contextFile: safeBasenameSchema.optional(),
    stagedContextFile: safeBasenameSchema.optional(),
    contextHash: repositoryHashSchema.optional(),
    verifiedArchiveFile: z.literal(RECORDING_VERIFIED_ARCHIVE_FILE).optional(),
    verifiedArchiveHash: repositoryHashSchema.optional(),
  })
  .superRefine(validateCommitPointer)

export type StudyCommitPointer = z.infer<typeof studyCommitPointerSchema>

/** One resolved file member of an active commit pointer. */
interface ResolvedCommitMember {
  path: string
  bytes: Buffer
  stat: Stats
  source: 'canonical' | 'staged'
}

/** Returns the `<studyId>.commit.json` path in `learningDirectory`. */
export function commitPointerPath(
  learningDirectory: string,
  studyId: StudyId,
): string {
  return join(
    learningDirectory,
    `${studyIdSchema.parse(studyId)}${STUDY_COMMIT_POINTER_SUFFIX}`,
  )
}

/** Extracts a valid `studyId` from a `<studyId>.commit.json` filename, or `undefined`. */
export function commitPointerStudyIdOf(filename: string): StudyId | undefined {
  if (!filename.endsWith(STUDY_COMMIT_POINTER_SUFFIX)) return undefined
  const parsed = studyIdSchema.safeParse(
    filename.slice(0, -STUDY_COMMIT_POINTER_SUFFIX.length),
  )
  return parsed.success ? parsed.data : undefined
}

/** Says whether a failed bounded read occurred only because `path` vanished concurrently (ENOENT). */
async function isVanishedRegularFile(
  path: string,
  error: unknown,
): Promise<boolean> {
  if (systemErrorCode(error) === 'ENOENT') return true
  if (!(error instanceof StudyError) || error.code !== 'EVIDENCE_UNAVAILABLE')
    return false
  const stat = await lstat(path).catch((statError) =>
    systemErrorCode(statError) === 'ENOENT' ? undefined : 'other',
  )
  return stat === undefined
}

/**
 * Verifies that both `<recordings.vN>` and `<recordings.vN>/<studyId>` under `learningDirectory` are real directories (never symbolic links) before reading, renaming, or sweeping inside them.
 * @param learningDirectory - The workspace learning directory.
 * @param recordingDirectory - Validated relative `<recordings.vN>/<studyId>` path from a commit pointer.
 * @returns The resolved real recording directory path.
 * @throws {@link EvidenceIntegrityError} if either path component is missing, invalid, or a symbolic link.
 */
export async function assertRealRecordingDirectory(
  learningDirectory: string,
  recordingDirectory: string,
): Promise<string> {
  const parsed = recordingSubdirSchema.safeParse(recordingDirectory)
  if (!parsed.success)
    throw new EvidenceIntegrityError(
      `Invalid recording directory path: ${recordingDirectory}.`,
    )
  const [rootName, studyId] = parsed.data.split('/')
  const rootPath = join(learningDirectory, rootName!)
  const rootStat = await lstat(rootPath).catch(() => undefined)
  if (!rootStat?.isDirectory())
    throw new EvidenceIntegrityError(
      `Recording root is not a real directory: ${rootPath}.`,
    )
  const dirPath = join(rootPath, studyId!)
  const dirStat = await lstat(dirPath).catch(() => undefined)
  if (!dirStat?.isDirectory())
    throw new EvidenceIntegrityError(
      `Recording location is not a real directory: ${dirPath}.`,
    )
  return dirPath
}

/** Stats `<studyId>.commit.json` without following symlinks, returning `undefined` on ENOENT. */
async function optionalCommitPointerStat(
  learningDirectory: string,
  studyId: StudyId,
): Promise<{ path: string; stat: Stats | undefined }> {
  const path = commitPointerPath(learningDirectory, studyId)
  const stat = await lstat(path).catch((error) => {
    if (systemErrorCode(error) === 'ENOENT') return undefined
    throw error
  })
  return { path, stat }
}

/** Returns an integer property of `record` when present, else `undefined`. */
function integerPropertyOf(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = record[key]
  return typeof value === 'number' && Number.isInteger(value)
    ? value
    : undefined
}

/** Returns `parsed` as a plain object when it matches `(studyId, expectedWorkspaceKey)`, else `undefined`. */
function pointerRecordForStudy(
  parsed: unknown,
  studyId: StudyId,
  expectedWorkspaceKey: string | undefined,
): Record<string, unknown> | undefined {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return undefined
  const record = parsed as Record<string, unknown>
  if (record.studyId !== studyId) return undefined
  if (
    expectedWorkspaceKey !== undefined &&
    record.workspaceKey !== expectedWorkspaceKey
  )
    return undefined
  return record
}

/** Extracts the future study format version when a parsed pointer belongs to `(studyId, expectedWorkspaceKey)` and uses either a future pointer schema (`version > 1`) or a newer study format (`version === 1` with `studyVersion > READABLE_STUDY_VERSION`, even with newly added fields or recording roots). */
function futurePointerVersionFromParsed(
  parsed: unknown,
  studyId: StudyId,
  expectedWorkspaceKey: string | undefined,
): number | undefined {
  const record = pointerRecordForStudy(parsed, studyId, expectedWorkspaceKey)
  if (!record) return undefined
  const pointerVersion = integerPropertyOf(record, 'version')
  const studyVersion = integerPropertyOf(record, 'studyVersion')
  const futureStudyVersion =
    studyVersion !== undefined && studyVersion > READABLE_STUDY_VERSION
      ? studyVersion
      : undefined
  if (pointerVersion !== undefined && pointerVersion > 1)
    return futureStudyVersion ?? READABLE_STUDY_VERSION + 1
  return pointerVersion === 1 ? futureStudyVersion : undefined
}

/** Reads and validates `<studyId>.commit.json` if present; returns `undefined` if absent or vanished concurrently, throws {@link NewerStudyFormatError} for future pointer schemas or extended future-format pointers, and throws {@link EvidenceIntegrityError} on corrupt pointer. */
export async function readCommitPointerIfPresent(
  learningDirectory: string,
  studyId: StudyId,
  expectedWorkspaceKey?: string,
): Promise<StudyCommitPointer | undefined> {
  const { path, stat } = await optionalCommitPointerStat(
    learningDirectory,
    studyId,
  )
  if (!stat) return undefined
  if (!stat.isFile())
    throw new EvidenceIntegrityError(
      `Study commit pointer is not a regular file: ${path}.`,
    )
  let raw: Buffer
  try {
    raw = await readBoundedFile(path, STUDY_COMMIT_POINTER_LIMIT_BYTES)
  } catch (error) {
    if (await isVanishedRegularFile(path, error)) return undefined
    throw new EvidenceIntegrityError(
      `Study commit pointer is corrupt: ${String(error)}`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString())
  } catch (error) {
    throw new EvidenceIntegrityError(
      `Study commit pointer is corrupt: ${String(error)}`,
    )
  }
  const validated = studyCommitPointerSchema.safeParse(parsed)
  if (!validated.success) {
    const newerVersion = futurePointerVersionFromParsed(
      parsed,
      studyId,
      expectedWorkspaceKey,
    )
    if (newerVersion !== undefined)
      throw new NewerStudyFormatError(newerVersion)
    throw new EvidenceIntegrityError(
      `Study commit pointer is corrupt: ${String(validated.error)}`,
    )
  }
  const pointer = validated.data
  if (
    pointer.studyId !== studyId ||
    (expectedWorkspaceKey !== undefined &&
      pointer.workspaceKey !== expectedWorkspaceKey)
  )
    throw new EvidenceIntegrityError(
      'Study commit pointer is corrupt: Error: Commit pointer belongs to another study or workspace.',
    )
  return pointer
}

/**
 * Returns the newer study format version referenced by `<studyId>.commit.json` if it exceeds {@link READABLE_STUDY_VERSION} (or uses a future pointer schema `version > 1`), or `undefined` when absent, readable, or malformed JSON. Propagates real file I/O failures (e.g., `EACCES`, `EIO`) so deletion never proceeds without establishing pointer ownership.
 * Called by {@link LearningLibrary.newerFormatOf} so `removeStudy` and `studyFiles` never delete a newer Codebook's pointer-only study.
 */
export async function newerCommitPointerVersionOf(
  learningDirectory: string,
  studyId: StudyId,
  expectedWorkspaceKey: string,
): Promise<number | undefined> {
  const { path, stat } = await optionalCommitPointerStat(
    learningDirectory,
    studyId,
  )
  if (!stat?.isFile()) return undefined
  let raw: Buffer
  try {
    raw = await readBoundedFile(path, STUDY_COMMIT_POINTER_LIMIT_BYTES)
  } catch (error) {
    if (await isVanishedRegularFile(path, error)) return undefined
    if (error instanceof EvidenceIntegrityError) return undefined
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString())
  } catch {
    return undefined
  }
  return futurePointerVersionFromParsed(parsed, studyId, expectedWorkspaceKey)
}

/** Says whether an open failure indicates a missing, linked, replaced, or non-regular member path. */
function isMissingOrNonRegularMemberError(error: unknown): boolean {
  const code = systemErrorCode(error)
  return (
    code === 'ENOENT' ||
    code === 'ELOOP' ||
    code === 'ENOTREG' ||
    code === 'EREPLACED' ||
    code === 'EISDIR'
  )
}

/** Reads `path` through one descriptor (without following symlinks) so `stat` and bounded bytes come from the exact same inode; returns `undefined` if missing, non-regular, oversized, or hash-mismatched. */
async function readVerifiedMember(
  path: string,
  expectedHash: string,
  maxBytes: number,
  source: 'canonical' | 'staged',
): Promise<ResolvedCommitMember | undefined> {
  const handle = await openWithoutFollowing(path).catch((error: unknown) => {
    if (isMissingOrNonRegularMemberError(error)) return undefined
    throw error
  })
  if (!handle) return undefined
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxBytes) return undefined
    const buffer = Buffer.alloc(stat.size + 1)
    const result = await handle.read(buffer, 0, buffer.length, 0)
    if (result.bytesRead > maxBytes || result.bytesRead !== stat.size)
      return undefined
    const bytes = buffer.subarray(0, result.bytesRead)
    return sha256(bytes) === expectedHash
      ? { path, bytes, stat, source }
      : undefined
  } finally {
    await handle.close()
  }
}

/**
 * Resolves one member of `<studyId>.commit.json` using the canonical-if-hash-matches else staged-if-hash-matches rule shared by roll-forward and every reader.
 * Fails closed with {@link EvidenceIntegrityError} when neither copy matches `expectedHash`.
 * @param canonicalPath - Final canonical path.
 * @param stagedPath - Immutable staged path.
 * @param expectedHash - Expected SHA-256 of the committed bytes.
 * @param maxBytes - Upper byte bound for reading the member.
 * @returns The verified bytes, stat, and which path matched.
 * @throws {@link EvidenceIntegrityError} when neither file holds the committed hash.
 * @example await resolveCommitMember(canonical, staged, pointer.archiveHash, MAX_STUDY_ARCHIVE_BYTES)
 */
export async function resolveCommitMember(
  canonicalPath: string,
  stagedPath: string,
  expectedHash: string,
  maxBytes: number,
): Promise<ResolvedCommitMember> {
  const canonical = await readVerifiedMember(
    canonicalPath,
    expectedHash,
    maxBytes,
    'canonical',
  )
  if (canonical) return canonical
  const staged = await readVerifiedMember(
    stagedPath,
    expectedHash,
    maxBytes,
    'staged',
  )
  if (staged) return staged
  // Recheck canonical once in case the writer renamed `staged -> canonical` between our canonical check and our staged check while the pointer remained active.
  const promoted = await readVerifiedMember(
    canonicalPath,
    expectedHash,
    maxBytes,
    'canonical',
  )
  if (promoted) return promoted
  throw new EvidenceIntegrityError(
    `Committed study checkpoint member is missing or corrupt (${basename(canonicalPath)}).`,
  )
}

/** Writes `<studyId>.commit.json` atomically and syncs `learningDirectory` (Barrier 2). */
export async function writeCommitPointer(
  learningDirectory: string,
  pointer: StudyCommitPointer,
): Promise<void> {
  const parsed = studyCommitPointerSchema.parse(pointer)
  await atomicPrivateWrite(
    commitPointerPath(learningDirectory, parsed.studyId),
    parsed,
    STUDY_COMMIT_POINTER_LIMIT_BYTES,
  )
  await syncDirectory(learningDirectory)
}

/** Verified members resolved from one `<studyId>.commit.json` pointer. */
interface ResolvedPointerBundle {
  archive: ResolvedCommitMember
  archiveCanonical: string
  archiveStaged: string
  metadata?: ResolvedCommitMember
  metadataCanonical?: string
  metadataStaged?: string
  recordingDir?: string
  context?: ResolvedCommitMember
  contextCanonical?: string
  contextStaged?: string
}

/** Resolves an optional pair of canonical and staged files under `baseDir` when all three pointer fields are present. */
async function resolveOptionalPointerMember(
  baseDir: string | undefined,
  canonicalFile: string | undefined,
  stagedFile: string | undefined,
  expectedHash: string | undefined,
  maxBytes: number,
): Promise<{
  canonical?: string
  staged?: string
  member?: ResolvedCommitMember
}> {
  if (!baseDir || !canonicalFile || !stagedFile || !expectedHash) return {}
  const canonical = join(baseDir, canonicalFile)
  const staged = join(baseDir, stagedFile)
  const member = await resolveCommitMember(
    canonical,
    staged,
    expectedHash,
    maxBytes,
  )
  return { canonical, staged, member }
}

/** Verifies every member referenced by `pointer` before any canonical rename runs. */
async function resolvePointerBundle(
  learningDirectory: string,
  pointer: StudyCommitPointer,
): Promise<ResolvedPointerBundle> {
  const archiveCanonical = join(learningDirectory, pointer.archiveFile)
  const archiveStaged = join(learningDirectory, pointer.stagedArchiveFile)
  const archive = await resolveCommitMember(
    archiveCanonical,
    archiveStaged,
    pointer.archiveHash,
    MAX_STUDY_ARCHIVE_BYTES,
  )
  const metadata = await resolveOptionalPointerMember(
    learningDirectory,
    pointer.metadataFile,
    pointer.stagedMetadataFile,
    pointer.metadataHash,
    STUDY_METADATA_LIMIT_BYTES,
  )
  const recordingDir = pointer.recordingDirectory
    ? await assertRealRecordingDirectory(
        learningDirectory,
        pointer.recordingDirectory,
      )
    : undefined
  const context = await resolveOptionalPointerMember(
    recordingDir,
    pointer.contextFile,
    pointer.stagedContextFile,
    pointer.contextHash,
    MAX_RECORDING_CONTEXT_BYTES,
  )
  // Verify verified-archive.json when referenced by a defensive context-withheld commit.
  await resolveOptionalPointerMember(
    recordingDir,
    pointer.verifiedArchiveFile,
    pointer.verifiedArchiveFile,
    pointer.verifiedArchiveHash,
    MAX_STUDY_ARCHIVE_BYTES,
  )
  return {
    archive,
    archiveCanonical,
    archiveStaged,
    metadata: metadata.member,
    metadataCanonical: metadata.canonical,
    metadataStaged: metadata.staged,
    recordingDir,
    context: context.member,
    contextCanonical: context.canonical,
    contextStaged: context.staged,
  }
}

/**
 * Materializes all staged files referenced by `pointer` into their canonical paths, runs Barrier 3 (`syncDirectory`), unlinks `<studyId>.commit.json`, and runs Barrier 4 (`syncDirectory`).
 * Must be called only while holding the storage lock on `learningDirectory`.
 * @param learningDirectory - The workspace learning directory.
 * @param pointer - Validated commit pointer whose staged/canonical members are already verified or freshly written.
 * @example await materializeCommitPointerUnderLock(learningDirectory, pointer)
 */
export async function materializeCommitPointerUnderLock(
  learningDirectory: string,
  pointer: StudyCommitPointer,
): Promise<void> {
  const resolved = await resolvePointerBundle(learningDirectory, pointer)
  await assertMonotonicPointerCommit({
    learningDirectory,
    studyId: pointer.studyId,
    workspaceKey: pointer.workspaceKey,
    studyVersion: pointer.studyVersion,
    archiveHash: pointer.archiveHash,
    archiveByteLength: pointer.archiveByteLength,
    archiveMtimeMs: resolved.archive.stat.mtimeMs,
    archiveBytes: resolved.archive.bytes,
    metadataBytes: resolved.metadata?.bytes,
    metadataCanonicalPath: resolved.metadataCanonical,
    contextBytes: resolved.context?.bytes,
    contextCanonicalPath: resolved.contextCanonical,
  })
  if (resolved.archive.source === 'staged')
    await rename(resolved.archiveStaged, resolved.archiveCanonical)
  if (
    resolved.metadata?.source === 'staged' &&
    resolved.metadataStaged &&
    resolved.metadataCanonical
  )
    await rename(resolved.metadataStaged, resolved.metadataCanonical)
  if (
    resolved.context?.source === 'staged' &&
    resolved.contextStaged &&
    resolved.contextCanonical
  )
    await rename(resolved.contextStaged, resolved.contextCanonical)
  // Remove an obsolete verified-archive.json once a newer paired context is materialized.
  if (
    resolved.recordingDir &&
    resolved.context &&
    !pointer.verifiedArchiveFile
  ) {
    await unlink(
      join(resolved.recordingDir, RECORDING_VERIFIED_ARCHIVE_FILE),
    ).catch(() => undefined)
  }
  // Barrier 3: ensure canonical renames hit disk before unlinking the commit pointer.
  await syncDirectory(learningDirectory)
  if (resolved.recordingDir && resolved.context)
    await syncDirectory(resolved.recordingDir)
  await unlink(commitPointerPath(learningDirectory, pointer.studyId)).catch(
    (error) => {
      if (systemErrorCode(error) !== 'ENOENT') throw error
    },
  )
  // Barrier 4: make pointer removal durable.
  await syncDirectory(learningDirectory)
  // Best-effort cleanup of any staged copy that remained unused because canonical already held identical bytes.
  await cleanupUnusedStagedMembers(resolved)
}

/** Removes any staged member file left behind when its canonical counterpart already held matching bytes. */
async function cleanupUnusedStagedMembers(
  resolved: ResolvedPointerBundle,
): Promise<void> {
  if (resolved.archive.source === 'canonical')
    await unlink(resolved.archiveStaged).catch(() => undefined)
  if (resolved.metadata?.source === 'canonical' && resolved.metadataStaged)
    await unlink(resolved.metadataStaged).catch(() => undefined)
  if (resolved.context?.source === 'canonical' && resolved.contextStaged)
    await unlink(resolved.contextStaged).catch(() => undefined)
}

/** Says whether a study currently has any `<studyId>.commit.json` file on disk (valid or corrupt). */
async function hasAnyCommitPointerFile(
  learningDirectory: string,
  studyId: StudyId,
): Promise<boolean> {
  const stat = await lstat(commitPointerPath(learningDirectory, studyId)).catch(
    (error) => {
      if (systemErrorCode(error) === 'ENOENT') return undefined
      return 'error' as const
    },
  )
  return stat !== undefined
}

/** Sweeps abandoned `context.staged.<rev>.json` files inside one real recording directory while under the storage lock (when no active or corrupt commit pointer exists for `studyId`). */
export async function sweepAbandonedStagedContextsUnderLock(
  learningDirectory: string,
  recordingDirectory: string,
  studyId: StudyId,
): Promise<void> {
  if (await hasAnyCommitPointerFile(learningDirectory, studyId)) return
  const rootStat = await lstat(dirname(recordingDirectory)).catch(
    () => undefined,
  )
  const dirStat = await lstat(recordingDirectory).catch(() => undefined)
  if (!rootStat?.isDirectory() || !dirStat?.isDirectory()) return
  const entries = await readdir(recordingDirectory).catch(() => [])
  for (const name of entries) {
    if (!STAGED_CONTEXT_FILE_PATTERN.test(name)) continue
    await unlink(join(recordingDirectory, name)).catch(() => undefined)
  }
}

/** Attempts to roll forward one `<studyId>.commit.json` pointer, preserving newer-format pointers untouched so older Codebooks never mutate or sweep them. */
async function recoverOnePointerUnderLock(
  learningDirectory: string,
  studyId: StudyId,
  expectedWorkspaceKey: string | undefined,
): Promise<'changed' | 'none' | 'newer'> {
  let pointer: StudyCommitPointer | undefined
  try {
    pointer = await readCommitPointerIfPresent(
      learningDirectory,
      studyId,
      expectedWorkspaceKey,
    )
  } catch (error) {
    if (error instanceof NewerStudyFormatError) return 'newer'
    throw error
  }
  if (!pointer) return 'none'
  if (pointer.studyVersion > READABLE_STUDY_VERSION) return 'newer'
  await materializeCommitPointerUnderLock(learningDirectory, pointer)
  if (pointer.recordingDirectory) {
    await sweepAbandonedStagedContextsUnderLock(
      learningDirectory,
      join(learningDirectory, pointer.recordingDirectory),
      studyId,
    )
  }
  return 'changed'
}

/** Sweeps abandoned `context.staged.<rev>.json` files across all real pointer-free recording directories under `learningDirectory`. */
async function sweepPointerFreeRecordingDirectories(
  learningDirectory: string,
  preservedStudyIds: ReadonlySet<string>,
): Promise<void> {
  for (const format of RECORDING_STORAGE_FORMATS) {
    const rootPath = join(learningDirectory, format.directory)
    const rootStat = await lstat(rootPath).catch(() => undefined)
    if (!rootStat?.isDirectory()) continue
    const studyDirs = await readdir(rootPath).catch(() => [])
    for (const studyDir of studyDirs) {
      if (
        preservedStudyIds.has(studyDir) ||
        !studyIdSchema.safeParse(studyDir).success
      )
        continue
      await sweepAbandonedStagedContextsUnderLock(
        learningDirectory,
        join(rootPath, studyDir),
        studyDir,
      )
    }
  }
}

/** Sweeps abandoned staged archive/meta files in `names` whose study neither failed pointer recovery nor was skipped. */
async function sweepUnownedStagedStudyFiles(
  learningDirectory: string,
  names: readonly string[],
  preservedStudyIds: ReadonlySet<string>,
): Promise<boolean> {
  let changed = false
  for (const name of names) {
    const match = STAGED_STUDY_FILE_PATTERN.exec(name)
    if (!match?.[1] || preservedStudyIds.has(match[1])) continue
    await unlink(join(learningDirectory, name)).catch(() => undefined)
    changed = true
  }
  return changed
}

/** Processes all non-skipped `<studyId>.commit.json` files under `learningDirectory`, isolating per-study failures and newer-format pointers. */
async function processPointersUnderLock(
  learningDirectory: string,
  pointerIds: readonly string[],
  expectedWorkspaceKey: string | undefined,
  skipStudyId: string | undefined,
): Promise<{
  changed: boolean
  failedStudies: Map<StudyId, unknown>
  newerStudyIds: Set<StudyId>
}> {
  const failedStudies = new Map<StudyId, unknown>()
  const newerStudyIds = new Set<StudyId>()
  let changed = false
  for (const studyId of pointerIds) {
    if (studyId === skipStudyId) continue
    try {
      const outcome = await recoverOnePointerUnderLock(
        learningDirectory,
        studyId,
        expectedWorkspaceKey,
      )
      if (outcome === 'changed') changed = true
      if (outcome === 'newer') newerStudyIds.add(studyId)
    } catch (error) {
      failedStudies.set(studyId, error)
    }
  }
  return { changed, failedStudies, newerStudyIds }
}

/** Propagates any failure or newer-format refusal affecting `targetStudyId` after global recovery and sweeps complete. */
async function throwForTargetStudyRecovery(
  learningDirectory: string,
  targetStudyId: string | undefined,
  expectedWorkspaceKey: string | undefined,
  failedStudies: ReadonlyMap<StudyId, unknown>,
  newerStudyIds: ReadonlySet<StudyId>,
): Promise<void> {
  if (targetStudyId === undefined) return
  if (failedStudies.has(targetStudyId)) throw failedStudies.get(targetStudyId)
  if (!newerStudyIds.has(targetStudyId)) return
  const newerVersion =
    expectedWorkspaceKey !== undefined
      ? await newerCommitPointerVersionOf(
          learningDirectory,
          targetStudyId,
          expectedWorkspaceKey,
        )
      : undefined
  throw new NewerStudyFormatError(newerVersion ?? READABLE_STUDY_VERSION + 1)
}

/**
 * Rolls forward valid `<studyId>.commit.json` pointers in `learningDirectory` while isolating per-study pointer corruption so one corrupt study never blocks unrelated writes or its own removal, preserving newer-format pointers untouched, and sweeping abandoned `*.staged.*.(archive|meta).json` and `context.staged.*.json` files for unblocked studies.
 * Called at the start of every lock-held write in {@link LearningLibrary}, {@link RecordingStore}, and {@link commitStudyCheckpoint}.
 * @param learningDirectory - The workspace learning directory.
 * @param expectedWorkspaceKey - Optional workspace key to verify against pointers.
 * @param options - Optional `skipStudyId` (for study removal) and `targetStudyId` (to fail closed when the targeted study's own pointer is corrupt or newer).
 * @example await recoverCommittedPointersUnderLock(learningDirectory, workspaceKey, { targetStudyId: study.id })
 */
export async function recoverCommittedPointersUnderLock(
  learningDirectory: string,
  expectedWorkspaceKey?: string,
  options?: { skipStudyId?: string; targetStudyId?: string },
): Promise<{
  changed: boolean
  names: string[]
  failedStudyIds: ReadonlySet<string>
}> {
  const names = await readdir(learningDirectory).catch((error) => {
    if (systemErrorCode(error) === 'ENOENT') return []
    throw error
  })
  const pointerIds = names.flatMap((name) => {
    const id = commitPointerStudyIdOf(name)
    return id ? [id] : []
  })
  const processed = await processPointersUnderLock(
    learningDirectory,
    pointerIds,
    expectedWorkspaceKey,
    options?.skipStudyId,
  )
  let changed = processed.changed
  const preservedIds = new Set([
    ...processed.failedStudies.keys(),
    ...processed.newerStudyIds,
  ])
  if (options?.skipStudyId !== undefined) preservedIds.add(options.skipStudyId)
  if (
    await sweepUnownedStagedStudyFiles(learningDirectory, names, preservedIds)
  )
    changed = true
  await sweepPointerFreeRecordingDirectories(learningDirectory, preservedIds)
  await throwForTargetStudyRecovery(
    learningDirectory,
    options?.targetStudyId,
    expectedWorkspaceKey,
    processed.failedStudies,
    processed.newerStudyIds,
  )
  return {
    changed,
    names,
    failedStudyIds: new Set(processed.failedStudies.keys()),
  }
}

/** Compares two optional BigIntStats for exact identity (dev, ino, size, mtimeNs). */
function sameBigIntStat(
  left: BigIntStats | undefined,
  right: BigIntStats | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs
  )
}

/** Captures an optional BigIntStat without failing on ENOENT. */
async function optionalBigIntStat(
  path: string | undefined,
): Promise<BigIntStats | undefined> {
  if (path === undefined) return undefined
  return lstat(path, { bigint: true }).catch((error) => {
    if (systemErrorCode(error) === 'ENOENT') return undefined
    throw error
  })
}

/** Snapshot of `(commitPointer, archiveStat, auxStat)` taken around a canonical fallback read. */
interface CanonicalStatSnapshot {
  pointerStat: BigIntStats | undefined
  archivePath: string | undefined
  auxPath: string | undefined
  archiveStat: BigIntStats | undefined
  auxStat: BigIntStats | undefined
}

/** Captures current pointer and canonical path stats for drift detection. */
async function snapshotCanonicalStats(
  pointerFile: string,
  resolvePaths: () => Promise<{ archivePath?: string; auxPath?: string }>,
): Promise<CanonicalStatSnapshot> {
  const [pointerStat, paths] = await Promise.all([
    optionalBigIntStat(pointerFile),
    resolvePaths(),
  ])
  const [archiveStat, auxStat] = await Promise.all([
    optionalBigIntStat(paths.archivePath),
    optionalBigIntStat(paths.auxPath),
  ])
  return {
    pointerStat,
    archivePath: paths.archivePath,
    auxPath: paths.auxPath,
    archiveStat,
    auxStat,
  }
}

/** Says whether two canonical stat snapshots saw no commit pointer and identical archive/aux identities. */
function isUnchangedCanonicalSnapshot(
  before: CanonicalStatSnapshot,
  after: CanonicalStatSnapshot,
): boolean {
  return (
    before.pointerStat === undefined &&
    after.pointerStat === undefined &&
    before.archivePath === after.archivePath &&
    before.auxPath === after.auxPath &&
    sameBigIntStat(before.archiveStat, after.archiveStat) &&
    sameBigIntStat(before.auxStat, after.auxStat)
  )
}

/**
 * Tracks a lock-held write promise in `activeWrites` (so `flush()` awaits it) without chaining onto an instance's serial write queue.
 * Shared by {@link LearningLibrary} and {@link RecordingStore}.
 */
export function trackLockHeldPromise<Value>(
  activeWrites: Set<Promise<unknown>>,
  work: () => Promise<Value>,
): Promise<Value> {
  const pending = work()
  const settled = pending.then(
    () => undefined,
    () => undefined,
  )
  activeWrites.add(settled)
  void settled.finally(() => activeWrites.delete(settled))
  return pending
}

/**
 * Drains both a serialized `writes` promise chain and any active lock-held writes until both settle with no new work queued.
 * Shared by {@link LearningLibrary.flush} and {@link RecordingStore.flush}.
 */
export async function drainSerializedAndLockHeldWrites(
  currentWrites: () => Promise<unknown>,
  lockHeldWrites: ReadonlySet<Promise<unknown>>,
): Promise<void> {
  while (true) {
    const writes = currentWrites()
    const lockHeld = [...lockHeldWrites]
    await writes
    if (lockHeld.length > 0) await Promise.allSettled(lockHeld)
    if (currentWrites() === writes && lockHeldWrites.size === 0) return
  }
}

/** Attempts one pointer-backed read; returns `{ retry: true }` only when the commit pointer vanished or changed mid-read. */
async function tryReadFromActivePointer<Value>(
  pointerFile: string,
  options: {
    learningDirectory: string
    studyId: StudyId
    workspaceKey?: WorkspaceKey
    readFromPointer: (pointer: StudyCommitPointer) => Promise<Value>
  },
): Promise<
  | { handled: false }
  | { handled: true; retry: true }
  | { handled: true; retry: false; value: Value }
> {
  const beforeStat = await optionalBigIntStat(pointerFile)
  let pointer: StudyCommitPointer | undefined
  try {
    pointer = await readCommitPointerIfPresent(
      options.learningDirectory,
      options.studyId,
      options.workspaceKey,
    )
  } catch (error) {
    const afterStat = await optionalBigIntStat(pointerFile)
    if (afterStat === undefined || !sameBigIntStat(beforeStat, afterStat))
      return { handled: true, retry: true }
    throw error
  }
  if (!pointer) return { handled: false }
  try {
    return {
      handled: true,
      retry: false,
      value: await options.readFromPointer(pointer),
    }
  } catch (error) {
    const afterStat = await optionalBigIntStat(pointerFile)
    // Retry when a concurrent commit finished (unlinking or replacing the pointer) while reading its staged files.
    if (!sameBigIntStat(beforeStat, afterStat))
      return { handled: true, retry: true }
    throw error
  }
}

/**
 * Runs a canonical fallback read with pre/post `(commitPointer, archiveStat, auxStat)` consistency verification and up to 3 retries on concurrent commit drift; if a commit pointer appears, hands off to `readFromPointer`.
 * Also retries when `readCanonical` or `readFromPointer` fails due to a concurrent commit advancing or finishing mid-read.
 * @param options - Paths to snapshot before/after and callbacks for pointer vs canonical reads.
 * @returns The consistent read result.
 * @throws When drift persists across all attempts, or when an error occurs without concurrent drift.
 * @example await readWithCommitConsistency({ learningDirectory, studyId, resolvePaths, readFromPointer, readCanonical })
 */
export async function readWithCommitConsistency<Value>(options: {
  learningDirectory: string
  studyId: StudyId
  workspaceKey?: WorkspaceKey
  resolvePaths: () => Promise<{ archivePath?: string; auxPath?: string }>
  readFromPointer: (pointer: StudyCommitPointer) => Promise<Value>
  readCanonical: () => Promise<Value>
}): Promise<Value> {
  const pointerFile = commitPointerPath(
    options.learningDirectory,
    options.studyId,
  )
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const pointerAttempt = await tryReadFromActivePointer(pointerFile, options)
    if (pointerAttempt.handled) {
      if (!pointerAttempt.retry) return pointerAttempt.value
      continue
    }
    const before = await snapshotCanonicalStats(
      pointerFile,
      options.resolvePaths,
    )
    if (before.pointerStat !== undefined) continue
    try {
      const value = await options.readCanonical()
      const after = await snapshotCanonicalStats(
        pointerFile,
        options.resolvePaths,
      )
      if (isUnchangedCanonicalSnapshot(before, after)) return value
    } catch (error) {
      const after = await snapshotCanonicalStats(
        pointerFile,
        options.resolvePaths,
      )
      // Rethrow immediately if no concurrent commit occurred; retry on torn-read drift.
      if (isUnchangedCanonicalSnapshot(before, after)) throw error
    }
  }
  throw new Error('Study checkpoint changed while reading; retry.')
}
