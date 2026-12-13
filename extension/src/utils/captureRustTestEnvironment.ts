import { mkdtemp, open, realpath, rm, type FileHandle } from 'node:fs/promises'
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
import {
  compileRustEnvironmentRecorder,
  type RecorderCompile,
} from './compileRustEnvironmentRecorder'
import type { RustTestExecutionPlan } from './planRustTestExecution'
import { readUpToLimit } from './readUpToLimit'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'
import { rustTestHarnessArguments } from './rustTestHarnessArguments'
import { systemErrorCode } from './systemErrorCode'

/** What a quoted Cargo or rustc line says in place of the capture's private folder. */
const PRIVATE_FOLDER_WORDS = '<private folder>'

/** The name start of the capture's private folder in Cargo's target directory: a hidden name no folder of Cargo's own layout uses. */
const CAPTURE_FOLDER_PREFIX = '.codebook-rust-environment-'

/** Decodes one record field; a field whose bytes are not UTF-8 throws instead of turning into replacement characters, and a leading byte order mark stays part of the value. */
const UTF8_FIELD_DECODER = new TextDecoder('utf-8', {
  fatal: true,
  ignoreBOM: true,
})

/**
 * The Cargo configuration key of Codebook's runner: a `cfg` that holds for every target, so no project runner is ever silently replaced (measured with Cargo 1.100).
 * A project runner under `[target.<host triple>]` takes precedence, so Cargo exits 0 with no record (the project's runner ran the test); one under another `[target.'cfg(…)']` makes Cargo refuse the two before anything runs; one for another target leaves Codebook's runner in place.
 */
const CAPTURE_RUNNER_KEY = "target.'cfg(all())'.runner"

/**
 * What Cargo prints when it refuses to combine a project's own runner with Codebook's before anything runs (measured with Cargo 1.100): two matching `cfg` runners, or a string runner under Codebook's key that cannot merge with its array.
 */
const RUNNER_CONFLICTS = [
  "several matching instances of `target.'cfg(..)'.runner`",
  'failed to merge config value',
]

/** How the debugger starts the test so it sees what `cargo test` gives it. */
export type RustTestLaunchEnvironment = {
  /** The test process's environment as Cargo sets it: Codebook's allowlist plus Cargo's own variables (`CARGO_MANIFEST_DIR`, `CARGO_PKG_*`, the dynamic library path, `DYLD_FALLBACK_LIBRARY_PATH` on macOS) and the repository's `[env]`. Given only to the test's own processes (its `--list` and the DAP `launch`); `lldb-dap` itself never gets it. */
  environment: Record<string, string>
  /** The folder Cargo starts the test in, as the test reads it (physical path). */
  cwd: string
}

/** Dependencies injectable into {@link captureRustTestEnvironment}. */
type CaptureRustEnvironmentDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
}

/** What one capture needs: Cargo and rustc, the sealed plan, the build's own selection and the binary the build selected. */
type CaptureInput = {
  cargoExecutable: string
  /** The absolute `rustc` path the toolchain probe kept ({@link probeRustToolchain}), which compiles the recorder in the repository's folder. */
  rustcExecutable: string
  plan: RustTestExecutionPlan
  /** The `cargo test` selection the build ran ({@link cargoTestSelectionArgs}), passed again unchanged so Cargo finds the binary fresh. */
  selectionArgs: readonly string[]
  /** Canonical path of the test binary the build selected. */
  executable: string
  signal: AbortSignal
}

/** One invocation of the runner as its record says it: the working folder, the argument vector after the recorder's own, and the environment. */
type RunnerRecord = {
  cwd: string
  argv: string[]
  environment: Record<string, string>
}

/** The private paths a quoted Cargo or rustc line may name: the repository's folder, and the capture's private folder as created and as its canonical path (they differ where Cargo's target directory is reached through a link, such as `/var/…` and `/private/var/…` on macOS). */
type PrivatePaths = {
  workspace: string
  folders: readonly string[]
}

/**
 * A Cargo or rustc line as a sentence may show it: the capture's private folder reads `<private folder>` and the repository's own path `.`, so the sentence names no private absolute path the run does not already show.
 * @example shortenPrivatePaths('error: failed in /repo/.cargo/config.toml', { workspace: '/repo', folders: [] }) // => 'error: failed in ./.cargo/config.toml'
 * @example shortenPrivatePaths('error: /private/var/t/.codebook-rust-environment-x/a.o', { workspace: '/repo', folders: ['/var/t/.codebook-rust-environment-x', '/private/var/t/.codebook-rust-environment-x'] }) // => 'error: <private folder>/a.o'
 */
function shortenPrivatePaths(line: string, paths: PrivatePaths): string {
  let shortened = line.trim()
  // The longer spelling of the private folder first, so it is replaced whole: the canonical `/private/var/…` holds the created `/var/…`.
  const folders = [...paths.folders].sort(
    (left, right) => right.length - left.length,
  )
  // The private folder before the repository's path: it lies inside Cargo's target directory, usually inside the repository, so it is the longer path.
  for (const folder of folders)
    shortened = shortened.replaceAll(folder, PRIVATE_FOLDER_WORDS)
  return shortened.replaceAll(paths.workspace, '.')
}

/**
 * Cargo's last stderr line, shortened ({@link shortenPrivatePaths}).
 * @example lastCargoLine({ stderrTail: ['error: failed in /repo/.cargo/config.toml'], … }, paths) // => 'error: failed in ./.cargo/config.toml'
 */
function lastCargoLine(
  end: RustCommandEnd,
  paths: PrivatePaths,
): string | undefined {
  const line = end.stderrTail.at(-1)
  return line === undefined ? undefined : shortenPrivatePaths(line, paths)
}

/**
 * What a capture refusal says about the test: Codebook's runner records and executes nothing, so the test did not run only where Cargo started that runner (a record exists), said it could not start it at all, or refused before anything ran; where Cargo started no recorder and says nothing of it, another runner may have run the test.
 */
type TestRunClaim = 'did-not-run' | 'may-have-run'

/** The sentence of each {@link TestRunClaim}. */
const TEST_RUN_SENTENCES: Record<TestRunClaim, string> = {
  'did-not-run': 'The test did not run.',
  'may-have-run':
    "The test may have run once, outside Codebook's debugger, through another runner.",
}

/**
 * Builds a `RUST_TEST_BUILD_FAILED` of the capture with its reason, the sentence, what is known about the test running, Cargo's last line and what to do.
 * Called by every refusal of the capture.
 * @param refusal - The reason word, the sentence of what happened, and the {@link TestRunClaim}.
 * @param cargoLine - Cargo's last stderr line, or `undefined` when Cargo wrote none.
 * @param details - More details beside `reason` and `stage`.
 * @returns The error.
 * @example captureFailure({ reason: 'artifact-ambiguous', sentence: 'Cargo ran two binaries.', testRun: 'did-not-run' }, undefined).message // => 'Cargo ran two binaries. The test did not run. Run `cargo test` for this test once …'
 */
function captureFailure(
  refusal: {
    reason:
      'environment-capture-failed' | 'artifact-ambiguous' | 'workspace-runner'
    sentence: string
    testRun: TestRunClaim
  },
  cargoLine: string | undefined,
  details: Record<string, unknown> = {},
): StudyError {
  const cargoSays = cargoLine ? ` Cargo's last line: ${cargoLine}` : ''
  // A workspace runner is no failure a retry fixes, so it gets no rerun advice.
  const next =
    refusal.reason === 'workspace-runner'
      ? ''
      : " Run `cargo test` for this test once in the repository's terminal to read Cargo's whole message, then start the run again."
  return new StudyError(
    'RUST_TEST_BUILD_FAILED',
    `${refusal.sentence} ${TEST_RUN_SENTENCES[refusal.testRun]}${cargoSays}${next}`,
    undefined,
    undefined,
    undefined,
    { reason: refusal.reason, stage: 'environment-capture', ...details },
  )
}

/** What every workspace-runner refusal starts with: the workspace's own runner, which this version does not run. */
const WORKSPACE_RUNNER_SENTENCE =
  'This workspace sets its own Cargo test runner (`runner` under `[target]` in its Cargo configuration), which this version of Codebook does not run'

/**
 * The refusal of a workspace whose own runner Cargo would combine with Codebook's: Cargo refused the two before anything ran, or started Codebook's runner wrapped in the workspace's command.
 * @param cargoLine - Cargo's last stderr line, for the sentence.
 * @returns `RUST_TEST_BUILD_FAILED` with `reason: 'workspace-runner'`; the test did not run.
 * @example workspaceRunnerRefusal(undefined).details // => { reason: 'workspace-runner', stage: 'environment-capture' }
 */
function workspaceRunnerRefusal(cargoLine: string | undefined): StudyError {
  return captureFailure(
    {
      reason: 'workspace-runner',
      sentence: `${WORKSPACE_RUNNER_SENTENCE}.`,
      testRun: 'did-not-run',
    },
    cargoLine,
  )
}

/**
 * The refusal of a capture whose `cargo test` exited cleanly with no record: Cargo started the test through the workspace's own runner instead of Codebook's recorder (a runner under `[target.<host triple>]` takes precedence over Codebook's `cfg` key).
 * @param cargoLine - Cargo's last stderr line, for the sentence.
 * @returns `RUST_TEST_BUILD_FAILED` with `reason: 'workspace-runner'`; the test may have run.
 * @example workspaceRunnerRanTest(undefined).message // => "This workspace sets its own Cargo test runner …, and Cargo started the test through it instead of Codebook's recorder. The test may have run once, …"
 */
function workspaceRunnerRanTest(cargoLine: string | undefined): StudyError {
  return captureFailure(
    {
      reason: 'workspace-runner',
      sentence: `${WORKSPACE_RUNNER_SENTENCE}, and Cargo started the test through it instead of Codebook's recorder.`,
      testRun: 'may-have-run',
    },
    cargoLine,
  )
}

/**
 * Says whether Cargo reports that it could not start Codebook's recorder at all: its `could not execute process `<recorder> …` (never executed)` line, which it writes when the system refuses to start the runner (a folder mounted `noexec`, a program that is gone).
 * Cargo runs the capture's one test binary and stops at its first failure, so nothing of the test ran then. A line about another program, such as a workspace runner Cargo put in front of Codebook's, proves nothing about the test and reads `false`.
 * Called by {@link assertCaptureExited}.
 * @param end - How the capture's `cargo test` ended.
 * @param recorder - The recorder's path as Codebook named it to Cargo.
 * @returns `true` only for that line about the recorder.
 * @example cargoCouldNotStartRecorder({ stderrTail: ['could not execute process `/repo/target/.codebook-rust-environment-x/codebook-rust-recorder /repo/target/.codebook-rust-environment-x/record /repo/target/debug/deps/t` (never executed)'], … }, '/repo/target/.codebook-rust-environment-x/codebook-rust-recorder') // => true
 */
function cargoCouldNotStartRecorder(
  end: RustCommandEnd,
  recorder: string,
): boolean {
  const command = `could not execute process \`${recorder} `
  return end.stderrTail.some(
    (line) =>
      line.includes(command) && line.trimEnd().endsWith('(never executed)'),
  )
}

/**
 * The first sentence of a capture whose `cargo test` failed: Cargo could not start Codebook's recorder, or could not report the environment for another reason, with how the command ended.
 * Called by {@link assertCaptureExited}.
 * @example failedCaptureSentence(end, true) // => "`cargo test` could not start Codebook's environment recorder in place of the test, so it could not report the environment Cargo gives the test (exit code 101)."
 */
function failedCaptureSentence(
  end: RustCommandEnd,
  recorderNeverStarted: boolean,
): string {
  const outcome = captureStepOutcome(end)
  return recorderNeverStarted
    ? `\`cargo test\` could not start Codebook's environment recorder in place of the test, so it could not report the environment Cargo gives the test (${outcome}).`
    : `\`cargo test\` could not report the environment Cargo gives the test (${outcome}).`
}

/**
 * Throws unless the capture's `cargo test` exited cleanly: a cancellation as `cancelled`, Cargo's refusal to combine a project's runner with Codebook's as `workspace-runner`, anything else as `environment-capture-failed` naming Cargo's last stderr line and whether the test may have run.
 * @param end - How the command ended.
 * @param records - The records Codebook's runner wrote, or `undefined` for a record file that is no complete record.
 * @param recorder - The recorder's path as Codebook named it to Cargo.
 * @param cargoLine - Cargo's last stderr line, shortened.
 * @throws `RUST_TEST_BUILD_FAILED` with `reason: 'workspace-runner'` or `'environment-capture-failed'`.
 * @example assertCaptureExited(end, [], recorder, 'error: test failed') // throws environment-capture-failed for exit code 101
 */
function assertCaptureExited(
  end: RustCommandEnd,
  records: RunnerRecord[] | undefined,
  recorder: string,
  cargoLine: string | undefined,
): void {
  if (end.ending === 'exited' && end.exit?.code === 0 && end.treeEnded) return
  const conflicts = RUNNER_CONFLICTS.some((conflict) =>
    end.stderrTail.some((line) => line.includes(conflict)),
  )
  if (conflicts) throw workspaceRunnerRefusal(cargoLine)
  const recorderNeverStarted = cargoCouldNotStartRecorder(end, recorder)
  throw captureFailure(
    {
      reason: 'environment-capture-failed',
      sentence: failedCaptureSentence(end, recorderNeverStarted),
      // Only a record, or Cargo's word that it never started the recorder, proves the test did not run: Codebook's runner runs nothing.
      testRun:
        records?.length || recorderNeverStarted
          ? 'did-not-run'
          : 'may-have-run',
    },
    cargoLine,
    { ending: end.ending, cleanupConfirmed: end.treeEnded },
  )
}

/**
 * The refusal of a capture the run's stop cancelled, during the recorder's compile or during Cargo's run of it.
 * @param end - How the command ended.
 * @returns `RUST_TEST_BUILD_FAILED` with `reason: 'cancelled'` and whether the command's tree is gone.
 * @example captureCancelled(end).details // => { reason: 'cancelled', cleanupConfirmed: true }
 */
function captureCancelled(end: RustCommandEnd): StudyError {
  return new StudyError(
    'RUST_TEST_BUILD_FAILED',
    'Reading the Rust test environment was cancelled.',
    undefined,
    undefined,
    undefined,
    { reason: 'cancelled', cleanupConfirmed: end.treeEnded },
  )
}

/** A recorder compile that left no recorder. */
type FailedRecorderCompile = Extract<RecorderCompile, { status: 'failed' }>

/** What the compile refusal says Codebook ran, with no private path: the program, its command and its purpose. */
const RECORDER_COMPILE_SENTENCE =
  "Codebook compiles that small program for each run with the probed `rustc`, run in the repository's folder (`rustc --edition 2021 -o <private folder>/codebook-rust-recorder <private folder>/codebook-rust-recorder.rs`), and Cargo starts it in place of the test to record the environment Cargo gives the test."

/**
 * Says how a recorder compile that left no recorder ended, for the parenthesis of its refusal.
 * Called by {@link recorderCompileRefusal}.
 * @param compile - The failed compile.
 * @returns A short clause, such as `exit code 1` or `no answer within 30 s`.
 * @example recorderCompileOutcome({ status: 'failed', failure: 'source-unwritable' }) // => 'its source could not be written to its private folder'
 */
function recorderCompileOutcome(compile: FailedRecorderCompile): string {
  if (compile.failure === 'source-unwritable')
    return 'its source could not be written to its private folder'
  if (compile.failure === 'output-not-runnable')
    return '`rustc` exited 0 but left no runnable program'
  return compilerEnding(compile.end)
}

/**
 * Says how a `rustc` that did not exit cleanly ended: a timeout, more output than Codebook reads, a signal or an exit code, and whether a process it started was still running.
 * Called by {@link recorderCompileOutcome}.
 * @param end - How `rustc` ended.
 * @returns The clause.
 * @example compilerEnding({ ending: 'exited', exit: { code: 1, signal: null }, treeEnded: true, stderrTail: [] }) // => 'exit code 1'
 */
function compilerEnding(end: RustCommandEnd): string {
  const leftover = end.treeEnded
    ? ''
    : ', and a process it started was still running'
  if (end.ending === 'timeout')
    return `no answer within ${RUST_TEST_RECORDER_COMPILE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s${leftover}`
  if (end.ending === 'stdout-limit')
    return `more output than Codebook reads${leftover}`
  if (end.exit?.signal) return `ended by ${end.exit.signal}${leftover}`
  return `exit code ${end.exit?.code ?? 'none'}${leftover}`
}

/**
 * The line of rustc's stderr that names why the compile failed: the first retained line that starts with `error` (later lines repeat it, ending with `aborting due to …`), else the last line.
 * @param end - How `rustc` ended.
 * @returns The line, or `undefined` when rustc wrote no stderr.
 * @example rustcErrorLine({ stderrTail: ['error: linker `cc` not found', 'error: aborting due to 1 previous error'], … }) // => 'error: linker `cc` not found'
 */
function rustcErrorLine(end: RustCommandEnd): string | undefined {
  return (
    end.stderrTail.find((line) => line.trimStart().startsWith('error')) ??
    end.stderrTail.at(-1)
  )
}

/**
 * The refusal of a run whose recorder could not be compiled: nothing of the test ran and Cargo was not started for it.
 * Called by {@link compileRecorder}.
 * @param compile - The failed compile.
 * @param paths - The private paths to shorten in rustc's line.
 * @returns `RUST_TEST_BUILD_FAILED` with `reason: 'environment-capture-failed'`, `step: 'recorder-compile'`, the failure and whether rustc's tree is gone.
 * @example recorderCompileRefusal({ status: 'failed', failure: 'compiler-ended', end }, paths).message // => 'Codebook could not compile its environment recorder (exit code 1). … The test did not run. rustc's first error line: error: linker `cc` not found. Run `rustc --version` …'
 */
function recorderCompileRefusal(
  compile: FailedRecorderCompile,
  paths: PrivatePaths,
): StudyError {
  const end = 'end' in compile ? compile.end : undefined
  const line = end && rustcErrorLine(end)
  const rustcSays = line
    ? ` rustc's first error line: ${shortenPrivatePaths(line, paths)}.`
    : ''
  return new StudyError(
    'RUST_TEST_BUILD_FAILED',
    `Codebook could not compile its environment recorder (${recorderCompileOutcome(compile)}). ${RECORDER_COMPILE_SENTENCE} ${TEST_RUN_SENTENCES['did-not-run']}${rustcSays} Run \`rustc --version\` in the repository's terminal to check that its toolchain works, then start the run again.`,
    undefined,
    undefined,
    undefined,
    {
      reason: 'environment-capture-failed',
      stage: 'environment-capture',
      step: 'recorder-compile',
      failure: compile.failure,
      cleanupConfirmed: end?.treeEnded ?? true,
    },
  )
}

/**
 * Compiles the recorder into the private folder and gives its path, or refuses the run before Cargo starts.
 * Called by {@link captureRustTestEnvironment} after the record file exists.
 * @param input - The capture's input (rustc, plan, signal).
 * @param folder - The private folder.
 * @param paths - The private paths to shorten in rustc's line.
 * @param deps - Injectable spawner, clock and editor environment.
 * @returns The recorder's path.
 * @throws `RUST_TEST_BUILD_FAILED` with `reason: 'cancelled'` or `'environment-capture-failed'` (`step: 'recorder-compile'`).
 * @example await compileRecorder(input, '/repo/target/.codebook-rust-environment-x', paths, deps) // => '/repo/target/.codebook-rust-environment-x/codebook-rust-recorder'
 */
async function compileRecorder(
  input: CaptureInput,
  folder: string,
  paths: PrivatePaths,
  deps: CaptureRustEnvironmentDependencies,
): Promise<string> {
  const compile = await compileRustEnvironmentRecorder(
    {
      rustcExecutable: input.rustcExecutable,
      workspace: input.plan.workspace,
      folder,
      signal: input.signal,
    },
    deps,
  )
  if (compile.status === 'cancelled') throw captureCancelled(compile.end)
  if (compile.status === 'failed') throw recorderCompileRefusal(compile, paths)
  return compile.recorder
}

/**
 * Says how a capture command that failed ended, for the parenthesis of its `environment-capture-failed` sentence.
 * Called by {@link assertCaptureExited}.
 * @param end - How the command ended.
 * @returns
 * - `exit code <n>` (`exit code none` without a code) for a command that exited
 * - `no answer within <s> s` for a command that timed out
 * - the ending's own word otherwise, such as `stdout-limit`
 * @example captureStepOutcome({ ending: 'exited', exit: { code: 101 }, treeEnded: true, stderrTail: [] }) // => 'exit code 101'
 */
function captureStepOutcome(end: RustCommandEnd): string {
  if (end.ending === 'exited') return `exit code ${end.exit?.code ?? 'none'}`
  if (end.ending === 'timeout')
    return `no answer within ${RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s`
  return end.ending
}

/**
 * Decodes one record field, or gives `undefined` for bytes that are not UTF-8: such a field cannot travel in the debugger's JSON launch request, and replacement characters would hand the test another value.
 * @example decodeUtf8Field(Buffer.from([0xff])) // => undefined
 */
function decodeUtf8Field(bytes: Uint8Array): string | undefined {
  try {
    return UTF8_FIELD_DECODER.decode(bytes)
  } catch {
    return undefined
  }
}

/**
 * Splits a record file into its NUL-terminated fields, each decoded ({@link decodeUtf8Field}: `undefined` for a field that is not UTF-8).
 * Called by {@link parseRunnerRecords} once it checked that the file ends with a NUL.
 * @example splitNulFields(Buffer.from('a\0b c\0')) // => ['a', 'b c']
 */
function splitNulFields(bytes: Buffer): Array<string | undefined> {
  const fields: Array<string | undefined> = []
  let start = 0
  // Every field ends with a NUL, the last one included.
  for (let end = bytes.indexOf(0); end !== -1; end = bytes.indexOf(0, start)) {
    fields.push(decodeUtf8Field(bytes.subarray(start, end)))
    start = end + 1
  }
  return fields
}

/**
 * Reads a record's argument count: ASCII digits only, as the recorder writes it.
 * @example decimalCount('2') // => 2
 * @example decimalCount(' 2') // => undefined
 */
function decimalCount(field: string | undefined): number | undefined {
  if (field === undefined || !/^\d+$/.test(field)) return undefined
  const count = Number(field)
  return Number.isSafeInteger(count) ? count : undefined
}

/**
 * Reads a record's arguments: exactly `count` fields, each UTF-8.
 * Called by {@link readRunnerRecord}.
 * @returns The arguments, or `undefined` when fewer fields remain or one is not UTF-8.
 * @example readRunnerArguments(['record', '/repo', '1', '/bin/t', 'end'], 3, 1) // => ['/bin/t']
 */
function readRunnerArguments(
  fields: ReadonlyArray<string | undefined>,
  from: number,
  count: number,
): string[] | undefined {
  const argv = fields.slice(from, from + count)
  if (argv.length !== count) return undefined
  if (!argv.every((field): field is string => field !== undefined))
    return undefined
  return argv
}

/**
 * Reads one runner record from its fields, starting at its `record` marker.
 * @param fields - Every field of the record file, `undefined` where a field is not UTF-8.
 * @param start - Where the record's `record` marker is.
 * @returns The record and where the next one starts, or `undefined` when the fields are no complete record (a missing marker, a count that is not digits, too few arguments, or a working folder or argument that is not UTF-8).
 * @example readRunnerRecord(['record', '/repo', '1', '/bin/t', 'A=1', 'SHLVL=1', 'end'], 0) // => { record: { cwd: '/repo', argv: ['/bin/t'], environment: { A: '1', SHLVL: '1' } }, next: 7 }
 */
function readRunnerRecord(
  fields: ReadonlyArray<string | undefined>,
  start: number,
): { record: RunnerRecord; next: number } | undefined {
  const cwd = fields[start + 1]
  const count = decimalCount(fields[start + 2])
  if (fields[start] !== 'record' || cwd === undefined || count === undefined)
    return undefined
  const argv = readRunnerArguments(fields, start + 3, count)
  if (!argv) return undefined
  const { environment, stopIndex } = readRunnerEnvironment(
    fields,
    start + 3 + count,
  )
  if (fields[stopIndex] !== 'end') return undefined
  return { record: { cwd, argv, environment }, next: stopIndex + 1 }
}

/**
 * Reads the environment entries of one runner record: every variable the recorder received, as Cargo gave it.
 * Called by {@link readRunnerRecord} once the record's arguments are read.
 * @param fields - Every field of the record file, `undefined` where a field is not UTF-8.
 * @param from - Where the record's first environment entry is.
 * @returns The environment and the index the reading stopped at: the record's `end` marker, or the fields' length when the marker is missing. An entry that is not UTF-8 is left out (the debugger's JSON launch request cannot carry it), and so is one with no `=` after its first character, which names no variable.
 * @example readRunnerEnvironment(['record', '/repo', '0', 'A=1', 'SHLVL=1', 'end'], 3) // => { environment: { A: '1', SHLVL: '1' }, stopIndex: 5 }
 */
function readRunnerEnvironment(
  fields: ReadonlyArray<string | undefined>,
  from: number,
): { environment: Record<string, string>; stopIndex: number } {
  const entries: Array<[string, string]> = []
  let cursor = from
  // Every environment entry holds a `=`; the `end` marker holds none.
  for (; cursor < fields.length && fields[cursor] !== 'end'; cursor++) {
    const entry = fields[cursor] ?? ''
    const separator = entry.indexOf('=')
    if (separator > 0)
      entries.push([entry.slice(0, separator), entry.slice(separator + 1)])
  }
  // `Object.fromEntries` keeps a variable named `__proto__` as a variable, where an assignment would set the object's prototype.
  return { environment: Object.fromEntries(entries), stopIndex: cursor }
}

/**
 * Reads every record the recorder appended to the record file.
 * @returns The records in order, or `undefined` when the file holds something that is no complete record (its last byte is no NUL, or a record is incomplete).
 * @example parseRunnerRecords(Buffer.from('record\0/repo\0' + '1\0/bin/t\0A=1\0end\0')) // => [{ cwd: '/repo', argv: ['/bin/t'], environment: { A: '1' } }]
 */
function parseRunnerRecords(bytes: Buffer): RunnerRecord[] | undefined {
  // The recorder ends every field with a NUL, so a file that does not end with one was cut or written by something else.
  if (bytes.length > 0 && bytes.at(-1) !== 0) return undefined
  const fields = splitNulFields(bytes)
  const records: RunnerRecord[] = []
  // Records follow each other with nothing between them.
  for (let start = 0; start < fields.length;) {
    const read = readRunnerRecord(fields, start)
    if (!read) return undefined
    records.push(read.record)
    start = read.next
  }
  return records
}

/**
 * Says whether the argument vector the runner received is exactly the selected binary with Codebook's arguments, a wrapped form of it, or something else.
 * @param argv - The runner's arguments after the record file.
 * @param executable - The canonical binary the build selected.
 * @param expectedArgs - The test arguments Codebook passed after `--`.
 * @returns `exact`, `wrapped` (more arguments before the binary, as a project runner composed with Codebook's adds), or `other`.
 * @example await classifyRunnerArgv(['/repo/target/debug/deps/t', '--exact', 'a'], '/repo/target/debug/deps/t', ['--exact', 'a']) // => 'exact'
 */
async function classifyRunnerArgv(
  argv: readonly string[],
  executable: string,
  expectedArgs: readonly string[],
): Promise<'exact' | 'wrapped' | 'other'> {
  const programIndex = argv.length - expectedArgs.length - 1
  const endsWithExpected = expectedArgs.every(
    (argument, index) => argv[programIndex + 1 + index] === argument,
  )
  const program = argv[programIndex]
  if (programIndex < 0 || !endsWithExpected || program === undefined)
    return 'other'
  const canonicalProgram = await realpath(program).catch(() => undefined)
  if (canonicalProgram !== executable) return 'other'
  return programIndex === 0 ? 'exact' : 'wrapped'
}

/**
 * Gives the one record of a capture run whose runner Cargo invoked exactly once.
 * Called by {@link acceptOneRecord} before it checks the record's program and arguments.
 * @param records - The parsed records, or `undefined` for a record file that is no complete record.
 * @param cargoLine - Cargo's last stderr line, for the sentence of a refusal.
 * @returns The one record.
 * @throws `RUST_TEST_BUILD_FAILED`: `workspace-runner` for no record (the workspace's own runner started the test); `artifact-ambiguous` for an unreadable file or two records.
 * @example onlyRunnerRecord([{ cwd: '/repo', argv: ['/bin/t'], environment: {} }], undefined) // => { cwd: '/repo', argv: ['/bin/t'], environment: {} }
 */
function onlyRunnerRecord(
  records: RunnerRecord[] | undefined,
  cargoLine: string | undefined,
): RunnerRecord {
  // Cargo exited cleanly without starting Codebook's runner: the workspace's own runner started the test instead.
  if (records?.length === 0) throw workspaceRunnerRanTest(cargoLine)
  const [record] = records ?? []
  if (!records || records.length !== 1 || !record)
    throw runnerCountRefusal(records, cargoLine)
  return record
}

/**
 * The refusal of a capture whose runner Cargo invoked more than once, or whose record file Codebook cannot read.
 * Called by {@link onlyRunnerRecord}.
 * @param records - The parsed records, or `undefined` for a record file that is no complete record.
 * @param cargoLine - Cargo's last stderr line, for the sentence.
 * @returns `RUST_TEST_BUILD_FAILED` with `reason: 'artifact-ambiguous'` and `records`, the count or `null`; with no complete record the test may have run.
 * @example runnerCountRefusal(undefined, undefined).details // => { reason: 'artifact-ambiguous', stage: 'environment-capture', records: null }
 */
function runnerCountRefusal(
  records: RunnerRecord[] | undefined,
  cargoLine: string | undefined,
): StudyError {
  return captureFailure(
    {
      reason: 'artifact-ambiguous',
      sentence: `Cargo's runner was invoked ${records ? `${records.length} times` : 'in a way Codebook cannot read'} for one test, so Codebook cannot tell which test binary runs.`,
      testRun: records ? 'did-not-run' : 'may-have-run',
    },
    cargoLine,
    { records: records?.length ?? null },
  )
}

/**
 * Judges the records of one capture run: exactly one record of the selected binary with Codebook's arguments.
 * @param records - The parsed records, or `undefined` for a record file that is no complete record.
 * @param input - The capture's plan and selected binary.
 * @param cargoLine - Cargo's last stderr line, for the sentence of a refusal.
 * @returns The one record.
 * @throws `RUST_TEST_BUILD_FAILED`: `workspace-runner` for no record (the workspace's own runner started the test) or a wrapped command; `artifact-ambiguous` for an unreadable file, two records, or another program or other arguments.
 * @example await acceptOneRecord(records, input, undefined) // => { cwd: '/repo/crates/types', argv: [...], environment: {...} }
 */
async function acceptOneRecord(
  records: RunnerRecord[] | undefined,
  input: CaptureInput,
  cargoLine: string | undefined,
): Promise<RunnerRecord> {
  const record = onlyRunnerRecord(records, cargoLine)
  const fit = await classifyRunnerArgv(
    record.argv,
    input.executable,
    rustTestHarnessArguments(input.plan.testName),
  )
  if (fit === 'wrapped') throw workspaceRunnerRefusal(cargoLine)
  if (fit === 'other' || !isAbsolute(record.cwd))
    throw captureFailure(
      {
        reason: 'artifact-ambiguous',
        sentence:
          'Cargo would run a different program for this test than the test binary the build selected, so Codebook cannot tell which binary the test is.',
        testRun: 'did-not-run',
      },
      cargoLine,
    )
  return record
}

/** The capture's two files: the compiled recorder, and the record file Codebook created, by its path (named to the recorder) and by the handle Codebook reads it through. */
type CaptureFiles = {
  recorder: string
  recordPath: string
  record: FileHandle
}

/**
 * Reads the record file through the handle Codebook opened when it created the file, so the bytes are those of that file whatever its path names by then, and never more than {@link RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES}.
 * Called by {@link recordCargoRun} after Cargo ended.
 * @param record - The handle of the record file.
 * @returns The parsed records ({@link parseRunnerRecords}), or `undefined` for a file over the bound or no complete record.
 * @example await readRunnerRecordFile(handle) // => [{ cwd: '/repo/crates/types', argv: [...], environment: {...} }]
 */
async function readRunnerRecordFile(
  record: FileHandle,
): Promise<RunnerRecord[] | undefined> {
  const { size } = await record.stat()
  if (size > RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES) return undefined
  const bytes = await readUpToLimit(
    record,
    size,
    RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES,
  )
  return bytes && parseRunnerRecords(bytes)
}

/**
 * Runs the planned `cargo test` once more with Codebook's recorder as the runner under {@link CAPTURE_RUNNER_KEY}, which records what Cargo would execute into the record file and executes nothing, then judges the records.
 * @param input - The capture's Cargo, plan, selected binary and signal.
 * @param files - The compiled recorder and the empty record file Codebook created in its private folder.
 * @param paths - The private paths to shorten in Cargo's line.
 * @param deps - Injectable spawner, clock and editor environment.
 * @returns The one record of the selected binary.
 * @throws `RUST_TEST_BUILD_FAILED` (`cancelled`, `environment-capture-failed`, `workspace-runner`, `artifact-ambiguous`).
 * @example await recordCargoRun(input, { recorder, recordPath, record }, paths, deps) // => { cwd, argv, environment }
 */
async function recordCargoRun(
  input: CaptureInput,
  files: CaptureFiles,
  paths: PrivatePaths,
  deps: CaptureRustEnvironmentDependencies,
): Promise<RunnerRecord> {
  // The record file is the recorder's own argument, never an environment variable a repository's `[env]` could redirect.
  const runner = JSON.stringify([files.recorder, files.recordPath])
  const end = await runRustCommand({
    executable: input.cargoExecutable,
    arguments: [
      'test',
      ...input.selectionArgs,
      '--config',
      `${CAPTURE_RUNNER_KEY}=${runner}`,
      '--',
      ...rustTestHarnessArguments(input.plan.testName),
    ],
    cwd: input.plan.workspace,
    environment: buildRustEnvironment(deps.env ?? process.env),
    timeoutMs: RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
    signal: input.signal,
    maxLineBytes: RUST_TEST_ENVIRONMENT_CAPTURE_MAX_LINE_BYTES,
    maxStdoutBytes: RUST_TEST_ENVIRONMENT_CAPTURE_MAX_STDOUT_BYTES,
    onStdoutLine: () => undefined,
    spawner: deps.spawner,
    clock: deps.clock,
  })
  if (end.ending === 'cancelled') throw captureCancelled(end)
  const records = await readRunnerRecordFile(files.record)
  const cargoLine = lastCargoLine(end, paths)
  assertCaptureExited(end, records, files.recorder, cargoLine)
  return acceptOneRecord(records, input, cargoLine)
}

/**
 * Says why the private folder could not be created in Cargo's target directory, for the parenthesis of its refusal.
 * Called by {@link privateFolderRefusal}.
 * @param error - What `mkdtemp` threw.
 * @returns A short clause: the directory is gone, it is not writable, or the system error's name.
 * @example privateFolderOutcome(Object.assign(new Error('mkdtemp'), { code: 'EACCES' })) // => 'the directory is not writable'
 */
function privateFolderOutcome(error: unknown): string {
  const code = systemErrorCode(error)
  if (code === 'ENOENT') return 'the directory does not exist'
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
    return 'the directory is not writable'
  return `system error ${code || 'unknown'}`
}

/**
 * The refusal of a run whose private folder could not be created in Cargo's target directory: neither rustc nor Cargo was started for the capture, and the test did not run.
 * Called by {@link createCaptureFolder}.
 * @param error - What `mkdtemp` threw.
 * @returns `RUST_TEST_BUILD_FAILED` with `reason: 'environment-capture-failed'` and `step: 'private-folder'`.
 * @example privateFolderRefusal(Object.assign(new Error('mkdtemp'), { code: 'ENOENT' })).message // => "Codebook could not create its private folder in Cargo's target directory (the directory does not exist), … The test did not run. Check that …"
 */
function privateFolderRefusal(error: unknown): StudyError {
  return new StudyError(
    'RUST_TEST_BUILD_FAILED',
    `Codebook could not create its private folder in Cargo's target directory (${privateFolderOutcome(error)}), where it compiles its environment recorder for each run. ${TEST_RUN_SENTENCES['did-not-run']} Check that Cargo's target directory (\`target_directory\` in the output of \`cargo metadata\`) exists and that you may write to it, then start the run again.`,
    undefined,
    undefined,
    undefined,
    {
      reason: 'environment-capture-failed',
      stage: 'environment-capture',
      step: 'private-folder',
    },
  )
}

/**
 * Creates the capture's private folder inside Cargo's target directory: owner-only (mode 0700), with a hidden name of its own ({@link CAPTURE_FOLDER_PREFIX}) beside Cargo's layout, and exclusively the run's (`mkdtemp`).
 * The target directory, not the system's temporary folder: Cargo has to start the recorder, and it already starts the test binaries from Cargo's target directory, while a hardened host may mount its temporary folder `noexec`. The build checked just before that the target directory holds the binary, so it exists; one removed or not writable since is refused, not created.
 * Called by {@link captureRustTestEnvironment} before anything of the capture runs.
 * @param targetDirectory - The plan's canonical Cargo target directory.
 * @returns The folder's path as created.
 * @throws `RUST_TEST_BUILD_FAILED` ({@link privateFolderRefusal}) when the folder cannot be created.
 * @example await createCaptureFolder('/repo/target') // => '/repo/target/.codebook-rust-environment-a1B2c3'
 */
async function createCaptureFolder(targetDirectory: string): Promise<string> {
  try {
    return await mkdtemp(join(targetDirectory, CAPTURE_FOLDER_PREFIX))
  } catch (error) {
    throw privateFolderRefusal(error)
  }
}

/**
 * Asks Cargo which environment and working folder `cargo test` gives the planned test, so the debugger launches the test the way `cargo test` runs it.
 *
 * Why it exists: `cargo test` gives a test the repository's `[env]` (fallow sets `RUST_MIN_STACK`), `CARGO_MANIFEST_DIR`, `CARGO_PKG_*`, the dynamic library path (`DYLD_FALLBACK_LIBRARY_PATH` on macOS), `CARGO` and `RUSTUP_TOOLCHAIN`; a test that reads one, or whose binary loads a dynamic library at start, passes under Cargo and would fail under a plain launch. The probed `rustc` first compiles Codebook's recorder ({@link compileRustEnvironmentRecorder}) into a private folder ({@link createCaptureFolder}: inside Cargo's target directory, which Cargo runs test binaries from; a system temporary folder mounted `noexec` would refuse to start it); a program the workspace's own toolchain built receives every variable Cargo sets, where a protected `/bin/sh` loses `DYLD_*` on a Mac with System Integrity Protection on. Cargo then runs the build's exact selection again with that recorder as its runner under `target.'cfg(all())'.runner` (the binary is fresh, so nothing compiles); that key replaces no runner of the workspace, so a workspace with its own runner is refused, never silently overridden. The record file is created by Codebook, empty and exclusive, in the private folder, named to the recorder as an argument (never through the environment a repository's `[env]` could redirect), and read back through the handle that created it, within {@link RUST_TEST_ENVIRONMENT_RECORD_MAX_BYTES}. What Codebook gives Cargo and rustc stays the allowlist of {@link buildRustEnvironment}.
 * Called by {@link buildAndVerifyRustTestBinary} after the build selected the binary.
 *
 * @param input - Cargo's and rustc's paths, the sealed plan, the build's own `cargo test` selection, the canonical binary the build selected, and the run's signal.
 * @param deps - Injectable spawner, clock and editor environment.
 * @returns The recorded environment, exactly the variables Cargo gave the recorder (one that is not UTF-8 left out), and the working folder. Windows never gets here: {@link probeRustToolchain} refuses it before a run prepares, and the recorder uses Unix file and process interfaces.
 * @throws `RUST_TEST_BUILD_FAILED` with `reason: 'cancelled'`, `'environment-capture-failed'` (the private folder could not be created, `step: 'private-folder'`, or the recorder did not compile, `step: 'recorder-compile'`, and in both the test did not run; or Cargo's run of it failed, and the sentence names Cargo's last stderr line), `'workspace-runner'` (the workspace sets its own Cargo test runner: Cargo refused to combine it with Codebook's, or started the test through it, which the sentence says may have run the test once outside the debugger), or `'artifact-ambiguous'` (no single record of the selected binary with Codebook's arguments). A sentence says the test did not run only where Cargo was never started for it, started Codebook's recorder, said it could not start the recorder, or refused before anything ran. The private folder's removal is attempted in every case once it exists.
 *
 * @example
 * ```ts
 * const launch = await captureRustTestEnvironment({ cargoExecutable, rustcExecutable, plan, selectionArgs, executable, signal })
 * launch.environment.RUST_MIN_STACK // => '16777216'
 * ```
 */
export async function captureRustTestEnvironment(
  input: CaptureInput,
  deps: CaptureRustEnvironmentDependencies = {},
): Promise<RustTestLaunchEnvironment> {
  const folder = await createCaptureFolder(input.plan.targetDirectory)
  let record: FileHandle | undefined
  try {
    const recordPath = join(folder, 'record')
    // Created empty and exclusively before anything runs; the recorder only appends to it, and Codebook reads it through this handle.
    record = await open(recordPath, 'wx+', 0o600)
    const paths = {
      workspace: input.plan.workspace,
      folders: [folder, await realpath(folder)],
    }
    const recorder = await compileRecorder(input, folder, paths, deps)
    const runnerRecord = await recordCargoRun(
      input,
      { recorder, recordPath, record },
      paths,
      deps,
    )
    return { environment: runnerRecord.environment, cwd: runnerRecord.cwd }
  } finally {
    await record?.close().catch(() => undefined)
    await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}
