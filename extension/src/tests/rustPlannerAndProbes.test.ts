import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  EXTENSION_BUILD_KILL_GRACE_MS,
  NODE_SERVER_STOP_DEADLINE_MS,
  RUST_TOOLCHAIN_PROBE_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'
import { OwnedRustTestRun } from '../ownedRustTestRun'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestConfiguration } from '../rustTestConfigSchemas'
import type { RustToolchainStatus } from '../rustTestRuntimeTypes'
import { createRustToolchainStatusCheck } from '../utils/createRustToolchainStatusCheck'
import {
  planRustTestExecution,
  type RustTestExecutionPlan,
} from '../utils/planRustTestExecution'
import {
  probeRustToolchain,
  type RustToolProbe,
} from '../utils/resolveRustToolchain'
import { sleepUntilAborted } from '../utils/sleepUntilAborted'
import { waitWithin } from '../utils/waitWithin'

import { createManualClock } from './utils/createManualClock'
import { defer } from './utils/defer'
import { createLibraryClock } from './utils/libraryRouteFixture'
import { createEnvironmentWith } from './utils/nodeServerEnvironment'
import {
  createRustSpawner,
  type RustCommandScripts,
  type RustProcessControl,
} from './utils/rustCommandSpawner'
import { FakeRustDebugger } from './utils/rustTestRunHarness'
import {
  createRustWorkspace,
  rustConfiguration,
  type RustWorkspace,
} from './utils/rustWorkspaceFixture'

/** Plans the declaration against the fixture workspace with a fake Cargo; returns the plan or what it threw. */
async function planWith(
  workspace: RustWorkspace,
  configuration: RustTestConfiguration,
  scripts: RustCommandScripts = {},
) {
  const cargo = createRustSpawner(workspace, scripts)
  let plan: RustTestExecutionPlan | undefined
  let failure: unknown
  try {
    plan = await planRustTestExecution(
      workspace.root,
      'cargo',
      configuration,
      new AbortController().signal,
      { spawner: cargo.spawner, clock: createLibraryClock(), env: {} },
    )
  } catch (error) {
    failure = error
  }
  return { plan, failure }
}

/** A declaration whose test file is `path` with its true hash, whose stop is line 2 of that file, and whose `target` is as given. */
function declaredTargetFor(
  workspace: RustWorkspace,
  path: string,
  target: RustTestConfiguration['target'],
): RustTestConfiguration {
  return rustConfiguration(workspace, {
    testFile: path,
    testHash: workspace.hash(path),
    source: { path, hash: workspace.hash(path), line: 2, column: 5 },
    target,
  })
}

/** The shape of `cargo metadata` output a test extends with a target. */
type MetadataDocument = {
  packages: Array<{
    name: string
    targets: Array<{ name: string; kind: string[]; src_path: string }>
  }>
}

// protects=a declared target resolves the ambiguity the planner refuses for a module the library and a binary share, and the run builds that target; fails_when=a declared target is ignored or refused although it could compile the file; no_claim=which target's module tree really holds the module (Cargo's module tree is not read)
test('a declared bin target plans a module the library and the binary share', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declaredTargetFor(workspace, 'crates/core/src/walk.rs', {
      kind: 'bin',
      name: 'fallow',
    }),
  )

  // Assert
  assert.ok(plan, String(failure))
  assert.equal(plan.packageName, 'fallow-core')
  assert.deepEqual(plan.target, {
    kind: 'bin',
    name: 'fallow',
    srcRealPath: workspace.file('crates/core/src/main.rs'),
  })
})

// protects=when the package holds two integration targets that each define the test, a declared target whose root is not the cited test file is refused, so the other target's same-named test never runs while the chat explains the cited file; fails_when=the declared target is selected without checking that it could compile the test file; no_claim=a test file in a module below tests/ (every target of the package could compile it)
test('a declared integration target that does not compile the cited test file is refused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  await writeFile(
    workspace.file('crates/core/tests/smoke.rs'),
    '#[test]\nfn api_works() {\n    assert_eq!(3, 3);\n}\n',
  )
  const metadata = JSON.parse(workspace.metadataJson()) as MetadataDocument
  metadata.packages
    .find((entry) => entry.name === 'fallow-core')
    ?.targets.push({
      name: 'smoke',
      kind: ['test'],
      src_path: join(workspace.root, 'crates/core/tests/smoke.rs'),
    })

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declaredTargetFor(workspace, 'crates/core/tests/api.rs', {
      kind: 'test',
      name: 'smoke',
    }),
    {
      metadata: (control) => {
        control.stdout(`${JSON.stringify(metadata)}\n`)
        control.exit(0)
      },
    },
  )

  // Assert
  assert.equal(plan, undefined)
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(
    failure.message,
    'No test target named "smoke" of package "fallow-core" could compile test file "crates/core/tests/api.rs"; declare target as one of details.candidates.',
  )
  assert.deepEqual(failure.details, {
    reason: 'target-not-found',
    sideEffects: 'none',
    package: 'fallow-core',
    path: 'crates/core/tests/api.rs',
    candidates: [{ kind: 'test', name: 'api' }],
  })
})

// protects=a module under src/ declared with an integration test target is refused, as the inferred path never gives a src/ module to an integration test; fails_when=a declared integration target is accepted for a library or binary module; no_claim=a module an integration test includes with #[path]
test('a module under src/ declared with an integration test target is refused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { plan, failure } = await planWith(
    workspace,
    declaredTargetFor(workspace, 'crates/core/src/walk.rs', {
      kind: 'test',
      name: 'api',
    }),
  )

  // Assert
  assert.equal(plan, undefined)
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'target-not-found')
  assert.deepEqual(failure.details?.candidates, [
    { kind: 'lib', name: 'fallow_core' },
    { kind: 'bin', name: 'fallow' },
  ])
})

// protects=a declared target the package does not have is refused as target-not-found, listing the package's targets so the chat can declare one it has; fails_when=a missing declared target is planned or refused under another reason; no_claim=targets of other packages
test('a declared target the package does not have is refused with the package targets', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)

  // Act
  const { plan, failure } = await planWith(
    workspace,
    rustConfiguration(workspace, { target: { kind: 'bin' } }),
  )

  // Assert
  assert.equal(plan, undefined)
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_SOURCE_REFUSED')
  assert.equal(failure.message, 'Package "fallow-types" has no bin target.')
  assert.deepEqual(failure.details, {
    reason: 'target-not-found',
    sideEffects: 'none',
    package: 'fallow-types',
    candidates: [{ kind: 'lib', name: 'fallow_types' }],
  })
})

/** What each toolchain probe of a ready Mac prints, keyed by `<program> <arguments>`; `rustc --print sysroot` names a folder without formatters. */
const PROBE_ANSWERS: Record<string, string> = {
  'cargo --version': 'cargo 1.100.0 (8f1c2a3b4 2026-11-14)\n',
  'rustc --version': 'rustc 1.100.0 (3c1a2b9d4 2026-11-20)\n',
  '/usr/bin/xcrun --find lldb-dap':
    '/Library/Developer/CommandLineTools/usr/bin/lldb-dap\n',
  '/Library/Developer/CommandLineTools/usr/bin/lldb-dap --version':
    'lldb-dap version 21.0.0\n',
  '/usr/sbin/DevToolsSecurity -status':
    'Developer mode is currently enabled.\n',
  'rustc --print sysroot': '/codebook-test-sysroot\n',
}

/**
 * Answers the toolchain probes from {@link PROBE_ANSWERS}, except one that prints nothing and never exits; with `endsOn: 'never'` its tree outlives every signal, as a rustup proxy installing a toolchain can.
 * @param hangingCall - The `<program> <arguments>` that hangs.
 * @param held - Receives the hanging probe's control, so the test can end it later.
 */
function probeScript(
  hangingCall: string,
  held: RustProcessControl[],
): (control: RustProcessControl) => void {
  return (control): void => {
    const call = `${control.request.executable} ${control.request.arguments.join(' ')}`
    if (call === hangingCall) {
      held.push(control)
      return
    }
    const answer = PROBE_ANSWERS[call]
    if (answer !== undefined) control.stdout(answer)
    control.exit(answer === undefined ? 1 : 0)
  }
}

/**
 * A `rust-test` run whose toolchain probes go to a spawner: the run's own (`spawner`) or the one its toolchain dependencies name, which stays outside the run's record. Both hang the same probe, so only where it went differs.
 * @param workspace - The fixture workspace.
 * @param hangingCall - The probe that hangs.
 * @param resolvesFormatters - Whether the run resolves its formatters itself (`rustc --print sysroot`) instead of a fake that answers none.
 */
function probingRun(
  workspace: RustWorkspace,
  hangingCall: string,
  resolvesFormatters: boolean,
) {
  const held: RustProcessControl[] = []
  const cargo = createRustSpawner(
    workspace,
    { other: probeScript(hangingCall, held) },
    { endsOn: 'never' },
  )
  const unrecorded = createRustSpawner(
    workspace,
    { other: probeScript(hangingCall, held) },
    { endsOn: 'never' },
  )
  const runClock = createManualClock()
  const buildClock = createLibraryClock()
  const run = new OwnedRustTestRun({
    runId: 'rust-run-probes',
    workspace: workspace.root,
    configuration: rustConfiguration(workspace),
    citedSources: [],
    debugger: new FakeRustDebugger(),
    toolchainDeps: {
      platform: 'darwin',
      home: '/Users/learner',
      env: {},
      fileExists: async () => true,
      spawner: unrecorded.spawner,
      clock: buildClock,
    },
    spawner: cargo.spawner,
    buildClock,
    runClock: {
      now: runClock.now,
      set: (callback, delayMs) => {
        const timer = runClock.setTimeout(callback, delayMs)
        return (): void => runClock.clearTimeout(timer)
      },
    },
    env: { PATH: '/usr/bin:/bin', HOME: '/Users/learner' },
    ...(resolvesFormatters
      ? {}
      : { resolvePrettyPrinter: async () => undefined }),
  })
  return { run, cargo, unrecorded, held, runClock, buildClock }
}

/** Times out the hanging probe: its own deadline, then SIGTERM and SIGKILL, each followed by the kill grace its tree outlives. */
async function outliveProbeTimeout(
  probing: ReturnType<typeof probingRun>,
): Promise<void> {
  await probing.buildClock.advance(RUST_TOOLCHAIN_PROBE_TIMEOUT_MS)
  await waitUntil(
    () => probing.cargo.signals.length === 1,
    'the probe was sent SIGTERM at its timeout',
    5_000,
  )
  await probing.buildClock.advance(EXTENSION_BUILD_KILL_GRACE_MS)
  await waitUntil(
    () => probing.cargo.signals.length === 2,
    'the probe was sent SIGKILL',
    5_000,
  )
  await probing.buildClock.advance(EXTENSION_BUILD_KILL_GRACE_MS)
}

// protects=a toolchain probe of the run that outlives its timeout (DevToolsSecurity unread, the run goes on) is recorded like a Cargo tree: the stop signals it again, names it by program and pid in cleanup-unconfirmed, and a later stop resolves once it is gone; fails_when=the run's probes spawn outside its recording spawner, so the stop reads confirmed while the probe tree lives; no_claim=a real process group (the fake ignores every signal)
test('a toolchain probe that outlives its timeout is named at the stop and signalled again', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const probing = probingRun(
    workspace,
    '/usr/sbin/DevToolsSecurity -status',
    false,
  )
  const preparing = probing.run.prepare()
  await waitUntil(
    () => probing.held.length === 1,
    'the Developer Mode probe started',
    5_000,
  )
  await outliveProbeTimeout(probing)
  await preparing

  // Act
  const firstStop = probing.run.stop().catch((error: unknown) => error)
  await waitUntil(
    () => probing.cargo.signals.length === 3,
    'the stop signalled the probe tree again',
    5_000,
  )
  probing.runClock.advance(NODE_SERVER_STOP_DEADLINE_MS)
  const first = await firstStop
  probing.held[0]?.exit(null)
  await probing.run.stop()

  // Assert
  assert.equal(probing.unrecorded.requests.length, 0)
  assert.ok(first instanceof StudyError)
  assert.equal(first.details?.reason, 'cleanup-unconfirmed')
  assert.deepEqual(first.details?.remainingProcesses, [
    'DevToolsSecurity (process group 4104) may still be running',
  ])
  assert.deepEqual(probing.cargo.signals, [
    { kind: 'other', signal: 'SIGTERM' },
    { kind: 'other', signal: 'SIGKILL' },
    { kind: 'other', signal: 'SIGKILL' },
  ])
  assert.equal(probing.run.view().cleanupConfirmed, true)
})

// protects=the run's `rustc --print sysroot`, which runs in the workspace where rustup may install a pinned toolchain, is recorded like a Cargo tree: a tree that outlives its timeout is named at the stop, which then reads unconfirmed; fails_when=the formatter probe spawns outside the run's recording spawner; no_claim=a real rustup install
test('a rustc sysroot probe that outlives its timeout is named at the stop', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const probing = probingRun(workspace, 'rustc --print sysroot', true)
  const preparing = probing.run.prepare()
  await waitUntil(
    () => probing.held.length === 1,
    'the sysroot probe started',
    5_000,
  )
  await outliveProbeTimeout(probing)
  await preparing

  // Act
  const stopping = probing.run.stop().catch((error: unknown) => error)
  await waitUntil(
    () => probing.cargo.signals.length === 3,
    'the stop signalled the sysroot probe tree again',
    5_000,
  )
  probing.runClock.advance(NODE_SERVER_STOP_DEADLINE_MS)
  const failure = await stopping

  // Assert
  assert.equal(probing.unrecorded.requests.length, 0)
  assert.equal(probing.run.view().prettyPrintersLoaded, false)
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'cleanup-unconfirmed')
  assert.deepEqual(failure.details?.remainingProcesses, [
    'rustc (process group 4110) may still be running',
  ])
  assert.equal(probing.run.view().cleanupConfirmed, false)
  probing.held[0]?.exit(null)
})

/** What the passive probe of a ready machine answers. */
const READY_TOOLCHAIN: RustToolchainStatus = {
  ready: true,
  missing: [],
  cargoVersion: 'cargo 1.100.0',
  hasCargoManifest: true,
  executables: { cargo: '/opt/cargo/bin/cargo' },
}

// protects=a status call whose wait ends while the probe still runs answers not ready, says the check still runs and that the next call answers, and states no version, manifest or Developer Mode fact it did not read; fails_when=the call waits for the probe, or a fact appears that no probe read; no_claim=the length of the editor's wait (the environment test)
test('a status call past its wait reads the toolchain check as still running and states no fact', async () => {
  // Arrange
  const held = defer<RustToolchainStatus>()
  const check = createRustToolchainStatusCheck({
    probe: () => held.promise,
    now: () => 0,
  })

  // Act
  const status = await check({ waitMs: 50 })
  held.resolve(READY_TOOLCHAIN)

  // Assert
  assert.deepEqual(status, {
    ready: false,
    missing: [
      'The Rust toolchain check (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode) did not answer within 0.05 seconds and is still running; nothing of the repository was run. Call codebook_status again: it answers with what the check found.',
    ],
    executables: {},
  })
})

// protects=the answer of a probe that outlasted a status wait serves the next call even after the reuse time, so a slow toolchain never reads "still running" at every poll; the call after that probes again; fails_when=the late answer is dropped once the reuse time passed and a new probe starts; no_claim=a probe that threw (probed again at once)
test('the answer of a probe that outlasted a status wait serves the next call whatever its age', async () => {
  // Arrange
  let nowMs = 0
  let probes = 0
  const held = defer<RustToolchainStatus>()
  const check = createRustToolchainStatusCheck({
    probe: () => {
      probes += 1
      return probes === 1 ? held.promise : Promise.resolve(READY_TOOLCHAIN)
    },
    now: () => nowMs,
    reuseMs: 10_000,
  })
  const waiting = await check({ waitMs: 50 })
  held.resolve({ ...READY_TOOLCHAIN, cargoVersion: 'cargo 1.99.0' })
  await held.promise
  nowMs = 60_000

  // Act
  const next = await check({ waitMs: 50 })
  const probesForNext = probes
  await check({ waitMs: 50 })

  // Assert
  assert.equal(waiting.ready, false)
  assert.deepEqual(next, { ...READY_TOOLCHAIN, cargoVersion: 'cargo 1.99.0' })
  assert.equal(probesForNext, 1)
  assert.equal(probes, 2)
})

// protects=codebook_status answers within its wait while the passive Rust probe hangs (a rustup proxy installing a toolchain), reading rust-test not ready with no toolchain fact, and the next status call answers with the probe's result; fails_when=the status call waits for the probe without a bound; no_claim=the probe's own per-program deadlines
test('codebook_status answers within its wait while the Rust toolchain probe still runs', async (context) => {
  // Arrange
  const readyMac: RustToolchainStatus = {
    ready: true,
    missing: [],
    cargoVersion: 'cargo 1.100.0 (abc 2026-11-01)',
    rustcVersion: 'rustc 1.100.0 (def 2026-11-01)',
    lldbDapVersion: 'lldb-dap 26.6',
    hasCargoManifest: true,
    developerMode: 'enabled',
    executables: {
      cargo: '/Users/ada/.cargo/bin/cargo',
      rustc: '/Users/ada/.cargo/bin/rustc',
      lldbDap: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    },
  }
  const held = defer<RustToolchainStatus>()
  context.after(() => held.resolve(readyMac))
  const { environment } = await createEnvironmentWith(context, {
    gaps: [],
    rustTestModules: {
      './lldbDebugAdapter': {
        LldbDebugAdapterHost: class {
          dispose(): void {}
        },
      },
      './utils/resolveRustToolchain': {
        probeRustToolchain: () => held.promise,
      },
    },
  })

  // Act
  const answered = await waitWithin(environment.prerequisites(), {
    timeoutMs: 15_000,
    signal: new AbortController().signal,
    sleep: sleepUntilAborted,
  })
  held.resolve(readyMac)
  const next = await environment.prerequisites()

  // Assert
  assert.ok(answered, 'codebook_status did not answer within 15 s')
  // The environment answers from its own realm: a clone compares by value.
  const waiting = structuredClone(answered.profiles?.['rust-test'])
  assert.equal(waiting?.ready, false)
  assert.deepEqual(waiting?.missing, [
    'The Rust toolchain check (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode) did not answer within 2 seconds and is still running; nothing of the repository was run. Call codebook_status again: it answers with what the check found.',
  ])
  assert.equal(JSON.stringify(waiting?.rustToolchain), '{}')
  assert.deepEqual(structuredClone(next.profiles?.['rust-test']), {
    ready: true,
    missing: [],
    rustToolchain: {
      cargoVersion: 'cargo 1.100.0 (abc 2026-11-01)',
      rustcVersion: 'rustc 1.100.0 (def 2026-11-01)',
      lldbDapVersion: 'lldb-dap 26.6',
      hasCargoManifest: true,
      developerMode: 'enabled',
    },
  })
})

/** The answer of `lldb-dap --version` from Apple Command Line Tools 26.6, line by line, as the probe gives it (trimmed). */
const COMMAND_LINE_TOOLS_LLDB_DAP_ANSWER = [
  'lldb-dap: LLVM (http://llvm.org/):',
  '  LLVM version 21.0.0',
  '  Optimized build.',
  'liblldb: lldb-2100.0.17.203',
  'Apple Swift version 6.3.3 (…)',
].join('\n')

/**
 * Probes the toolchain of a Mac with Cargo and rustc whose Command Line Tools' `lldb-dap` answers `--version` as given; no program runs.
 * @param lldbDapAnswer - What `lldb-dap --version` prints.
 * @returns The toolchain status.
 */
function probeWithLldbDapAnswer(
  lldbDapAnswer: string,
): Promise<RustToolchainStatus> {
  const answers: Record<string, string> = {
    'cargo --version': 'cargo 1.100.0 (8f1c2a3b4 2026-11-14)',
    'rustc --version': 'rustc 1.100.0 (3c1a2b9d4 2026-11-20)',
    '/usr/bin/xcrun --find lldb-dap':
      '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    '/Library/Developer/CommandLineTools/usr/bin/lldb-dap --version':
      lldbDapAnswer,
    '/usr/sbin/DevToolsSecurity -status':
      'Developer mode is currently enabled.',
  }
  const probe: RustToolProbe = async (program, args) => {
    const stdout = answers[`${program} ${args.join(' ')}`]
    return { ok: stdout !== undefined, stdout: stdout ?? '' }
  }
  return probeRustToolchain('/repo', new AbortController().signal, {
    probe,
    platform: 'darwin',
    home: '/Users/learner',
    env: {},
    fileExists: async () => true,
  })
}

// protects=codebook_status names lldb-dap's version from the line that holds it, with the liblldb build, not the header line Apple's lldb-dap prints first (observed in Cursor on the QA build of 681c5917b: "lldb-dap: LLVM (http://llvm.org/):"); fails_when=the first line is read as the version; no_claim=the output of LLVM releases other than Command Line Tools 26.6
test('lldb-dap reads its LLVM version and liblldb build, not the header line', async () => {
  // Arrange
  const answer = COMMAND_LINE_TOOLS_LLDB_DAP_ANSWER

  // Act
  const status = await probeWithLldbDapAnswer(answer)

  // Assert
  assert.equal(status.ready, true)
  assert.equal(
    status.lldbDapVersion,
    'LLVM version 21.0.0 (lldb-2100.0.17.203)',
  )
  assert.equal(status.cargoVersion, 'cargo 1.100.0 (8f1c2a3b4 2026-11-14)')
})

// protects=an lldb-dap that answers --version in one line is named by that line, whether or not it holds the word version; fails_when=a one-line answer is dropped or rewritten; no_claim=which lldb-dap releases print one line
test('a one-line lldb-dap version answer reads that line', async () => {
  // Arrange
  const withVersionWord = 'lldb-dap version 21.0.0'
  const withoutVersionWord = 'lldb-dap 21.0.0'

  // Act
  const first = await probeWithLldbDapAnswer(withVersionWord)
  const second = await probeWithLldbDapAnswer(withoutVersionWord)

  // Assert
  assert.equal(first.lldbDapVersion, 'lldb-dap version 21.0.0')
  assert.equal(second.lldbDapVersion, 'lldb-dap 21.0.0')
})
