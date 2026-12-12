import { mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS } from '../constants'
import { StudyError } from '../errors'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { buildRustEnvironment } from './buildRustEnvironment'
import { cargoTestSelectionArgs } from './cargoTestSelectionArgs'
import type { RustTestExecutionPlan } from './planRustTestExecution'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'
import { rustTestHarnessArguments } from './rustTestHarnessArguments'

/** What the capture's runner reads as its `$0`. */
const CAPTURE_SCRIPT_NAME = 'codebook-capture'

/**
 * The capture's runner script, a constant: its first argument is the record file Codebook created, the rest is what Cargo appends (the test binary and its arguments).
 * It appends one record per invocation, every field NUL-terminated: `record`, the physical working folder (a trailing newline of its name kept), the argument count, each argument, each `NAME=value` of `/usr/bin/env -0`, `end`. It quotes every expansion, evaluates nothing, and calls only shell builtins and `/usr/bin/env` by its absolute path.
 */
const CAPTURE_SCRIPT = [
  'record="$1"',
  'shift',
  'cwd="$(pwd -P && printf x)" || exit 1',
  'cwd="${cwd%x}"',
  'cwd="${cwd%?}"',
  `{ printf 'record\\0' && printf '%s\\0' "$cwd" "$#" && printf '%s\\0' "$@" && /usr/bin/env -0 && printf 'end\\0'; } >> "$record"`,
].join('; ')

/** Variables the capture's own `/bin/sh` adds; `cargo test` gives the test none of them, since the Cargo environment carries no `PWD` or `SHLVL`. */
const SHELL_ADDED_VARIABLES = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])

/** A host target name Cargo takes as a bare TOML key in `target.<host>.runner`. */
const HOST_TRIPLE_PATTERN = /^[A-Za-z0-9_-]+$/

/** What Cargo prints when a project's own string runner meets Codebook's array runner (measured with Cargo 1.100: an array runner is replaced, a string runner cannot be merged). */
const RUNNER_MERGE_FAILURE = 'failed to merge config value'

/** Bounds of what `rustc -vV` and the capture's `cargo test` may print; the runner prints nothing, so stdout stays small. */
const CAPTURE_MAX_LINE_BYTES = 65_536
const CAPTURE_MAX_STDOUT_BYTES = 1024 * 1024

/** How the debugger starts the test so it sees what `cargo test` gives it. */
export type RustTestLaunchEnvironment = {
  /** The test process's environment as Cargo sets it: Codebook's allowlist plus Cargo's own variables (`CARGO_MANIFEST_DIR`, `CARGO_PKG_*`, the dynamic library path) and the repository's `[env]`. Sent only in the DAP `launch`; `lldb-dap` itself never gets it. */
  environment: Record<string, string>
  /** The folder Cargo starts the test in, as the test reads it (physical path). */
  cwd: string
}

/** Dependencies injectable into {@link captureRustTestEnvironment}. */
type CaptureRustEnvironmentDependencies = {
  spawner?: BuildSpawner
  clock?: BuildClock
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}

/** What one capture needs: the toolchain, the sealed plan and the binary the build selected. */
type CaptureInput = {
  cargoExecutable: string
  rustcExecutable: string
  plan: RustTestExecutionPlan
  /** Canonical path of the test binary the build selected. */
  executable: string
  signal: AbortSignal
}

/** One invocation of the runner as its record says it: the working folder, the argument vector after the script's own, and the environment. */
type RunnerRecord = {
  cwd: string
  argv: string[]
  environment: Record<string, string>
}

/**
 * Cargo's last stderr line as a sentence may show it: the repository's own path is shortened to `.`, so the sentence names no private absolute path the run does not already show.
 * @example lastCargoLine(['error: failed in /repo/.cargo/config.toml'], '/repo') // => 'error: failed in ./.cargo/config.toml'
 */
function lastCargoLine(
  end: RustCommandEnd,
  workspace: string,
): string | undefined {
  return end.stderrTail.at(-1)?.trim().replaceAll(workspace, '.')
}

/** Builds a `RUST_TEST_BUILD_FAILED` of the capture with its reason, the sentence, Cargo's last line and what to do. */
function captureFailure(
  reason:
    'environment-capture-failed' | 'artifact-ambiguous' | 'workspace-runner',
  sentence: string,
  cargoLine: string | undefined,
  details: Record<string, unknown> = {},
): StudyError {
  const cargoSays = cargoLine ? ` Cargo's last line: ${cargoLine}` : ''
  const next =
    reason === 'workspace-runner'
      ? ''
      : " Run `cargo test` for this test once in the repository's terminal to read Cargo's whole message, then start the run again."
  return new StudyError(
    'RUST_TEST_BUILD_FAILED',
    `${sentence} The test did not run.${cargoSays}${next}`,
    undefined,
    undefined,
    undefined,
    { reason, stage: 'environment-capture', ...details },
  )
}

/** The refusal of a workspace whose own Cargo test runner would decide what the test gets. */
function workspaceRunnerRefusal(cargoLine: string | undefined): StudyError {
  return captureFailure(
    'workspace-runner',
    'This workspace sets its own Cargo test runner (`runner` under `[target]` in its Cargo configuration), which this version of Codebook does not run.',
    cargoLine,
  )
}

/**
 * Throws unless one capture command exited cleanly: a cancellation as `cancelled`, Cargo's refusal to merge a project's string runner as `workspace-runner`, anything else as `environment-capture-failed` naming the command's last stderr line.
 * @param end - How the command ended.
 * @param command - The command as the sentence names it.
 * @param workspace - The repository root, shortened in Cargo's line.
 * @throws `RUST_TEST_BUILD_FAILED` with `reason: 'cancelled'`, `'workspace-runner'` or `'environment-capture-failed'`.
 * @example assertCaptureStepExited(end, '`rustc -vV`', '/repo')
 */
function assertCaptureStepExited(
  end: RustCommandEnd,
  command: string,
  workspace: string,
): void {
  if (end.ending === 'cancelled')
    throw new StudyError(
      'RUST_TEST_BUILD_FAILED',
      'Reading the Rust test environment from Cargo was cancelled.',
      undefined,
      undefined,
      undefined,
      { reason: 'cancelled', cleanupConfirmed: end.treeEnded },
    )
  if (end.ending === 'exited' && end.exit?.code === 0 && end.treeEnded) return
  const cargoLine = lastCargoLine(end, workspace)
  if (end.stderrTail.some((line) => line.includes(RUNNER_MERGE_FAILURE)))
    throw workspaceRunnerRefusal(cargoLine)
  throw captureFailure(
    'environment-capture-failed',
    `${command} could not report the environment Cargo gives the test (${captureStepOutcome(end)}).`,
    cargoLine,
    { ending: end.ending, cleanupConfirmed: end.treeEnded },
  )
}

/**
 * Says how a capture command that failed ended, for the parenthesis of its `environment-capture-failed` sentence.
 * Called by {@link assertCaptureStepExited}.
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
    return `no answer within ${RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS / 1000} s`
  return end.ending
}

/**
 * Reads the host target of the toolchain the workspace uses, so the capture's runner is the one Cargo would really use for the test.
 * Runs `rustc -vV` in the workspace folder, which honors a pinned toolchain.
 * @returns The `host:` value of `rustc -vV`.
 * @throws `RUST_TEST_BUILD_FAILED` (`cancelled`, `environment-capture-failed`).
 * @example await readHostTriple(input, environment, deps) // => 'aarch64-apple-darwin'
 */
async function readHostTriple(
  input: CaptureInput,
  environment: Record<string, string>,
  deps: CaptureRustEnvironmentDependencies,
): Promise<string> {
  let host: string | undefined
  const end = await runRustCommand({
    executable: input.rustcExecutable,
    arguments: ['-vV'],
    cwd: input.plan.workspace,
    environment,
    timeoutMs: RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
    signal: input.signal,
    maxLineBytes: CAPTURE_MAX_LINE_BYTES,
    maxStdoutBytes: CAPTURE_MAX_STDOUT_BYTES,
    onStdoutLine(line) {
      const match = /^host: (\S+)$/.exec(line)
      if (match) host = match[1]
    },
    spawner: deps.spawner,
    clock: deps.clock,
  })
  assertCaptureStepExited(end, '`rustc -vV`', input.plan.workspace)
  if (!host || !HOST_TRIPLE_PATTERN.test(host))
    throw captureFailure(
      'environment-capture-failed',
      '`rustc -vV` named no host target Codebook can hand to Cargo.',
      undefined,
      { host: host ?? null },
    )
  return host
}

/**
 * Splits a NUL-terminated record into its fields.
 * @example splitNulFields('a\0b c\0') // => ['a', 'b c']
 */
function splitNulFields(text: string): string[] {
  const fields = text.split('\0')
  if (fields.at(-1) === '') fields.pop()
  return fields
}

/**
 * Reads one runner record from its fields, starting at its `record` marker.
 * @param fields - Every field of the record file.
 * @param start - Where the record's `record` marker is.
 * @returns The record and where the next one starts, or `undefined` when the fields are no complete record.
 * @example readRunnerRecord(['record', '/repo', '1', '/bin/t', 'A=1', 'SHLVL=1', 'end'], 0) // => { record: { cwd: '/repo', argv: ['/bin/t'], environment: { A: '1' } }, next: 7 }
 */
function readRunnerRecord(
  fields: readonly string[],
  start: number,
): { record: RunnerRecord; next: number } | undefined {
  const cwd = fields[start + 1]
  const count = Number(fields[start + 2])
  if (fields[start] !== 'record' || cwd === undefined) return undefined
  if (!Number.isSafeInteger(count) || count < 0) return undefined
  const argv = fields.slice(start + 3, start + 3 + count)
  if (argv.length !== count) return undefined
  const { environment, stopIndex } = readRunnerEnvironment(
    fields,
    start + 3 + count,
  )
  if (fields[stopIndex] !== 'end') return undefined
  return { record: { cwd, argv, environment }, next: stopIndex + 1 }
}

/**
 * Reads the environment entries of one runner record, without the variables the capture's shell added.
 * Called by {@link readRunnerRecord} once the record's arguments are read.
 * @param fields - Every field of the record file.
 * @param from - Where the record's first environment entry is.
 * @returns The environment and the index the reading stopped at: the record's `end` marker, or the fields' length when the marker is missing.
 * @example readRunnerEnvironment(['record', '/repo', '0', 'A=1', 'SHLVL=1', 'end'], 3) // => { environment: { A: '1' }, stopIndex: 5 }
 */
function readRunnerEnvironment(
  fields: readonly string[],
  from: number,
): { environment: Record<string, string>; stopIndex: number } {
  const environment: Record<string, string> = {}
  let cursor = from
  // Every environment entry holds a `=`; the `end` marker holds none.
  for (; cursor < fields.length && fields[cursor] !== 'end'; cursor++) {
    const entry = fields[cursor] ?? ''
    const separator = entry.indexOf('=')
    const name = entry.slice(0, separator)
    if (separator > 0 && !SHELL_ADDED_VARIABLES.has(name))
      environment[name] = entry.slice(separator + 1)
  }
  return { environment, stopIndex: cursor }
}

/**
 * Reads every record the runner appended to the record file.
 * @returns The records in order, or `undefined` when the file holds something that is no complete record.
 * @example parseRunnerRecords('record\0/repo\0' + '1\0/bin/t\0A=1\0end\0') // => [{ cwd: '/repo', argv: ['/bin/t'], environment: { A: '1' } }]
 */
function parseRunnerRecords(text: string): RunnerRecord[] | undefined {
  const fields = splitNulFields(text)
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
 * @throws `RUST_TEST_BUILD_FAILED`: `workspace-runner` for no record (another runner ran instead); `artifact-ambiguous` for an unreadable file or two records.
 * @example onlyRunnerRecord([{ cwd: '/repo', argv: ['/bin/t'], environment: {} }], undefined) // => { cwd: '/repo', argv: ['/bin/t'], environment: {} }
 */
function onlyRunnerRecord(
  records: RunnerRecord[] | undefined,
  cargoLine: string | undefined,
): RunnerRecord {
  // Cargo exited cleanly without running Codebook's runner: the workspace's own runner ran instead.
  if (records?.length === 0) throw workspaceRunnerRefusal(cargoLine)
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
 * @returns `RUST_TEST_BUILD_FAILED` with `reason: 'artifact-ambiguous'` and `records`, the count or `null`.
 * @example runnerCountRefusal(undefined, undefined).details // => { reason: 'artifact-ambiguous', stage: 'environment-capture', records: null }
 */
function runnerCountRefusal(
  records: RunnerRecord[] | undefined,
  cargoLine: string | undefined,
): StudyError {
  return captureFailure(
    'artifact-ambiguous',
    `Cargo's runner was invoked ${records ? `${records.length} times` : 'in a way Codebook cannot read'} for one test, so Codebook cannot tell which test binary runs.`,
    cargoLine,
    { records: records?.length ?? null },
  )
}

/**
 * Judges the record file of one capture run: exactly one record of the selected binary with Codebook's arguments.
 * @param recordText - The record file's content.
 * @param input - The capture's plan and selected binary.
 * @param cargoLine - Cargo's last stderr line, for the sentence of a refusal.
 * @returns The one record.
 * @throws `RUST_TEST_BUILD_FAILED`: `workspace-runner` for no record (another runner ran instead) or a wrapped command; `artifact-ambiguous` for an unreadable file, two records, or another program or other arguments.
 * @example await acceptOneRecord(text, input, undefined) // => { cwd: '/repo/crates/types', argv: [...], environment: {...} }
 */
async function acceptOneRecord(
  recordText: string,
  input: CaptureInput,
  cargoLine: string | undefined,
): Promise<RunnerRecord> {
  const record = onlyRunnerRecord(parseRunnerRecords(recordText), cargoLine)
  const fit = await classifyRunnerArgv(
    record.argv,
    input.executable,
    rustTestHarnessArguments(input.plan.testName),
  )
  if (fit === 'wrapped') throw workspaceRunnerRefusal(cargoLine)
  if (fit === 'other' || !isAbsolute(record.cwd))
    throw captureFailure(
      'artifact-ambiguous',
      'Cargo would run a different program for this test than the test binary the build selected, so Codebook cannot tell which binary the test is.',
      cargoLine,
    )
  return record
}

/**
 * Runs the planned `cargo test` once more with Codebook's runner, which records what Cargo would execute into the record file and executes nothing, then judges the record.
 * @param input - The capture's toolchain, plan, selected binary and signal.
 * @param recordFile - The empty record file Codebook created in its private folder.
 * @param deps - Injectable spawner, clock and editor environment.
 * @returns The one record of the selected binary.
 * @throws `RUST_TEST_BUILD_FAILED` (`cancelled`, `environment-capture-failed`, `workspace-runner`, `artifact-ambiguous`).
 * @example await recordCargoRun(input, '/tmp/codebook-rust-environment-x/record', deps) // => { cwd, argv, environment }
 */
async function recordCargoRun(
  input: CaptureInput,
  recordFile: string,
  deps: CaptureRustEnvironmentDependencies,
): Promise<RunnerRecord> {
  const cargoEnvironment = buildRustEnvironment(deps.env ?? process.env)
  const host = await readHostTriple(input, cargoEnvironment, deps)
  const runner = JSON.stringify([
    '/bin/sh',
    '-c',
    CAPTURE_SCRIPT,
    CAPTURE_SCRIPT_NAME,
    recordFile,
  ])
  const end = await runRustCommand({
    executable: input.cargoExecutable,
    arguments: [
      'test',
      ...cargoTestSelectionArgs(input.plan),
      '--config',
      `target.${host}.runner=${runner}`,
      '--',
      ...rustTestHarnessArguments(input.plan.testName),
    ],
    cwd: input.plan.workspace,
    environment: cargoEnvironment,
    timeoutMs: RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
    signal: input.signal,
    maxLineBytes: CAPTURE_MAX_LINE_BYTES,
    maxStdoutBytes: CAPTURE_MAX_STDOUT_BYTES,
    onStdoutLine: () => undefined,
    spawner: deps.spawner,
    clock: deps.clock,
  })
  assertCaptureStepExited(end, '`cargo test`', input.plan.workspace)
  return acceptOneRecord(
    await readFile(recordFile, 'utf8'),
    input,
    lastCargoLine(end, input.plan.workspace),
  )
}

/**
 * Asks Cargo which environment and working folder `cargo test` gives the planned test, so the debugger launches the test the way `cargo test` runs it.
 *
 * Why it exists: `cargo test` gives a test the repository's `[env]` (fallow sets `RUST_MIN_STACK`), `CARGO_MANIFEST_DIR`, `CARGO_PKG_*`, the dynamic library path, `CARGO` and `RUSTUP_TOOLCHAIN`; a test that reads one passes under Cargo and would fail under a plain launch. Cargo runs the build's exact selection again with Codebook's runner (the binary is fresh, so nothing compiles). The runner's record file is created by Codebook, empty and exclusive, in a private folder (`mkdtemp`, mode 0700) and named to the runner as an argument, never through the environment a repository's `[env]` could redirect. What Codebook gives Cargo itself stays the allowlist of {@link buildRustEnvironment}.
 * Called by {@link buildAndVerifyRustTestBinary} after the build selected the binary.
 *
 * @param input - Cargo and rustc paths, the sealed plan, the canonical binary the build selected, and the run's signal.
 * @param deps - Injectable spawner, clock, editor environment and platform.
 * @returns
 * - The recorded environment (without the variables the capture's shell added) and the working folder
 * - `undefined` on Windows, which has no `/bin/sh`: the run then keeps the allowlisted environment and the package folder
 * @throws `RUST_TEST_BUILD_FAILED` with `reason: 'cancelled'`, `'environment-capture-failed'` (the sentence names Cargo's last stderr line), `'workspace-runner'` (the workspace sets its own Cargo test runner), or `'artifact-ambiguous'` (no single record of the selected binary with Codebook's arguments). The private folder is removed in every case.
 *
 * @example
 * ```ts
 * const launch = await captureRustTestEnvironment({ cargoExecutable, rustcExecutable, plan, executable, signal })
 * launch?.environment.RUST_MIN_STACK // => '16777216'
 * ```
 */
export async function captureRustTestEnvironment(
  input: CaptureInput,
  deps: CaptureRustEnvironmentDependencies = {},
): Promise<RustTestLaunchEnvironment | undefined> {
  // Windows has no `/bin/sh`; a later cycle brings a capture there.
  if ((deps.platform ?? process.platform) === 'win32') return undefined
  const folder = await mkdtemp(join(tmpdir(), 'codebook-rust-environment-'))
  try {
    const recordFile = join(folder, 'record')
    // Created empty and exclusively before Cargo runs; the runner only appends to it.
    await (await open(recordFile, 'wx', 0o600)).close()
    const record = await recordCargoRun(input, recordFile, deps)
    return { environment: record.environment, cwd: record.cwd }
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}
