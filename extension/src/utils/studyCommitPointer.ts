import type { BigIntStats, Stats } from 'node:fs'
import { lstat, readdir, rename, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { z } from 'zod'

import {
  MAX_RECORDING_CONTEXT_BYTES,
  MAX_STUDY_ARCHIVE_BYTES,
  RECORDING_STORAGE_FORMATS,
  STUDY_METADATA_LIMIT_BYTES,
} from '../constants'
import { EvidenceIntegrityError } from '../errors'
import { studyIdSchema } from '../legacyStudySchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { repositoryHashSchema } from '../sourceSchemas'

import { atomicPrivateWrite } from './atomicPrivateWrite'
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

const safeBasenameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((name) => basename(name) === name && !name.includes('..'), {
    message: 'Use a plain filename without path separators.',
  })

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

/** Validates cross-field invariants of a {@link StudyCommitPointer}. */
function validateCommitPointer(
  pointer: {
    studyId: string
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
  const checks: [boolean, string][] = [
    [
      isAllPresentOrAbsent([
        pointer.metadataFile,
        pointer.stagedMetadataFile,
        pointer.metadataHash,
      ]),
      'Metadata commit pointer fields must appear together.',
    ],
    [
      isAllPresentOrAbsent([
        pointer.contextFile,
        pointer.stagedContextFile,
        pointer.contextHash,
      ]) &&
        (pointer.contextFile === undefined ||
          pointer.recordingDirectory !== undefined),
      'Context commit pointer fields must appear together.',
    ],
    [
      isAllPresentOrAbsent([
        pointer.verifiedArchiveFile,
        pointer.verifiedArchiveHash,
      ]) &&
        (pointer.verifiedArchiveFile === undefined ||
          pointer.recordingDirectory !== undefined),
      'Verified-archive pointer fields must appear together.',
    ],
    [
      pointer.recordingDirectory === undefined ||
        pointer.recordingDirectory.split('/')[1] === pointer.studyId,
      'Recording directory in commit pointer must match studyId.',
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
  studyId: string,
): string {
  return join(
    learningDirectory,
    `${studyIdSchema.parse(studyId)}${STUDY_COMMIT_POINTER_SUFFIX}`,
  )
}

/** Extracts a valid `studyId` from a `<studyId>.commit.json` filename, or `undefined`. */
export function commitPointerStudyIdOf(filename: string): string | undefined {
  if (!filename.endsWith(STUDY_COMMIT_POINTER_SUFFIX)) return undefined
  const parsed = studyIdSchema.safeParse(
    filename.slice(0, -STUDY_COMMIT_POINTER_SUFFIX.length),
  )
  return parsed.success ? parsed.data : undefined
}

/** Reads and validates `<studyId>.commit.json` if present; throws {@link EvidenceIntegrityError} on corrupt pointer. */
export async function readCommitPointerIfPresent(
  learningDirectory: string,
  studyId: string,
  expectedWorkspaceKey?: string,
): Promise<StudyCommitPointer | undefined> {
  const path = commitPointerPath(learningDirectory, studyId)
  const stat = await lstat(path).catch((error) => {
    if (systemErrorCode(error) === 'ENOENT') return undefined
    throw error
  })
  if (!stat) return undefined
  if (!stat.isFile())
    throw new EvidenceIntegrityError(
      `Study commit pointer is not a regular file: ${path}.`,
    )
  try {
    const raw = await readBoundedFile(path, STUDY_COMMIT_POINTER_LIMIT_BYTES)
    const pointer = studyCommitPointerSchema.parse(JSON.parse(raw.toString()))
    if (
      pointer.studyId !== studyId ||
      (expectedWorkspaceKey !== undefined &&
        pointer.workspaceKey !== expectedWorkspaceKey)
    )
      throw new Error('Commit pointer belongs to another study or workspace.')
    return pointer
  } catch (error) {
    throw new EvidenceIntegrityError(
      `Study commit pointer is corrupt: ${String(error)}`,
    )
  }
}

/** Reads `path` when it is a bounded regular file whose SHA-256 equals `expectedHash`. */
async function readVerifiedMember(
  path: string,
  expectedHash: string,
  maxBytes: number,
  source: 'canonical' | 'staged',
): Promise<ResolvedCommitMember | undefined> {
  const stat = await lstat(path).catch((error) => {
    if (systemErrorCode(error) === 'ENOENT') return undefined
    throw error
  })
  if (!stat || !stat.isFile() || stat.size > maxBytes) return undefined
  const bytes = await readBoundedFile(path, maxBytes)
  return sha256(bytes) === expectedHash
    ? { path, bytes, stat, source }
    : undefined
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
    ? join(learningDirectory, pointer.recordingDirectory)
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
}

/** Sweeps abandoned `context.staged.<rev>.json` files inside one recording directory while under the storage lock (when no active commit pointer exists for `studyId`). */
export async function sweepAbandonedStagedContextsUnderLock(
  learningDirectory: string,
  recordingDirectory: string,
  studyId: string,
): Promise<void> {
  if (await readCommitPointerIfPresent(learningDirectory, studyId)) return
  const entries = await readdir(recordingDirectory).catch(() => [])
  for (const name of entries) {
    if (!STAGED_CONTEXT_FILE_PATTERN.test(name)) continue
    await unlink(join(recordingDirectory, name)).catch(() => undefined)
  }
}

/**
 * Rolls forward every `<studyId>.commit.json` pointer in `learningDirectory` and sweeps abandoned `*.staged.*.(archive|meta).json` files left before a pointer commit.
 * Called at the start of every lock-held write in {@link LearningLibrary} and {@link StudyWorkspace.persistArchive}.
 * @param learningDirectory - The workspace learning directory.
 * @param expectedWorkspaceKey - Optional workspace key to verify against pointers.
 * @example await recoverCommittedPointersUnderLock(learningDirectory, workspaceKey)
 */
export async function recoverCommittedPointersUnderLock(
  learningDirectory: string,
  expectedWorkspaceKey?: string,
): Promise<{ changed: boolean; names: string[] }> {
  const names = await readdir(learningDirectory).catch((error) => {
    if (systemErrorCode(error) === 'ENOENT') return []
    throw error
  })
  const pointerIds = names.flatMap((name) => {
    const id = commitPointerStudyIdOf(name)
    return id ? [id] : []
  })
  let changed = false
  for (const studyId of pointerIds) {
    const pointer = await readCommitPointerIfPresent(
      learningDirectory,
      studyId,
      expectedWorkspaceKey,
    )
    if (!pointer) continue
    await materializeCommitPointerUnderLock(learningDirectory, pointer)
    changed = true
    if (pointer.recordingDirectory) {
      await sweepAbandonedStagedContextsUnderLock(
        learningDirectory,
        join(learningDirectory, pointer.recordingDirectory),
        studyId,
      )
    }
  }
  // Sweep abandoned staged archive/meta files from interrupted writes that never reached Barrier 2.
  for (const name of names) {
    if (!STAGED_STUDY_FILE_PATTERN.test(name)) continue
    await unlink(join(learningDirectory, name)).catch(() => undefined)
    changed = true
  }
  return { changed, names }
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
 * Runs a canonical fallback read with pre/post `(commitPointer, archiveStat, auxStat)` consistency verification and up to 3 retries on concurrent commit drift; if a commit pointer appears, hands off to `readFromPointer`.
 * Also retries when `readCanonical` throws during a concurrent commit (pointer appeared or archive/aux stat drifted).
 * @param options - Paths to snapshot before/after and callbacks for pointer vs canonical reads.
 * @returns The consistent read result.
 * @throws When drift persists across all attempts, or when an error occurs without concurrent drift.
 * @example await readWithCommitConsistency({ learningDirectory, studyId, resolvePaths, readFromPointer, readCanonical })
 */
export async function readWithCommitConsistency<Value>(options: {
  learningDirectory: string
  studyId: string
  workspaceKey?: string
  resolvePaths: () => Promise<{ archivePath?: string; auxPath?: string }>
  readFromPointer: (pointer: StudyCommitPointer) => Promise<Value>
  readCanonical: () => Promise<Value>
}): Promise<Value> {
  const pointerFile = commitPointerPath(
    options.learningDirectory,
    options.studyId,
  )
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const pointer = await readCommitPointerIfPresent(
      options.learningDirectory,
      options.studyId,
      options.workspaceKey,
    )
    if (pointer) return options.readFromPointer(pointer)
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
