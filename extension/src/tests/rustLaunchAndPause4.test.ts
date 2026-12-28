import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import {
  EXTENSION_BUILD_KILL_GRACE_MS,
  LLDB_DAP_MAX_BODY_BYTES,
  LLDB_DAP_MAX_HEADER_BYTES,
  NODE_SERVER_STOP_DEADLINE_MS,
} from '../constants'
import type { StudyError } from '../errors'
import type { ExpectedLldbLaunch } from '../lldbDebugAdapter'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestCapture, RustTestView } from '../rustTestRuntimeTypes'
import { inspectRustVariables } from '../utils/inspectRustVariables'
import { LldbSessionGate } from '../utils/lldbSessionGate'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import { projectRustTestState } from '../utils/projectRustTestState'
import { readFileIdentity } from '../utils/readFileIdentity'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import {
  dapFrame,
  fakeLldbEditor,
  type FakeDapScript,
} from './utils/fakeLldbDap'
import { removeTestFolder } from './utils/removeTestFolder'
import type { RustProcessControl } from './utils/rustCommandSpawner'
import { rustTestRunHarness } from './utils/rustTestRunHarness'
import { createRustWorkspace } from './utils/rustWorkspaceFixture'

/** The file the declared stops lie in (paths are canonical as given: the debugger's canonicalizer is the identity here). */
const STOP_FILE = '/repo/crates/core/src/analyze/unused_exports.rs'

/** How long each read of a stop may take in these tests, in place of the product's 20 s. */
const INSPECTION_TIMEOUT_MS = 300

/** The reason a stop whose variables the debugger did not list in time carries, with the bound of these tests. */
const NOT_READ_IN_TIME =
  "The debugger did not answer a read of this stop's variables within 0.3 s, so Codebook recorded none of its values; the editor's Variables view may still show them once the debugger answers."

/** The reason a stop carries whose Locals list answered and whose declared value's read did not answer in time, with the bound of these tests. */
const VALUE_NOT_READ_IN_TIME =
  "The debugger listed this stop's locals but did not answer the read of a declared value within 0.3 s, so Codebook recorded none of its values; the editor's Variables view may still show them once the debugger answers."

/** One declared stop at line 327 reading the local `export_name`. */
const STOP: CheckedRustStop = {
  index: 0,
  declaredPath: 'crates/core/src/analyze/unused_exports.rs',
  citedPath: 'crates/core/src/analyze/unused_exports.rs',
  realPath: STOP_FILE,
  hash: 'a'.repeat(64),
  line: 327,
  column: 9,
  inspections: [{ path: 'export_name', mode: 'value', required: true }],
}

/** The same stop reading two values: the local `export_name`, then the field `module.path` below another local. */
const STOP_WITH_FIELD: CheckedRustStop = {
  ...STOP,
  inspections: [
    { path: 'export_name', mode: 'value', required: true },
    { path: 'module.path', mode: 'value', required: true },
  ],
}

/** The scopes and variables every pause answers: `export_name` and `module` (whose fields are reference 7) among the locals. */
const LOCALS: Pick<FakeDapScript, 'scopes' | 'variables'> = {
  scopes: [{ name: 'Locals', variablesReference: 1, expensive: false }],
  variables: {
    1: [
      {
        name: 'export_name',
        value: '"usedOnlyHere"',
        type: '&str',
        variablesReference: 0,
      },
      {
        name: 'module',
        value: '{path:"src/lib.rs"}',
        type: 'pantry_core::Module',
        variablesReference: 7,
      },
    ],
    7: [
      {
        name: 'path',
        value: '"src/lib.rs"',
        type: '&str',
        variablesReference: 0,
      },
    ],
  },
}

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}

/** What the run hears from the debugger. */
type Heard = {
  declared: Array<{ identity: PauseIdentity; capture: RustTestCapture }>
  learner: Array<{ identity: PauseIdentity; reason: string }>
  resumed: number
  ended: Array<number | null>
  failed: StudyError[]
}

/**
 * A fake editor whose requests reach the real adapter host and the real debugger; the learner's own requests reach the adapter directly.
 * @param script - How the fake `lldb-dap` behaves.
 * @param options.stops - The declared stops; {@link STOP} by default.
 * @param options.inspectionTimeoutMs - The bound of each read of a stop; {@link INSPECTION_TIMEOUT_MS} by default.
 * @param options.continueAckTimeoutMs - The bound of a `continue` while no read of the stop is unanswered; 2 s by default.
 */
async function launchHarness(
  script: FakeDapScript = {},
  options: {
    stops?: CheckedRustStop[]
    inspectionTimeoutMs?: number
    continueAckTimeoutMs?: number
  } = {},
) {
  const fake = await fakeLldbEditor({ ...LOCALS, ...script })
  const adapterOf: { send?: (message: DebugProtocol.Request) => void } = {}
  const Inline = fake.editor.DebugAdapterInlineImplementation
  // `adapterOf.send` reaches the adapter the host creates directly, as the learner's own request does.
  fake.editor.DebugAdapterInlineImplementation = class extends Inline {
    constructor(implementation: vscode.DebugAdapter) {
      adapterOf.send = implementation.handleMessage.bind(implementation)
      super(implementation)
    }
  }
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    {
      canonicalizePath: async (path) => path,
      launchTimeoutMs: 5_000,
      continueAckTimeoutMs: options.continueAckTimeoutMs ?? 2_000,
      busyContinueAckTimeoutMs: 3_000,
      inspectionTimeoutMs: options.inspectionTimeoutMs ?? INSPECTION_TIMEOUT_MS,
    },
  )
  const heard: Heard = {
    declared: [],
    learner: [],
    resumed: 0,
    ended: [],
    failed: [],
  }
  const input: RustLldbLaunchInput = {
    runId: 'rust-run-1',
    workspace: '/repo',
    cwd: '/repo/crates/core',
    environment: { PATH: '/usr/bin:/bin' },
    adapterEnvironment: { PATH: '/usr/bin:/bin' },
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: '/repo/target/debug/deps/pantry_core-1a2b3c',
    testName: 'analyze::tests::unused_export_is_reported',
    stops: options.stops ?? [STOP],
    initCommands: [],
    citedSources: [],
    onOutput: () => undefined,
    onDeclaredStop: (identity, capture) =>
      heard.declared.push({ identity, capture }),
    onLearnerPause: (identity, reason) =>
      heard.learner.push({ identity, reason }),
    onResumed: () => (heard.resumed += 1),
    onEnded: (exitCode) => heard.ended.push(exitCode),
    onFailed: (error) => heard.failed.push(error),
  }
  /** Sends a request of the learner (a Debug Console command) straight to the adapter. */
  const sendFromLearner = (request: DebugProtocol.Request): void => {
    assert.ok(adapterOf.send, 'no adapter was created')
    adapterOf.send(request)
  }
  return { ...fake, debug, heard, input, sendFromLearner }
}

/** A harness of {@link launchHarness}. */
type Harness = Awaited<ReturnType<typeof launchHarness>>

/** Launches and returns what the launch threw, if anything. */
async function launchOf(harness: Harness) {
  return harness.debug.launch(harness.input, new AbortController().signal).then(
    () => undefined,
    (error: unknown) => error,
  )
}

/** The only fake `lldb-dap` of a harness. */
function dapOf(harness: Harness) {
  const [dap] = harness.adapters
  assert.ok(dap, 'no lldb-dap was spawned')
  return dap
}

/** A fake `lldb-dap` of a harness. */
type FakeDap = ReturnType<typeof dapOf>

/** One framed DAP request the adapter wrote to `lldb-dap`. */
function requestOf(frame: Buffer): DebugProtocol.Request {
  const text = frame.toString('utf8')
  return JSON.parse(
    text.slice(text.indexOf('\r\n\r\n') + 4),
  ) as DebugProtocol.Request
}

/** Pauses the test at the declared stop's line, naming its breakpoint, without waiting for anything. */
function pauseAtStop(dap: FakeDap): void {
  dap.stop(
    {
      path: STOP_FILE,
      line: STOP.line,
      column: 9,
      name: 'pantry_core::analyze::unused_exports::find_unused_exports',
    },
    'breakpoint',
    [dap.breakpointId(STOP_FILE, STOP.line)],
  )
}

/** Waits until the pause was handled: published as a declared stop or the learner's, or the run failed. */
async function pauseHandled(harness: Harness): Promise<void> {
  await waitUntil(
    () =>
      harness.heard.declared.length > 0 ||
      harness.heard.learner.length > 0 ||
      harness.heard.failed.length > 0,
    'the pause was handled',
    5_000,
  )
}

/** The test reports its exit with code 0 and the session ends. */
function testExits(dap: FakeDap): void {
  dap.event('exited', { exitCode: 0 })
  dap.event('terminated')
}

/** Lets the answers already sent reach every await in the debugger before the test looks again. */
function settleAnswers(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/** How a test answers the request {@link servesOneAtATime} holds. */
type HeldRead = {
  /** Whether the held request reached the fake and waits. */
  isHeld(): boolean
  /** The commands of the requests that wait behind it, in order. */
  queued(): string[]
  /** Answers the held request (as the fake does, or with the debugger's error), then every request behind it in order; later requests are answered at once. */
  release(outcome: 'answer' | 'error'): void
}

/**
 * Makes the fake `lldb-dap` serve requests one at a time, as the measured `lldb-dap` does: the first request the predicate picks waits, and every request after it waits behind it until the test releases them.
 * @param picks - Which request is the slow one.
 * @param onHeld - Receives the handle once the launch reached the fake.
 * @returns The `onLaunch` hook of a {@link FakeDapScript}.
 */
function servesOneAtATime(
  picks: (request: DebugProtocol.Request) => boolean,
  onHeld: (held: HeldRead) => void,
): NonNullable<FakeDapScript['onLaunch']> {
  return (dap): void => {
    const answer = dap.writeStdin.bind(dap)
    let heldFrame: Buffer | undefined
    let isReleased = false
    const waiting: Buffer[] = []
    dap.writeStdin = (frame: Buffer): void => {
      if (isReleased) answer(frame)
      else if (heldFrame) waiting.push(frame)
      else if (picks(requestOf(frame))) heldFrame = frame
      else answer(frame)
    }
    const answerWithError = (frame: Buffer): void => {
      const request = requestOf(frame)
      dap.requests.push(request)
      dap.send({
        type: 'response',
        request_seq: request.seq,
        command: request.command,
        success: false,
        message: 'variable list failed',
      })
    }
    onHeld({
      isHeld: () => heldFrame !== undefined && !isReleased,
      queued: () => waiting.map((frame) => requestOf(frame).command),
      release: (outcome): void => {
        assert.ok(heldFrame, 'no request was held')
        isReleased = true
        if (outcome === 'answer') answer(heldFrame)
        else answerWithError(heldFrame)
        for (const frame of waiting.splice(0)) answer(frame)
      },
    })
  }
}

/** Picks the first `variables` request. */
const isVariablesRead = (request: DebugProtocol.Request): boolean =>
  request.command === 'variables'

/** The capture of the only declared stop of a harness, as plain data. */
function onlyCapture(harness: Harness): RustTestCapture {
  assert.equal(harness.heard.declared.length, 1)
  return plain(harness.heard.declared[0]!.capture)
}

// protects=a stop whose variables the debugger does not list within the bound is published as reached with every declared value unavailable and the reason, instead of failing the run as pause-failed; once the debugger answers late, nothing of the published stop changes, and Codebook's continue resumes the test to its end (Issue 443 Task 4b: lldb-dap serves one request at a time, and the editor's own Variables request holds it at such a stop); fails_when=a variables timeout still fails the run, a late answer publishes or changes a capture, or the reason does not reach the capture; no_claim=the real debugger's timing
test('a stop whose variables the debugger answers only after the bound is published with its values unavailable and runs to its end', async () => {
  // Arrange
  const variables: { held?: HeldRead } = {}
  const harness = await launchHarness({
    onLaunch: servesOneAtATime(isVariablesRead, (held) => {
      variables.held = held
    }),
  })
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  pauseAtStop(dap)
  await pauseHandled(harness)
  const published = onlyCapture(harness)
  variables.held?.release('answer')
  await settleAnswers()
  await harness.debug.continuePause(harness.heard.declared[0]!.identity)
  testExits(dap)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(
    {
      facts: published.facts,
      unavailableFacts: published.unavailableFacts,
      unavailableReason: published.unavailableReason,
    },
    {
      facts: [],
      unavailableFacts: ['value:export_name'],
      unavailableReason: NOT_READ_IN_TIME,
    },
  )
  assert.deepEqual(onlyCapture(harness), published)
  assert.equal(harness.heard.resumed, 1)
  assert.deepEqual(harness.heard.ended, [0])
})

// protects=a variables read the debugger answers with an error after the bound passed changes nothing either: no failure, no second capture, no unhandled rejection; fails_when=the late rejection reaches the run or throws; no_claim=which errors the real debugger sends
test('a late error answer to a timed-out variables read changes nothing of the published stop', async () => {
  // Arrange
  const variables: { held?: HeldRead } = {}
  const harness = await launchHarness({
    onLaunch: servesOneAtATime(isVariablesRead, (held) => {
      variables.held = held
    }),
  })
  await launchOf(harness)
  const dap = dapOf(harness)
  pauseAtStop(dap)
  await pauseHandled(harness)
  const published = onlyCapture(harness)

  // Act
  variables.held?.release('error')
  await settleAnswers()

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(onlyCapture(harness), published)
  assert.deepEqual(harness.heard.learner, [])
})

// protects=a debugger that never answers the stuck variables read keeps the stop published once with its values unavailable, and Codebook's continue, which waits behind that read as everything does in lldb-dap, still fails the run as pause-failed with the sentence that the test's state is unknown (the rule a continue keeps); fails_when=the stuck read fails the run at the stop, publishes twice, or the continue is reported resumed; no_claim=how long the real debugger stays stuck
test('a variables read the debugger never answers publishes the stop once and its continue fails as pause-failed', async () => {
  // Arrange
  const variables: { held?: HeldRead } = {}
  const harness = await launchHarness({
    onLaunch: servesOneAtATime(isVariablesRead, (held) => {
      variables.held = held
    }),
  })
  await launchOf(harness)
  const dap = dapOf(harness)
  pauseAtStop(dap)
  await pauseHandled(harness)

  // Act
  const continued = await harness.debug
    .continuePause(harness.heard.declared[0]!.identity)
    .catch((error: unknown) => error as StudyError)

  // Assert
  assert.equal(onlyCapture(harness).unavailableReason, NOT_READ_IN_TIME)
  assert.deepEqual(variables.held?.queued(), ['setBreakpoints', 'continue'])
  assert.equal(harness.heard.failed.length, 1)
  assert.equal(harness.heard.failed[0], continued)
  assert.equal(harness.heard.failed[0]?.code, 'RUST_TEST_FAILED')
  assert.equal(harness.heard.failed[0]?.details?.reason, 'pause-failed')
  assert.equal(
    harness.heard.failed[0]?.message,
    'The debugger did not confirm within 3 s that it resumed the test, so whether the test is running is unknown. Codebook is ending what is left of the run; start the run again.',
  )
})

// protects=a learner at a stop of a very large program, whose values came too late, still reaches the end of the run: the continue waits behind the debugger's unfinished read instead of failing the run (seen natively on 2026-12-28: the run ended as pause-failed 22 s after its first stop); fails_when=the bound of an ordinary continue applies while the debugger still works on a read of the stop.
test('a continue that waits behind an unfinished read of the stop resumes the test once that read ends', async () => {
  // Arrange
  const variables: { held?: HeldRead } = {}
  const harness = await launchHarness(
    {
      onLaunch: servesOneAtATime(isVariablesRead, (held) => {
        variables.held = held
      }),
    },
    { continueAckTimeoutMs: 1 },
  )
  await launchOf(harness)
  const dap = dapOf(harness)
  pauseAtStop(dap)
  await pauseHandled(harness)

  // Act
  const continued = harness.debug.continuePause(
    harness.heard.declared[0]!.identity,
  )
  await waitUntil(
    () => variables.held?.queued().includes('continue') === true,
    'the continue waits behind the read',
  )
  variables.held?.release('answer')
  await continued
  testExits(dap)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.equal(harness.heard.resumed, 1)
  assert.deepEqual(harness.heard.ended, [0])
})

// protects=a timeout of a later variables read (a field below a local) after an earlier value was read still keeps the run and records no value at all, with the reason that a declared value's read (not the Locals list) did not answer: the capture never mixes a value with the sentence that none was recorded; fails_when=the timeout of a read inside the walk escapes the catch (an unawaited return) and fails the run, the earlier value is kept, or the reason says the variables were not listed; no_claim=which field the real debugger is slow on
test('a field read that times out after a local was read records no value of the stop and keeps the run', async () => {
  // Arrange
  const harness = await launchHarness(
    {
      onLaunch: servesOneAtATime(
        (request) =>
          request.command === 'variables' &&
          (request.arguments as { variablesReference?: number })
            .variablesReference === 7,
        () => undefined,
      ),
    },
    { stops: [STOP_WITH_FIELD] },
  )
  await launchOf(harness)

  // Act
  pauseAtStop(dapOf(harness))
  await pauseHandled(harness)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  const capture = onlyCapture(harness)
  assert.deepEqual(
    {
      facts: capture.facts,
      unavailableFacts: capture.unavailableFacts,
      unavailableReason: capture.unavailableReason,
    },
    {
      facts: [],
      unavailableFacts: ['value:export_name', 'value:module.path'],
      unavailableReason: VALUE_NOT_READ_IN_TIME,
    },
  )
})

// protects=a stack the debugger does not give within the bound still fails the run as pause-failed: without the frame the stop cannot be attributed to its line (Issue 443 Task 4b keeps this failure); fails_when=a stackTrace timeout is published as a reached stop; no_claim=the real debugger's timing
test('a stack the debugger never gives still fails the run as pause-failed', async () => {
  // Arrange
  const harness = await launchHarness({
    onLaunch: servesOneAtATime(
      (request) => request.command === 'stackTrace',
      () => undefined,
    ),
  })
  await launchOf(harness)

  // Act
  pauseAtStop(dapOf(harness))
  await pauseHandled(harness)

  // Assert
  assert.deepEqual(harness.heard.declared, [])
  assert.equal(harness.heard.failed.length, 1)
  assert.equal(harness.heard.failed[0]?.details?.reason, 'pause-failed')
  // The timeout is an error of the test's realm here, so its text arrives with its name.
  assert.match(
    harness.heard.failed[0]?.message ?? '',
    /^Failed to inspect Rust stop: (Error: )?Timed out waiting for Rust debugger stackTrace$/,
  )
})

// protects=the run resource shows the chat why a stop's values are missing: the current pause and the list of captures carry the reason with no value and every required inspection unavailable, and a stop whose values were read carries no reason; fails_when=the projection drops the reason or adds one to a stop that was read; no_claim=the wording the debugger gives
test('the run resource names why a stop recorded no values and adds no reason to a stop that was read', () => {
  // Arrange
  const source = {
    path: 'crates/core/src/analyze/unused_exports.rs',
    hash: 'a'.repeat(64),
    line: 327,
    column: 9,
  }
  const frame = { name: 'find_unused_exports', line: 327, column: 9 }
  const notRead: RustTestCapture = {
    stopIndex: 0,
    source,
    frame,
    facts: [],
    unavailableFacts: ['value:export_name'],
    unavailableReason: NOT_READ_IN_TIME,
    capturedAtMs: 0,
  }
  const read: RustTestCapture = {
    stopIndex: 1,
    source,
    frame,
    facts: [
      {
        path: 'export_name',
        mode: 'value',
        display: '"usedOnlyHere"',
        type: '&str',
      },
    ],
    unavailableFacts: [],
    capturedAtMs: 0,
  }
  const view: RustTestView = {
    state: 'paused',
    testFile: 'crates/core/src/analyze/unused_exports.rs',
    testName: 'analyze::tests::unused_export_is_reported',
    prettyPrintersLoaded: true,
    stops: [
      { index: 0, path: notRead.source.path, line: 327 },
      { index: 1, path: notRead.source.path, line: 340 },
    ],
    stopsReached: [1, 0],
    pauseGeneration: 2,
    pause: {
      sessionId: 'lldb-session-1',
      threadId: 1,
      generation: 2,
      stopIndex: 0,
      captureIndex: 1,
    },
    captures: [read, notRead],
    outputTail: [],
    outputTruncated: false,
  }

  // Act
  const projected = projectRustTestState({
    instanceId: 'instance-1',
    runId: 'rust-run-1',
    view,
    itemId: undefined,
    controllable: true,
    stopped: false,
    ending: false,
    hasError: false,
    sanitize: (text) => text,
  })

  // Assert
  assert.deepEqual(
    {
      facts: projected.rustTest?.pause?.facts,
      unavailable: projected.rustTest?.pause?.unavailable,
      unavailableReason: projected.rustTest?.pause?.unavailableReason,
    },
    {
      facts: [],
      unavailable: ['value:export_name'],
      unavailableReason: NOT_READ_IN_TIME,
    },
  )
  assert.deepEqual(
    projected.rustTest?.captures.map((capture) => ({
      stopIndex: capture.stopIndex,
      unavailable: capture.unavailable,
      hasReason: 'unavailableReason' in capture,
    })),
    [
      { stopIndex: 1, unavailable: [], hasReason: false },
      { stopIndex: 0, unavailable: ['value:export_name'], hasReason: true },
    ],
  )
})

/** The launch Codebook registers for one test, for tests that drive the adapter itself; `onProtocolFailure` records into `failures`. */
function ownedAdapter(
  fake: Awaited<ReturnType<typeof fakeLldbEditor>>,
  overrides: Partial<ExpectedLldbLaunch> = {},
) {
  const failures: string[] = []
  const events: DebugProtocol.Event[] = []
  const registration = fake.host.registerLaunch({
    workspace: '/repo',
    sessionName: 'codebook rust test rust-run-1',
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    program: '/repo/target/debug/deps/pantry_core-1a2b3c',
    args: ['--exact', 'analyze::tests::unused_export_is_reported'],
    cwd: '/repo/crates/core',
    env: { PATH: '/usr/bin:/bin' },
    adapterEnv: { PATH: '/usr/bin:/bin' },
    initCommands: [],
    declaredStops: [{ index: 0, realPath: STOP_FILE, line: STOP.line }],
    isStopAdmitted: () => false,
    onDapEvent: (event) => events.push(event),
    onDapResponse: () => undefined,
    onAdapterExit: () => undefined,
    onProtocolFailure: (reason) => failures.push(reason),
    ...overrides,
  })
  const session = {
    id: 'session-1',
    configuration: registration.configuration,
    workspaceFolder: { uri: { fsPath: '/repo' } },
  } as unknown as vscode.DebugSession
  const descriptor = fake
    .factory()
    ?.createDebugAdapterDescriptor(session, undefined) as unknown as {
    implementation: vscode.DebugAdapter
  }
  const claimed = registration.getClaimed()
  const [dap] = fake.adapters
  assert.ok(claimed && dap, 'the adapter did not start')
  return {
    adapter: descriptor.implementation,
    claimed,
    dap,
    failures,
    events,
  }
}

// protects=a stop whose budget is spent sends lldb-dap's process group no signal at all and reads unconfirmed, so no signal acts after the stop the caller already reported (hosted review on PR 444, lldbDebugAdapter.ts line 539); fails_when=SIGTERM and SIGKILL go out although no time is left; no_claim=a real process group
test('ending lldb-dap with no budget left sends it no signal', async () => {
  // Arrange
  const fake = await fakeLldbEditor({ endsOn: 'never' })
  const { claimed, dap } = ownedAdapter(fake)

  // Act
  const isGone = await claimed.terminateOwnedTree(0)

  // Assert
  assert.equal(isGone, false)
  assert.deepEqual(dap.signals, [])
})

// protects=a budget that ends while Codebook waits after SIGTERM sends no SIGKILL past it: the deadline is read right before each signal (hosted review on PR 444, lldbDebugAdapter.ts line 539); fails_when=SIGKILL goes out once the wait resumes after the deadline; no_claim=the exact poll interval
test('a budget that ends during the wait after SIGTERM sends no SIGKILL', async () => {
  // Arrange
  const fake = await fakeLldbEditor({ endsOn: 'never' })
  const { claimed, dap } = ownedAdapter(fake)

  // Act
  const isGone = await claimed.terminateOwnedTree(30)

  // Assert
  assert.equal(isGone, false)
  assert.deepEqual(dap.signals, ['SIGTERM'])
})

// protects=the escalation inside the budget stays: a group that outlives SIGTERM gets SIGKILL while time is left; fails_when=the deadline check also stops the escalation within the budget; no_claim=the real group's reaction
test('a group that outlives SIGTERM within the budget still gets SIGKILL', async () => {
  // Arrange
  const fake = await fakeLldbEditor({ endsOn: 'never' })
  const { claimed, dap } = ownedAdapter(fake)

  // Act
  await claimed.terminateOwnedTree(400)

  // Assert
  assert.deepEqual(dap.signals, ['SIGTERM', 'SIGKILL'])
})

// protects=a Cargo tree still alive once the stop's deadline passed (the preparation and the debugger used the budget up) gets no signal from that stop and is named as not confirmed gone, and a later stop signals it within its own deadline (hosted review on PR 444, ownedRustTestRun.ts line 526); fails_when=the stop sends SIGKILL after its deadline; no_claim=a real process group (the fake ignores both signals)
test('a Cargo tree alive after the stop deadline gets no signal from that stop and one from the next', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  let build: RustProcessControl | undefined
  const harness = rustTestRunHarness(workspace, {
    endsOn: 'never',
    scripts: {
      build: (control): void => {
        build = control
      },
    },
  })
  const preparing = harness.run.prepare()
  await waitUntil(() => build !== undefined, 'the build started', 5_000)
  let releaseDebuggerStop = (): void => undefined
  harness.debug.stopGate = new Promise<void>((resolve) => {
    releaseDebuggerStop = resolve
  })
  let isFirstStopSettled = false
  const firstStop = harness.run
    .stop()
    .catch((error: unknown) => error)
    .finally(() => {
      isFirstStopSettled = true
    })
  // The build's own end: SIGTERM, then SIGKILL after the grace; the fake tree outlives both.
  await waitUntil(
    () => harness.cargo.signals.length === 1,
    'the build was sent SIGTERM',
    5_000,
  )
  await harness.buildClock.advance(EXTENSION_BUILD_KILL_GRACE_MS)
  await waitUntil(
    () => harness.cargo.signals.length === 2,
    'the build was sent SIGKILL',
    5_000,
  )
  await harness.buildClock.advance(EXTENSION_BUILD_KILL_GRACE_MS)
  await waitUntil(
    () => harness.debug.stops.length === 1,
    'the stop reached the debugger',
    5_000,
  )

  // Act
  harness.clock.advance(NODE_SERVER_STOP_DEADLINE_MS)
  releaseDebuggerStop()
  // A timer the stop sets with no time left falls due at once on the hand-moved clock.
  await waitUntil(
    () => {
      harness.clock.advance(0)
      return isFirstStopSettled
    },
    'the first stop settled',
    5_000,
  )
  const first = await firstStop
  await preparing
  const signalsOfFirstStop = harness.cargo.signals.length
  const secondStop = harness.run.stop().catch((error: unknown) => error)
  await waitUntil(
    () => harness.cargo.signals.length === 3,
    'the second stop signalled the tree',
    5_000,
  )
  build?.exit(null)
  harness.clock.advance(NODE_SERVER_STOP_DEADLINE_MS)
  const second = await secondStop

  // Assert
  assert.ok(first instanceof Error)
  assert.equal((first as StudyError).details?.reason, 'cleanup-unconfirmed')
  assert.equal(signalsOfFirstStop, 2)
  assert.deepEqual(harness.cargo.signals, [
    { kind: 'build', signal: 'SIGTERM' },
    { kind: 'build', signal: 'SIGKILL' },
    { kind: 'build', signal: 'SIGKILL' },
  ])
  assert.equal(second, undefined)
})

/** Codebook's `setBreakpoints` for the declared stop's file, as the editor sends it. */
const STOP_FILE_BREAKPOINTS: DebugProtocol.Request = {
  seq: 5,
  type: 'request',
  command: 'setBreakpoints',
  arguments: { source: { path: STOP_FILE }, breakpoints: [{ line: 327 }] },
}

// protects=a successful setBreakpoints answer whose `breakpoints` is no list (here an object) fails the debugger's message stream once instead of throwing out of the stdout listener when the session's gate spreads it (hosted review on PR 444, lldbDebugAdapter.ts line 652); fails_when=the answer reaches the gate unchecked and a TypeError escapes the stdout callback; no_claim=which lldb-dap sends such an answer
test('a setBreakpoints answer whose breakpoints is no list fails the stream and throws nothing', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { adapter, dap, failures } = ownedAdapter(fake)
  // lldb-dap takes the request; the test writes its answer.
  dap.writeStdin = (): void => undefined
  adapter.handleMessage(STOP_FILE_BREAKPOINTS)

  // Act
  dap.writeRaw(
    dapFrame({
      seq: 1,
      type: 'response',
      request_seq: 5,
      command: 'setBreakpoints',
      success: true,
      body: { breakpoints: {} },
    }),
  )

  // Assert
  assert.deepEqual(failures, [
    'lldb-dap answered a breakpoint request without a list of breakpoints',
  ])
})

// protects=an entry of the breakpoint list that is no object (null) fails the stream too, since the gate reads each entry's fields when a later event changes one; fails_when=only the list itself is checked; no_claim=which lldb-dap sends such an entry
test('a setBreakpoints answer with an entry that is no object fails the stream', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { adapter, dap, failures } = ownedAdapter(fake)
  dap.writeStdin = (): void => undefined
  adapter.handleMessage(STOP_FILE_BREAKPOINTS)

  // Act
  dap.writeRaw(
    dapFrame({
      seq: 1,
      type: 'response',
      request_seq: 5,
      command: 'setBreakpoints',
      success: true,
      body: { breakpoints: [null] },
    }),
  )

  // Assert
  assert.deepEqual(failures, [
    'lldb-dap answered a breakpoint request without a list of breakpoints',
  ])
})

/** The editor's `configurationDone`, which the adapter holds until the gate decides it. */
const CONFIGURATION_DONE: DebugProtocol.Request = {
  seq: 9,
  type: 'request',
  command: 'configurationDone',
}

/**
 * Answers Codebook's `setBreakpoints` of the stop file with the answer given, then sends the editor's `configurationDone`, and gives what the gate decided and the stream failures.
 * @param answer - The response fields after `request_seq`.
 */
async function launchVerdictAfter(answer: Record<string, unknown>) {
  const fake = await fakeLldbEditor()
  const notices: string[] = []
  const { adapter, dap, failures } = ownedAdapter(fake, {
    onGateNotice: (notice) => notices.push(notice.kind),
  })
  dap.writeStdin = (): void => undefined
  adapter.handleMessage(STOP_FILE_BREAKPOINTS)
  dap.writeRaw(
    dapFrame({
      seq: 1,
      type: 'response',
      request_seq: 5,
      command: 'setBreakpoints',
      ...answer,
    }),
  )
  adapter.handleMessage(CONFIGURATION_DONE)
  return { notices, failures }
}

// protects=an ordinary error answer to setBreakpoints still reaches the gate without failing the stream: the stop reads unbound and the test is not released; fails_when=the shape check refuses an error answer; no_claim=the wording of lldb-dap's error
test('a setBreakpoints error answer reaches the gate and leaves the stop unbound', async () => {
  // Arrange / Act
  const { notices, failures } = await launchVerdictAfter({
    success: false,
    message: 'breakpoints could not be set',
  })

  // Assert
  assert.deepEqual(failures, [])
  assert.deepEqual(notices, ['unbound'])
})

// protects=a correct breakpoint list still reaches the gate and binds the stop, so the test is released; fails_when=the shape check refuses a valid list; no_claim=the real lldb-dap's fields beyond id, verified, line and source
test('a correct setBreakpoints list reaches the gate and releases the test', async () => {
  // Arrange / Act
  const { notices, failures } = await launchVerdictAfter({
    success: true,
    body: {
      breakpoints: [
        { id: 1, verified: true, line: 327, source: { path: STOP_FILE } },
      ],
    },
  })

  // Assert
  assert.deepEqual(failures, [])
  assert.deepEqual(notices, ['released'])
})

/** The declared stop's file and another file of the same crate with code on the same line number. */
const OWN_FILE = '/repo/crates/a/src/lib.rs'
const OTHER_FILE = '/repo/crates/b/src/lib.rs'

/**
 * A gate with one declared stop at {@link OWN_FILE} line 18 whose `setBreakpoints` was answered with the breakpoint as given.
 * @param reported - The breakpoint `lldb-dap` answered with (id 1).
 */
function gateAnswered(reported: DebugProtocol.Breakpoint): LldbSessionGate {
  const gate = new LldbSessionGate(
    [{ index: 0, realPath: OWN_FILE, line: 18 }],
    () => true,
  )
  gate.admitRequest({
    seq: 1,
    type: 'request',
    command: 'setBreakpoints',
    arguments: { source: { path: OWN_FILE }, breakpoints: [{ line: 18 }] },
  })
  gate.observe({
    seq: 1,
    type: 'response',
    request_seq: 1,
    command: 'setBreakpoints',
    success: true,
    body: { breakpoints: [reported] },
  } as DebugProtocol.Response)
  return gate
}

/** `lldb-dap`'s `changed` event for breakpoint 1, as LLVM 20.1.4 sends it (no `source`), with the fields given. */
function changedEvent(
  breakpoint: Omit<DebugProtocol.Breakpoint, 'id'>,
): DebugProtocol.Event {
  return {
    seq: 2,
    type: 'event',
    event: 'breakpoint',
    body: { reason: 'changed', breakpoint: { id: 1, ...breakpoint } },
  }
}

// protects=a stop the debugger bound in another file on the same line number stays refused when a later `changed` event for that breakpoint names no file: the event keeps the known file instead of erasing it (hosted review on PR 444, lldbSessionGate.ts line 562; LLVM 20.1.4's lldb-dap leaves source out of changed events); fails_when=the event replaces the whole report and the line match alone releases the test; no_claim=which events the real lldb-dap sends
test('a changed breakpoint event that names no file keeps the other file a stop was bound in', () => {
  // Arrange
  const gate = gateAnswered({
    id: 1,
    verified: true,
    line: 18,
    source: { path: OTHER_FILE },
  })

  // Act
  gate.observe(changedEvent({ verified: true, line: 18 }))

  // Assert
  assert.deepEqual(plain(gate.launchVerdict()), {
    kind: 'unbound',
    stops: [{ index: 0 }],
  })
})

// protects=a later verification of a stop first answered unverified in its own file still binds it when the `changed` event names no file; fails_when=a missing source in the event is read as another file; no_claim=how late a real verification comes
test('a changed breakpoint event without a file verifies a stop first answered unverified in its own file', () => {
  // Arrange
  const gate = gateAnswered({
    id: 1,
    verified: false,
    source: { path: OWN_FILE },
  })

  // Act
  gate.observe(changedEvent({ verified: true, line: 18 }))

  // Assert
  assert.deepEqual(plain(gate.launchVerdict()), { kind: 'released' })
})

// protects=a `changed` event that names a file updates it: a stop first answered in its own file and then moved by the debugger into another file is refused; fails_when=the known file is kept although the event names another; no_claim=why a real debugger would move it
test('a changed breakpoint event that names another file moves the stop out of its own file', () => {
  // Arrange
  const gate = gateAnswered({
    id: 1,
    verified: true,
    line: 18,
    source: { path: OWN_FILE },
  })

  // Act
  gate.observe(
    changedEvent({ verified: true, line: 18, source: { path: OTHER_FILE } }),
  )

  // Assert
  assert.deepEqual(plain(gate.launchVerdict()), {
    kind: 'unbound',
    stops: [{ index: 0 }],
  })
})

/** A command the learner types in the Debug Console at the pause, as the editor sends it. */
const DEBUG_CONSOLE_COMMAND: DebugProtocol.Request = {
  seq: 902,
  type: 'request',
  command: 'evaluate',
  arguments: { expression: 'thread step-over', context: 'repl', frameId: 1 },
}

/** Why a declared stop's pause becomes the learner's after a Debug Console command ran at it. */
const DEBUG_CONSOLE_TAKES_PAUSE =
  "A command ran in the Debug Console at this pause and may have moved the test; the pause is the learner's now, and Codebook does not resume it."

// protects=a declared stop whose values were still being read when the learner ran a Debug Console command at its pause is not recorded as reached: the command may have moved the test, so the values are no evidence of the stop; the pause, still current, is published as the learner's with the Debug Console reason, and the stop stays unreached (hosted review on PR 444, vscodeRustLldbDebugger.ts line 1026); fails_when=the capture completes first and is recorded as the declared stop before the hand-over; no_claim=what the real command does to the test
test('a capture still in flight when a Debug Console command runs at its pause is published as the learner pause', async () => {
  // Arrange
  const variables: { held?: HeldRead } = {}
  const harness = await launchHarness(
    {
      onLaunch: servesOneAtATime(isVariablesRead, (held) => {
        variables.held = held
      }),
    },
    { inspectionTimeoutMs: 5_000 },
  )
  await launchOf(harness)
  pauseAtStop(dapOf(harness))
  await waitUntil(
    () => variables.held?.isHeld(),
    'Codebook reads the variables of the stop',
    2_000,
  )
  harness.sendFromLearner(DEBUG_CONSOLE_COMMAND)

  // Act
  variables.held?.release('answer')
  await pauseHandled(harness)
  await settleAnswers()

  // Assert
  assert.deepEqual(harness.heard.declared, [])
  assert.deepEqual(
    harness.heard.learner.map((pause) => pause.reason),
    [DEBUG_CONSOLE_TAKES_PAUSE],
  )
  assert.deepEqual(harness.heard.failed, [])
})

// protects=without a Debug Console command the capture of a declared stop is published as before (the check asks the adapter's gate, which still lets Codebook resume the pause), and its continue reaches the debugger; fails_when=the ownership check drops every capture; no_claim=the real debugger's values
test('a capture with no Debug Console command at its pause is published as the declared stop', async () => {
  // Arrange
  const harness = await launchHarness()
  await launchOf(harness)

  // Act
  pauseAtStop(dapOf(harness))
  await pauseHandled(harness)

  // Assert
  assert.deepEqual(harness.heard.learner, [])
  assert.deepEqual(onlyCapture(harness).facts, [
    {
      path: 'export_name',
      mode: 'value',
      display: '"usedOnlyHere"',
      type: '&str',
    },
  ])
})

/** The text the article cites for the stop's file. */
const CITED_TEXT =
  'fn find_unused_exports() {\n    let export_name = "usedOnlyHere";\n}\n'

/** The article's source of the stop's file, as a run's `citedSources` holds it. */
const CITED_SOURCE = {
  path: 'crates/core/src/analyze/unused_exports.rs',
  hash: 'b'.repeat(64),
  text: CITED_TEXT,
  lineCount: 3,
}

/** The editor's document of the stop's file, holding the text given. */
function stopFileDocument(text: string) {
  return {
    uri: { scheme: 'file', fsPath: STOP_FILE },
    getText: () => text,
  }
}

// protects=a cited source the learner edits in the editor while Codebook reads a declared stop's values refuses the stop as SOURCE_CHANGED, as an edit before the reads does: the documents are checked again right before the capture is published, so the capture never carries the cited hash for code the editor no longer shows (hosted review on PR 444, vscodeRustLldbDebugger.ts line 1216); fails_when=only the check before the reads runs and the stale capture is published; no_claim=how the real editor reports a dirty document
test('a cited source edited while the values are read refuses the stop as SOURCE_CHANGED', async () => {
  // Arrange
  const variables: { held?: HeldRead } = {}
  const harness = await launchHarness(
    {
      onLaunch: servesOneAtATime(isVariablesRead, (held) => {
        variables.held = held
      }),
    },
    { inspectionTimeoutMs: 5_000 },
  )
  harness.input.citedSources = [CITED_SOURCE]
  const documents = harness.editor.workspace.textDocuments as unknown[]
  documents.push(stopFileDocument(CITED_TEXT))
  await launchOf(harness)
  pauseAtStop(dapOf(harness))
  await waitUntil(
    () => variables.held?.isHeld(),
    'Codebook reads the variables of the stop',
    2_000,
  )
  documents.splice(0, 1, stopFileDocument(`// edited\n${CITED_TEXT}`))

  // Act
  variables.held?.release('answer')
  await pauseHandled(harness)

  // Assert
  assert.deepEqual(harness.heard.declared, [])
  assert.equal(harness.heard.failed.length, 1)
  assert.equal(harness.heard.failed[0]?.code, 'SOURCE_CHANGED')
})

// protects=a cited source whose document still holds the cited text publishes the stop as usual; fails_when=the second check refuses an unchanged document; no_claim=line-end normalization (assertConfiguredSourceDocuments tests own it)
test('a cited source unchanged while the values are read publishes the stop', async () => {
  // Arrange
  const harness = await launchHarness()
  harness.input.citedSources = [CITED_SOURCE]
  const documents = harness.editor.workspace.textDocuments as unknown[]
  documents.push(stopFileDocument(CITED_TEXT))
  await launchOf(harness)

  // Act
  pauseAtStop(dapOf(harness))
  await pauseHandled(harness)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.equal(onlyCapture(harness).stopIndex, 0)
})

/**
 * Writes a stand-in test binary into a new folder the test removes, and gives its path and the identity read now, as the run records it where it checks the hash.
 * @param context - The test.
 */
async function checkedBinary(context: TestContext) {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-rust-binary-')),
  )
  context.after(() => removeTestFolder(folder))
  const path = join(folder, 'pantry_core-1a2b3c')
  await writeFile(path, 'checked test binary\n')
  const identity = readFileIdentity(path)
  assert.ok(identity, 'the stand-in binary has no identity')
  return { folder, path, identity }
}

// protects=a test binary another build writes after Codebook checked its hash and before the debugger lets the test start refuses the run as binary-changed, and the editor's configurationDone never reaches lldb-dap, so the test is not released under a binary Codebook did not check (hosted review on PR 444, architecture note); fails_when=the launch gate releases the test without comparing the binary's identity; no_claim=when the real lldb-dap opens or executes the file
test('a test binary rewritten before the test is released refuses the run as binary-changed', async (context) => {
  // Arrange
  const binary = await checkedBinary(context)
  const harness = await launchHarness({
    onLaunch: (): void => {
      writeFileSync(binary.path, 'another build wrote this binary\n')
    },
  })
  harness.input.executable = binary.path
  harness.input.executableIdentity = binary.identity

  // Act
  const launchError = (await launchOf(harness)) as StudyError | undefined

  // Assert
  assert.equal(launchError?.code, 'RUST_TEST_FAILED')
  assert.deepEqual(plain(launchError?.details), { reason: 'binary-changed' })
  assert.equal(harness.heard.failed[0], launchError)
  assert.equal(dapOf(harness).commands().includes('configurationDone'), false)
})

// protects=a test binary left as Codebook checked it is released as before, also when the launched path is a link to it (the identity follows the link as the debugger's open does); fails_when=the identity check refuses an unchanged binary or a link to it; no_claim=a file system whose device or inode numbers change on their own
test('an unchanged test binary, also through a link, is released', async (context) => {
  // Arrange
  const binary = await checkedBinary(context)
  const link = join(binary.folder, 'linked-test-binary')
  await symlink(binary.path, link)
  const harness = await launchHarness()
  harness.input.executable = link
  harness.input.executableIdentity = binary.identity

  // Act
  const launchError = await launchOf(harness)

  // Assert
  assert.equal(launchError, undefined)
  assert.equal(dapOf(harness).commands().includes('configurationDone'), true)
})

// protects=the run hands the debugger the identity of the binary it checked, read where the hash is verified, so the launch gate compares the file the hash covered; fails_when=the run launches without the identity and the gate compares nothing; no_claim=the build's own checks
test('the run hands the debugger the identity of the binary whose hash it checked', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)

  // Act
  await harness.run.prepare()

  // Assert
  const input = harness.debug.input
  assert.ok(input?.executableIdentity, 'the launch carries no identity')
  assert.deepEqual(input.executableIdentity, readFileIdentity(input.executable))
})

/**
 * An `output` event whose JSON body is exactly `bytes` long, framed as `lldb-dap` writes it.
 * @param bytes - The body's length in bytes.
 */
function outputEventOfBodyLength(bytes: number): Buffer {
  const empty = JSON.stringify({
    seq: 1,
    type: 'event',
    event: 'output',
    body: { category: 'stdout', output: '' },
  })
  const body = empty.replace(
    '"output":""',
    `"output":"${'x'.repeat(bytes - Buffer.byteLength(empty))}"`,
  )
  assert.equal(Buffer.byteLength(body), bytes)
  return Buffer.concat([
    Buffer.from(`Content-Length: ${bytes}\r\n\r\n`),
    Buffer.from(body),
  ])
}

// protects=a message whose Content-Length equals the body bound is read whole: the bound applies to the declared body, not to header and body together (hosted review on PR 444, lldbDebugAdapter.ts line 590); fails_when=the header's bytes count against the body bound and a message at the bound fails the run; no_claim=how often lldb-dap sends 16 MiB
test('a message whose body is exactly at the bound is read', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { dap, failures, events } = ownedAdapter(fake)

  // Act
  dap.writeRaw(outputEventOfBodyLength(LLDB_DAP_MAX_BODY_BYTES))

  // Assert
  assert.deepEqual(failures, [])
  assert.deepEqual(
    events.map((event) => event.event),
    ['output'],
  )
})

// protects=a header has its own small bound: bytes without the blank line that ends a header fail the stream once they pass it, instead of being buffered up to the body bound; fails_when=a header is only bounded by the 16 MiB body bound; no_claim=the 1,024-byte value
test('a header longer than its bound fails the stream', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { dap, failures } = ownedAdapter(fake)

  // Act
  dap.writeRaw(
    Buffer.from(`Content-Length: 2\r\nX-Padding: ${'a'.repeat(2_000)}`),
  )

  // Assert
  assert.deepEqual(failures, [
    `lldb-dap sent a message header longer than the ${LLDB_DAP_MAX_HEADER_BYTES} bytes Codebook reads`,
  ])
})

// protects=the bytes of the next message that arrive in the same chunk as the end of a message at the bound are judged as the next message, after the first was taken; fails_when=the chunk's total length is held against the bound before the first message is taken; no_claim=the OS's chunk sizes
test('a message at the bound followed by the next one in the same chunk reads both', async () => {
  // Arrange
  const fake = await fakeLldbEditor()
  const { dap, failures, events } = ownedAdapter(fake)
  const exited = dapFrame({
    seq: 2,
    type: 'event',
    event: 'exited',
    body: { exitCode: 0 },
  })

  // Act
  dap.writeRaw(
    Buffer.concat([outputEventOfBodyLength(LLDB_DAP_MAX_BODY_BYTES), exited]),
  )

  // Assert
  assert.deepEqual(failures, [])
  assert.deepEqual(
    events.map((event) => event.event),
    ['output', 'exited'],
  )
})

/** A local `entry` whose fields are a name that marks its sibling secret (`name: "sid"`) and the secret `value`, whose own field is `raw`. */
const SECRET_ENTRY: Record<number, DebugProtocol.Variable[]> = {
  1: [
    {
      name: 'entry',
      value: '{name:"sid", value:{raw:"abc123"}}',
      type: 'store::Entry',
      variablesReference: 30,
    },
  ],
  30: [
    { name: 'name', value: '"sid"', type: '&str', variablesReference: 0 },
    {
      name: 'value',
      value: '{raw:"abc123"}',
      type: 'store::EntryValue',
      variablesReference: 40,
    },
  ],
  40: [{ name: 'raw', value: '"abc123"', type: '&str', variablesReference: 0 }],
}

// protects=the type of a path below a value a sibling names secret reads unavailable instead of the secret value's own type under the child's path, and the value of such a path reads the mask with no type, while the secret value's own fields are never read (hosted review on PR 444, inspectRustVariables.ts line 92); fails_when=the walk returns the parent variable and its type is reported as the child's; no_claim=the type the debugger would give the child
test('a path below a value a sibling names secret reads its type unavailable and its value masked with no type', async () => {
  // Arrange
  const requested: number[] = []
  const read = async (reference: number) => {
    requested.push(reference)
    return SECRET_ENTRY[reference] ?? []
  }

  // Act
  const result = await inspectRustVariables(
    read,
    [{ name: 'Locals', variablesReference: 1, expensive: false }],
    [
      { path: 'entry.value.raw', mode: 'type', required: true },
      { path: 'entry.value.raw', mode: 'value', required: true },
    ],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(result, {
    facts: [{ path: 'entry.value.raw', mode: 'value', display: '[masked]' }],
    unavailable: ['type:entry.value.raw'],
  })
  assert.deepEqual(requested, [1, 30])
})

// protects=the secret value's own type inspection still reads its type, since a type is never masked by a sibling; fails_when=the fix for paths below it also drops the type of the value itself; no_claim=other secret shapes
test('the type of a value a sibling names secret still reads its own type', async () => {
  // Arrange
  const read = async (reference: number) => SECRET_ENTRY[reference] ?? []

  // Act
  const result = await inspectRustVariables(
    read,
    [{ name: 'Locals', variablesReference: 1, expensive: false }],
    [{ path: 'entry.value', mode: 'type', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(result, {
    facts: [
      {
        path: 'entry.value',
        mode: 'type',
        display: 'store::EntryValue',
        type: 'store::EntryValue',
      },
    ],
    unavailable: [],
  })
})
