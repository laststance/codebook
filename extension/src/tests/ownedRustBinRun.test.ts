import assert from 'node:assert/strict'
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import type * as vscode from 'vscode'

import { NODE_SERVER_STOP_DEADLINE_MS } from '../constants'
import { StudyError } from '../errors'
import { OwnedRustBinRun } from '../ownedRustBinRun'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustBinConfiguration } from '../rustBinConfigSchemas'
import type {
  RustBinEnd,
  RustBinHistorySink,
  RustBinRunQuestion,
  RustBinTargetFacts,
} from '../rustBinRuntimeTypes'
import type {
  BuildProcess,
  BuildProcessExit,
  BuildSpawner,
  BuildSpawnRequest,
} from '../utils/buildProcessTypes'
import { createRustBinRunAsker } from '../utils/createRustBinRunAsker'
import { describeRustBinViewStatus } from '../utils/describeRustBinViewStatus'
import { nextRustBinState } from '../utils/nextRustBinState'
import { projectRustBinState } from '../utils/projectRustBinState'
import { readFileIdentity } from '../utils/readFileIdentity'
import type { RunClock } from '../utils/runningTimeLimit'
import { verifyRustBinaryForLaunch } from '../utils/verifyRustBinaryForLaunch'
import { verifyRustBinCwd } from '../utils/verifyRustBinCwd'
import type {
  RustDebuggerStop,
  RustLldbEditorApi,
  RustLldbLaunchInput,
  RustTestDebugger,
} from '../vscodeRustLldbDebugger'

import { createManualClock } from './utils/createManualClock'
import { fakeLldbEditor } from './utils/fakeLldbDap'
import { createLibraryClock } from './utils/libraryRouteFixture'
import { removeTestFolder } from './utils/removeTestFolder'
import {
  artifactLine,
  recorderOutputPath,
  writeCaptureRecord,
} from './utils/rustCommandSpawner'

function createManualRunClock(): RunClock & {
  advance: (milliseconds: number) => void
} {
  const clock = createManualClock()
  return {
    now: () => clock.now(),
    set(callback, delayMs) {
      const id = clock.setTimeout(callback, delayMs)
      return (): void => clock.clearTimeout(id)
    },
    advance: (milliseconds): void => clock.advance(milliseconds),
  }
}

type RunFixture = {
  outer: string
  workspace: string
  cargoHome: string
  binary: string
  srcPath: string
  sourceHash: string
  config: RustBinConfiguration
  metadataJson: string
}

async function createRunFixture(
  context: { after(cb: () => Promise<void>): void },
  cwdRelative = '.',
): Promise<RunFixture> {
  const outer = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-owned-rust-bin-')),
  )
  context.after(() => removeTestFolder(outer))
  const workspace = join(outer, 'repo')
  const cargoHome = join(outer, 'cargo-home')
  const srcPath = join(workspace, 'crates/cli/src/list.rs')
  const mainPath = join(workspace, 'crates/cli/src/main.rs')
  const targetDirectory = join(workspace, 'target')
  const binary = join(targetDirectory, 'debug', 'pantry')
  await mkdir(dirname(srcPath), { recursive: true })
  await mkdir(dirname(binary), { recursive: true })
  await mkdir(cargoHome, { recursive: true })
  if (cwdRelative !== '.')
    await mkdir(join(workspace, cwdRelative), { recursive: true })
  const sourceText = 'pub fn run_list() {\n    let count = 3;\n}\n'
  await writeFile(srcPath, sourceText)
  await writeFile(mainPath, 'fn main() {}\n')
  await writeFile(
    join(workspace, 'Cargo.toml'),
    '[workspace]\nmembers = ["crates/*"]\n',
  )
  await writeFile(
    join(workspace, 'crates/cli/Cargo.toml'),
    '[package]\nname = "pantry-cli"\n',
  )
  await writeFile(binary, '#!/bin/sh\nexit 0\n')
  await chmod(binary, 0o755)
  const sourceHash = sha256(sourceText)
  const packageId = 'path+file:///ws/crates/cli#pantry-cli@0.1.0'
  const metadataJson = JSON.stringify({
    packages: [
      {
        id: packageId,
        name: 'pantry-cli',
        manifest_path: join(workspace, 'crates/cli/Cargo.toml'),
        features: {},
        targets: [
          {
            name: 'pantry',
            kind: ['bin'],
            src_path: await realpath(mainPath),
            'required-features': [],
          },
        ],
      },
    ],
    workspace_members: [packageId],
    target_directory: targetDirectory,
    workspace_root: workspace,
  })
  const config: RustBinConfiguration = {
    version: 1,
    adapter: 'cargo-bin',
    book: {
      bookId: 'rust-book',
      revision: 1,
      nodeId: 'list-cmd',
      anchorIndex: 0,
    },
    package: 'pantry-cli',
    bin: 'pantry',
    args: ['list', '--token', 'top-secret-arg'],
    cwd: cwdRelative,
    source: {
      path: 'crates/cli/src/list.rs',
      hash: sourceHash,
      line: 2,
      column: 5,
    },
    inspections: [{ path: 'count', mode: 'value', required: true }],
  }
  return {
    outer,
    workspace,
    cargoHome,
    binary: await realpath(binary),
    srcPath: await realpath(srcPath),
    sourceHash,
    config,
    metadataJson,
  }
}

function createToolchainStub(workspace: string) {
  return {
    resolveExecutable: async (name: string) =>
      name === 'cargo'
        ? '/usr/bin/cargo'
        : name === 'rustc'
          ? '/usr/bin/rustc'
          : '/usr/bin/lldb-dap',
    checkDeveloperMode: async () => 'enabled' as const,
    env: { PATH: '/usr/bin' },
    workspace,
  }
}

function createFakeSpawner(
  fixture: RunFixture,
  options: {
    onSpawn?: (req: BuildSpawnRequest) => BuildProcess | undefined
  } = {},
): { spawner: BuildSpawner; requests: BuildSpawnRequest[] } {
  const requests: BuildSpawnRequest[] = []
  const spawner: BuildSpawner = (request) => {
    requests.push(request)
    const custom = options.onSpawn?.(request)
    if (custom) return custom
    let resolveExit!: (exit: BuildProcessExit) => void
    let resolveGone!: () => void
    const exited = new Promise<BuildProcessExit>((resolve) => {
      resolveExit = resolve
    })
    const treeGone = new Promise<void>((resolve) => {
      resolveGone = resolve
    })
    let done = false
    const finish = (code: number | null): void => {
      if (done) return
      done = true
      resolveExit({ code, signal: null })
      resolveGone()
    }
    const child: BuildProcess = {
      pid: 7000 + requests.length,
      exited,
      treeGone,
      signalTree: () => finish(null),
      isTreeGone: () => done,
    }
    queueMicrotask(async () => {
      const [first] = request.arguments
      if (first === '--version') {
        if (request.executable.endsWith('cargo'))
          request.onOutput('cargo 1.100.0 (abc 2026-11-05)\n', 'stdout')
        else if (request.executable.endsWith('rustc'))
          request.onOutput('rustc 1.100.0 (def 2026-11-09)\n', 'stdout')
        else request.onOutput('lldb-dap 21.0.0\n', 'stdout')
        finish(0)
        return
      }
      if (first === '-vV') {
        request.onOutput('host: aarch64-apple-darwin\n', 'stdout')
        finish(0)
        return
      }
      if (first === 'metadata') {
        request.onOutput(`${fixture.metadataJson}\n`, 'stdout')
        finish(0)
        return
      }
      if (first === 'build') {
        request.onOutput(
          artifactLine({
            packageId: 'path+file:///ws/crates/cli#pantry-cli@0.1.0',
            name: 'pantry',
            kind: 'bin',
            srcPath: join(fixture.workspace, 'crates/cli/src/main.rs'),
            executable: fixture.binary,
            test: false,
          }),
          'stdout',
        )
        finish(0)
        return
      }
      if (request.arguments.includes('codebook_rust_recorder')) {
        const out = recorderOutputPath(request)
        await writeFile(out, '#!/bin/sh\nexit 0\n')
        await chmod(out, 0o755)
        finish(0)
        return
      }
      if (first === 'run') {
        await writeCaptureRecord(request, {
          folder: fixture.workspace,
          arguments: ['target/debug/pantry'],
          environment: {
            PATH: '/usr/bin',
            CARGO_PKG_NAME: 'pantry-cli',
          },
        })
        finish(0)
        return
      }
      finish(1)
    })
    return child
  }
  return { spawner, requests }
}

function createFakeDebugger(): {
  debugger: RustTestDebugger
  getInput: () => RustLldbLaunchInput | undefined
  stopCalls: number[]
  setStopResult: (result: RustDebuggerStop) => void
} {
  let launchInput: RustLldbLaunchInput | undefined
  const stopCalls: number[] = []
  let stopResult: RustDebuggerStop = {
    cleanupConfirmed: true,
    remainingProcesses: [],
  }
  return {
    debugger: {
      async launch(input): Promise<void> {
        launchInput = input
      },
      async continuePause(): Promise<void> {
        launchInput?.onResumed()
      },
      async stop(deadlineMs) {
        stopCalls.push(deadlineMs)
        return stopResult
      },
    },
    getInput: () => launchInput,
    stopCalls,
    setStopResult: (result): void => {
      stopResult = result
    },
  }
}

test('OwnedRustBinRun asks learner before history/build, runs binary with args in memory, records DAP exit without libtest parsing, and projects argCount only', async (context) => {
  // Arrange
  const fixture = await createRunFixture(context)
  const { spawner, requests } = createFakeSpawner(fixture)
  const fakeDbg = createFakeDebugger()
  const runClock = createManualRunClock()
  const questions: RustBinRunQuestion[] = []
  const historyEvents: Array<
    | { kind: 'target'; facts: RustBinTargetFacts }
    | { kind: 'output'; text: string }
    | { kind: 'end'; end: RustBinEnd }
  > = []
  let onConfirmedOrder = -1
  let buildOrder = -1
  let eventOrder = 0
  const historySink: RustBinHistorySink = {
    target(_ms, facts) {
      historyEvents.push({ kind: 'target', facts })
    },
    output(_ms, _ch, text) {
      historyEvents.push({ kind: 'output', text })
    },
    stop() {},
    end(_ms, end) {
      historyEvents.push({ kind: 'end', end })
    },
    flush() {},
  }
  const run = new OwnedRustBinRun({
    runId: 'run-bin-1',
    workspace: fixture.workspace,
    configuration: fixture.config,
    citedSources: [],
    debugger: fakeDbg.debugger,
    confirmRun: async (question) => {
      questions.push(question)
      // Nothing has built yet while confirming!
      assert.equal(
        requests.some((r) => r.arguments[0] === 'build'),
        false,
      )
      return true
    },
    onConfirmed: () => {
      onConfirmedOrder = ++eventOrder
      return historySink
    },
    spawner: (req) => {
      if (req.arguments[0] === 'build') buildOrder = ++eventOrder
      return spawner(req)
    },
    buildClock: createLibraryClock(),
    runClock,
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: fixture.outer,
    platform: 'darwin',
    toolchainDeps: createToolchainStub(fixture.workspace),
    resolvePrettyPrinter: async () => undefined,
  })

  // Act
  await run.prepare()
  const launch = fakeDbg.getInput()
  assert.ok(launch)
  assert.equal(launch.runProfile, 'rust-bin')
  assert.deepEqual(launch.args, ['list', '--token', 'top-secret-arg'])
  assert.equal(onConfirmedOrder > 0 && buildOrder > onConfirmedOrder, true)
  // Modal preview masked the secret token!
  assert.equal(questions[0]?.argsPreview.includes('top-secret-arg'), false)
  assert.equal(questions[0]?.argsPreview.includes('[masked]'), true)

  // Emit misleading libtest-like stdout and exit with non-zero code 2
  launch.onOutput('test result: ok. 1 passed; 0 failed\n', 'stdout')
  launch.onDeclaredStop(
    { sessionId: 's1', threadId: 1, generation: 1 },
    {
      stopIndex: 0,
      source: {
        path: 'crates/cli/src/list.rs',
        hash: fixture.sourceHash,
        line: 2,
        column: 5,
      },
      frame: { name: 'pantry_cli::list::run_list', line: 2, column: 5 },
      facts: [{ path: 'count', mode: 'value', display: '3' }],
      unavailableFacts: [],
      capturedAtMs: 10,
    },
  )
  assert.equal(run.view().state, 'paused')
  assert.equal(describeRustBinViewStatus(run.view()), 'Paused at stop 1 of 1')
  await run.continue({ sessionId: 's1', threadId: 1, generation: 1 })
  launch.onEnded(2)

  // Assert
  const view = run.view()
  assert.equal(view.state, 'ended')
  assert.deepEqual(view.outcome, { exitCode: 2 })
  assert.equal(view.argCount, 3)
  assert.equal(JSON.stringify(view).includes('top-secret-arg'), false)
  assert.equal(describeRustBinViewStatus(view), 'Exited with code 2')
  assert.equal(
    nextRustBinState(view, 1, { failed: false, ended: false }),
    'ended',
  )
  const projected = projectRustBinState({
    instanceId: 'inst',
    runId: 'run-bin-1',
    view,
    itemId: 'item-1',
    controllable: false,
    stopped: false,
    ending: false,
    hasError: false,
    sanitize: (t) => t,
  })
  assert.equal(projected.rustBin?.argCount, 3)
  assert.deepEqual(projected.rustBin?.outcome, { exitCode: 2 })
  assert.equal(JSON.stringify(projected).includes('top-secret-arg'), false)
  const endEvent = historyEvents.find((e) => e.kind === 'end')
  assert.ok(
    endEvent && endEvent.kind === 'end' && endEvent.end.kind === 'exited',
  )
  assert.equal(endEvent.end.exitCode, 2)
  await run.stop()
})

test('OwnedRustBinRun throws RUST_BIN_NOT_CONFIRMED on decline or timeout without invoking onConfirmed or cargo build', async (context) => {
  // Arrange — decline
  const fixture = await createRunFixture(context)
  const declineSpawner = createFakeSpawner(fixture)
  let confirmedCalls = 0
  const declinedRun = new OwnedRustBinRun({
    runId: 'run-decline',
    workspace: fixture.workspace,
    configuration: fixture.config,
    citedSources: [],
    debugger: createFakeDebugger().debugger,
    confirmRun: async () => false,
    onConfirmed: () => {
      confirmedCalls += 1
      return undefined
    },
    spawner: declineSpawner.spawner,
    buildClock: createLibraryClock(),
    runClock: createManualRunClock(),
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: fixture.outer,
    platform: 'darwin',
    toolchainDeps: createToolchainStub(fixture.workspace),
    resolvePrettyPrinter: async () => undefined,
  })

  // Act / Assert — declined
  await assert.rejects(
    () => declinedRun.prepare(),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_NOT_CONFIRMED' &&
      error.details?.reason === 'declined' &&
      error.details?.sideEffects === 'none',
  )
  assert.equal(confirmedCalls, 0)
  assert.equal(
    declineSpawner.requests.some((r) => r.arguments[0] === 'build'),
    false,
  )

  // Arrange — timeout
  const timeoutClock = createManualRunClock()
  let resolveModal!: (ok: boolean) => void
  const timeoutSpawner = createFakeSpawner(fixture)
  const timeoutRun = new OwnedRustBinRun({
    runId: 'run-timeout',
    workspace: fixture.workspace,
    configuration: fixture.config,
    citedSources: [],
    debugger: createFakeDebugger().debugger,
    confirmRun: () =>
      new Promise<boolean>((resolve) => {
        resolveModal = resolve
      }),
    onConfirmed: () => {
      confirmedCalls += 1
      return undefined
    },
    confirmTimeoutMs: 500,
    spawner: timeoutSpawner.spawner,
    buildClock: createLibraryClock(),
    runClock: timeoutClock,
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: fixture.outer,
    platform: 'darwin',
    toolchainDeps: createToolchainStub(fixture.workspace),
    resolvePrettyPrinter: async () => undefined,
  })

  // Act — advance clock past confirmation timeout, then send a late true answer
  const pending = timeoutRun.prepare()
  await waitUntil(
    () => timeoutRun.view().state === 'confirming',
    'confirming state reached',
  )
  assert.equal(timeoutRun.view().state, 'confirming')
  timeoutClock.advance(501)
  await assert.rejects(
    () => pending,
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_NOT_CONFIRMED' &&
      error.details?.reason === 'timeout' &&
      error.details?.sideEffects === 'none',
  )
  resolveModal(true)
  await new Promise<void>((resolve) => setImmediate(resolve))

  // Assert — late answer started nothing
  assert.equal(confirmedCalls, 0)
  assert.equal(
    timeoutSpawner.requests.some((r) => r.arguments[0] === 'build'),
    false,
  )
})

test('OwnedRustBinRun detects cwd directory replacement during confirmation before cargo build runs', async (context) => {
  // Arrange
  const fixture = await createRunFixture(context, 'workdir')
  const { spawner, requests } = createFakeSpawner(fixture)
  const run = new OwnedRustBinRun({
    runId: 'run-cwd-swap',
    workspace: fixture.workspace,
    configuration: fixture.config,
    citedSources: [],
    debugger: createFakeDebugger().debugger,
    confirmRun: async () => {
      const moved = join(fixture.outer, 'moved-workdir')
      await rename(join(fixture.workspace, 'workdir'), moved)
      await mkdir(join(fixture.workspace, 'workdir'))
      await removeTestFolder(moved)
      return true
    },
    spawner,
    buildClock: createLibraryClock(),
    runClock: createManualRunClock(),
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: fixture.outer,
    platform: 'darwin',
    toolchainDeps: createToolchainStub(fixture.workspace),
    resolvePrettyPrinter: async () => undefined,
  })

  // Act / Assert
  await assert.rejects(
    () => run.prepare(),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_FAILED' &&
      error.details?.reason === 'cwd-changed',
  )
  assert.equal(
    requests.some((r) => r.arguments[0] === 'build'),
    false,
  )
})

test('InlineLldbDebugAdapter refuses DAP launch when cwdIdentity drifted before forwarding to lldb-dap', async (context) => {
  // Arrange
  const outer = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-adapter-cwd-')),
  )
  context.after(() => removeTestFolder(outer))
  const workspace = join(outer, 'repo')
  const cwdPath = join(workspace, 'sub')
  await mkdir(cwdPath, { recursive: true })
  const verified = await verifyRustBinCwd(workspace, 'sub')
  const env = await fakeLldbEditor()
  context.after(() => env.host.dispose())
  const notices: Array<{ kind: string }> = []
  const reg = env.host.registerLaunch({
    runProfile: 'rust-bin',
    workspace,
    sessionName: 'codebook rust bin r1',
    lldbDapExecutable: '/usr/bin/lldb-dap',
    program: '/repo/target/debug/pantry',
    args: ['list'],
    cwd: verified.realPath,
    cwdIdentity: verified.identity,
    env: { PATH: '/usr/bin' },
    adapterEnv: { PATH: '/usr/bin' },
    initCommands: [],
    isStopAdmitted: () => false,
    onGateNotice: (notice) => notices.push({ kind: notice.kind }),
    onDapEvent: () => {},
    onDapResponse: () => {},
    onAdapterExit: () => {},
    onProtocolFailure: () => {},
  })
  const factory = env.factory()
  assert.ok(factory)
  const descriptor = factory.createDebugAdapterDescriptor(
    {
      id: 'session-cwd-1',
      type: 'codebook-lldb',
      name: reg.configuration.name,
      configuration: reg.configuration,
      workspaceFolder: { uri: { fsPath: workspace } },
    } as unknown as vscode.DebugSession,
    undefined,
  ) as { implementation: vscode.DebugAdapter }
  const adapter = descriptor.implementation
  const responses: Array<{ success?: boolean; message?: string }> = []
  adapter.onDidSendMessage((msg: unknown) => {
    responses.push(msg as { success?: boolean; message?: string })
  })

  // Act — replace directory before DAP `launch` arrives
  const aside = join(outer, 'sub-old')
  await rename(cwdPath, aside)
  await mkdir(cwdPath)
  await removeTestFolder(aside)
  adapter.handleMessage({
    seq: 2,
    type: 'request',
    command: 'launch',
    arguments: {},
  })

  // Assert — lldb-dap NEVER received `launch`, target stays not-launched, cwd-changed notice emitted
  assert.equal(env.adapters[0]?.requests.length, 0)
  assert.equal(
    notices.some((n) => n.kind === 'cwd-changed'),
    true,
  )
  assert.equal(responses[0]?.success, false)
  assert.equal(reg.getClaimed()?.targetEvidence().target, 'not-launched')
})

test('OwnedRustBinRun stop caps hung preparation at half budget and withholds SIGKILL for leader-exited Cargo trees', async (context) => {
  // Arrange
  const fixture = await createRunFixture(context)
  const runClock = createManualRunClock()
  const fakeDbg = createFakeDebugger()
  const exitedTreeSignals: string[] = []
  let resolveExitedLeader!: (exit: BuildProcessExit) => void
  const exitedLeaderTree: BuildProcess = {
    pid: 9001,
    exited: new Promise((resolve) => {
      resolveExitedLeader = resolve
    }),
    treeGone: new Promise(() => {}),
    signalTree: (sig) => {
      exitedTreeSignals.push(sig)
    },
    isTreeGone: () => false,
  }
  let resolveMetadataSpawned!: () => void
  const metadataSpawned = new Promise<void>((resolve) => {
    resolveMetadataSpawned = resolve
  })
  const baseSpawner = createFakeSpawner(fixture, {
    onSpawn: (req) => {
      if (req.arguments[0] === 'metadata') {
        resolveMetadataSpawned()
        // Simulate metadata leader exiting 0 while an unconfirmed child lingers in the PGID.
        queueMicrotask(() => {
          req.onOutput(`${fixture.metadataJson}\n`, 'stdout')
          resolveExitedLeader({ code: 0, signal: null })
        })
        return exitedLeaderTree
      }
      return undefined
    },
  })
  const run = new OwnedRustBinRun({
    runId: 'run-pgid-safe',
    workspace: fixture.workspace,
    configuration: fixture.config,
    citedSources: [],
    debugger: fakeDbg.debugger,
    confirmRun: () => new Promise<boolean>(() => {}),
    spawner: baseSpawner.spawner,
    buildClock: createLibraryClock(),
    runClock,
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: fixture.outer,
    platform: 'darwin',
    toolchainDeps: createToolchainStub(fixture.workspace),
    resolvePrettyPrinter: async () => undefined,
  })

  // Act — start prepare (stalls waiting for exited treeGone), stop and advance past half-budget prep cap first
  const prepPromise = run.prepare().catch(() => undefined)
  await metadataSpawned
  await new Promise<void>((resolve) => setImmediate(resolve))
  const stopErrorPromise = run.stop().then(
    () => undefined,
    (error: unknown) => error,
  )
  await new Promise<void>((resolve) => setImmediate(resolve))
  runClock.advance(Math.floor(NODE_SERVER_STOP_DEADLINE_MS / 2) + 1)
  await waitUntil(
    () => fakeDbg.stopCalls.length === 1,
    'debugger stop reached after preparation cap',
  )
  runClock.advance(NODE_SERVER_STOP_DEADLINE_MS)
  const stopError = await stopErrorPromise

  // Assert — prep cap left real budget for debugger.stop(), ZERO late SIGKILL sent to leader-exited PGID 9001, cleanupUnconfirmable names 9001, and stop rejects because preparation stayed unsettled
  assert.equal(
    stopError instanceof StudyError &&
      stopError.code === 'RUST_BIN_FAILED' &&
      stopError.details?.reason === 'cleanup-unconfirmed' &&
      Array.isArray(stopError.details?.remainingProcesses) &&
      stopError.details.remainingProcesses.some(
        (item) => typeof item === 'string' && item.includes('preparation'),
      ),
    true,
    String(stopError),
  )
  assert.equal(exitedTreeSignals.includes('SIGKILL'), false)
  assert.equal(fakeDbg.stopCalls.length, 1)
  assert.equal((fakeDbg.stopCalls[0] ?? 0) > 0, true)
  assert.equal(run.view().cleanupConfirmed, false)
  assert.equal(
    run.view().cleanupUnconfirmable?.some((s) => s.includes('9001')),
    true,
  )
  void prepPromise
})

test('OwnedRustBinRun stop sends SIGKILL to live-leader Cargo trees and reports them in remainingProcesses when still alive', async (context) => {
  // Arrange
  const fixture = await createRunFixture(context)
  const runClock = createManualRunClock()
  const fakeDbg = createFakeDebugger()
  const liveTreeSignals: string[] = []
  const liveLeaderTree: BuildProcess = {
    pid: 9002,
    exited: new Promise(() => {}),
    treeGone: new Promise(() => {}),
    signalTree: (sig) => {
      liveTreeSignals.push(sig)
    },
    isTreeGone: () => false,
  }
  let resolveMetadataSpawned!: () => void
  const metadataSpawned = new Promise<void>((resolve) => {
    resolveMetadataSpawned = resolve
  })
  const baseSpawner = createFakeSpawner(fixture, {
    onSpawn: (req) => {
      if (req.arguments[0] === 'metadata') {
        resolveMetadataSpawned()
        return liveLeaderTree
      }
      return undefined
    },
  })
  const run = new OwnedRustBinRun({
    runId: 'run-live-leader',
    workspace: fixture.workspace,
    configuration: fixture.config,
    citedSources: [],
    debugger: fakeDbg.debugger,
    confirmRun: async () => true,
    spawner: baseSpawner.spawner,
    buildClock: createLibraryClock(),
    runClock,
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: fixture.outer,
    platform: 'darwin',
    toolchainDeps: createToolchainStub(fixture.workspace),
    resolvePrettyPrinter: async () => undefined,
  })

  // Act — start prepare (stalls in metadata with live leader), advance past half-budget prep cap so live tree gets SIGKILL, then finish stop deadline
  const prepPromise = run.prepare().catch(() => undefined)
  await metadataSpawned
  const stopErrorPromise = run.stop().then(
    () => undefined,
    (error: unknown) => error,
  )
  await new Promise<void>((resolve) => setImmediate(resolve))
  runClock.advance(Math.floor(NODE_SERVER_STOP_DEADLINE_MS / 2) + 1)
  await waitUntil(
    () => liveTreeSignals.includes('SIGKILL'),
    'live-leader Cargo tree received SIGKILL',
  )
  runClock.advance(NODE_SERVER_STOP_DEADLINE_MS)
  const stopError = await stopErrorPromise

  // Assert — live-leader tree received SIGKILL, and stop rejects with cleanup-unconfirmed naming PID 9002
  assert.equal(
    stopError instanceof StudyError &&
      stopError.code === 'RUST_BIN_FAILED' &&
      stopError.details?.reason === 'cleanup-unconfirmed' &&
      Array.isArray(stopError.details?.remainingProcesses) &&
      stopError.details.remainingProcesses.some(
        (item) => typeof item === 'string' && item.includes('9002'),
      ),
    true,
    String(stopError),
  )
  assert.equal(liveTreeSignals.includes('SIGKILL'), true)
  assert.equal(fakeDbg.stopCalls.length, 1)
  assert.equal((fakeDbg.stopCalls[0] ?? 0) > 0, true)
  void prepPromise
})

test('createRustBinRunAsker formats modal title and detail naming package, bin, cwd, and args preview', async () => {
  // Arrange
  const shown: Array<{ title: string; detail: string }> = []
  const ask = createRustBinRunAsker(
    async (title, detail) => {
      shown.push({ title, detail })
      return 'Run once'
    },
    () => {},
  )

  // Act
  const ok = await ask(
    {
      runId: 'abcdef123456',
      packageName: 'pantry-cli',
      kind: 'bin',
      binName: 'pantry',
      cargoFeatures: {},
      cwd: 'crates/cli',
      argsPreview: ', 2 arguments ["list", "--json"]',
    },
    new AbortController().signal,
  )

  // Assert
  assert.equal(ok, true)
  assert.equal(shown[0]?.title, 'Build and run Rust binary pantry once?')
  assert.equal(shown[0]?.detail.includes('pantry-cli'), true)
  assert.equal(shown[0]?.detail.includes('crates/cli'), true)
  assert.equal(shown[0]?.detail.includes('["list", "--json"]'), true)
})

test('OwnedRustBinRun withholds SIGKILL when hasLeaderExited is true even before exited resolves during pipe drain', async (context) => {
  // Arrange — leader already exited at OS level (`hasLeaderExited() === true`), while `exited` stays pending (simulating pipe drain) and `isTreeGone()` is false
  const fixture = await createRunFixture(context)
  const runClock = createManualRunClock()
  const fakeDbg = createFakeDebugger()
  const deliveredSignals: string[] = []
  let leaderExitedSync = false
  const drainingTree: BuildProcess = {
    pid: 9003,
    exited: new Promise(() => {}),
    treeGone: new Promise(() => {}),
    hasLeaderExited: () => leaderExitedSync,
    signalTree: (sig) => {
      deliveredSignals.push(sig)
    },
    isTreeGone: () => false,
  }
  let resolveMetadataSpawned!: () => void
  const metadataSpawned = new Promise<void>((resolve) => {
    resolveMetadataSpawned = resolve
  })
  const baseSpawner = createFakeSpawner(fixture, {
    onSpawn: (req) => {
      if (req.arguments[0] === 'metadata') {
        resolveMetadataSpawned()
        leaderExitedSync = true
        return drainingTree
      }
      return undefined
    },
  })
  const run = new OwnedRustBinRun({
    runId: 'run-sync-leader-exit',
    workspace: fixture.workspace,
    configuration: fixture.config,
    citedSources: [],
    debugger: fakeDbg.debugger,
    confirmRun: () => new Promise<boolean>(() => {}),
    spawner: baseSpawner.spawner,
    buildClock: createLibraryClock(),
    runClock,
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: fixture.outer,
    platform: 'darwin',
    toolchainDeps: createToolchainStub(fixture.workspace),
    resolvePrettyPrinter: async () => undefined,
  })

  // Act
  const prepPromise = run.prepare().catch(() => undefined)
  await metadataSpawned
  const stopErrorPromise = run.stop().then(
    () => undefined,
    (error: unknown) => error,
  )
  await new Promise<void>((resolve) => setImmediate(resolve))
  runClock.advance(Math.floor(NODE_SERVER_STOP_DEADLINE_MS / 2) + 1)
  await waitUntil(
    () => fakeDbg.stopCalls.length === 1,
    'debugger stop reached after preparation cap',
  )
  runClock.advance(NODE_SERVER_STOP_DEADLINE_MS)
  await stopErrorPromise

  // Assert — ZERO signals sent to PGID 9003 while pipes drain, and cleanupUnconfirmable names 9003
  assert.deepEqual(deliveredSignals, [])
  assert.equal(run.view().cleanupConfirmed, false)
  assert.equal(
    run.view().cleanupUnconfirmable?.some((s) => s.includes('9003')),
    true,
  )
  void prepPromise
})

test('InlineLldbDebugAdapter refuses DAP launch when programIdentity drifted before forwarding to lldb-dap', async (context) => {
  // Arrange
  const outer = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-adapter-bin-')),
  )
  context.after(() => removeTestFolder(outer))
  const binaryPath = join(outer, 'pantry')
  await writeFile(binaryPath, 'compiled-v1')
  const identity = readFileIdentity(binaryPath)
  assert.ok(identity)
  const env = await fakeLldbEditor()
  context.after(() => env.host.dispose())
  const notices: Array<{ kind: string }> = []
  const reg = env.host.registerLaunch({
    runProfile: 'rust-bin',
    workspace: outer,
    sessionName: 'codebook rust bin r-bin-id',
    lldbDapExecutable: '/usr/bin/lldb-dap',
    program: binaryPath,
    programIdentity: identity,
    args: ['list'],
    cwd: outer,
    env: { PATH: '/usr/bin' },
    adapterEnv: { PATH: '/usr/bin' },
    initCommands: [],
    isStopAdmitted: () => false,
    onGateNotice: (notice) => notices.push({ kind: notice.kind }),
    onDapEvent: () => {},
    onDapResponse: () => {},
    onAdapterExit: () => {},
    onProtocolFailure: () => {},
  })
  const factory = env.factory()
  assert.ok(factory)
  const descriptor = factory.createDebugAdapterDescriptor(
    {
      id: 'session-bin-1',
      type: 'codebook-lldb',
      name: reg.configuration.name,
      configuration: reg.configuration,
      workspaceFolder: { uri: { fsPath: outer } },
    } as unknown as vscode.DebugSession,
    undefined,
  ) as { implementation: vscode.DebugAdapter }
  const adapter = descriptor.implementation
  const responses: Array<{ success?: boolean }> = []
  adapter.onDidSendMessage((msg: unknown) => {
    responses.push(msg as { success?: boolean })
  })

  // Act — overwrite binary before DAP `launch` reaches the adapter
  await writeFile(binaryPath, 'rebuilt-concurrently-v2-longer')
  adapter.handleMessage({
    seq: 2,
    type: 'request',
    command: 'launch',
    arguments: {},
  })

  // Assert — lldb-dap receives ZERO launch requests, binary-changed notice fires, target stays not-launched
  assert.equal(env.adapters[0]?.requests.length, 0)
  assert.equal(
    notices.some((n) => n.kind === 'binary-changed'),
    true,
  )
  assert.equal(responses[0]?.success, false)
  assert.equal(reg.getClaimed()?.targetEvidence().target, 'not-launched')
})

test('verifyRustBinaryForLaunch throws RUST_BIN_FAILED for rust-bin and RUST_TEST_FAILED for rust-test on binary-changed', async (context) => {
  // Arrange
  const outer = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bin-profile-')),
  )
  context.after(() => removeTestFolder(outer))
  const binaryPath = join(outer, 'pantry')
  await writeFile(binaryPath, 'fresh-binary')

  // Act / Assert — rust-bin profile throws RUST_BIN_FAILED
  await assert.rejects(
    () => verifyRustBinaryForLaunch(binaryPath, '0'.repeat(64), 'rust-bin'),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_FAILED' &&
      error.details?.reason === 'binary-changed',
  )

  // Act / Assert — rust-test profile keeps throwing RUST_TEST_FAILED
  await assert.rejects(
    () => verifyRustBinaryForLaunch(binaryPath, '0'.repeat(64), 'rust-test'),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_TEST_FAILED' &&
      error.details?.reason === 'binary-changed',
  )
})

test('VscodeRustLldbDebugger fails rust-bin as debugger-exited on missing exitCode, -1 sentinel, or terminated without exited', async (context) => {
  const cases: Array<{
    name: string
    emit: (dap: { event: (name: string, body?: unknown) => void }) => void
  }> = [
    {
      name: 'missing exitCode',
      emit: (dap): void => {
        dap.event('exited', {})
        dap.event('terminated')
      },
    },
    {
      name: '-1 connection-loss sentinel',
      emit: (dap): void => {
        dap.event('exited', { exitCode: -1 })
        dap.event('terminated')
      },
    },
    {
      name: 'terminated without exited',
      emit: (dap): void => {
        dap.event('terminated')
      },
    },
  ]

  for (const scenario of cases) {
    // Arrange
    const outer = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-bin-exit-')),
    )
    context.after(() => removeTestFolder(outer))
    const sourcePath = join(outer, 'main.rs')
    const binaryPath = join(outer, 'app')
    await writeFile(sourcePath, 'fn main() {\n    println!("hi");\n}\n')
    await writeFile(binaryPath, 'elf')
    const env = await fakeLldbEditor()
    context.after(() => env.host.dispose())
    const dbg = new env.debuggerModule.VscodeRustLldbDebugger(
      env.host,
      env.editor as unknown as RustLldbEditorApi,
      { canonicalizePath: async (path) => path, launchTimeoutMs: 5_000 },
    )
    const ended: Array<number | null> = []
    const failed: StudyError[] = []
    await dbg.launch(
      {
        runProfile: 'rust-bin',
        runId: `run-${scenario.name}`,
        workspace: outer,
        cwd: outer,
        environment: { PATH: '/usr/bin' },
        adapterEnvironment: { PATH: '/usr/bin' },
        lldbDapExecutable: '/usr/bin/lldb-dap',
        executable: binaryPath,
        args: ['list'],
        stops: [
          {
            index: 0,
            declaredPath: 'main.rs',
            citedPath: 'main.rs',
            realPath: sourcePath,
            hash: sha256('fn main() {\n    println!("hi");\n}\n'),
            line: 2,
            column: 1,
            inspections: [],
          },
        ],
        initCommands: [],
        citedSources: [],
        onOutput: () => {},
        onDeclaredStop: () => {},
        onLearnerPause: () => {},
        onResumed: () => {},
        onEnded: (code) => ended.push(code),
        onFailed: (err) => failed.push(err),
      },
      new AbortController().signal,
    )

    // Act
    const dap = env.adapters[0]!
    scenario.emit(dap)
    await waitUntil(() => failed.length === 1, `failed on ${scenario.name}`)

    // Assert
    assert.deepEqual(ended, [], `${scenario.name} must not call onEnded`)
    assert.equal(failed[0]?.code, 'RUST_BIN_FAILED')
    assert.equal(failed[0]?.details?.reason, 'debugger-exited')
  }
})

/** A random run of letters and digits as an argument without a flag, built at run time so that no secret scan reads it here. */
const RANDOM_KEY = ['q7RzT0aX', 'b93LkVw2', 'MnY4pS1d'].join('')

// protects=the learner's own word stays readable in what the program prints, and a secret is caught also when two chunks split it; fails_when=every argument is masked (`pantry run plum` once read "[masked]" at each stop), or the value of a secret flag or a random key is not
test('OwnedRustBinRun masks secret CLI argument values across chunked stdout and stderr while keeping ordinary words readable', async (context) => {
  // Arrange
  const fixture = await createRunFixture(context)
  const config: RustBinConfiguration = {
    ...fixture.config,
    args: [
      'list',
      '--format',
      'json',
      '--token',
      'demo-flag-val',
      'plum',
      RANDOM_KEY,
    ],
  }
  const fakeDbg = createFakeDebugger()
  const { spawner } = createFakeSpawner(fixture)
  const recordedOutput: Array<{ channel: 'stdout' | 'stderr'; text: string }> =
    []
  const historySink: RustBinHistorySink = {
    target: () => {},
    output: (_at, channel, text) => recordedOutput.push({ channel, text }),
    stop: () => {},
    end: () => {},
    flush: () => {},
  }
  const run = new OwnedRustBinRun({
    runId: 'run-mask-args',
    workspace: fixture.workspace,
    configuration: config,
    citedSources: [],
    debugger: fakeDbg.debugger,
    confirmRun: async () => true,
    onConfirmed: () => historySink,
    spawner,
    buildClock: createLibraryClock(),
    runClock: createManualRunClock(),
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: fixture.outer,
    platform: 'darwin',
    toolchainDeps: createToolchainStub(fixture.workspace),
    resolvePrettyPrinter: async () => undefined,
  })

  // Act — echo secret args split across chunks on BOTH stdout and stderr
  await run.prepare()
  const launched = fakeDbg.getInput()
  assert.ok(launched)
  launched.onOutput(
    `command plum format json ${RANDOM_KEY.slice(0, 9)}`,
    'stdout',
  )
  launched.onOutput(`${RANDOM_KEY.slice(9)} tok=demo-flag-val\n`, 'stdout')
  launched.onOutput('err demo-', 'stderr')
  launched.onOutput('flag-val\n', 'stderr')
  launched.onEnded(0)

  // Assert — random key and secret-flag value masked in both live tail and history sink; ordinary words preserved
  const allRecorded = recordedOutput
    .map((e) => `${e.channel}:${e.text}`)
    .join('')
  const tailText = run.view().outputTail.join('\n')
  assert.equal(allRecorded.includes(RANDOM_KEY), false)
  assert.equal(allRecorded.includes('demo-flag-val'), false)
  assert.equal(tailText.includes(RANDOM_KEY), false)
  assert.equal(tailText.includes('demo-flag-val'), false)
  assert.equal(
    allRecorded.includes('command plum format json [masked] tok=[masked]'),
    true,
  )
  assert.equal(allRecorded.includes('stderr:err [masked]\n'), true)
  // The debugger hides the texts of a stop, its values and its frames, with this function.
  assert.equal(
    launched.hideRoots?.(`selector = "plum", key = "${RANDOM_KEY}"`),
    'selector = "plum", key = "[masked]"',
  )
  // Verify launch input also passes sanitizeEditorOutput masking CLI args, root-hidden paths, and secret patterns for Debug Console.
  assert.ok(launched.sanitizeEditorOutput)
  const fakePat = `${'ghp'}_${'a'.repeat(36)}`
  assert.equal(
    launched.sanitizeEditorOutput(
      `plum ${RANDOM_KEY} demo-flag-val Bearer ${fakePat}`,
    ),
    'plum [masked] [masked] Bearer [masked]',
  )
})

test('InlineLldbDebugAdapter sanitizes Debug Console output events fail-closed while preserving raw onDapEvent stream', async (context) => {
  // Arrange
  const outer = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-adapter-mask-')),
  )
  context.after(() => removeTestFolder(outer))
  const env = await fakeLldbEditor()
  context.after(() => env.host.dispose())
  const rawEvents: string[] = []
  let shouldThrow = false
  const reg = env.host.registerLaunch({
    runProfile: 'rust-bin',
    workspace: outer,
    sessionName: 'codebook rust bin r-mask',
    lldbDapExecutable: '/usr/bin/lldb-dap',
    program: join(outer, 'pantry'),
    args: ['--token', 'secret-arg-99'],
    cwd: outer,
    env: { PATH: '/usr/bin' },
    adapterEnv: { PATH: '/usr/bin' },
    initCommands: [],
    isStopAdmitted: () => false,
    sanitizeEditorOutput: (text) => {
      if (shouldThrow) throw new Error('sanitizer exploded')
      return text.replaceAll('secret-arg-99', '[masked]')
    },
    onDapEvent: (event) => {
      if (event.event === 'output')
        rawEvents.push(String((event.body as { output?: string }).output ?? ''))
    },
    onDapResponse: () => {},
    onAdapterExit: () => {},
    onProtocolFailure: () => {},
  })
  const factory = env.factory()
  assert.ok(factory)
  const descriptor = factory.createDebugAdapterDescriptor(
    {
      id: 'session-mask-1',
      type: 'codebook-lldb',
      name: reg.configuration.name,
      configuration: reg.configuration,
      workspaceFolder: { uri: { fsPath: outer } },
    } as unknown as vscode.DebugSession,
    undefined,
  ) as { implementation: vscode.DebugAdapter }
  const editorOutputs: Array<{ category?: string; output?: string }> = []
  descriptor.implementation.onDidSendMessage((msg: unknown) => {
    const evt = msg as {
      type?: string
      event?: string
      body?: { category?: string; output?: string }
    }
    if (evt.type === 'event' && evt.event === 'output')
      editorOutputs.push(evt.body ?? {})
  })

  // Act — emit normal output, important output, and output while sanitizer throws
  const dap = env.adapters[0]!
  dap.event('output', { category: 'stdout', output: 'val=secret-arg-99\n' })
  dap.event('output', {
    category: 'important',
    output: 'warn secret-arg-99\n',
  })
  shouldThrow = true
  dap.event('output', { category: 'stdout', output: 'never-leak-secret\n' })

  // Assert — editor received masked stdout and console-downgraded output, dropped throwing event, while onDapEvent kept raw stream
  assert.deepEqual(
    editorOutputs.map((entry) => ({
      category: entry.category,
      output: entry.output,
    })),
    [
      { category: 'stdout', output: 'val=[masked]\n' },
      { category: 'console', output: 'warn [masked]\n' },
    ],
  )
  assert.deepEqual(rawEvents, [
    'val=secret-arg-99\n',
    'warn secret-arg-99\n',
    'never-leak-secret\n',
  ])
})

test('VscodeRustLldbDebugger fails in-doubt exits as debugger-exited and reports sideEffects partial on rust-bin breakpoint-unbound', async (context) => {
  // Arrange — Part 1: Debug Console command marks target evidence in doubt before exited(0)
  const outer = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bin-indoubt-')),
  )
  context.after(() => removeTestFolder(outer))
  const sourcePath = join(outer, 'main.rs')
  const binaryPath = join(outer, 'app')
  const sourceText = 'fn main() {\n    println!("hi");\n}\n'
  await writeFile(sourcePath, sourceText)
  await writeFile(binaryPath, 'elf')
  const env = await fakeLldbEditor()
  context.after(() => env.host.dispose())
  const dbg = new env.debuggerModule.VscodeRustLldbDebugger(
    env.host,
    env.editor as unknown as RustLldbEditorApi,
    { canonicalizePath: async (path) => path, launchTimeoutMs: 5_000 },
  )
  const ended: Array<number | null> = []
  const failed: StudyError[] = []
  await dbg.launch(
    {
      runProfile: 'rust-bin',
      runId: 'run-in-doubt',
      workspace: outer,
      cwd: outer,
      environment: { PATH: '/usr/bin' },
      adapterEnvironment: { PATH: '/usr/bin' },
      lldbDapExecutable: '/usr/bin/lldb-dap',
      executable: binaryPath,
      args: ['list'],
      stops: [
        {
          index: 0,
          declaredPath: 'main.rs',
          citedPath: 'main.rs',
          realPath: sourcePath,
          hash: sha256(sourceText),
          line: 2,
          column: 1,
          inspections: [],
        },
      ],
      initCommands: [],
      citedSources: [],
      onOutput: () => {},
      onDeclaredStop: () => {},
      onLearnerPause: () => {},
      onResumed: () => {},
      onEnded: (code) => ended.push(code),
      onFailed: (err) => failed.push(err),
    },
    new AbortController().signal,
  )

  // Act — send a REPL evaluate request (marking target evidence uncertain), then exited(0) + terminated
  const adapter = env.activeAdapter()
  assert.ok(adapter)
  adapter.handleMessage({
    seq: 99,
    type: 'request',
    command: 'evaluate',
    arguments: { expression: 'process kill', context: 'repl' },
  })
  const dap = env.adapters[0]!
  dap.event('exited', { exitCode: 0 })
  dap.event('terminated')
  await waitUntil(() => failed.length === 1, 'in-doubt exit failed')

  // Assert — in-doubt exit fails as debugger-exited instead of succeeding via onEnded(0)
  assert.deepEqual(ended, [])
  assert.equal(failed[0]?.code, 'RUST_BIN_FAILED')
  assert.equal(failed[0]?.details?.reason, 'debugger-exited')

  // Arrange / Act — Part 2: rust-bin breakpoint-unbound reports sideEffects: 'partial' (cargo build already ran)
  const env2 = await fakeLldbEditor({ boundLine: () => undefined })
  context.after(() => env2.host.dispose())
  const dbg2 = new env2.debuggerModule.VscodeRustLldbDebugger(
    env2.host,
    env2.editor as unknown as RustLldbEditorApi,
    { canonicalizePath: async (path) => path, launchTimeoutMs: 5_000 },
  )
  await assert.rejects(
    () =>
      dbg2.launch(
        {
          runProfile: 'rust-bin',
          runId: 'run-unbound-partial',
          workspace: outer,
          cwd: outer,
          environment: { PATH: '/usr/bin' },
          adapterEnvironment: { PATH: '/usr/bin' },
          lldbDapExecutable: '/usr/bin/lldb-dap',
          executable: binaryPath,
          args: ['list'],
          stops: [
            {
              index: 0,
              declaredPath: 'main.rs',
              citedPath: 'main.rs',
              realPath: sourcePath,
              hash: sha256(sourceText),
              line: 2,
              column: 1,
              inspections: [],
            },
          ],
          initCommands: [],
          citedSources: [],
          onOutput: () => {},
          onDeclaredStop: () => {},
          onLearnerPause: () => {},
          onResumed: () => {},
          onEnded: () => {},
          onFailed: () => {},
        },
        new AbortController().signal,
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_FAILED' &&
      error.details?.reason === 'breakpoint-unbound' &&
      error.details?.sideEffects === 'partial',
  )
})

test('OwnedRustBinRun fails stop with cleanup-unconfirmed when capture folder cleanup fails, and a second stop retries and succeeds', async (context) => {
  // Arrange
  const fixture = await createRunFixture(context)
  const fakeDbg = createFakeDebugger()
  let failOnce = true
  let cleanupAttempts = 0
  const { spawner } = createFakeSpawner(fixture)
  const run = new OwnedRustBinRun({
    runId: 'run-retry-capture-folder',
    workspace: fixture.workspace,
    configuration: fixture.config,
    citedSources: [],
    debugger: fakeDbg.debugger,
    confirmRun: async () => true,
    spawner,
    buildClock: createLibraryClock(),
    runClock: createManualRunClock(),
    env: { PATH: '/usr/bin', CARGO_HOME: fixture.cargoHome },
    homeDirectory: fixture.outer,
    platform: 'darwin',
    toolchainDeps: createToolchainStub(fixture.workspace),
    resolvePrettyPrinter: async () => undefined,
  })
  await run.prepare()
  // Inject a capture-folder retry callback that fails on first Stop and succeeds on second Stop.
  ;(
    run as unknown as {
      captureFolderCleanups: Array<() => Promise<boolean>>
    }
  ).captureFolderCleanups.push(async () => {
    cleanupAttempts += 1
    if (failOnce) {
      failOnce = false
      return false
    }
    return true
  })

  // Act / Assert — first Stop throws cleanup-unconfirmed; second Stop retries cleanup and resolves cleanly
  await assert.rejects(
    () => run.stop(),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUST_BIN_FAILED' &&
      error.details?.reason === 'cleanup-unconfirmed',
  )
  assert.equal(cleanupAttempts, 1)
  assert.equal(run.view().cleanupConfirmed, false)

  await run.stop()
  assert.equal(cleanupAttempts, 2)
  assert.equal(run.view().cleanupConfirmed, true)
  assert.equal(run.view().cleanupUnconfirmable, undefined)
})
