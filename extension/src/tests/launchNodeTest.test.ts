import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test, type TestContext } from 'node:test'

import type * as vscode from 'vscode'

import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { Cdp } from '../runtimeSupport/cdp'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { bindOwnedNodeTestDebugSession } from '../utils/bindOwnedNodeTestDebugSession'
import { causeRootsFor } from '../utils/causeRootsFor'
import { isProcessGone } from '../utils/isProcessGone'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'
import {
  launchNodeTest,
  type NodeTestOutputEvent,
} from '../utils/launchNodeTest'
import { signalProcessGroup } from '../utils/signalProcessGroup'
import { systemErrorCode } from '../utils/systemErrorCode'
import { verifyNodeTestInspectorOwnership } from '../utils/verifyNodeTestInspectorOwnership'

import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { removeTestFolder } from './utils/removeTestFolder'
import { ROOT_MODE_EXECUTION } from './utils/rootModeExecutionPlan'

/** A stand-in test command that starts a helper sharing its stderr pipe and leaves it running, prints its summary and ends with code 0: its own exit comes long before the helper lets the pipe close. */
const RUNNER_WITH_STDERR_HOLDING_HELPER = [
  "const { spawn } = require('node:child_process')",
  "const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'inherit'] })",
  'helper.unref()',
  "process.stdout.write('1 test passed\\n')",
  '',
].join('\n')

/** How long a test waits for a result or an exit that must come without the helper's end: far below the run's deadline, well above the launcher's own output bounds. */
const PROMPT_EXIT_BUDGET_MS = 10_000

/**
 * Launches {@link RUNNER_WITH_STDERR_HOLDING_HELPER} as an owned test, as the Vitest route launches its command; the folder is removed, and a group the test's own release left behind is ended, after the test.
 * @param t - The test.
 * @returns The owned test.
 */
async function launchTestWithStderrHoldingHelper(t: TestContext) {
  const workspace = await mkdtemp(
    join(tmpdir(), 'codebook-node-test-helper-exit-'),
  )
  t.after(() => removeTestFolder(workspace))
  const program = join(workspace, 'runner.cjs')
  await writeFile(program, RUNNER_WITH_STDERR_HOLDING_HELPER)
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    args: ['run', 'src/test.test.ts', '--inspect-brk'],
  }
  const owned = await launchNodeTest(launch, process.execPath, () => undefined)
  // The helper belongs to the test's group; a release that failed leaves it to this cleanup.
  t.after(() => {
    if (!isProcessGroupGone(owned.processGroup!))
      signalProcessGroup(owned.processGroup!, 'SIGKILL')
  })
  return owned
}

/** A stand-in test command that starts a helper sharing its stderr pipe, waits until the helper handles SIGTERM by carrying on (as a server that ignores it would), prints its summary and ends with code 0: the helper keeps running in the test's process group after SIGTERM. */
const RUNNER_WITH_SIGTERM_IGNORING_HELPER = [
  "const { spawn } = require('node:child_process')",
  "const helper = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); process.stdout.write('ready')\"], { stdio: ['ignore', 'pipe', 'inherit'] })",
  "helper.stdout.once('data', () => {",
  '  helper.stdout.destroy()',
  '  helper.unref()',
  "  process.stdout.write('1 test passed\\n')",
  '})',
  '',
].join('\n')

/** A stand-in test command that starts a detached helper (a process group and session of its own) sharing its stderr pipe and leaves it running, prints the helper's id and ends with code 0: once it exits, no member of the test's process group is left while the helper still holds the pipe. */
const RUNNER_WITH_DETACHED_STDERR_HOLDING_HELPER = [
  "const { spawn } = require('node:child_process')",
  "const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] })",
  'helper.unref()',
  "process.stdout.write('helper ' + helper.pid + '\\n')",
  '',
].join('\n')

/** A stand-in test command that starts a loopback server in its own process group with its output ignored, as a test that starts a server in the background would, unreferences it, prints its summary and ends with code 0: both of the test's output pipes close at its exit while the server still runs in the test's process group. */
const RUNNER_WITH_OUTPUTLESS_BACKGROUND_SERVER = [
  "const { spawn } = require('node:child_process')",
  "const server = spawn(process.execPath, ['-e', \"require('node:net').createServer().listen(0, '127.0.0.1')\"], { stdio: 'ignore' })",
  'server.unref()',
  "process.stdout.write('1 test passed\\n')",
  '',
].join('\n')

/** A stand-in test command that starts a helper in its own process group with its output ignored, which ends by itself 300 ms after it started, prints its summary and ends with code 0: the test's process group outlives the test for a moment, then ends while nothing holds the test's output. */
const RUNNER_WITH_BRIEFLY_LINGERING_HELPER = [
  "const { spawn } = require('node:child_process')",
  "const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300)'], { stdio: 'ignore' })",
  'helper.unref()',
  "process.stdout.write('1 test passed\\n')",
  '',
].join('\n')

/**
 * Launches a stand-in test command as an owned test, as the Vitest route launches its command; the folder is removed, and a process group the test's own release left behind is ended, after the test.
 * @param t - The test.
 * @param runnerText - The stand-in command's program text.
 * @returns The owned test.
 */
async function launchStandInTest(t: TestContext, runnerText: string) {
  const workspace = await mkdtemp(join(tmpdir(), 'codebook-node-test-group-'))
  t.after(() => removeTestFolder(workspace))
  const program = join(workspace, 'runner.cjs')
  await writeFile(program, runnerText)
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    args: ['run', 'src/test.test.ts', '--inspect-brk'],
  }
  const owned = await launchNodeTest(launch, process.execPath, () => undefined)
  // A helper in the test's group that a failing launcher left running is ended here, once the test's own seam is restored.
  t.after(() => {
    if (!isProcessGroupGone(owned.processGroup!))
      signalProcessGroup(owned.processGroup!, 'SIGKILL')
  })
  return owned
}

/**
 * Answers for an exited test's leader id as the system would once the test's own process group ended and another job got that id and leads a group of it: a probe of the process or of the group of that id succeeds, and a signal sent to that group is recorded instead of sent. While anything of the test still holds the id, and for every other id, the real process.kill answers.
 * @param t - The test, whose mock the seam is.
 * @param processGroup - The test's process group id: its leader's pid.
 * @returns The signals that were sent to the other job's group, and the seam's restore, which the test runs before its cleanups signal anything.
 */
function answerAsAnotherJobOfLeaderId(t: TestContext, processGroup: number) {
  const kill = process.kill.bind(process)
  const signalled: string[] = []
  const killMock = t.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number): true => {
      try {
        return kill(pid, signal)
      } catch (error) {
        // Only the test's own id is taken by the other job, and only once nothing of the test holds it.
        if (
          Math.abs(pid) !== processGroup ||
          systemErrorCode(error) !== 'ESRCH'
        )
          throw error
        if (pid < 0 && signal !== 0) signalled.push(String(signal))
        return true
      }
    },
  )
  return { signalled, restore: (): void => killMock.mock.restore() }
}

/**
 * Answers for an exited test's process group number as the system would once the test's own group ended and another job's group took that number and then lost its own leader: no process holds the number, but a probe of the group of that number succeeds, and a signal sent to that group is recorded instead of sent. While anything of the test still holds the number, and for every other number, the real process.kill answers.
 * @param t - The test, whose mock the seam is.
 * @param processGroup - The test's process group id: its leader's pid.
 * @returns The signals that were sent to the other job's group, and the seam's restore, which the test runs before its cleanups signal anything.
 */
function answerAsLeaderlessGroupOfNumber(t: TestContext, processGroup: number) {
  const kill = process.kill.bind(process)
  const signalled: string[] = []
  const killMock = t.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number): true => {
      try {
        return kill(pid, signal)
      } catch (error) {
        // Only the group of the test's number is the other job's; no process holds the number itself, since that group's leader exited.
        if (pid !== -processGroup || systemErrorCode(error) !== 'ESRCH')
          throw error
        if (signal !== 0) signalled.push(String(signal))
        return true
      }
    },
  )
  return { signalled, restore: (): void => killMock.mock.restore() }
}

test('an owned Node test announces its own loopback debugger and releases the paused process', async () => {
  // Arrange
  const workspace = await mkdtemp(join(tmpdir(), 'codebook-owned-node-test-'))
  const program = join(workspace, 'runner.cjs')
  await writeFile(
    program,
    "const inspector = require('node:inspector'); const port = Number(process.argv.find(value => value.startsWith('--inspect-brk='))?.split('=')[1]); inspector.open(port, '127.0.0.1'); setInterval(() => {}, 1000);\n",
  )
  const events: string[] = []
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    sourceFile: program,
    testFile: program,
    stops: [],
    args: ['run', 'src/test.test.ts', '--inspect-brk', '--no-file-parallelism'],
  }
  const owned = await launchNodeTest(launch, process.execPath, (type) =>
    events.push(type),
  )
  let inspector: Cdp | undefined
  let boundDebugger:
    Awaited<ReturnType<typeof bindOwnedNodeTestDebugSession>> | undefined
  try {
    // Act
    const endpoint = await owned.inspectorEndpoint(AbortSignal.timeout(10_000))
    inspector = await Cdp.connect(endpoint, () => undefined)
    const identity = await verifyNodeTestInspectorOwnership(
      inspector,
      workspace,
      owned.processGroup!,
      AbortSignal.timeout(10_000),
      () => undefined,
    )
    const debuggerUrl = new URL(endpoint)
    const session = {
      id: 'owned-session',
      configuration: {
        name: 'codebook node test observed-run',
        type: 'pwa-node',
        request: 'attach',
      },
      customRequest: async () => ({
        host: debuggerUrl.hostname,
        port: Number(debuggerUrl.port),
        path: debuggerUrl.pathname,
      }),
    } as unknown as vscode.DebugSession
    boundDebugger = await bindOwnedNodeTestDebugSession(
      session,
      'observed-run',
      workspace,
      owned.processGroup!,
      AbortSignal.timeout(10_000),
      (sessionId) => assert.equal(sessionId, 'owned-session'),
    )
    // Assert
    assert.match(endpoint, /^ws:\/\/127\.0\.0\.1:\d+\/[a-f\d-]{36}$/i)
    assert.ok(owned.pid && owned.pid > 0)
    assert.equal(identity.pid, owned.pid)
    assert.equal(boundDebugger.identity.pid, owned.pid)
    await assert.rejects(
      bindOwnedNodeTestDebugSession(
        session,
        'another-run',
        workspace,
        owned.processGroup!,
        AbortSignal.timeout(10_000),
        () => undefined,
      ),
      /does not belong/,
    )
    await assert.rejects(
      bindOwnedNodeTestDebugSession(
        session,
        'observed-run',
        workspace,
        owned.processGroup! + 1,
        AbortSignal.timeout(10_000),
        () => undefined,
      ),
      /different process group/,
    )
    await assert.rejects(
      bindOwnedNodeTestDebugSession(
        session,
        'observed-run',
        workspace,
        owned.processGroup!,
        AbortSignal.timeout(10_000),
        () => {
          throw new Error('Session terminated')
        },
      ),
      /Session terminated/,
    )
    await assert.rejects(
      verifyNodeTestInspectorOwnership(
        inspector,
        workspace,
        owned.processGroup! + 1,
        AbortSignal.timeout(10_000),
        () => undefined,
      ),
      /different process group/,
    )
    assert.deepEqual(events, ['node-test.started'])
  } finally {
    boundDebugger?.cdp.close()
    inspector?.close()
    await owned.close()
    await removeTestFolder(workspace)
  }
  assert.deepEqual(events, ['node-test.started', 'node-test.closed'])
})

// Value: protects=a test launched in its package's Vitest root passing the worker identity check against that root, and only that root; fails_when=the identity check compares the worker's cwd with the opened checkout, so every package-mode run refuses its own worker and never reaches a stop, or a worker started elsewhere passes; why_new=red-team review of Cycle 0053 (launchNodeTest moved the cwd to the Vitest root); seam=a stand-in program that opens the real Node Inspector; no_claim=js-debug's attach (ownedNodeTestRun tests)
test('a test launched in its package passes the worker check against that package and is refused against the opened checkout', async () => {
  // Arrange
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-owned-node-package-')),
  )
  const vitestRoot = join(workspace, 'packages', 'theme')
  await mkdir(vitestRoot, { recursive: true })
  const program = join(workspace, 'runner.cjs')
  await writeFile(
    program,
    "const inspector = require('node:inspector'); const port = Number(process.argv.find(value => value.startsWith('--inspect-brk='))?.split('=')[1]); inspector.open(port, '127.0.0.1'); setInterval(() => {}, 1000);\n",
  )
  const launch = {
    vitestRoot,
    execution: { ...ROOT_MODE_EXECUTION, vitestRoot: 'packages/theme' },
    program,
    args: [
      'run',
      'src/theme.test.ts',
      '--inspect-brk',
      '--no-file-parallelism',
    ],
  }
  const owned = await launchNodeTest(launch, process.execPath, () => undefined)
  let inspector: Cdp | undefined
  try {
    const endpoint = await owned.inspectorEndpoint(AbortSignal.timeout(10_000))
    inspector = await Cdp.connect(endpoint, () => undefined)

    // Act
    const identity = await verifyNodeTestInspectorOwnership(
      inspector,
      vitestRoot,
      owned.processGroup!,
      AbortSignal.timeout(10_000),
      () => undefined,
    )
    const againstCheckout = verifyNodeTestInspectorOwnership(
      inspector,
      workspace,
      owned.processGroup!,
      AbortSignal.timeout(10_000),
      () => undefined,
    )

    // Assert
    assert.equal(identity.workspace, vitestRoot)
    await assert.rejects(againstCheckout, /belongs to a different repository/)
  } finally {
    inspector?.close()
    await owned.close()
    await removeTestFolder(workspace)
  }
})

test('a Node test that exits before inspection reports the failure and still cleans up', async () => {
  // Arrange
  const workspace = await mkdtemp(join(tmpdir(), 'codebook-exiting-node-test-'))
  const program = join(workspace, 'runner.cjs')
  await writeFile(program, 'process.exit(7)\n')
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    sourceFile: program,
    testFile: program,
    stops: [],
    args: ['run', 'src/test.test.ts', '--inspect-brk', '--no-file-parallelism'],
  }
  const owned = await launchNodeTest(launch, process.execPath, () => undefined)
  try {
    // Act / Assert
    await assert.rejects(
      owned.inspectorEndpoint(AbortSignal.timeout(10_000)),
      /exited before debugger attachment/,
    )
  } finally {
    await owned.close()
    await removeTestFolder(workspace)
  }
})

// Cycle 0044 (0041-F2): red while the closer accepted only ESRCH, so macOS's EPERM for an exited, unreaped member rejected close() with "kill EPERM".
test('closing a finished Node test resolves while macOS still answers its exited, unreaped group with EPERM', async (context) => {
  // Arrange
  const workspace = await mkdtemp(
    join(tmpdir(), 'codebook-unreaped-node-test-'),
  )
  const program = join(workspace, 'runner.cjs')
  await writeFile(program, 'process.exit(0)\n')
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    args: ['run', 'src/test.test.ts', '--inspect-brk'],
  }
  const owned = await launchNodeTest(launch, process.execPath, () => undefined)
  const kill = process.kill.bind(process)
  context.mock.property(process, 'platform', 'darwin')
  let unreapedAnswers = 2
  // macOS answers EPERM to every signal, signal 0 included, sent to a group that holds only exited members their parent has not reaped yet.
  context.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number): true => {
      if (pid < 0 && unreapedAnswers > 0) {
        unreapedAnswers -= 1
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
      }
      return kill(pid, signal)
    },
  )
  try {
    // Act
    const closing = owned.close()
    // Assert
    await assert.doesNotReject(closing)
    assert.equal(unreapedAnswers, 0)
  } finally {
    await removeTestFolder(workspace)
  }
})

// Cycle 0044 (0041-F2): red while close() kept its first rejected promise, so every later close replayed the first signal failure.
test('a later close retries a Node test release whose first signal failed instead of replaying that failure', async (context) => {
  // Arrange
  const workspace = await mkdtemp(join(tmpdir(), 'codebook-retried-node-test-'))
  const program = join(workspace, 'runner.cjs')
  await writeFile(program, 'process.exit(0)\n')
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    args: ['run', 'src/test.test.ts', '--inspect-brk'],
  }
  const owned = await launchNodeTest(launch, process.execPath, () => undefined)
  const kill = process.kill.bind(process)
  let transientFailures = 1
  context.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number): true => {
      if (pid < 0 && signal === 'SIGTERM' && transientFailures > 0) {
        transientFailures -= 1
        throw Object.assign(new Error('kill EAGAIN'), { code: 'EAGAIN' })
      }
      return kill(pid, signal)
    },
  )
  try {
    // Act
    const firstClose = await owned.close().then(
      () => 'released',
      (error: Error) => error.message,
    )
    const secondClose = await owned.close().then(
      () => 'released',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(firstClose, 'kill EAGAIN')
    assert.equal(secondClose, 'released')
  } finally {
    await removeTestFolder(workspace)
  }
})

test('a Node test reports its final exit and output after a long log', async () => {
  // Arrange
  const workspace = await mkdtemp(join(tmpdir(), 'codebook-node-result-'))
  const program = join(workspace, 'runner.cjs')
  await writeFile(
    program,
    "process.stdout.write('x'.repeat(40000)); process.stdout.write('\\n9 tests passed\\n'); process.exitCode = 0;\n",
  )
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    sourceFile: program,
    testFile: program,
    stops: [],
    args: ['run', 'src/test.test.ts', '--inspect-brk', '--no-file-parallelism'],
  }
  const outputEvents: NodeTestOutputEvent[] = []
  const owned = await launchNodeTest(
    launch,
    process.execPath,
    () => undefined,
    (event) => {
      outputEvents.push(event)
    },
  )
  try {
    // Act
    const result = await owned.result(AbortSignal.timeout(10_000))
    // Assert
    assert.equal(result.exitCode, 0)
    assert.equal(result.signal, null)
    assert.ok(Buffer.byteLength(result.output) <= 32_768)
    assert.match(result.output, /9 tests passed\n$/)
    assert.ok(outputEvents.length > 1)
    assert.ok(
      outputEvents.every(
        (event) => event.channel === 'stdout' && event.text.length <= 4_096,
      ),
    )
    assert.deepEqual(
      outputEvents.map((event) => event.sequence),
      outputEvents.map((_, index) => index + 1),
    )
    assert.ok(
      outputEvents.every(
        (event, index) =>
          event.elapsedMs >= (outputEvents[index - 1]?.elapsedMs ?? 0),
      ),
    )
    assert.match(
      outputEvents.map((event) => event.text).join(''),
      /9 tests passed\n$/,
    )
  } finally {
    await owned.close()
    await removeTestFolder(workspace)
  }
})

test('a test file still running 20 seconds after its final continuation reports its real exit instead of timing out', async () => {
  // Arrange
  const workspace = await mkdtemp(join(tmpdir(), 'codebook-node-long-result-'))
  const program = join(workspace, 'runner.cjs')
  await writeFile(
    program,
    "setTimeout(() => { process.stdout.write('1 test passed\\n'); process.exitCode = 0; }, 300);\n",
  )
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    sourceFile: program,
    testFile: program,
    stops: [],
    args: ['run', 'src/test.test.ts', '--inspect-brk', '--no-file-parallelism'],
  }
  const owned = await launchNodeTest(launch, process.execPath, () => undefined)
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    // Act: the remaining tests outlast the 20-second DAP response bound before the process exits.
    const pending = owned.result(new AbortController().signal)
    mock.timers.tick(20_001)
    const result = await pending

    // Assert
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /1 test passed\n$/)
  } finally {
    mock.timers.reset()
    await owned.close()
    await removeTestFolder(workspace)
  }
})

test('a Node test reports stdout and stderr separately with valid Unicode text', async () => {
  // Arrange
  const workspace = await mkdtemp(join(tmpdir(), 'codebook-node-channels-'))
  const program = join(workspace, 'runner.cjs')
  await writeFile(
    program,
    "process.stdout.write('準備完了\\n'); process.stderr.write('failed assertion\\n'); process.exitCode = 1;\n",
  )
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    sourceFile: program,
    testFile: program,
    stops: [],
    args: ['run', 'src/test.test.ts', '--inspect-brk', '--no-file-parallelism'],
  }
  const outputEvents: NodeTestOutputEvent[] = []
  const owned = await launchNodeTest(
    launch,
    process.execPath,
    () => undefined,
    (event) => {
      outputEvents.push(event)
    },
  )
  try {
    // Act
    const result = await owned.result(AbortSignal.timeout(10_000))
    // Assert
    assert.equal(result.exitCode, 1)
    assert.equal(
      outputEvents
        .filter((event) => event.channel === 'stdout')
        .map((event) => event.text)
        .join(''),
      '準備完了\n',
    )
    assert.equal(
      outputEvents
        .filter((event) => event.channel === 'stderr')
        .map((event) => event.text)
        .join(''),
      'failed assertion\n',
    )
  } finally {
    await owned.close()
    await removeTestFolder(workspace)
  }
})

test('output that arrives while an earlier line is still being saved reaches the history before a debugger stop accepted after it', async () => {
  // Arrange: the test prints two lines 150 ms apart; the history confirms the first line's durable write only when the driver allows it, as a slow disk would.
  const workspace = await mkdtemp(join(tmpdir(), 'codebook-node-output-order-'))
  const program = join(workspace, 'runner.cjs')
  await writeFile(
    program,
    "process.stdout.write('first line\\n'); setTimeout(() => process.stdout.write('second line\\n'), 150); setTimeout(() => { process.exitCode = 0; }, 400);\n",
  )
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    sourceFile: program,
    testFile: program,
    stops: [],
    args: ['run', 'src/test.test.ts', '--inspect-brk', '--no-file-parallelism'],
  }
  const header = nodeTestHistoryHeader(sha256('node-output-order-workspace'))
  const store = new NodeTestHistoryStore(
      join(workspace, '.learning'),
      header.workspaceKey,
    ),
    writer = await store.start(header)
  let confirmFirstWrite!: () => void
  const firstWriteConfirmed = new Promise<void>((resolve) => {
    confirmFirstWrite = resolve
  })
  const owned = await launchNodeTest(
    launch,
    process.execPath,
    () => undefined,
    (event) => {
      const saved = writer.appendOutput(event)
      return event.sequence === 1
        ? saved.then(() => firstWriteConfirmed)
        : saved
    },
  )
  const sourceText = 'const nextTheme = "dark";\n'
  try {
    // Act: the debugger stop is accepted after the second line arrived but before the first line's write is confirmed.
    await waitUntil(
      () => owned.output().includes('second line'),
      'second test output line',
      10_000,
    )
    const stopSaved = writer.appendStop({
      index: 0,
      runId: 'test-run',
      sessionId: 'test-session',
      threadId: 1,
      elapsedMs: owned.elapsedMs(),
      worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
      source: header.configuration.source,
      frame: { id: 1, name: 'notifyManager', line: 1, column: 1 },
      variables: [{ name: 'nextTheme', value: 'dark', variablesReference: 0 }],
      facts: [
        { path: 'nextTheme', mode: 'value', display: 'dark', type: 'string' },
      ],
      debuggerSnapshot: {
        version: 1,
        frames: [
          {
            name: 'notifyManager',
            line: 1,
            column: 1,
            source: {
              name: header.configuration.source.path,
              text: sourceText,
              hash: sha256(sourceText),
              line: 1,
            },
            scopes: [{ name: 'Local', variables: [0] }],
          },
        ],
        variables: [
          { name: 'nextTheme', value: 'dark', type: 'string', children: [] },
        ],
        limitations: [],
      },
    })
    confirmFirstWrite()
    await stopSaved
    const result = await owned.result(AbortSignal.timeout(10_000))
    const history = await store.read(header.studyId)

    // Assert
    assert.equal(result.exitCode, 0)
    assert.deepEqual(
      history.entries.map((entry) =>
        entry.type === 'output' ? entry.text : entry.type,
      ),
      ['first line\n', 'second line\n', 'stop'],
    )
    assert.ok(
      history.entries.every(
        (entry, index) =>
          entry.elapsedMs >= (history.entries[index - 1]?.elapsedMs ?? 0),
      ),
      'the journal stays in time order',
    )
  } finally {
    confirmFirstWrite()
    await owned.close()
    await writer.finish('partial', 'Output order test.').catch(() => undefined)
    await removeTestFolder(workspace)
  }
})

test('a failed Node output observer refuses capture and releases its process', async () => {
  // Arrange
  const workspace = await mkdtemp(
    join(tmpdir(), 'codebook-node-output-failure-'),
  )
  const program = join(workspace, 'runner.cjs')
  await writeFile(
    program,
    "process.stdout.write('test output'); setInterval(() => {}, 1000);\n",
  )
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    sourceFile: program,
    testFile: program,
    stops: [],
    args: ['run', 'src/test.test.ts', '--inspect-brk', '--no-file-parallelism'],
  }
  const owned = await launchNodeTest(
    launch,
    process.execPath,
    () => undefined,
    () => {
      throw new Error('recording unavailable')
    },
  )
  try {
    // Act / Assert
    await assert.rejects(
      owned.inspectorEndpoint(AbortSignal.timeout(10_000)),
      /Node test output capture failed: Error: recording unavailable/,
    )
  } finally {
    await owned.close()
    await removeTestFolder(workspace)
  }
})

test(
  'a Node test logging faster than its history can be saved fails capture instead of buffering the whole log in memory',
  { timeout: 60_000 },
  async () => {
    // Arrange: 9 MiB of output, more than the 8 MiB history limit, while the first durable history write is still pending. It comes in lines, as a log does: one endless word costs the secret redaction four times as long.
    const workspace = await mkdtemp(
      join(tmpdir(), 'codebook-node-output-flood-'),
    )
    const program = join(workspace, 'runner.cjs')
    await writeFile(
      program,
      "process.stdout.write(('x'.repeat(79) + '\\n').repeat(118_000)); process.stdout.write('END'); process.exitCode = 0;\n",
    )
    const launch = {
      vitestRoot: workspace,
      execution: ROOT_MODE_EXECUTION,
      program,
      sourceFile: program,
      testFile: program,
      stops: [],
      args: [
        'run',
        'src/test.test.ts',
        '--inspect-brk',
        '--no-file-parallelism',
      ],
    }
    let deliveredBytes = 0,
      historyWrites = Promise.resolve(),
      owned: Awaited<ReturnType<typeof launchNodeTest>> | undefined
    // eslint-disable-next-line prefer-const -- launch callbacks may run before the launch resolves and read this binding.
    owned = await launchNodeTest(
      launch,
      process.execPath,
      () => undefined,
      (event) => {
        // Like the durable history, each write waits for the one before it. The first stays pending until the whole log has arrived, as a slow disk would;
        // a regression fails here instead of hanging.
        const isFirstWrite = event.sequence === 1
        historyWrites = historyWrites.then(async () => {
          if (isFirstWrite)
            await new Promise<void>((resolve, reject) => {
              const deadline = Date.now() + 30_000
              const poll = setInterval(() => {
                if (owned?.output().endsWith('END')) {
                  clearInterval(poll)
                  resolve()
                } else if (Date.now() > deadline) {
                  clearInterval(poll)
                  reject(
                    new Error(
                      'The flooding test output never finished arriving.',
                    ),
                  )
                }
              }, 10)
            })
          deliveredBytes += Buffer.byteLength(event.text)
        })
        return historyWrites
      },
    )
    try {
      // Act
      const result = owned.result(AbortSignal.timeout(20_000))

      // Assert
      await assert.rejects(
        result,
        /output outpaced its durable history beyond the history size limit/,
      )
      assert.ok(
        deliveredBytes <= 8_388_608,
        `at most the 8 MiB history limit was queued for saving, not ${deliveredBytes} bytes`,
      )
    } finally {
      await owned.close()
      await removeTestFolder(workspace)
    }
  },
)

// Value: protects=a vitest-node test's output that prints the checkout path across two writes is published (each event) and kept (the result's output) with the path as <workspace>; fails_when=the launch drops its private roots, so the absolute checkout path reaches the history and the chat, or a root split over two chunks leaks its start; why_new=Codex structured P1: launchNodeTest never passed roots to its capture; seam=none; no_claim=that the run and the service hand the launch their roots (their own tests)
test('a Vitest test that prints its checkout path across two writes publishes and keeps it as <workspace>', async () => {
  // Arrange
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-node-private-root-')),
  )
  const program = join(workspace, 'runner.cjs')
  await writeFile(
    program,
    [
      "const place = process.cwd() + '/src/theme.test.ts:3:5'",
      "process.stderr.write('    at ' + place.slice(0, 8))",
      "setTimeout(() => process.stderr.write(place.slice(8) + '\\n'), 100)",
      '',
    ].join('\n'),
  )
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    args: [
      'run',
      'src/theme.test.ts',
      '--inspect-brk',
      '--no-file-parallelism',
    ],
    privateRoots: causeRootsFor([], workspace),
  }
  const published: NodeTestOutputEvent[] = []
  const owned = await launchNodeTest(
    launch,
    process.execPath,
    () => undefined,
    (event) => {
      published.push(event)
    },
  )
  try {
    // Act
    const result = await owned.result(AbortSignal.timeout(10_000))

    // Assert
    assert.equal(
      published.map((event) => event.text).join(''),
      '    at <workspace>/src/theme.test.ts:3:5\n',
    )
    assert.equal(result.output, '    at <workspace>/src/theme.test.ts:3:5\n')
  } finally {
    await owned.close()
    await removeTestFolder(workspace)
  }
})

// Value: protects=a vitest-node test's inspector lines (its ws:// address, the help line, `Debugger attached.`, the wait for the debugger's disconnect) reach no published event and no kept output, while the attach still reads the endpoint; fails_when=an inspector line, with the live debugger's address, is published or kept, or leaving them out also hides the announcement from the attach; why_new=outside voice High: a run's history held the address three times; seam=none; no_claim=Bun's wording (the bun-test launch's own test)
test('a Vitest test’s inspector lines reach no output event and no kept output, while the attach still reads its endpoint', async () => {
  // Arrange
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-node-inspector-lines-')),
  )
  const program = join(workspace, 'runner.cjs')
  await writeFile(
    program,
    [
      "const inspector = require('node:inspector')",
      "const port = Number(process.argv.find((value) => value.startsWith('--inspect-brk='))?.split('=')[1])",
      "inspector.open(port, '127.0.0.1')",
      'inspector.waitForDebugger()',
      "process.stderr.write('expect(received).toBe(expected)\\n')",
      "process.stdout.write('1 test failed\\n')",
      '',
    ].join('\n'),
  )
  const launch = {
    vitestRoot: workspace,
    execution: ROOT_MODE_EXECUTION,
    program,
    args: [
      'run',
      'src/theme.test.ts',
      '--inspect-brk',
      '--no-file-parallelism',
    ],
  }
  const published: NodeTestOutputEvent[] = []
  const owned = await launchNodeTest(
    launch,
    process.execPath,
    () => undefined,
    (event) => {
      published.push(event)
    },
  )
  let debuggerClient: Cdp | undefined
  try {
    // Act
    const endpoint = await owned.inspectorEndpoint(AbortSignal.timeout(10_000))
    debuggerClient = await Cdp.connect(endpoint, () => undefined)
    await debuggerClient.request('Runtime.runIfWaitingForDebugger', undefined)
    await waitUntil(
      () => published.some((event) => event.text === '1 test failed\n'),
      'the test output printed after the attach',
      10_000,
    )
    // Node waits at its exit until the debugger disconnects.
    debuggerClient.close()
    const result = await owned.result(AbortSignal.timeout(10_000))

    // Assert
    assert.match(endpoint, /^ws:\/\/127\.0\.0\.1:\d+\/[a-f\d-]{36}$/)
    assert.equal(
      published
        .filter((event) => event.channel === 'stderr')
        .map((event) => event.text)
        .join(''),
      'expect(received).toBe(expected)\n',
    )
    assert.equal(
      published
        .filter((event) => event.channel === 'stdout')
        .map((event) => event.text)
        .join(''),
      '1 test failed\n',
    )
    assert.deepEqual(result.output.split('\n').sort(), [
      '',
      '1 test failed',
      'expect(received).toBe(expected)',
    ])
  } finally {
    debuggerClient?.close()
    await owned.close()
    await removeTestFolder(workspace)
  }
})

// Value: protects=the run's attach check and its early-exit explanation seeing an owned test's exit at its exit event while a helper the test started still holds the inherited stderr open, and the release still ending that helper with the test's process group; fails_when=waitForExit waits for the output pipes to close (the child's close event), so an exited test reads as still running until its helper ends: the attach waits out its 45 s budget and the early-exit explanation never reads the test's report; why_new=Cycle 0156 /gstack-ship pass 1 (Codex structured P1): every launcher test's process closed its pipes when it exited; seam=a Node stand-in for the test command; no_claim=js-debug's view of the exit, Bun's own children (launchNodeTestBun tests), a helper that leaves the test's process group
test('an owned test that exits while a helper it started holds its stderr open is seen as exited at once, and its release ends the helper', async (t) => {
  // Arrange
  const owned = await launchTestWithStderrHoldingHelper(t)

  // Act
  const exit = await waitUntil(
    () => owned.waitForExit(0),
    'the owned test seen as exited while its helper still runs',
    PROMPT_EXIT_BUDGET_MS,
  )
  await owned.close()

  // Assert
  assert.deepEqual(exit, { exitCode: 0, signal: null })
  assert.equal(isProcessGroupGone(owned.processGroup!), true)
})

// Value: protects=the final continuation's result of an owned test that exits while a helper it started still holds the inherited stderr open: the exit code and the whole output come within the launcher's own output bound, so the run reads the test's report then, and the release still ends the helper with the test's process group; fails_when=the result waits for the output pipes to close (the child's close event), so it comes only at the run's deadline, cancelled here at the budget, and a report that already says how the test went is removed at the release without being read; why_new=Cycle 0156 /gstack-ship pass 1 (Codex structured P1): every launcher test's process closed its pipes when it exited; seam=a Node stand-in for the test command; no_claim=the report's reading (ownedNodeTestRun tests), a helper that leaves the test's process group
test('an owned test that exits while a helper it started holds its stderr open gives its result and output promptly, and its release ends the helper', async (t) => {
  // Arrange
  const owned = await launchTestWithStderrHoldingHelper(t)

  // Act
  const result = await owned.result(AbortSignal.timeout(PROMPT_EXIT_BUDGET_MS))
  await owned.close()

  // Assert
  assert.deepEqual(result, {
    exitCode: 0,
    signal: null,
    output: '1 test passed\n',
  })
  assert.equal(isProcessGroupGone(owned.processGroup!), true)
})

// Value: protects=a completed test leaves no helper of its process group running: a helper that handles SIGTERM by carrying on while it holds the exited test's stderr is ended with SIGKILL before the result comes, so it holds no port and changes no test state until a later stop; fails_when=the output drain sends SIGTERM and returns the result without confirming that the group ended, so the helper still runs when the result comes; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice 6): the pass 1 helper ended at SIGTERM; seam=a Node stand-in for the test command; no_claim=a helper that leaves the test's process group, a helper that does not hold the test's output (the drain signals nothing then and the release ends it), Bun's own children (launchNodeTestBun tests)
test('a helper that ignores SIGTERM while it holds an exited test’s stderr open is ended with SIGKILL before the test’s result comes', async (t) => {
  // Arrange
  const owned = await launchStandInTest(t, RUNNER_WITH_SIGTERM_IGNORING_HELPER)

  // Act
  const result = await owned.result(AbortSignal.timeout(PROMPT_EXIT_BUDGET_MS))
  const groupGoneAtResult = isProcessGroupGone(owned.processGroup!)
  await owned.close()

  // Assert
  assert.deepEqual(result, {
    exitCode: 0,
    signal: null,
    output: '1 test passed\n',
  })
  assert.equal(groupGoneAtResult, true)
})

// Value: protects=an unrelated job that got an exited test's process id after the test's own process group ended (its detached helper still holding the test's stderr) is never signalled by the output drain, and the test still gives its result; fails_when=the drain asks only whether some group has that id, then sends that group SIGTERM; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice 5): no test gave the exited leader's id to another job; seam=process.kill answering for the leader's id, once nothing of the test holds it, as another job's process and group would; no_claim=a real reuse of the id by the system, a group of that id whose own leader already ended (no process then holds the id), a helper the test left in its own group (the test above)
test('the output drain of an exited test signals no job that got the test’s process id after the test’s own process group ended', async (t) => {
  // Arrange
  const owned = await launchStandInTest(
    t,
    RUNNER_WITH_DETACHED_STDERR_HOLDING_HELPER,
  )
  // The detached helper is a group of its own; it is ended after the test by its id.
  t.after(() => {
    const helperPid = Number(/^helper (\d+)$/m.exec(owned.output())?.[1])
    if (helperPid > 1 && !isProcessGroupGone(helperPid))
      signalProcessGroup(helperPid, 'SIGKILL')
  })
  const otherJob = answerAsAnotherJobOfLeaderId(t, owned.processGroup!)
  try {
    // Act
    const result = await owned.result(
      AbortSignal.timeout(PROMPT_EXIT_BUDGET_MS),
    )
    const signalledByDrain = [...otherJob.signalled]

    // Assert
    assert.deepEqual(signalledByDrain, [])
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /^helper \d+\n$/)
  } finally {
    otherJob.restore()
  }
})

// Value: protects=the stop of a test that exited earlier never signals a job that got the test's process id once the test's process group ended, and the release completes; fails_when=the release sends SIGTERM to whatever group has the id, waits for that group to end and sends it SIGKILL, ending the unrelated job and failing the release; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice 5): every release test closed a group whose id nothing else held; seam=process.kill answering for the leader's id, once nothing of the test holds it, as another job's process and group would; no_claim=a real reuse of the id by the system, a group of that id whose own leader already ended (no process then holds the id)
test('the release of an exited test signals no job that got the test’s process id after the test’s own process group ended, and completes', async (t) => {
  // Arrange
  const owned = await launchStandInTest(
    t,
    "process.stdout.write('1 test passed\\n')\n",
  )
  await owned.result(AbortSignal.timeout(PROMPT_EXIT_BUDGET_MS))
  const otherJob = answerAsAnotherJobOfLeaderId(t, owned.processGroup!)
  try {
    // Act
    const release = await owned.close().then(
      () => 'released',
      (error: Error) => error.message,
    )

    // Assert
    assert.equal(release, 'released')
    assert.deepEqual(otherJob.signalled, [])
  } finally {
    otherJob.restore()
  }
})

// Value: protects=a result never claims that what is left of the test's process group ended while a process the test started outlived the drain's SIGTERM and SIGKILL: the result fails naming the group, so the run reports the process that may still hold a port instead of a clean result; fails_when=the drain returns the result after its signals without confirming that the group ended; why_new=Cycle 0156 /gstack-ship pass 2 (outside voice 6): no test had a member that SIGKILL did not end; seam=process.kill taking SIGKILL to the test's group without effect, as for a process in an uninterruptible wait; no_claim=a real process that SIGKILL cannot end, the release's own refusal of such a group (close), the run error's wording (service tests)
test('a test’s result fails naming its process group when a process the test started outlives the output drain’s SIGTERM and SIGKILL', async (t) => {
  // Arrange
  const owned = await launchStandInTest(t, RUNNER_WITH_SIGTERM_IGNORING_HELPER)
  const kill = process.kill.bind(process)
  const killMock = t.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number): true => {
      // A member that SIGKILL cannot end: SIGKILL sent to the test's group is taken without effect.
      if (pid === -owned.processGroup! && signal === 'SIGKILL') return true
      return kill(pid, signal)
    },
  )
  try {
    // Act
    const outcome = await owned
      .result(AbortSignal.timeout(PROMPT_EXIT_BUDGET_MS))
      .then(
        () => 'a result',
        (error: Error) => error.message,
      )

    // Assert
    assert.equal(
      outcome,
      `The test process exited, but Codebook could not confirm that its process group ${owned.processGroup} ended after SIGTERM and SIGKILL, so a process the test started may still run, and the test's result is not reported. Once that process has ended, codebook_stop releases the run.`,
    )
  } finally {
    killMock.mock.restore()
  }
})

// Value: protects=a test's result comes only once what is left of its process group ended, also when nothing the test left holds its output: a server the test started in the background with its output ignored no longer runs, nor holds its loopback port, when the result comes; fails_when=the group is ended only while the test's output pipes stay open, so with both pipes closed at the exit the result comes while that server still runs in the test's group; why_new=Cycle 0156 /gstack-ship pass 3 (Codex structured P1): every helper of the earlier group tests held the test's output; seam=a Node stand-in for the test command; no_claim=a real Vitest or Bun run's own children, a server outside the test's process group, which port the server held
test('a server that a passing test leaves running in its process group with its output ignored is ended before the test’s result comes', async (t) => {
  // Arrange
  const owned = await launchStandInTest(
    t,
    RUNNER_WITH_OUTPUTLESS_BACKGROUND_SERVER,
  )

  // Act
  const result = await owned.result(AbortSignal.timeout(PROMPT_EXIT_BUDGET_MS))
  const groupGoneAtResult = isProcessGroupGone(owned.processGroup!)
  await owned.close()

  // Assert
  assert.deepEqual(result, {
    exitCode: 0,
    signal: null,
    output: '1 test passed\n',
  })
  assert.equal(groupGoneAtResult, true)
})

// Value: protects=the stop of a test whose process group outlived it for a moment and then ended never signals a group of another job that took the group's number afterwards and lost its own leader, and the stop releases the run; fails_when=the release takes any group of that number whose leader id no process holds for the test's own (the pass 2 look) and sends it SIGTERM and SIGKILL; why_new=Cycle 0156 /gstack-ship pass 3 (outside voice 1, Codex structured P2): the pass 2 tests gave the number to a process that held it, never to a group whose own leader exited; seam=process.kill answering for the test's group number, once the test's own group ended, as such a group of another job would; no_claim=a real reuse of the number by the system, a group that ends and is reused between two looks of the cleanup one poll interval apart
test('the stop of a test whose process group ended after its exit never signals another job’s group that took the number and lost its own leader, and releases the run', async (t) => {
  // Arrange
  const owned = await launchStandInTest(t, RUNNER_WITH_BRIEFLY_LINGERING_HELPER)
  await owned.result(AbortSignal.timeout(PROMPT_EXIT_BUDGET_MS))
  await waitUntil(
    () => isProcessGroupGone(owned.processGroup!),
    'the test’s own process group to end',
    PROMPT_EXIT_BUDGET_MS,
  )
  const otherJob = answerAsLeaderlessGroupOfNumber(t, owned.processGroup!)
  try {
    // Act
    const release = await owned.close().then(
      () => 'released',
      (error: Error) => error.message,
    )

    // Assert
    assert.deepEqual(otherJob.signalled, [])
    assert.equal(release, 'released')
  } finally {
    otherJob.restore()
  }
})

// Value: protects=once the cleanup at a test's exit gave up on a process that outlived SIGKILL, a later stop signals that group no more and reports it instead: the stop fails with the result's sentence naming the group while a group of that number is still there, and releases the run once it is gone; fails_when=the stop sends that group SIGTERM and SIGKILL again by its number, which by then may name another job's group; why_new=Cycle 0156 /gstack-ship pass 3 (outside voice 1): the pass 2 SIGKILL test never stopped the run after its result failed; seam=process.kill taking SIGKILL to the test's group without effect, as for a process in an uninterruptible wait, until the test ends the process itself as the learner would; no_claim=a real process that SIGKILL cannot end, how the service words the failed stop (service tests)
test('a stop after a process outlived the exit cleanup’s SIGKILL sends that group no signal and fails naming it until it is gone', async (t) => {
  // Arrange
  const owned = await launchStandInTest(t, RUNNER_WITH_SIGTERM_IGNORING_HELPER)
  const kill = process.kill.bind(process)
  const signalsAfterResult: string[] = []
  let resultSettled = false
  const killMock = t.mock.method(
    process,
    'kill',
    (pid: number, signal?: string | number): true => {
      if (pid === -owned.processGroup! && signal !== 0 && resultSettled)
        signalsAfterResult.push(String(signal))
      // A member that SIGKILL cannot end: SIGKILL sent to the test's group is taken without effect.
      if (pid === -owned.processGroup! && signal === 'SIGKILL') return true
      return kill(pid, signal)
    },
  )
  try {
    // Act
    const outcome = await owned
      .result(AbortSignal.timeout(PROMPT_EXIT_BUDGET_MS))
      .then(
        () => 'a result',
        (error: Error) => error.message,
      )
    resultSettled = true
    const stopWhileLeft = await owned.close().then(
      () => 'released',
      (error: Error) => error.message,
    )
    killMock.mock.restore()
    // The learner ends that process, as the sentence leaves to them.
    signalProcessGroup(owned.processGroup!, 'SIGKILL')
    await waitUntil(
      () => isProcessGroupGone(owned.processGroup!),
      'the process the test left to end',
      PROMPT_EXIT_BUDGET_MS,
    )
    const stopOnceGone = await owned.close().then(
      () => 'released',
      (error: Error) => error.message,
    )

    // Assert
    const leftSentence = `The test process exited, but Codebook could not confirm that its process group ${owned.processGroup} ended after SIGTERM and SIGKILL, so a process the test started may still run, and the test's result is not reported. Once that process has ended, codebook_stop releases the run.`
    assert.equal(outcome, leftSentence)
    assert.deepEqual(signalsAfterResult, [])
    assert.equal(stopWhileLeft, leftSentence)
    assert.equal(stopOnceGone, 'released')
  } finally {
    killMock.mock.restore()
  }
})

// Value: protects=a stop that lands after an owned test exited, while the cleanup at that exit still ends a helper the test left in its process group, cancels the result at once, as a stop before the exit does, so the stopped run reports no result, and the release still ends that helper; fails_when=the result waits for the output drain and the group's cleanup without the run's cancellation, so a stop after the exit is ignored and the stopped run gets the test's exit code and output once the cleanup ended; why_new=Cycle 0156 /gstack-ship final-range CodeRabbit pass (crf#41): every result test let the exit cleanup end, and none stopped the run after the exit; seam=none; no_claim=how the run and the chat word a stopped final continuation (ownedNodeTestRun and service tests), a stop in the same instant the cleanup ends
test('a stop after an owned test exited, while the exit cleanup still ends its helper, cancels the result at once and the release still ends the helper', async (t) => {
  // Arrange
  const owned = await launchStandInTest(t, RUNNER_WITH_SIGTERM_IGNORING_HELPER)
  const stop = new AbortController()
  const resulting = owned.result(stop.signal).then(
    () => ({ outcome: 'a result', helperRunning: undefined }),
    (error: Error) => ({
      outcome: error.message,
      helperRunning: !isProcessGroupGone(owned.processGroup!),
    }),
  )
  await waitUntil(
    () => isProcessGone(owned.pid!),
    'the test process to exit while its helper runs',
    PROMPT_EXIT_BUDGET_MS,
  )

  // Act
  stop.abort()
  const stopped = await resulting
  await owned.close()

  // Assert
  assert.deepEqual(stopped, {
    outcome: 'Cancelled owned Node test result',
    helperRunning: true,
  })
  assert.equal(isProcessGroupGone(owned.processGroup!), true)
})
