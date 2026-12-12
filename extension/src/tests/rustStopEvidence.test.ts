import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import { StudyError } from '../errors'
import type { ExpectedLldbLaunch } from '../lldbDebugAdapter'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestView } from '../rustTestRuntimeTypes'
import { projectRustTestState } from '../utils/projectRustTestState'

import { fakeLldbEditor } from './utils/fakeLldbDap'
import { rustTestRunHarness } from './utils/rustTestRunHarness'
import { createRustWorkspace } from './utils/rustWorkspaceFixture'

/** The test binary the debugger launches. */
const TEST_BINARY = '/repo/target/debug/deps/fallow_types-1a2b3c'
/** The notice of a test binary whose exit the debugger did not confirm before it ended. */
const TEST_BINARY_NOTICE = `the test binary fallow_types-1a2b3c may still be running: the debugger did not confirm the test's exit; look for ${TEST_BINARY}`

/** The launch Codebook registers for one test, with an owner that records each request it hears. */
function expectedLaunch(isStopAdmitted: () => boolean) {
  const heard: string[] = []
  const expected: ExpectedLldbLaunch = {
    workspace: '/repo',
    sessionName: 'codebook rust test rust-run-1',
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    program: TEST_BINARY,
    args: ['--exact', 'levenshtein::tests::closest_match_finds_typo'],
    cwd: '/repo/crates/types',
    env: { PATH: '/usr/bin:/bin' },
    adapterEnv: { PATH: '/usr/bin:/bin' },
    initCommands: [],
    onDapRequest: (request) => heard.push(request.command),
    isStopAdmitted,
    onDapEvent: () => undefined,
    onDapResponse: () => undefined,
    onAdapterExit: () => undefined,
    onProtocolFailure: () => undefined,
  }
  return { expected, heard }
}

/** Starts the adapter of a registered launch through the host's factory and collects what it answers the editor. */
function startAdapter(
  fake: Awaited<ReturnType<typeof fakeLldbEditor>>,
  expected: ExpectedLldbLaunch,
) {
  const registered = fake.host.registerLaunch(expected)
  const descriptor = fake.factory()?.createDebugAdapterDescriptor(
    {
      id: 'session-1',
      configuration: registered.configuration,
      workspaceFolder: { uri: { fsPath: '/repo' } },
    } as unknown as vscode.DebugSession,
    undefined,
  ) as unknown as { implementation: vscode.DebugAdapter }
  const adapter = descriptor.implementation
  const answers: DebugProtocol.ProtocolMessage[] = []
  adapter.onDidSendMessage((message) =>
    answers.push(message as DebugProtocol.ProtocolMessage),
  )
  return { adapter, answers }
}

// protects=a launch the editor sends after the owner admitted a stop or a failure is answered with a DAP error and never reaches lldb-dap, and the owner never hears it, so no target is created and the launch evidence stays "not sent" (codex-structured-p1 P1-1); fails_when=only `disposed` is checked and the sealed launch is forwarded; no_claim=how the editor shows the error
test('a launch after a stop was admitted is answered with an error and never reaches lldb-dap', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected, heard } = expectedLaunch(() => true)
  const { adapter, answers } = startAdapter(fake, expected)

  // Act
  adapter.handleMessage({
    seq: 2,
    type: 'request',
    command: 'launch',
    arguments: {},
  })

  // Assert
  assert.deepEqual(
    answers.map((answer) => ({ ...answer })),
    [
      {
        seq: 0,
        type: 'response',
        request_seq: 2,
        command: 'launch',
        success: false,
        message:
          'This Codebook rust-test run ended before its test was launched; nothing ran. Start a new run from Codebook.',
      },
    ],
  )
  assert.deepEqual(fake.adapters[0]?.requests, [])
  assert.deepEqual(heard, [])
})

// protects=a second launch is answered with a DAP error and never reaches lldb-dap, so one run creates one target (codex-structured-p1 P1-1); fails_when=a duplicate launch is forwarded; no_claim=why an editor would send it
test('a second launch is answered with an error and never reaches lldb-dap', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { expected, heard } = expectedLaunch(() => false)
  const { adapter, answers } = startAdapter(fake, expected)

  // Act
  adapter.handleMessage({
    seq: 2,
    type: 'request',
    command: 'launch',
    arguments: {},
  })
  adapter.handleMessage({
    seq: 3,
    type: 'request',
    command: 'launch',
    arguments: {},
  })

  // Assert
  assert.deepEqual(fake.adapters[0]?.commands(), ['launch'])
  assert.deepEqual(heard, ['launch'])
  assert.deepEqual(
    answers
      .filter((answer) => (answer as DebugProtocol.Response).request_seq === 3)
      .map((answer) => ({ ...answer })),
    [
      {
        seq: 0,
        type: 'response',
        request_seq: 3,
        command: 'launch',
        success: false,
        message:
          'Codebook runs the test once; start a new Codebook run to run it again.',
      },
    ],
  )
})

// protects=a stop whose debugger names only processes no later stop can check completes (the service then releases the run, so a new start is not BUSY), and the run's end reads cleanup unconfirmed and names them; fails_when=the stop throws cleanup-unconfirmed for evidence no retry can change; no_claim=the debugger's evidence (debugger tests above)
test('a stop whose debugger can never check a process completes and names it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.stopResults.push({
    cleanupConfirmed: false,
    remainingProcesses: [],
    unconfirmableProcesses: [TEST_BINARY_NOTICE],
  })

  // Act
  await harness.run.stop()

  // Assert
  assert.equal(harness.run.view().state, 'stopped')
  assert.equal(harness.run.view().cleanupConfirmed, false)
  assert.deepEqual(harness.run.view().cleanupUnconfirmable, [
    TEST_BINARY_NOTICE,
  ])
})

// protects=a process a later stop can check still makes the stop fail cleanup-unconfirmed when another process can never be checked, and the run keeps both; fails_when=an unconfirmable process masks a remaining one; no_claim=the debugger's evidence
test('a stop with a process to check again still fails when another can never be checked', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.stopResults.push({
    cleanupConfirmed: false,
    remainingProcesses: ['lldb-dap (process group 4100) may still be running'],
    unconfirmableProcesses: [TEST_BINARY_NOTICE],
  })

  // Act
  const failure = await harness.run.stop().catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'cleanup-unconfirmed')
  assert.match(
    failure.message,
    /lldb-dap \(process group 4100\) may still be running/,
  )
  assert.deepEqual(harness.run.view().cleanupUnconfirmable, [
    TEST_BINARY_NOTICE,
  ])
})

// protects=a run that failed keeps the processes its release could never check, so the failed run's resource names them too (Codex sketch question 2); fails_when=the failure path keeps only the boolean; no_claim=the debugger's evidence
test('a failed run names the processes its release could never check', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.stopResults.push({
    cleanupConfirmed: false,
    remainingProcesses: [],
    unconfirmableProcesses: [TEST_BINARY_NOTICE],
  })

  // Act
  harness.debug.input?.onFailed(
    new StudyError(
      'RUST_TEST_FAILED',
      'The debugger ended.',
      undefined,
      undefined,
      undefined,
      {
        reason: 'debugger-exited',
      },
    ),
  )
  await waitUntil(
    () => harness.run.view().cleanupUnconfirmable !== undefined,
    'the failure release kept the notice',
    2_000,
  )

  // Assert
  assert.equal(harness.run.view().cleanupConfirmed, false)
  assert.deepEqual(harness.run.view().cleanupUnconfirmable, [
    TEST_BINARY_NOTICE,
  ])
})

// protects=the run resource names each process Codebook can never check with its private roots hidden; fails_when=the field is dropped or a workspace path reaches the chat; no_claim=the sanitizer itself
test('the run resource names what cleanup can never check with private roots hidden', () => {
  // Arrange
  const view: RustTestView = {
    state: 'stopped',
    testFile: 'src/lib.rs',
    testName: 'tests::closest_match_finds_typo',
    prettyPrintersLoaded: true,
    stops: [{ index: 0, path: 'src/lib.rs', line: 3 }],
    stopsReached: [],
    pauseGeneration: 0,
    captures: [],
    outputTail: [],
    outputTruncated: false,
    cleanupConfirmed: false,
    cleanupUnconfirmable: [
      "the test binary t may still be running: the debugger did not confirm the test's exit; look for /Users/ada/repo/target/debug/deps/t",
    ],
  }

  // Act
  const projected = projectRustTestState({
    instanceId: 'instance',
    runId: 'run',
    view,
    itemId: undefined,
    controllable: false,
    stopped: true,
    ending: false,
    hasError: false,
    sanitize: (text) => text.replaceAll('/Users/ada/repo', '<workspace>'),
  })

  // Assert
  assert.equal(projected.rustTest?.cleanupConfirmed, false)
  assert.deepEqual(projected.rustTest?.cleanupUnconfirmable, [
    "the test binary t may still be running: the debugger did not confirm the test's exit; look for <workspace>/target/debug/deps/t",
  ])
})
