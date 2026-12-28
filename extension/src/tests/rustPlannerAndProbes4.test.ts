import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { RUST_BUILD_TIMEOUT_MS } from '../constants'
import { StudyError } from '../errors'
import type {
  BuildProcess,
  BuildProcessExit,
  BuildSpawner,
} from '../utils/buildProcessTypes'
import { resolveRustPrettyPrinterCommands } from '../utils/buildRustEnvironment'
import { buildAndVerifyRustTestBinary } from '../utils/buildRustTestBinary'
import { parseRustTestOutput } from '../utils/parseRustTestOutput'
import { planRustTestExecution } from '../utils/planRustTestExecution'
import {
  probeRustToolchain,
  type RustToolProbe,
} from '../utils/resolveRustToolchain'
import { runRustCommand } from '../utils/runRustCommand'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { removeTestFolder } from './utils/removeTestFolder'
import { createRustSpawner } from './utils/rustCommandSpawner'
import {
  createRustWorkspace,
  rustConfiguration,
  rustPlan,
} from './utils/rustWorkspaceFixture'

// ------------------------------------------------------------------ stdout bounds of a Rust command

/**
 * A fake command whose leader writes `beforeExit` and exits 0 while a child keeps its tree alive; the SIGTERM that ends the leftover tree makes the child write `onTerm` first, as a child holding the stdout pipe can.
 * @returns The spawner and the signals the tree received.
 */
function leaderExitsChildWritesOnTerm(beforeExit: string[], onTerm: string) {
  const signals: string[] = []
  const spawner: BuildSpawner = (request) => {
    let treeIsGone = false
    let resolveExit = (_status: BuildProcessExit): void => undefined
    let resolveTree = (): void => undefined
    const exited = new Promise<BuildProcessExit>(
      (resolve) => (resolveExit = resolve),
    )
    const treeGone = new Promise<void>((resolve) => (resolveTree = resolve))
    const command: BuildProcess = {
      exited,
      treeGone,
      isTreeGone: () => treeIsGone,
      signalTree(signal) {
        signals.push(signal)
        request.onOutput(onTerm, 'stdout')
        treeIsGone = true
        resolveTree()
      },
    }
    for (const text of beforeExit) request.onOutput(text, 'stdout')
    resolveExit({ code: 0, signal: null })
    return command
  }
  return { spawner, signals }
}

/** Runs one command of the fake spawner with a 64-byte line bound and a 256-byte total bound, collecting its stdout lines. */
async function runBounded(spawner: BuildSpawner, maxLineBytes = 64) {
  const lines: string[] = []
  const end = await runRustCommand({
    executable: 'cargo',
    arguments: ['test', '--no-run', '--message-format=json'],
    cwd: '/repo',
    environment: { PATH: '/usr/bin' },
    timeoutMs: RUST_BUILD_TIMEOUT_MS,
    signal: new AbortController().signal,
    maxLineBytes,
    maxStdoutBytes: 256,
    onStdoutLine: (line) => lines.push(line),
    spawner,
    clock: createLibraryClock(),
  })
  return { end, lines }
}

// Value: protects=a Cargo build that exited 0 while a child kept writing past the stdout bound as its leftover tree was ended reads stdout-limit, keeping the exit code and the tree's end, so the build never takes a cut artifact list for the whole one; fails_when=the bound reached during the cleanup is forgotten and the command reads exited; why_new=runRustCommand.test.ts reaches the bound only before the exit; seam=the spawner (the leftover tree writes at its SIGTERM); no_claim=how long a real child holds the pipe
test("stdout over its bound while an exited command's leftover tree is ended reads stdout-limit with the exit code kept", async () => {
  // Arrange
  const fake = leaderExitsChildWritesOnTerm(
    ['{"reason":"compiler-artifact"}\n'],
    `${'x'.repeat(300)}\n`,
  )

  // Act
  const { end, lines } = await runBounded(fake.spawner)

  // Assert
  assert.equal(end.ending, 'stdout-limit')
  assert.deepEqual(end.exit, { code: 0, signal: null })
  assert.equal(end.treeEnded, true)
  assert.deepEqual(fake.signals, ['SIGTERM'])
  assert.deepEqual(lines, ['{"reason":"compiler-artifact"}'])
})

// Value: protects=an exited command whose leftover tree writes nothing more while it is ended still reads exited with its lines whole; fails_when=the check after the cleanup turns every exit with a leftover tree into stdout-limit; why_new=the leftover-tree test of runRustCommand.test.ts writes nothing at the SIGTERM either, but this one pins the same spawner as the test above; seam=the spawner; no_claim=none beyond protects
test('an exited command whose leftover tree writes within its bound while it is ended reads exited', async () => {
  // Arrange
  const fake = leaderExitsChildWritesOnTerm(
    ['{"reason":"compiler-artifact"}\n'],
    '{"reason":"build-finished"}\n',
  )

  // Act
  const { end, lines } = await runBounded(fake.spawner)

  // Assert
  assert.equal(end.ending, 'exited')
  assert.deepEqual(lines, [
    '{"reason":"compiler-artifact"}',
    '{"reason":"build-finished"}',
  ])
})

// Value: protects=a line that ends in CRLF is measured without its carriage return also when the CR and the LF arrive in two writes, so a line at exactly its bound is read, as it is when both arrive together; fails_when=the unfinished rest is measured with its last CR and the command ends with stdout-limit; why_new=the chunk test of runRustCommand.test.ts splits a CRLF line elsewhere and has room to spare; seam=the spawner; no_claim=a CR that is no line end (it counts once the next character shows it)
test('a CRLF line at its byte bound split between the CR and the LF is read whole', async () => {
  // Arrange
  const fake = leaderExitsChildWritesOnTerm(['abc\r', '\n'], '')

  // Act
  const { end, lines } = await runBounded(fake.spawner, 3)

  // Assert
  assert.equal(end.ending, 'exited')
  assert.deepEqual(lines, ['abc'])
})

// Value: protects=a carriage return that the next character shows is part of the line counts toward its bound; fails_when=every last CR is left out of the measure for good, so a line one byte over its bound is read; why_new=the CRLF test above only covers a CR the LF completes; seam=the spawner; no_claim=none beyond protects
test('a carriage return inside a line counts toward the line bound once the next character comes', async () => {
  // Arrange
  const fake = leaderExitsChildWritesOnTerm(['abc\r', 'x\n'], '')

  // Act
  const { end, lines } = await runBounded(fake.spawner, 3)

  // Assert
  assert.equal(end.ending, 'stdout-limit')
  assert.deepEqual(lines, [])
})

// ------------------------------------------------------------------ libtest's last section

const TEST_NAME = 'near_misses::tests::nearest_label_finds_typo'

const OK_SUMMARY =
  'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s'

// Value: protects=a libtest header printed after a complete section (a child test binary's or the test's own `--nocapture` output) whose section never prints its summary reads unverified, never the earlier section's pass; fails_when=the summary of an earlier section confirms the last one; why_new=parseRustTestOutput.test.ts covers one section only; seam=none (pure parser); no_claim=which output prints the later header
test('a libtest header after a complete section reads unverified when its own summary never came', () => {
  // Arrange
  const stdoutLines = [
    'running 1 test',
    `test ${TEST_NAME} ... ok`,
    OK_SUMMARY,
    'running 1 test',
  ]

  // Act
  const verdict = parseRustTestOutput({
    stdoutLines,
    testName: TEST_NAME,
    exitCode: 0,
    truncated: false,
  })

  // Assert
  assert.deepEqual(verdict, {
    outcome: 'unverified',
    reason: `libtest printed no result summary for "${TEST_NAME}", so its outcome is unknown.`,
    exitCode: 0,
    passed: 0,
    failed: 0,
    ignored: 0,
    ranCount: 1,
  })
})

// Value: protects=the test's status line must lie in the same section as the summary that confirms it: a later section with a summary but without the test's own line reads unverified; fails_when=the status line is searched across all sections; why_new=no test splits the status line and the summary across two headers; seam=none; no_claim=none beyond protects
test('a later section whose summary has no status line of the test in it reads unverified', () => {
  // Arrange
  const stdoutLines = [
    'running 1 test',
    `test ${TEST_NAME} ... ok`,
    OK_SUMMARY,
    'running 1 test',
    OK_SUMMARY,
  ]

  // Act
  const verdict = parseRustTestOutput({
    stdoutLines,
    testName: TEST_NAME,
    exitCode: 0,
    truncated: false,
  })

  // Assert
  assert.equal(verdict.outcome, 'unverified')
  assert.equal(
    verdict.reason,
    `libtest output did not attribute the run to "${TEST_NAME}".`,
  )
})

// Value: protects=the header, the test's status line and the summary must come in that order: a status line printed only after the summary does not confirm it; fails_when=the status line may follow the summary; why_new=no test orders the status line after the summary; seam=none; no_claim=none beyond protects
test("the test's status line printed after the summary does not confirm the run", () => {
  // Arrange
  const stdoutLines = ['running 1 test', OK_SUMMARY, `test ${TEST_NAME} ... ok`]

  // Act
  const verdict = parseRustTestOutput({
    stdoutLines,
    testName: TEST_NAME,
    exitCode: 0,
    truncated: false,
  })

  // Assert
  assert.equal(verdict.outcome, 'unverified')
  assert.equal(
    verdict.reason,
    `libtest output did not attribute the run to "${TEST_NAME}".`,
  )
})

// ------------------------------------------------------------------ debug information a workspace profile strips

/**
 * Builds the fixture's test on the given system with stops in `pantry-types` and `pantry-core`, with a fake Cargo.
 * @returns The `cargo test` selection of the build (after its own flags) and the selection of the environment capture (before Codebook's runner).
 */
async function selectionsOn(
  context: { after(callback: () => Promise<void>): void },
  platform: NodeJS.Platform,
) {
  const workspace = await createRustWorkspace(context)
  const cargo = createRustSpawner(workspace)
  await buildAndVerifyRustTestBinary(
    { cargo: 'cargo', rustc: 'rustc' },
    rustPlan(workspace, { debugInfoPackages: ['pantry-types', 'pantry-core'] }),
    new AbortController().signal,
    {
      spawner: cargo.spawner,
      clock: createLibraryClock(),
      env: { PATH: '/usr/bin:/bin' },
      platform,
    },
  )
  const buildArguments = cargo.requestsOf('build')[0]?.arguments ?? []
  const captureArguments = cargo.requestsOf('capture')[0]?.arguments ?? []
  const runnerIndex = captureArguments.findIndex((argument) =>
    argument.startsWith("target.'cfg(all())'.runner="),
  )
  return {
    // The build alone ends with the settings that make Cargo count its steps.
    build: buildArguments.slice(3, -4),
    // The capture's selection sits between `test` and the `--config` of Codebook's runner.
    capture: captureArguments.slice(1, runnerIndex - 1),
  }
}

// Value: protects=on macOS each package that owns the test file or a stop is built with debug information on, nothing of it stripped and its object files kept (split-debuginfo unpacked), identically in the build and in the environment capture, so a workspace profile with `strip` or `split-debuginfo = "off"` cannot leave the stops unbound and the capture finds the binary fresh; fails_when=strip or split-debuginfo is not overridden, or the capture selects with other settings than the build; why_new=buildRustTestBinary.test.ts pins the Linux list only; seam=the platform the build is given; no_claim=that Cargo applies a package override of strip to the linked test binary (the Cargo book lists strip among the keys a package override may set)
test('on macOS the build and the capture keep debug information unstripped for each package that owns a stop', async (context) => {
  // Arrange
  const platform = 'darwin'

  // Act
  const selections = await selectionsOn(context, platform)

  // Assert
  assert.deepEqual(selections.build, [
    '--package',
    'pantry-types',
    '--lib',
    '--config',
    'profile.test.package.pantry-types.debug=true',
    '--config',
    'profile.test.package.pantry-types.strip="none"',
    '--config',
    'profile.test.package.pantry-types.opt-level=0',
    '--config',
    'profile.test.package.pantry-types.split-debuginfo="unpacked"',
    '--config',
    'profile.test.package.pantry-core.debug=true',
    '--config',
    'profile.test.package.pantry-core.strip="none"',
    '--config',
    'profile.test.package.pantry-core.opt-level=0',
    '--config',
    'profile.test.package.pantry-core.split-debuginfo="unpacked"',
  ])
  assert.deepEqual(selections.capture, selections.build)
})

// Value: protects=on Linux each package that owns a stop is built with debug information on and nothing of it stripped, and the workspace's own split-debuginfo stays (the debug information then sits in the binary or in files the debugger reads), identically in the build and in the capture; fails_when=strip is not overridden on Linux, or macOS's split-debuginfo setting is passed there too; why_new=the macOS list above differs; seam=the platform the build is given; no_claim=how lldb-dap reads split DWARF
test('on Linux the build and the capture keep debug information unstripped and leave split-debuginfo alone', async (context) => {
  // Arrange
  const platform = 'linux'

  // Act
  const selections = await selectionsOn(context, platform)

  // Assert
  assert.deepEqual(selections.build, [
    '--package',
    'pantry-types',
    '--lib',
    '--config',
    'profile.test.package.pantry-types.debug=true',
    '--config',
    'profile.test.package.pantry-types.strip="none"',
    '--config',
    'profile.test.package.pantry-types.opt-level=0',
    '--config',
    'profile.test.package.pantry-core.debug=true',
    '--config',
    'profile.test.package.pantry-core.strip="none"',
    '--config',
    'profile.test.package.pantry-core.opt-level=0',
  ])
  assert.deepEqual(selections.capture, selections.build)
})

// ------------------------------------------------------------------ the probed program's absolute path

/**
 * A program check that holds programs at the given paths and records every path it was asked about.
 * @returns `isProgramFile` for the toolchain probe and `asked`, in order.
 */
function programFiles(programs: string[]) {
  const asked: string[] = []
  const isProgramFile = async (path: string): Promise<boolean> => {
    asked.push(path)
    return programs.includes(path)
  }
  return { isProgramFile, asked }
}

/**
 * A probe that answers `--version` for the given programs and records every call as `<program> <arguments>`.
 * @returns The probe and its calls.
 */
function versionProbe(versions: Record<string, string>) {
  const calls: string[] = []
  const probe: RustToolProbe = async (program, args) => {
    const call = `${program} ${args.join(' ')}`
    calls.push(call)
    const version = args[0] === '--version' ? versions[program] : undefined
    return { ok: version !== undefined, stdout: version ?? '' }
  }
  return { probe, calls }
}

// Value: protects=the run starts the very cargo, rustc and lldb-dap files whose versions the probe read: each bare name is found on PATH as an absolute path before its probe, and that path is what the run keeps, so a relative PATH entry (read from the probe's temporary folder, then from the workspace) can never make the probe and the run start different files; fails_when=a bare name is probed or kept, or a relative PATH entry is looked in; why_new=resolveRustToolchain.test.ts names no PATH; seam=the editor environment's PATH, the program check and the probe; no_claim=what codebook_status shows (environment.ts picks versions only)
test('the toolchain keeps the absolute PATH programs whose versions answered and never looks in a relative PATH entry', async () => {
  // Arrange
  const files = programFiles([
    'bin/cargo',
    '/opt/rust/bin/cargo',
    '/opt/rust/bin/rustc',
    '/usr/lib/llvm/bin/lldb-dap-21',
  ])
  const tools = versionProbe({
    '/opt/rust/bin/cargo': 'cargo 1.100.0 (8f1c2a3b4 2026-11-14)',
    '/opt/rust/bin/rustc': 'rustc 1.100.0 (3c1a2b9d4 2026-11-20)',
    '/usr/lib/llvm/bin/lldb-dap-21': 'lldb-dap version 21.0.0',
  })

  // Act
  const status = await probeRustToolchain(
    '/repo',
    new AbortController().signal,
    {
      probe: tools.probe,
      platform: 'linux',
      home: '/home/learner',
      env: { PATH: 'bin::/opt/rust/bin:/usr/lib/llvm/bin' },
      fileExists: async () => true,
      isProgramFile: files.isProgramFile,
    },
  )

  // Assert
  assert.equal(status.ready, true)
  assert.deepEqual(status.executables, {
    cargo: '/opt/rust/bin/cargo',
    rustc: '/opt/rust/bin/rustc',
    lldbDap: '/usr/lib/llvm/bin/lldb-dap-21',
  })
  assert.deepEqual(
    tools.calls.filter((call) => !call.startsWith('/')),
    [],
  )
  assert.deepEqual(
    files.asked.filter((path) => !path.startsWith('/')),
    [],
  )
})

// Value: protects=a bare name no absolute PATH folder holds is never probed by that name: the probe goes on to `$CARGO_HOME/bin`, and the run keeps that absolute path; fails_when=the bare name is probed when PATH holds no program of that name, so the spawn's own lookup decides which file answers; why_new=the test above finds every program on PATH; seam=the PATH, the program check and the probe; no_claim=none beyond protects
test('a cargo that no absolute PATH folder holds is probed in CARGO_HOME and never by its bare name', async () => {
  // Arrange
  const files = programFiles([])
  const tools = versionProbe({
    '/srv/cargo-home/bin/cargo': 'cargo 1.100.0 (8f1c2a3b4 2026-11-14)',
    '/srv/cargo-home/bin/rustc': 'rustc 1.100.0 (3c1a2b9d4 2026-11-20)',
  })

  // Act
  const status = await probeRustToolchain(
    '/repo',
    new AbortController().signal,
    {
      probe: tools.probe,
      platform: 'linux',
      home: '/home/learner',
      env: { PATH: '/usr/bin', CARGO_HOME: '/srv/cargo-home' },
      fileExists: async () => true,
      isProgramFile: files.isProgramFile,
    },
  )

  // Assert
  assert.equal(status.executables.cargo, '/srv/cargo-home/bin/cargo')
  assert.deepEqual(tools.calls, [
    '/srv/cargo-home/bin/cargo --version',
    '/srv/cargo-home/bin/rustc --version',
  ])
})

// ------------------------------------------------------------------ a test file two targets share as their root

// Value: protects=a test file that two targets of its package name as their root (two `[[test]]` entries with one path) is refused as target-ambiguous naming exactly those two when no target is declared, instead of falling through to the package's library, which may not compile the file at all; fails_when=several exact root matches go on to the place-based guess and the library is planned; why_new=planRustTestExecution.test.ts covers one root or none; seam=the metadata the fake Cargo prints; no_claim=how Cargo itself builds two targets with one root
test('a test file two targets share as their root is refused as target-ambiguous naming those two when no target is declared', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const metadata: {
    packages: Array<{
      name: string
      targets: Array<{ name: string; kind: string[]; src_path: string }>
    }>
  } = JSON.parse(workspace.metadataJson())
  const sharedRoot = workspace.file('crates/types/src/near_misses.rs')
  metadata.packages[0]?.targets.push(
    { name: 'api', kind: ['test'], src_path: sharedRoot },
    { name: 'smoke', kind: ['test'], src_path: sharedRoot },
  )
  const cargo = createRustSpawner(workspace, {
    metadata: (control) => {
      control.stdout(`${JSON.stringify(metadata)}\n`)
      control.exit(0)
    },
  })

  // Act
  const failure = await planRustTestExecution(
    workspace.root,
    'cargo',
    rustConfiguration(workspace),
    new AbortController().signal,
    { spawner: cargo.spawner, clock: createLibraryClock(), env: {} },
  ).then(
    () => undefined,
    (error: unknown) => error,
  )

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.deepEqual(failure.details, {
    reason: 'target-ambiguous',
    sideEffects: 'none',
    package: 'pantry-types',
    path: 'crates/types/src/near_misses.rs',
    candidates: [
      { kind: 'test', name: 'api' },
      { kind: 'test', name: 'smoke' },
    ],
  })
})

// ------------------------------------------------------------------ the Rust formatters under a non-ASCII folder

/**
 * Writes a toolchain sysroot with `lib/rustlib/etc/lldb_lookup.py` in a new folder whose name holds `name`.
 * @returns The canonical sysroot and the canonical path of `lldb_lookup.py`.
 */
async function sysrootNamed(
  context: { after(callback: () => Promise<void>): void },
  name: string,
) {
  const parent = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-sysroot-')),
  )
  context.after(() => removeTestFolder(parent))
  const sysroot = join(parent, name)
  const etc = join(sysroot, 'lib', 'rustlib', 'etc')
  await mkdir(etc, { recursive: true })
  await writeFile(
    join(etc, 'lldb_lookup.py'),
    'def __lldb_init_module(d, i): pass\n',
  )
  return { sysroot, script: await realpath(join(etc, 'lldb_lookup.py')) }
}

// Value: protects=a rustup home in a folder named in Japanese, or with a letter written as a base letter and a combining accent, still loads the toolchain's Rust formatters, so String and Vec read as values there too; fails_when=the safe-path check accepts ASCII only and initCommands stays empty; why_new=buildRustEnvironment.test.ts uses ASCII folders only; seam=the sysroot folder on disk; no_claim=that lldb-dap's Python imports a module from a non-ASCII folder (no lldb-dap runs here)
test('the Rust formatters load from a sysroot whose folder name holds Japanese letters and a combining accent', async (context) => {
  // Arrange
  const { sysroot, script } = await sysrootNamed(
    context,
    '開発-cafe\u0301 toolchain',
  )

  // Act
  const commands = await resolveRustPrettyPrinterCommands(sysroot, 'darwin')

  // Assert
  assert.deepEqual(commands, {
    scriptPath: script,
    initCommands: [`command script import "${script}"`],
  })
})

// Value: protects=a sysroot folder name holding a text-direction mark (a format character that makes the command read otherwise than it runs) still gets no formatter command; fails_when=the safe-path check is widened to every character; why_new=the Unicode test above shows letters pass, this one that the widening stops at format characters; seam=the sysroot folder on disk; no_claim=every format character
test('a sysroot folder name holding a text-direction mark gets no formatter command', async (context) => {
  // Arrange
  const { sysroot } = await sysrootNamed(context, 'toolchain\u202e')

  // Act
  const commands = await resolveRustPrettyPrinterCommands(sysroot, 'darwin')

  // Assert
  assert.equal(commands, undefined)
})
