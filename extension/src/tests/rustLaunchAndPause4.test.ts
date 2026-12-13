import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import type { StudyError } from '../errors'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestCapture, RustTestView } from '../rustTestRuntimeTypes'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import { projectRustTestState } from '../utils/projectRustTestState'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor, type FakeDapScript } from './utils/fakeLldbDap'

/** The file the declared stops lie in (paths are canonical as given: the debugger's canonicalizer is the identity here). */
const STOP_FILE = '/repo/crates/core/src/analyze/unused_exports.rs'

/** How long each read of a stop may take in these tests, in place of the product's 20 s. */
const INSPECTION_TIMEOUT_MS = 300

/** The reason a stop whose variables the debugger did not list in time carries, with the bound of these tests. */
const NOT_READ_IN_TIME =
  "The debugger did not answer a read of this stop's variables within 0.3 s, so Codebook recorded none of its values; the editor's Variables view may still show them once the debugger answers."

/** One declared stop at line 327 reading the local `export_name`. */
const STOP: CheckedRustStop = {
  index: 0,
  declaredPath: 'crates/core/src/analyze/unused_exports.rs',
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
        type: 'fallow_core::Module',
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
 */
async function launchHarness(
  script: FakeDapScript = {},
  options: { stops?: CheckedRustStop[] } = {},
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
      continueAckTimeoutMs: 2_000,
      inspectionTimeoutMs: INSPECTION_TIMEOUT_MS,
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
    executable: '/repo/target/debug/deps/fallow_core-1a2b3c',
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
      name: 'fallow_core::analyze::unused_exports::find_unused_exports',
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
    'The debugger did not confirm within 2 s that it resumed the test, so whether the test is running is unknown. Codebook is ending what is left of the run; start the run again.',
  )
})

// protects=a timeout of a later variables read (a field below a local) after an earlier value was read still keeps the run and records no value at all: the capture never mixes a value with the sentence that none was recorded; fails_when=the timeout of a read inside the walk escapes the catch (an unawaited return) and fails the run, or the earlier value is kept; no_claim=which field the real debugger is slow on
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
      unavailableReason: NOT_READ_IN_TIME,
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
