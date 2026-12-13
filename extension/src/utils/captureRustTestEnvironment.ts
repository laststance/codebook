import { mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import {
  MILLISECONDS_PER_SECOND,
  RUST_TEST_ENVIRONMENT_CAPTURE_MAX_LINE_BYTES,
  RUST_TEST_ENVIRONMENT_CAPTURE_MAX_STDOUT_BYTES,
  RUST_TEST_ENVIRONMENT_CAPTURE_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import { buildRustEnvironment } from './buildRustEnvironment'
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
}

/** What one capture needs: Cargo, the sealed plan, the build's own selection and the binary the build selected. */
type CaptureInput = {
  cargoExecutable: string
  plan: RustTestExecutionPlan
  /** The `cargo test` selection the build ran ({@link cargoTestSelectionArgs}), passed again unchanged so Cargo finds the binary fresh. */
  selectionArgs: readonly string[]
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

/**
 * What a capture refusal says about the test: Codebook's runner records and executes nothing, so the test did not run only where Cargo started that runner (a record exists) or refused before anything ran; where Cargo started no recorder, another runner may have run the test.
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
 * Throws unless the capture's `cargo test` exited cleanly: a cancellation as `cancelled`, Cargo's refusal to combine a project's runner with Codebook's as `workspace-runner`, anything else as `environment-capture-failed` naming Cargo's last stderr line and whether the test may have run.
 * @param end - How the command ended.
 * @param records - The records Codebook's runner wrote, or `undefined` for a record file that is no complete record.
 * @param cargoLine - Cargo's last stderr line, shortened.
 * @throws `RUST_TEST_BUILD_FAILED` with `reason: 'workspace-runner'` or `'environment-capture-failed'`.
 * @example assertCaptureExited(end, [], 'error: test failed') // throws environment-capture-failed for exit code 101
 */
function assertCaptureExited(
  end: RustCommandEnd,
  records: RunnerRecord[] | undefined,
  cargoLine: string | undefined,
): void {
  if (end.ending === 'exited' && end.exit?.code === 0 && end.treeEnded) return
  const conflicts = RUNNER_CONFLICTS.some((conflict) =>
    end.stderrTail.some((line) => line.includes(conflict)),
  )
  if (conflicts) throw workspaceRunnerRefusal(cargoLine)
  throw captureFailure(
    {
      reason: 'environment-capture-failed',
      sentence: `\`cargo test\` could not report the environment Cargo gives the test (${captureStepOutcome(end)}).`,
      // Only a record proves Cargo started Codebook's runner, which runs nothing.
      testRun: records?.length ? 'did-not-run' : 'may-have-run',
    },
    cargoLine,
    { ending: end.ending, cleanupConfirmed: end.treeEnded },
  )
}

/**
 * The refusal of a capture the run's stop cancelled.
 * @param end - How the command ended.
 * @returns `RUST_TEST_BUILD_FAILED` with `reason: 'cancelled'` and whether the command's tree is gone.
 * @example captureCancelled(end).details // => { reason: 'cancelled', cleanupConfirmed: true }
 */
function captureCancelled(end: RustCommandEnd): StudyError {
  return new StudyError(
    'RUST_TEST_BUILD_FAILED',
    'Reading the Rust test environment from Cargo was cancelled.',
    undefined,
    undefined,
    undefined,
    { reason: 'cancelled', cleanupConfirmed: end.treeEnded },
  )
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

/**
 * Runs the planned `cargo test` once more with Codebook's runner under {@link CAPTURE_RUNNER_KEY}, which records what Cargo would execute into the record file and executes nothing, then judges the records.
 * @param input - The capture's Cargo, plan, selected binary and signal.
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
  const records = parseRunnerRecords(await readFile(recordFile, 'utf8'))
  const cargoLine = lastCargoLine(end, input.plan.workspace)
  assertCaptureExited(end, records, cargoLine)
  return acceptOneRecord(records, input, cargoLine)
}

/**
 * Asks Cargo which environment and working folder `cargo test` gives the planned test, so the debugger launches the test the way `cargo test` runs it.
 *
 * Why it exists: `cargo test` gives a test the repository's `[env]` (fallow sets `RUST_MIN_STACK`), `CARGO_MANIFEST_DIR`, `CARGO_PKG_*`, the dynamic library path, `CARGO` and `RUSTUP_TOOLCHAIN`; a test that reads one passes under Cargo and would fail under a plain launch. Cargo runs the build's exact selection again with Codebook's runner under `target.'cfg(all())'.runner` (the binary is fresh, so nothing compiles); that key replaces no runner of the workspace, so a workspace with its own runner is refused, never silently overridden. The runner's record file is created by Codebook, empty and exclusive, in a private folder (`mkdtemp`, mode 0700) and named to the runner as an argument, never through the environment a repository's `[env]` could redirect. What Codebook gives Cargo itself stays the allowlist of {@link buildRustEnvironment}.
 * Called by {@link buildAndVerifyRustTestBinary} after the build selected the binary.
 *
 * @param input - Cargo's path, the sealed plan, the build's own `cargo test` selection, the canonical binary the build selected, and the run's signal.
 * @param deps - Injectable spawner, clock and editor environment.
 * @returns The recorded environment (without the variables the capture's shell added) and the working folder. Windows, which has no `/bin/sh`, never gets here: {@link probeRustToolchain} refuses it before a run prepares.
 * @throws `RUST_TEST_BUILD_FAILED` with `reason: 'cancelled'`, `'environment-capture-failed'` (the sentence names Cargo's last stderr line), `'workspace-runner'` (the workspace sets its own Cargo test runner: Cargo refused to combine it with Codebook's, or started the test through it, which the sentence says may have run the test once outside the debugger), or `'artifact-ambiguous'` (no single record of the selected binary with Codebook's arguments). A sentence says the test did not run only where Cargo started Codebook's runner or refused before anything ran. The private folder is removed in every case.
 *
 * @example
 * ```ts
 * const launch = await captureRustTestEnvironment({ cargoExecutable, plan, selectionArgs, executable, signal })
 * launch.environment.RUST_MIN_STACK // => '16777216'
 * ```
 */
export async function captureRustTestEnvironment(
  input: CaptureInput,
  deps: CaptureRustEnvironmentDependencies = {},
): Promise<RustTestLaunchEnvironment> {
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
