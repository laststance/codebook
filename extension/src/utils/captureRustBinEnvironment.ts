import {
  lstat,
  mkdtemp,
  open,
  readdir,
  realpath,
  rmdir,
  unlink,
  type FileHandle,
} from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

import {
  MILLISECONDS_PER_SECOND,
  RUST_TEST_ENVIRONMENT_CAPTURE_MAX_LINE_BYTES,
  RUST_TEST_ENVIRONMENT_CAPTURE_MAX_STDOUT_BYTES,
  RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
  RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES,
  RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { buildRustEnvironment } from './buildRustEnvironment'
import { assertSafeRustBinCargoConfig } from './checkRustBinCargoConfig'
import {
  compileRustEnvironmentRecorder,
  type RecorderCompile,
} from './compileRustEnvironmentRecorder'
import type { RustBinExecutionPlan } from './planRustBinExecution'
import { readUpToLimit } from './readUpToLimit'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'
import {
  cargoNeverStartedRustRecorder,
  classifyRustRunnerArgv,
  lastRustCaptureErrorLine,
  parseRustRunnerRecords,
  type RustCapturePrivatePaths,
  type RustRunnerRecord,
  shortenRustCapturePaths,
} from './rustRunnerRecordShared'
import { assertCargoFolderUnchanged } from './sealCargoFolder'
import { systemErrorCode } from './systemErrorCode'
import type { DirectoryIdentity } from './verifyRustBinCwd'

const CAPTURE_FOLDER_PREFIX = '.codebook-rust-bin-environment-'

/** Fallback `cfg(all())` runner config key paired with `target.<hostTriple>.runner` so any racing target change still invokes Codebook's recorder rather than the binary directly. */
const CATCH_ALL_RUNNER_KEY = 'target."cfg(all())".runner'

const RUNNER_CONFLICTS = [
  "several matching instances of `target.'cfg(..)'.runner`",
  'failed to merge config value',
]

/** Result of capturing Cargo's runtime environment for a `rust-bin` launch, including explicit cleanup outcome for the capture's private folder. */
export type RustBinCapturedEnvironment = {
  environment: Record<string, string>
  /** Sanitized cleanup error sentence when the capture's private folder could not be removed yet; absent when removal succeeded. */
  cleanupIssue?: string
  /** Retries removing the verified run-owned private capture folder (returns `true` once gone). */
  retryCleanup(): Promise<boolean>
}

/** Dependencies injectable into {@link captureRustBinEnvironment}. */
type CaptureRustBinEnvironmentDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
  homeDirectory?: string
}

type CaptureBinInput = {
  cargoExecutable: string
  rustcExecutable: string
  plan: RustBinExecutionPlan
  selectionArgs: readonly string[]
  executable: string
  signal: AbortSignal
  /** Called immediately once the private capture folder exists so the run can track and retry its cleanup even if capture throws or aborts. */
  onCaptureFolderCreated?: (cleanup: () => Promise<boolean>) => void
}

type BinRunClaim = 'did-not-run' | 'may-have-run'

const BIN_RUN_SENTENCES: Record<BinRunClaim, string> = {
  'did-not-run': 'The binary did not run.',
  'may-have-run':
    "The binary may have run once, outside Codebook's debugger; do not retry automatically.",
}

/** Builds a structured `RUST_BIN_BUILD_FAILED` for the environment-capture stage. */
function binCaptureFailure(
  refusal: {
    reason:
      'environment-capture-failed' | 'artifact-ambiguous' | 'workspace-runner'
    sentence: string
    binRun: BinRunClaim
  },
  cargoLine: string | undefined,
  details: Record<string, unknown> = {},
): StudyError {
  const cargoSays = cargoLine ? ` Cargo's last line: ${cargoLine}` : ''
  return new StudyError(
    'RUST_BIN_BUILD_FAILED',
    `${refusal.sentence} ${BIN_RUN_SENTENCES[refusal.binRun]}${cargoSays}`,
    undefined,
    undefined,
    undefined,
    {
      reason: refusal.reason,
      stage: 'environment-capture',
      sideEffects: refusal.binRun === 'did-not-run' ? 'none' : 'unknown',
      ...details,
    },
  )
}

/** Words how a capture Cargo invocation ended. */
function captureEndingWords(end: RustCommandEnd): string {
  if (end.ending === 'exited') return `exit code ${end.exit?.code ?? 'none'}`
  if (end.ending === 'timeout')
    return `no answer within ${RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s`
  return end.ending
}

/** Checks whether Cargo stderr reported a conflicting `[target]` runner configuration. */
function hasRunnerConflictStderr(end: RustCommandEnd): boolean {
  return RUNNER_CONFLICTS.some((conflict) =>
    end.stderrTail.some((line) => line.includes(conflict)),
  )
}

/** Throws unless the capture's `cargo run` exited 0 with its process tree confirmed gone. */
function assertBinCaptureExited(
  end: RustCommandEnd,
  records: RustRunnerRecord[] | undefined,
  recorder: string,
  cargoLine: string | undefined,
): void {
  if (end.ending === 'exited' && end.exit?.code === 0 && end.treeEnded) return
  if (hasRunnerConflictStderr(end))
    throw binCaptureFailure(
      {
        reason: 'workspace-runner',
        sentence:
          'Cargo configuration sets its own target runner (`runner` under `[target]`), which this version of Codebook does not run.',
        binRun: 'did-not-run',
      },
      cargoLine,
    )
  const neverStarted = cargoNeverStartedRustRecorder(end, recorder)
  const sentence = neverStarted
    ? `\`cargo run\` could not start Codebook's environment recorder (${captureEndingWords(end)}).`
    : `\`cargo run\` could not report the binary's environment (${captureEndingWords(end)}).`
  throw binCaptureFailure(
    {
      reason: 'environment-capture-failed',
      sentence,
      binRun: records?.length || neverStarted ? 'did-not-run' : 'may-have-run',
    },
    cargoLine,
    { ending: end.ending, cleanupConfirmed: end.treeEnded },
  )
}

type FailedCompile = Extract<RecorderCompile, { status: 'failed' }>

/** Summarizes why recorder compilation failed. */
function recorderCompileDetail(compile: FailedCompile): string {
  if (compile.failure === 'source-unwritable')
    return 'its source could not be written'
  if (compile.failure === 'output-not-runnable')
    return '`rustc` exited 0 but left no runnable program'
  if (compile.end.ending === 'timeout')
    return `no answer within ${RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s`
  return `exit code ${compile.end.exit?.code ?? 'none'}`
}

/** Builds the refusal for a failed recorder compilation (`sideEffects: 'none'`). */
function recorderCompileError(
  compile: FailedCompile,
  paths: RustCapturePrivatePaths,
): StudyError {
  const end = 'end' in compile ? compile.end : undefined
  const errLine =
    end?.stderrTail.find((line) => line.trimStart().startsWith('error')) ??
    end?.stderrTail.at(-1)
  const rustcSays = errLine
    ? ` rustc's first error line: ${shortenRustCapturePaths(errLine, paths)}.`
    : ''
  return new StudyError(
    'RUST_BIN_BUILD_FAILED',
    `Codebook could not compile its environment recorder (${recorderCompileDetail(compile)}). The binary did not run.${rustcSays}`,
    undefined,
    undefined,
    undefined,
    {
      reason: 'environment-capture-failed',
      stage: 'environment-capture',
      step: 'recorder-compile',
      sideEffects: 'none',
      cleanupConfirmed: end?.treeEnded ?? true,
    },
  )
}

/** Builds the `artifact-ambiguous` refusal for an unreadable record file or multiple runner invocations. */
function multipleOrUnreadableRecordsError(
  records: RustRunnerRecord[] | undefined,
  cargoLine: string | undefined,
): StudyError {
  const countText = records
    ? `${records.length} times`
    : 'in a way Codebook cannot read'
  return binCaptureFailure(
    {
      reason: 'artifact-ambiguous',
      sentence: `Cargo's runner was invoked ${countText} for one binary.`,
      binRun: records ? 'did-not-run' : 'may-have-run',
    },
    cargoLine,
    { records: records?.length ?? null },
  )
}

/** Asserts Cargo wrote exactly one readable runner record with an absolute working directory. */
function selectSingleBinRecord(
  records: RustRunnerRecord[] | undefined,
  cargoLine: string | undefined,
): RustRunnerRecord {
  if (records?.length === 0)
    throw binCaptureFailure(
      {
        reason: 'workspace-runner',
        sentence:
          "Cargo started the binary through another runner instead of Codebook's recorder.",
        binRun: 'may-have-run',
      },
      cargoLine,
    )
  const record = records?.length === 1 ? records[0] : undefined
  if (!record) throw multipleOrUnreadableRecordsError(records, cargoLine)
  if (!isAbsolute(record.cwd))
    throw binCaptureFailure(
      {
        reason: 'artifact-ambiguous',
        sentence:
          'Cargo reported a non-absolute working directory during environment capture.',
        binRun: 'did-not-run',
      },
      cargoLine,
    )
  return record
}

/** Validates that Cargo invoked Codebook's recorder exactly once for the compiled binary (without forwarding user CLI args). */
async function acceptOneBinRecord(
  records: RustRunnerRecord[] | undefined,
  input: CaptureBinInput,
  cargoLine: string | undefined,
): Promise<RustRunnerRecord> {
  const record = selectSingleBinRecord(records, cargoLine)
  const fit = await classifyRustRunnerArgv(
    record.argv,
    input.executable,
    [],
    record.cwd,
  )
  if (fit === 'wrapped')
    throw binCaptureFailure(
      {
        reason: 'workspace-runner',
        sentence:
          "Cargo wrapped Codebook's recorder inside a custom workspace runner.",
        binRun: 'did-not-run',
      },
      cargoLine,
    )
  if (fit === 'other')
    throw binCaptureFailure(
      {
        reason: 'artifact-ambiguous',
        sentence:
          'Cargo would run a different program or arguments than the compiled Rust binary selected.',
        binRun: 'did-not-run',
      },
      cargoLine,
    )
  return record
}

/** Outcome of attempting to remove the run's verified private capture folder. */
type CaptureFolderRemoveResult =
  | { status: 'removed' }
  | { status: 'ownership-lost'; issue: string }
  | { status: 'failed'; issue: string }

/** Maximum directory nesting deleted inside Codebook's private capture folder (covers flat files plus a leftover `rustc` temp subdir in `TMPDIR`). */
const MAX_CAPTURE_CLEANUP_DEPTH = 4

/** Re-verifies `dirPath` via `lstat` (never following symlinks) against `expectedIdentity`. */
async function verifyCaptureDirIdentity(
  dirPath: string,
  expectedIdentity: DirectoryIdentity,
): Promise<'ok' | 'removed' | CaptureFolderRemoveResult> {
  try {
    const stats = await lstat(dirPath, { bigint: true })
    if (
      !stats.isDirectory() ||
      stats.dev !== expectedIdentity.dev ||
      stats.ino !== expectedIdentity.ino
    )
      return {
        status: 'ownership-lost',
        issue:
          'Codebook could not verify ownership of its private environment capture folder, so it did not remove it.',
      }
    return 'ok'
  } catch (error) {
    const code = systemErrorCode(error)
    if (code === 'ENOENT') return 'removed'
    return {
      status: 'failed',
      issue: `Codebook could not verify its private environment capture folder (${code || 'unknown error'}).`,
    }
  }
}

/** Re-verifies the parent capture directory identity right before unlinking one non-directory child file. */
async function unlinkOwnedCaptureFile(
  parentPath: string,
  parentIdentity: DirectoryIdentity,
  entryPath: string,
): Promise<CaptureFolderRemoveResult | undefined> {
  const parentCheck = await verifyCaptureDirIdentity(parentPath, parentIdentity)
  if (parentCheck === 'removed') return { status: 'removed' }
  if (parentCheck !== 'ok') return parentCheck
  try {
    await unlink(entryPath)
    return undefined
  } catch (error) {
    const code = systemErrorCode(error)
    if (code === 'ENOENT') return undefined
    return {
      status: 'failed',
      issue: `Codebook could not remove its private environment capture folder (${code || 'unknown error'}).`,
    }
  }
}

/** Removes one nested directory inside the capture folder while refusing depth overflow or cross-device mounts. */
async function removeOwnedNestedCaptureDir(
  entryPath: string,
  entryIdentity: DirectoryIdentity,
  parentDev: bigint,
  remainingDepth: number,
): Promise<CaptureFolderRemoveResult | undefined> {
  if (remainingDepth <= 0 || entryIdentity.dev !== parentDev)
    return {
      status: 'ownership-lost',
      issue:
        'Codebook could not verify ownership of a nested directory inside its private environment capture folder, so it did not remove it.',
    }
  const subOutcome = await removeOwnedCaptureSubtree(
    entryPath,
    entryIdentity,
    remainingDepth - 1,
  )
  return subOutcome.status === 'removed' ? undefined : subOutcome
}

/** Removes one entry inside a verified private capture directory without following symlinks or crossing devices. */
async function removeOwnedCaptureEntry(
  parentPath: string,
  parentIdentity: DirectoryIdentity,
  entryName: string,
  remainingDepth: number,
): Promise<CaptureFolderRemoveResult | undefined> {
  const entryPath = join(parentPath, entryName)
  let entryStats: Awaited<ReturnType<typeof lstat>>
  try {
    entryStats = await lstat(entryPath, { bigint: true })
  } catch (error) {
    const code = systemErrorCode(error)
    if (code === 'ENOENT') return undefined
    return {
      status: 'failed',
      issue: `Codebook could not inspect its private environment capture folder (${code || 'unknown error'}).`,
    }
  }
  if (entryStats.isSymbolicLink())
    return {
      status: 'ownership-lost',
      issue:
        'Codebook found an unexpected symbolic link inside its private environment capture folder, so it did not remove it.',
    }
  if (entryStats.isDirectory())
    return removeOwnedNestedCaptureDir(
      entryPath,
      { dev: entryStats.dev, ino: entryStats.ino },
      parentIdentity.dev,
      remainingDepth,
    )
  return unlinkOwnedCaptureFile(parentPath, parentIdentity, entryPath)
}

/** Reads entries of one capture directory, mapping `ENOENT` to `{ status: 'removed' }`. */
async function listOwnedCaptureEntries(
  dirPath: string,
): Promise<{ entries: string[] } | CaptureFolderRemoveResult> {
  try {
    return { entries: await readdir(dirPath) }
  } catch (error) {
    const code = systemErrorCode(error)
    if (code === 'ENOENT') return { status: 'removed' }
    return {
      status: 'failed',
      issue: `Codebook could not read its private environment capture folder (${code || 'unknown error'}).`,
    }
  }
}

/** Verifies identity one last time and removes the now-empty capture directory via non-recursive `rmdir`. */
async function rmdirOwnedCaptureDir(
  dirPath: string,
  expectedIdentity: DirectoryIdentity,
): Promise<CaptureFolderRemoveResult> {
  const finalCheck = await verifyCaptureDirIdentity(dirPath, expectedIdentity)
  if (finalCheck === 'removed') return { status: 'removed' }
  if (finalCheck !== 'ok') return finalCheck
  try {
    await rmdir(dirPath)
    return { status: 'removed' }
  } catch (error) {
    const code = systemErrorCode(error)
    if (code === 'ENOENT') return { status: 'removed' }
    return {
      status: 'failed',
      issue: `Codebook could not remove its private environment capture folder (${code || 'unknown error'}).`,
    }
  }
}

/** Recursively empties and removes one verified capture directory using `lstat`, `unlink`, and `rmdir` only (never `rm({ recursive: true })`). */
async function removeOwnedCaptureSubtree(
  dirPath: string,
  expectedIdentity: DirectoryIdentity,
  remainingDepth: number,
): Promise<CaptureFolderRemoveResult> {
  const initialCheck = await verifyCaptureDirIdentity(dirPath, expectedIdentity)
  if (initialCheck === 'removed') return { status: 'removed' }
  if (initialCheck !== 'ok') return initialCheck
  const listed = await listOwnedCaptureEntries(dirPath)
  if ('status' in listed) return listed
  for (const name of listed.entries) {
    const entryProblem = await removeOwnedCaptureEntry(
      dirPath,
      expectedIdentity,
      name,
      remainingDepth,
    )
    if (entryProblem) return entryProblem
  }
  return rmdirOwnedCaptureDir(dirPath, expectedIdentity)
}

/** Verifies `folder` still holds the exact `{ dev, ino }` real directory created by `mkdtemp` before removing it without recursive `rm` or symlink traversal. */
function removePrivateCaptureFolder(
  folder: string,
  expectedIdentity: DirectoryIdentity,
): Promise<CaptureFolderRemoveResult> {
  return removeOwnedCaptureSubtree(
    folder,
    expectedIdentity,
    MAX_CAPTURE_CLEANUP_DEPTH,
  )
}

/** Creates the private capture folder inside Cargo's target directory and records its `{ dev, ino }` identity immediately via `lstat`. */
async function createBinCaptureFolder(
  targetDirectory: string,
): Promise<{ folder: string; identity: DirectoryIdentity }> {
  try {
    const folder = await mkdtemp(join(targetDirectory, CAPTURE_FOLDER_PREFIX))
    const stats = await lstat(folder, { bigint: true })
    if (!stats.isDirectory()) throw new Error('not a directory')
    return { folder, identity: { dev: stats.dev, ino: stats.ino } }
  } catch (error) {
    const code = systemErrorCode(error)
    throw new StudyError(
      'RUST_BIN_BUILD_FAILED',
      `Codebook could not create its private environment capture folder in Cargo's target directory (${code || 'unknown error'}). The binary did not run.`,
      undefined,
      undefined,
      undefined,
      {
        reason: 'environment-capture-failed',
        stage: 'environment-capture',
        step: 'private-folder',
        sideEffects: 'none',
      },
    )
  }
}

/** Compiles Codebook's environment recorder inside `folder`, throwing structured cancellation or compile refusals. */
async function compileBinRecorder(
  input: CaptureBinInput,
  folder: string,
  paths: RustCapturePrivatePaths,
  deps: CaptureRustBinEnvironmentDependencies,
): Promise<string> {
  const compile = await compileRustEnvironmentRecorder(
    {
      rustcExecutable: input.rustcExecutable,
      workspace: input.plan.cargoRoot,
      folder,
      signal: input.signal,
    },
    deps,
  )
  if (compile.status === 'cancelled')
    throw new StudyError(
      'RUST_BIN_BUILD_FAILED',
      'Reading the Rust binary environment was cancelled.',
      undefined,
      undefined,
      undefined,
      {
        reason: 'cancelled',
        sideEffects: 'none',
        cleanupConfirmed: compile.end.treeEnded,
      },
    )
  if (compile.status === 'failed') throw recorderCompileError(compile, paths)
  return compile.recorder
}

/** Reads and parses the private runner record file within {@link RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES}. */
async function readBinRecordFile(
  recordHandle: FileHandle,
): Promise<RustRunnerRecord[] | undefined> {
  const { size } = await recordHandle.stat()
  if (size > RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES) return undefined
  const bytes = await readUpToLimit(
    recordHandle,
    size,
    RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES,
  )
  return bytes && parseRustRunnerRecords(bytes)
}

/** Runs `cargo run` with Codebook's recorder configured on `target.<hostTriple>.runner` and validates its single record. */
async function recordCargoBinRun(
  input: CaptureBinInput,
  files: { recorder: string; recordPath: string; recordHandle: FileHandle },
  paths: RustCapturePrivatePaths,
  deps: CaptureRustBinEnvironmentDependencies,
): Promise<RustRunnerRecord> {
  const runner = JSON.stringify([files.recorder, files.recordPath])
  // Configure both exact `target.<hostTriple>.runner` (host specificity, zero recompile on `target/debug/`) and `target."cfg(all())".runner` (catches any racing target change so the binary never runs outside Codebook's recorder); keep user CLI args out of `cargo run` argv and the temp record file.
  const runnerKey = `target.${input.plan.hostTriple}.runner`
  const end = await runRustCommand({
    executable: input.cargoExecutable,
    arguments: [
      'run',
      ...input.selectionArgs,
      '--config',
      `${runnerKey}=${runner}`,
      '--config',
      `${CATCH_ALL_RUNNER_KEY}=${runner}`,
      '--',
    ],
    cwd: input.plan.cargoRoot,
    environment: buildRustEnvironment(deps.env ?? process.env),
    timeoutMs: RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
    signal: input.signal,
    maxLineBytes: RUST_TEST_ENVIRONMENT_CAPTURE_MAX_LINE_BYTES,
    maxStdoutBytes: RUST_TEST_ENVIRONMENT_CAPTURE_MAX_STDOUT_BYTES,
    onStdoutLine: () => undefined,
    spawner: deps.spawner,
    clock: deps.clock,
  })
  const records = await readBinRecordFile(files.recordHandle)
  if (end.ending === 'cancelled') {
    const sideEffects =
      records?.length || cargoNeverStartedRustRecorder(end, files.recorder)
        ? 'none'
        : 'unknown'
    throw new StudyError(
      'RUST_BIN_BUILD_FAILED',
      'Reading the Rust binary environment was cancelled.',
      undefined,
      undefined,
      undefined,
      {
        reason: 'cancelled',
        sideEffects,
        cleanupConfirmed: end.treeEnded,
      },
    )
  }
  const cargoLine = lastRustCaptureErrorLine(end, paths)
  assertBinCaptureExited(end, records, files.recorder, cargoLine)
  return acceptOneBinRecord(records, input, cargoLine)
}

/**
 * Captures the exact runtime environment Cargo provides to `cargo run` for the compiled Rust binary, executing ONLY Codebook's compiled recorder and never the binary itself.
 *
 * Why it exists: runs `cargo run` in `plan.cargoRoot` (matching `cargo metadata` and `cargo build` so the exact same `.cargo/config.toml` hierarchy applies) using `--config target.<hostTriple>.runner=[<recorder>,<recordPath>]`, resolves relative `argv[0]` against `record.cwd`, preserves `DYLD_FALLBACK_LIBRARY_PATH` under macOS SIP, and tracks private-folder cleanup explicitly.
 * Called by {@link buildAndVerifyRustBinBinary}.
 *
 * @param input - Cargo/rustc executables, sealed plan, build selection args, canonical binary path, and abort signal.
 * @param deps - Injectable spawner/clock/env for unit tests.
 * @returns Captured environment plus explicit private-folder cleanup status and retry callback.
 * @example
 * const captured = await captureRustBinEnvironment({ cargoExecutable, rustcExecutable, plan, selectionArgs, executable, signal })
 */
export async function captureRustBinEnvironment(
  input: CaptureBinInput,
  deps: CaptureRustBinEnvironmentDependencies = {},
): Promise<RustBinCapturedEnvironment> {
  const { folder, identity } = await createBinCaptureFolder(
    input.plan.targetDirectory,
  )
  const folderState: {
    handle: FileHandle | undefined
    removed: boolean
    ownershipLost: boolean
    lastIssue: string | undefined
    inFlight: Promise<boolean> | undefined
  } = {
    handle: undefined,
    removed: false,
    ownershipLost: false,
    lastIssue: undefined,
    inFlight: undefined,
  }
  const closeRecordHandle = async (): Promise<void> => {
    const openHandle = folderState.handle
    folderState.handle = undefined
    if (openHandle) await openHandle.close().catch(() => undefined)
  }
  const runSerializedCleanup = async (): Promise<boolean> => {
    await closeRecordHandle()
    const outcome = await removePrivateCaptureFolder(folder, identity)
    if (outcome.status === 'removed') {
      folderState.removed = true
      folderState.lastIssue = undefined
      return true
    }
    folderState.lastIssue = outcome.issue
    if (outcome.status === 'ownership-lost') folderState.ownershipLost = true
    return false
  }
  const retryCleanup = async (): Promise<boolean> => {
    if (folderState.removed) {
      await closeRecordHandle()
      return true
    }
    if (folderState.ownershipLost) return false
    if (folderState.inFlight) return folderState.inFlight
    const attempt = runSerializedCleanup().finally(() => {
      if (folderState.inFlight === attempt) folderState.inFlight = undefined
    })
    folderState.inFlight = attempt
    return attempt
  }
  input.onCaptureFolderCreated?.(retryCleanup)
  try {
    const recordPath = join(folder, 'record')
    const recordHandle = await open(recordPath, 'wx+', 0o600)
    // If stop cleanup already started or removed the folder while `open()` awaited, close the late handle immediately so no FD leaks.
    if (folderState.removed || folderState.inFlight) {
      await recordHandle.close().catch(() => undefined)
      throw new StudyError(
        'RUST_BIN_BUILD_FAILED',
        'The Rust binary run was stopped during environment capture. The binary did not run.',
        undefined,
        undefined,
        undefined,
        {
          reason: 'environment-capture-failed',
          stage: 'environment-capture',
          step: 'private-folder',
          sideEffects: 'none',
        },
      )
    }
    folderState.handle = recordHandle
    const canonicalFolder = await realpath(folder).catch(() => folder)
    const paths: RustCapturePrivatePaths = {
      workspace: input.plan.workspace,
      folders: [folder, canonicalFolder],
    }
    const recorder = await compileBinRecorder(input, folder, paths, deps)
    // Re-check Cargo config immediately after recorder compilation so a config edit during `rustc` cannot select another runner or target.
    await assertSafeRustBinCargoConfig(
      input.plan.cargoRoot,
      input.plan.hostTriple,
      {
        env: deps.env,
        homeDirectory: deps.homeDirectory,
        stage: 'post-build',
      },
    )
    // The last look before Cargo reads the manifests again: `cargo run` would rebuild, and run the build scripts of, a project that changed since the learner agreed.
    await assertCargoFolderUnchanged(
      input.plan.workspace,
      input.plan.cargoFolderSeal,
      'post-build',
    )
    const accepted = await recordCargoBinRun(
      input,
      { recorder, recordPath, recordHandle },
      paths,
      deps,
    )
    await retryCleanup()
    return {
      environment: accepted.environment,
      ...(folderState.lastIssue ? { cleanupIssue: folderState.lastIssue } : {}),
      retryCleanup,
    }
  } catch (error) {
    await closeRecordHandle()
    if (!folderState.removed) await retryCleanup()
    throw error
  }
}
