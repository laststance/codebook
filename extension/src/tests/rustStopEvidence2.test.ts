import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { chmod, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import { StudyError } from '../errors'
import type { ExpectedLldbLaunch } from '../lldbDebugAdapter'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { createBuildSpawner } from '../utils/createBuildSpawner'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import { sendGroupSignal } from '../utils/sendGroupSignal'
import { watchBuildTree } from '../utils/watchBuildTree'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import {
  dapFrame,
  type FakeDapScript,
  fakeLldbEditor,
  type FakeLldbDap,
} from './utils/fakeLldbDap'
import { removeTestFolder } from './utils/removeTestFolder'
import { rustTestRunHarness } from './utils/rustTestRunHarness'
import { createRustWorkspace } from './utils/rustWorkspaceFixture'

/** The test binary the debugger launches. */
const TEST_BINARY = '/repo/target/debug/deps/fallow_types-1a2b3c'
/** What a stop names once `lldb-dap` is gone and the debugger did not confirm the test's exit. */
const TEST_BINARY_NOTICE =
  "the test binary fallow_types-1a2b3c may still be running: the debugger did not confirm the test's exit; look for /repo/target/debug/deps/fallow_types-1a2b3c"
/** A stop whose cleanup is confirmed. */
const CONFIRMED = { cleanupConfirmed: true, remainingProcesses: [] }
/** A stop that completes with the test binary named. */
const TEST_UNCONFIRMED = {
  cleanupConfirmed: false,
  remainingProcesses: [],
  unconfirmableProcesses: [TEST_BINARY_NOTICE],
}
/** A poll interval no test waits for: after the watcher's first look at its start, only the test's own calls look at the group. */
const NO_LATER_POLL_MS = 3_600_000
/** The real `process.kill`, kept before a test replaces it. */
const realKill = process.kill.bind(process)

/** The one declared stop of the debugger runs. */
const STOP: CheckedRustStop = {
  index: 0,
  declaredPath: 'crates/types/src/levenshtein.rs',
  citedPath: 'crates/types/src/levenshtein.rs',
  realPath: '/repo/crates/types/src/levenshtein.rs',
  hash: 'a'.repeat(64),
  line: 18,
  column: 9,
  inspections: [{ path: 'typo', mode: 'value', required: true }],
}

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}

/** An `lldb-dap` that answers the disconnect and ends at the first signal, but never reports the test's exit. */
function endsWithoutExit(
  dap: FakeLldbDap,
  request: DebugProtocol.Request,
): void {
  dap.send({
    type: 'response',
    request_seq: request.seq,
    command: 'disconnect',
    success: true,
  })
  dap.event('terminated')
}

/**
 * A fake editor, the real adapter host and the real debugger, with no process probe: the debugger has none any more.
 * @param script - How the fake `lldb-dap` behaves.
 */
async function stopPathDebugger(script: FakeDapScript = {}) {
  const fake = await fakeLldbEditor(script)
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    { canonicalizePath: async (path) => path, launchTimeoutMs: 5_000 },
  )
  const heard = {
    failed: [] as StudyError[],
    ended: [] as Array<number | null>,
  }
  const input: RustLldbLaunchInput = {
    runId: 'rust-run-1',
    workspace: '/repo',
    cwd: '/repo/crates/types',
    environment: { PATH: '/usr/bin:/bin' },
    adapterEnvironment: { PATH: '/usr/bin:/bin' },
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: TEST_BINARY,
    testName: 'levenshtein::tests::closest_match_finds_typo',
    stops: [STOP],
    initCommands: [],
    citedSources: [],
    onOutput: () => undefined,
    onDeclaredStop: () => undefined,
    onLearnerPause: () => undefined,
    onResumed: () => undefined,
    onEnded: (exitCode) => heard.ended.push(exitCode),
    onFailed: (error) => heard.failed.push(error),
  }
  const launch = () =>
    debug.launch(input, new AbortController().signal).then(
      () => undefined,
      (error: unknown) => error,
    )
  const dap = () => {
    const [first] = fake.adapters
    assert.ok(first, 'no lldb-dap was spawned')
    return first
  }
  return { ...fake, debug, heard, launch, dap }
}

/** The launch Codebook registers for one test; the owner hears nothing. */
function expectedLaunch(isStopAdmitted: () => boolean): ExpectedLldbLaunch {
  return {
    workspace: '/repo',
    sessionName: 'codebook rust test rust-run-1',
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    program: TEST_BINARY,
    args: ['--exact', 'levenshtein::tests::closest_match_finds_typo'],
    cwd: '/repo/crates/types',
    env: { PATH: '/usr/bin:/bin' },
    adapterEnv: { PATH: '/usr/bin:/bin' },
    initCommands: [],
    isStopAdmitted,
    onDapEvent: () => undefined,
    onDapResponse: () => undefined,
    onAdapterExit: () => undefined,
    onProtocolFailure: () => undefined,
  }
}

/**
 * Starts the adapter of a registered launch through the host's factory, as the editor does, and gives the adapter and the session's claim.
 * @param script - How the fake `lldb-dap` behaves.
 * @param isStopAdmitted - Whether the owner admitted a stop.
 */
async function claimedAdapter(
  script: FakeDapScript,
  isStopAdmitted: () => boolean = () => false,
) {
  const fake = await fakeLldbEditor(script)
  const registered = fake.host.registerLaunch(expectedLaunch(isStopAdmitted))
  const descriptor = fake.factory()?.createDebugAdapterDescriptor(
    {
      id: 'session-1',
      configuration: registered.configuration,
      workspaceFolder: { uri: { fsPath: '/repo' } },
    } as unknown as vscode.DebugSession,
    undefined,
  ) as unknown as { implementation: vscode.DebugAdapter }
  const claim = registered.getClaimed()
  assert.ok(claim, 'the session was not claimed')
  const [dap] = fake.adapters
  assert.ok(dap, 'no lldb-dap was spawned')
  return { adapter: descriptor.implementation, claim, dap }
}

/** Sends one editor request through the adapter. */
function request(
  adapter: vscode.DebugAdapter,
  seq: number,
  command: string,
  args: unknown = {},
): void {
  adapter.handleMessage({ seq, type: 'request', command, arguments: args })
}

// protects=the stop's evidence is the debugger's own report: a test that exited (the default disconnect answers `exited` 9) and lldb-dap's group gone confirm cleanup, with nothing asked about the debugger's helper (stop-path withdrawal); fails_when=the stop asks about debugserver or the test's pid, so cleanup reads unconfirmed while everything ended; no_claim=a real debugserver
test('a stop of a running test confirms cleanup once the debugger reported the test exit and lldb-dap is gone', async () => {
  // Arrange
  const harness = await stopPathDebugger()
  await harness.launch()

  // Act
  const stop = await harness.debug.stop(1_000)

  // Assert
  assert.deepEqual(plain(stop), CONFIRMED)
  assert.deepEqual(harness.stopDebuggingCalls, ['lldb-session-1'])
})

// protects=Codebook never asks the system about a process it did not spawn: no process listing (ps), no start read, no signal 0 to the test's pid, at the launch, the process event, a pause or the stop, also when the debugger never reported the test's exit (codex-structured-p2 P1-2 and P1-3, p2/outside-voice 2, p2/specialist-batched 1, 3 and 4: the listing class is withdrawn); fails_when=any listing or probe of the test or the debugger's helper runs again (the probe of the named test's pid comes inside the stop); no_claim=a listing started in the background and still pending when the stop returns, and lldb-dap's own group, which the fake signals without process.kill
test('a run and its stop read no process Codebook did not spawn', async (context) => {
  // Arrange
  const started: string[] = []
  const killed: Array<[number, unknown]> = []
  context.mock.method(childProcess, 'execFile', (file: string) => {
    started.push(file)
    throw new Error('A rust-test stop lists no process.')
  })
  context.mock.method(childProcess, 'spawn', (file: string) => {
    started.push(file)
    throw new Error('A rust-test stop starts no process.')
  })
  context.mock.method(process, 'kill', (pid: number, signal?: unknown) => {
    killed.push([pid, signal])
    return true
  })
  const harness = await stopPathDebugger({ onDisconnect: endsWithoutExit })
  await harness.launch()
  harness.dap().stop(
    {
      path: STOP.realPath,
      line: STOP.line,
      column: 9,
      name: 'closest_match',
    },
    'breakpoint',
    [harness.dap().breakpointId(STOP.realPath, STOP.line)],
  )

  // Act
  const stop = await harness.debug.stop(1_000)

  // Assert
  assert.deepEqual(started, [])
  assert.deepEqual(killed, [])
  assert.deepEqual(plain(stop), TEST_UNCONFIRMED)
})

// protects=the BUSY-forever class without listings: a debugger that never named the test, never answered the disconnect and ended only at SIGKILL leaves the test's exit unconfirmed; the stop completes with the test binary named, and a later stop answers the same without ending the session again; fails_when=the stop holds the run or reads confirmed; no_claim=whether the test still runs
test('a stop after a debugger that ended without reporting the test exit completes once and names the test binary', async () => {
  // Arrange
  const harness = await stopPathDebugger({
    onConfigurationDone: () => undefined,
    onDisconnect: () => undefined,
    endsOn: 'SIGKILL',
  })
  await harness.launch()

  // Act
  const first = await harness.debug.stop(1_000)
  const second = await harness.debug.stop(1_000)

  // Assert
  assert.deepEqual(plain(first), TEST_UNCONFIRMED)
  assert.deepEqual(plain(second), TEST_UNCONFIRMED)
  assert.deepEqual(harness.stopDebuggingCalls, ['lldb-session-1'])
  assert.deepEqual(harness.dap().signals, ['SIGTERM', 'SIGKILL'])
})

// protects=an `exited` LLDB sends with exit code -1 (a lost connection to its helper) is no exit of the test: the run fails as debugger-exited, not as the test's end, and the stop names the test binary (stop-path-2 Codex P1); fails_when=-1 reads as the test's end or confirms cleanup; no_claim=when the real LLDB loses its connection
test('an exit code of -1 is not taken for the test end', async () => {
  // Arrange
  const harness = await stopPathDebugger({ onDisconnect: endsWithoutExit })
  await harness.launch()

  // Act
  harness.dap().event('exited', { exitCode: -1 })
  harness.dap().event('terminated')
  const stop = await harness.debug.stop(1_000)

  // Assert
  assert.deepEqual(harness.heard.ended, [])
  assert.deepEqual(
    harness.heard.failed.map((error) => error.details?.reason),
    ['debugger-exited'],
  )
  assert.deepEqual(plain(stop), TEST_UNCONFIRMED)
})

// protects=a launch lldb-dap refused may have created the test process first (LLDB can fail a launch after creating it), so an exit reported later does not confirm cleanup (stop-path-2 Codex P1); fails_when=a refused launch, or an exit after it, confirms cleanup; no_claim=which launches the real lldb-dap refuses after creating the process
test('an exit reported after a refused launch leaves the test unconfirmed', async () => {
  // Arrange
  const harness = await stopPathDebugger({
    refusesLaunch: 'process launch failed',
  })
  await harness.launch()

  // Act
  const stop = await harness.debug.stop(1_000)

  // Assert
  assert.deepEqual(plain(stop), TEST_UNCONFIRMED)
  assert.deepEqual(
    harness.editorEvents
      .filter((message) => (message as DebugProtocol.Event).event === 'exited')
      .map((message) => (message as DebugProtocol.ExitedEvent).body.exitCode),
    [9],
  )
})

// protects=a command typed in the Debug Console reaches lldb-dap and can detach the test or start another process, so a later exit no longer vouches for the test Codebook launched; an expression of the hover or the Variables view does not (stop-path-2 Codex P1); fails_when=an exit after a Debug Console command confirms the test's end, or a hover casts doubt; no_claim=which inputs lldb-dap runs as debugger commands
test('a Debug Console command leaves a later exit in doubt and a hover does not', async () => {
  // Arrange
  const consoleRun = await claimedAdapter({})
  const hoverRun = await claimedAdapter({})
  request(consoleRun.adapter, 2, 'launch')
  request(hoverRun.adapter, 2, 'launch')

  // Act
  request(consoleRun.adapter, 3, 'evaluate', {
    expression: 'process detach',
    context: 'repl',
  })
  request(hoverRun.adapter, 3, 'evaluate', {
    expression: 'typo',
    context: 'hover',
  })
  consoleRun.dap.event('exited', { exitCode: 0 })
  hoverRun.dap.event('exited', { exitCode: 0 })

  // Assert
  assert.deepEqual(plain(consoleRun.claim.targetEvidence()), {
    target: 'exited',
    isInDoubt: true,
    exitCode: 0,
  })
  assert.deepEqual(plain(hoverRun.claim.targetEvidence()), {
    target: 'exited',
    isInDoubt: false,
    exitCode: 0,
  })
})

// protects=the evidence counts a launch only when the adapter forwards it: a launch refused after a stop was admitted leaves no test, so the stop of a run that ended before its launch confirms; fails_when=the evidence follows the editor's request before the refusal; no_claim=how the editor shows the refusal
test('a launch the adapter refused counts as no test launched', async () => {
  // Arrange
  const run = await claimedAdapter({}, () => true)

  // Act
  request(run.adapter, 2, 'launch')

  // Assert
  assert.deepEqual(run.dap.commands(), [])
  assert.deepEqual(plain(run.claim.targetEvidence()), {
    target: 'not-launched',
    isInDoubt: false,
  })
})

// protects=every message lldb-dap wrote before it exited is in the evidence once the adapter's group reads gone, since the process record counts lldb-dap gone only after its output closed (stop-path-2 Codex P2 on the last stdout frame, disproved); fails_when=the evidence misses the final `exited` frame of a real child process; no_claim=lldb-dap itself (cat stands in, printing one frame)
test(
  'the exit lldb-dap wrote right before it ended is read before its group reads gone',
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const fake = await fakeLldbEditor()
    const folder = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-lldb-last-frame-')),
    )
    context.after(() => removeTestFolder(folder))
    const frame = join(folder, 'exited.frame')
    await writeFile(
      frame,
      dapFrame({
        seq: 7,
        type: 'event',
        event: 'exited',
        body: { exitCode: 0 },
      }),
    )
    const standIn = join(folder, 'lldb-dap')
    await writeFile(standIn, `#!/bin/sh\nexec /bin/cat '${frame}'\n`)
    await chmod(standIn, 0o755)
    const adapterProcess = fake.adapterModule.spawnLldbDapProcess(standIn, {
      PATH: '/usr/bin:/bin',
    })
    const adapter = new fake.adapterModule.InlineLldbDebugAdapter(
      adapterProcess,
      expectedLaunch(() => false),
    )
    request(adapter, 2, 'launch')
    let evidenceWhenGone: unknown

    // Act
    await waitUntil(
      () => {
        if (!adapterProcess.isTreeGone()) return false
        // The first look that reads the group gone takes the evidence at that moment.
        evidenceWhenGone = plain(adapter.targetEvidence())
        return true
      },
      'the stand-in group read gone',
      5_000,
    )

    // Assert
    assert.deepEqual(evidenceWhenGone, {
      target: 'exited',
      isInDoubt: false,
      exitCode: 0,
    })
  },
)

// protects=a stop that cannot confirm a group's end tells the learner to end the processes the message names (process groups), never to end anything by its pid (p2/specialist-batched/b 4); fails_when=the message keeps the pid instruction or loses the cleanup-unconfirmed reason; no_claim=the debugger's evidence (debugger tests above)
test('an unconfirmed stop tells the learner to end the processes it names', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.stopResults.push({
    cleanupConfirmed: false,
    remainingProcesses: ['lldb-dap (process group 4100) may still be running'],
  })

  // Act
  const failure = await harness.run.stop().catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'cleanup-unconfirmed')
  assert.equal(
    failure.message,
    'Codebook could not confirm that every process of the Rust test run ended: lldb-dap (process group 4100) may still be running. End the processes this message names, then stop the run again.',
  )
})

// protects=a signal the system answers with "no such group" after the leader's exit latches the group's end at once, so no later probe or signal reaches an id another group may take (codex-structured-p2 P0-1); fails_when=the watcher probes again after the ESRCH and reads a reused id as live, then signals it; no_claim=real process groups (the probe is injected)
test('a signal answered with no such group latches the end, so a later stop neither probes nor signals the id', () => {
  // Arrange
  let probeCalls = 0
  const delivered: string[] = []
  const watch = watchBuildTree({
    hasLeaderExited: () => true,
    probe() {
      probeCalls += 1
      // A member is left at every probe before the signal, and another group holds the id after it.
      return false
    },
    deliver(signal) {
      delivered.push(signal)
      // The last member ended just before the signal arrived.
      return 'no-such-group'
    },
    pollMs: NO_LATER_POLL_MS,
  })
  const probesBeforeSignal = probeCalls

  // Act
  watch.signalTree('SIGTERM')
  const readAtStop = watch.isTreeGone()
  watch.signalTree('SIGKILL')

  // Assert
  assert.equal(readAtStop, true)
  assert.deepEqual(delivered, ['SIGTERM'])
  assert.equal(probeCalls, probesBeforeSignal)
})

// protects=the existing rule kept: before the leader's own exit was seen, a signal answered "no such group" is not the tree's end (the leader's live pid holds the id; an empty group means the leader left it), so the next signal still goes out; fails_when=the ESRCH latches a tree whose leader still runs; no_claim=real process groups
test('a signal answered with no such group before the leader exited does not end the tree', () => {
  // Arrange
  const delivered: string[] = []
  const watch = watchBuildTree({
    hasLeaderExited: () => false,
    probe: () => true,
    deliver(signal) {
      delivered.push(signal)
      return 'no-such-group'
    },
    pollMs: NO_LATER_POLL_MS,
  })

  // Act
  watch.signalTree('SIGTERM')
  const readAfterSignal = watch.isTreeGone()
  watch.signalTree('SIGKILL')

  // Assert
  assert.equal(readAfterSignal, false)
  assert.deepEqual(delivered, ['SIGTERM', 'SIGKILL'])
})

// protects=the group signal tells its caller what the system answered: no such group for ESRCH, the group exists for a delivered signal and for macOS's EPERM of members not reaped yet (codex-structured-p2 P0-1); fails_when=ESRCH is swallowed with no answer; no_claim=other errors, which still throw (signalProcessGroup tests, whose delivery it keeps)
test('a group signal reports whether the group still exists', (context) => {
  // Arrange
  context.mock.property(process, 'platform', 'darwin')
  const answers: Array<Error | true> = [
    true,
    Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' }),
    Object.assign(new Error('kill EPERM'), { code: 'EPERM' }),
  ]
  context.mock.method(process, 'kill', (): true => {
    const answer = answers.shift()
    if (answer instanceof Error) throw answer
    return true
  })

  // Act
  const outcomes = [
    sendGroupSignal(4242, 'SIGTERM'),
    sendGroupSignal(4242, 'SIGTERM'),
    sendGroupSignal(4242, 'SIGTERM'),
  ]

  // Assert
  assert.deepEqual(outcomes, ['group-exists', 'no-such-group', 'group-exists'])
})

// protects=a Cargo tree whose last member ended right before the stop's signal is latched by that signal's ESRCH, so a later stop never probes or signals the id when another group took it (codex-structured-p2 P0-1, through the real createBuildSpawner); fails_when=the spawner drops the signal's answer and the next probe reads the reused id as live; no_claim=a real reuse of the id (process.kill answers for it as for a live group)
test(
  'a Cargo tree whose signal finds no group is never probed or signalled again',
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const tree = createBuildSpawner({
      executable: '/bin/sh',
      arguments: ['-c', 'exit 0'],
      cwd: tmpdir(),
      environment: { PATH: '/usr/bin:/bin' },
      onOutput: () => undefined,
    })
    const group = -(tree.pid ?? 0)
    const sentToGroup: Array<string | number | undefined> = []
    context.mock.method(
      process,
      'kill',
      (pid: number, signal?: string | number): true => {
        if (pid !== group) return realKill(pid, signal)
        // A member is left at every probe (and then another group holds the id); the signal itself finds nobody.
        if (signal === 0) return true
        sentToGroup.push(signal)
        throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
      },
    )
    await tree.exited

    // Act
    tree.signalTree('SIGTERM')
    const readAfterSignal = tree.isTreeGone()
    tree.signalTree('SIGKILL')

    // Assert
    assert.equal(readAfterSignal, true)
    assert.deepEqual(sentToGroup, ['SIGTERM'])
  },
)

// protects=lldb-dap's group whose SIGTERM finds no group is latched gone by that answer, so the stop reports it gone and sends no SIGKILL to an id another group may hold (codex-structured-p2 P0-1, through the real spawnLldbDapProcess); fails_when=the adapter record drops the signal's answer, probes the reused id as live and sends SIGKILL; no_claim=lldb-dap itself (a shell script stands in) and a real reuse of the id
test(
  "a stop whose SIGTERM finds lldb-dap's group gone reports it gone and sends nothing more",
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const fake = await fakeLldbEditor()
    const folder = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-lldb-esrch-')),
    )
    context.after(() => removeTestFolder(folder))
    const standIn = join(folder, 'lldb-dap')
    await writeFile(standIn, '#!/bin/sh\nexit 0\n')
    await chmod(standIn, 0o755)
    const adapterProcess = fake.adapterModule.spawnLldbDapProcess(standIn, {
      PATH: '/usr/bin:/bin',
    })
    const group = -(adapterProcess.pid ?? 0)
    const sentToGroup: Array<string | number | undefined> = []
    context.mock.method(
      process,
      'kill',
      (pid: number, signal?: string | number): true => {
        if (pid !== group) return realKill(pid, signal)
        // A member is left at every probe (and then another group holds the id); the signal itself finds nobody.
        if (signal === 0) return true
        sentToGroup.push(signal)
        throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
      },
    )
    let hasClosed = false
    adapterProcess.onExit(() => (hasClosed = true))
    await waitUntil(() => hasClosed, 'the stand-in closed', 5_000)
    const adapter = new fake.adapterModule.InlineLldbDebugAdapter(
      adapterProcess,
      expectedLaunch(() => false),
    )

    // Act
    const isConfirmedGone = await adapter.terminateOwnedTree(1_000)

    // Assert
    assert.equal(isConfirmedGone, true)
    assert.deepEqual(sentToGroup, ['SIGTERM'])
  },
)
