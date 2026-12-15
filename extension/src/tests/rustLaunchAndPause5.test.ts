import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import type { StudyError } from '../errors'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestCapture } from '../rustTestRuntimeTypes'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import {
  fakeLldbEditor,
  type FakeDapScript,
  type FakeLldbDap,
} from './utils/fakeLldbDap'

/** The file the declared stops lie in (paths are canonical as given: the debugger's canonicalizer is the identity here). */
const STOP_FILE = '/repo/crates/core/src/analyze/unused_exports.rs'

/** The stop file's text, as the article cites it and as it was compiled. */
const SOURCE_TEXT =
  'pub fn find_unused_exports(module: &Module) {\n    let export_name = module.first_export();\n    report(export_name);\n}\n'

/** The SHA-256 of {@link SOURCE_TEXT}. */
const SOURCE_HASH =
  '0ffccfc0a605e513758b1ceaf21c6f6685a6faa2b35295f3ac2acfd120e1063e'

/** The article's source of the stop file, as a run's `citedSources` holds it. */
const CITED_SOURCE = {
  path: 'crates/core/src/analyze/unused_exports.rs',
  hash: SOURCE_HASH,
  text: SOURCE_TEXT,
  lineCount: 4,
}

/** How long each read of a stop may take in these tests, in place of the product's 20 s. */
const INSPECTION_TIMEOUT_MS = 300

/** A declared stop at line 3 of the stop file reading `export_name` and the field `module.path`. */
const STOP_WITH_FIELD: CheckedRustStop = {
  index: 0,
  declaredPath: 'crates/core/src/analyze/unused_exports.rs',
  citedPath: 'crates/core/src/analyze/unused_exports.rs',
  realPath: STOP_FILE,
  hash: SOURCE_HASH,
  line: 3,
  column: 5,
  inspections: [
    { path: 'export_name', mode: 'value', required: true },
    { path: 'module.path', mode: 'value', required: true },
  ],
}

/** The same place declaring no value to read. */
const STOP_WITHOUT_VALUES: CheckedRustStop = {
  ...STOP_WITH_FIELD,
  inspections: [],
}

/** A second declared stop, at line 4, reading `export_name`. */
const SECOND_STOP: CheckedRustStop = {
  ...STOP_WITH_FIELD,
  index: 1,
  line: 4,
  inspections: [{ path: 'export_name', mode: 'value', required: true }],
}

/** The scopes and variables every pause answers: `export_name` and `module` (whose fields are reference 7) among the locals. */
const LOCALS: Pick<FakeDapScript, 'scopes' | 'variables'> = {
  scopes: [
    { name: 'Locals', variablesReference: 1, expensive: false },
    { name: 'Globals', variablesReference: 2, expensive: false },
    { name: 'Registers', variablesReference: 3, expensive: false },
  ],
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

/** The test function that called the stopped one. */
const TEST_CALLER = {
  path: STOP_FILE,
  line: 40,
  column: 9,
  name: 'fallow_core::analyze::tests::unused_export_is_reported',
}

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}

/**
 * A fake editor whose requests reach the real adapter host and the real debugger; the learner's own requests reach the adapter directly.
 * @param options.stops - The declared stops.
 * @param options.capturesReplay - Whether a history records the run.
 * @param options.script - Optional overrides merged onto the fake `lldb-dap` script.
 */
async function launchHarness(options: {
  stops: CheckedRustStop[]
  capturesReplay?: boolean
  script?: Partial<FakeDapScript>
}) {
  const fake = await fakeLldbEditor({ ...LOCALS, ...options.script })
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
  const heard = {
    declared: [] as Array<{
      identity: PauseIdentity
      capture: RustTestCapture
    }>,
    learner: [] as string[],
    ended: [] as Array<number | null>,
    failed: [] as StudyError[],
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
    stops: options.stops,
    initCommands: [],
    citedSources: [CITED_SOURCE],
    ...(options.capturesReplay ? { capturesReplay: true } : {}),
    onOutput: () => undefined,
    onDeclaredStop: (identity, capture) =>
      heard.declared.push({ identity, capture }),
    onLearnerPause: (_identity, reason) => heard.learner.push(reason),
    onResumed: () => undefined,
    onEnded: (exitCode) => heard.ended.push(exitCode),
    onFailed: (error) => heard.failed.push(error),
  }
  await debug.launch(input, new AbortController().signal)
  const [dap] = fake.adapters
  assert.ok(dap, 'no lldb-dap was spawned')
  /** Sends a request of the learner (their own Continue) straight to the adapter. */
  const sendFromLearner = (request: DebugProtocol.Request): void => {
    assert.ok(adapterOf.send, 'no adapter was created')
    adapterOf.send(request)
  }
  return {
    debug,
    dap,
    heard,
    sendFromLearner,
    editorEvents: fake.editorEvents,
  }
}

/** Pauses the test at a declared stop's line with the test function below it, naming the stop's breakpoint. */
function pauseAt(dap: FakeLldbDap, stop: CheckedRustStop): void {
  dap.callers = [TEST_CALLER]
  dap.stop(
    {
      path: STOP_FILE,
      line: stop.line,
      column: 5,
      name: 'fallow_core::analyze::unused_exports::find_unused_exports',
    },
    'breakpoint',
    [dap.breakpointId(STOP_FILE, stop.line)],
  )
}

/** The requests sent from a point of the log on, with their arguments. */
function requestsSince(dap: FakeLldbDap, start: number) {
  return plain(
    dap.requests
      .slice(start)
      .map(({ command, arguments: args }) => ({ command, arguments: args })),
  )
}

/** Waits until the debugger published a declared stop or the run failed. */
async function declaredOrFailed(
  heard: Awaited<ReturnType<typeof launchHarness>>['heard'],
  count = 1,
): Promise<void> {
  await waitUntil(
    () => heard.declared.length >= count || heard.failed.length > 0,
    'the declared stop was published',
    5_000,
  )
}

/** Lets the answers already sent reach every await in the debugger before the test looks again. */
function settleAnswers(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

// protects=while a history records the run, a declared stop sends exactly one stackTrace (asking for 16 levels) and no scopes or variables request beyond the facts read's own, and its capture carries a snapshot built from those answers: the stack, every local, the opened field and the cited text (Issue 443 Task 4, design 10.1: lldb-dap serves one request at a time, so a replay request could sit in front of the learner's continue); fails_when=the replay asks again, adds a request, or the capture has no snapshot; no_claim=the real lldb-dap's answers
test('a stop recorded for a replay sends no request beyond its own reads and carries the snapshot', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITH_FIELD],
    capturesReplay: true,
  })
  const start = harness.dap.requests.length

  // Act
  pauseAt(harness.dap, STOP_WITH_FIELD)
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(requestsSince(harness.dap, start), [
    {
      command: 'stackTrace',
      arguments: { threadId: 1, startFrame: 0, levels: 16 },
    },
    { command: 'scopes', arguments: { frameId: 1 } },
    { command: 'variables', arguments: { variablesReference: 1 } },
    { command: 'variables', arguments: { variablesReference: 7 } },
  ])
  const snapshot = plain(harness.heard.declared[0]?.capture.replaySnapshot)
  assert.deepEqual(snapshot, {
    version: 1,
    frames: [
      {
        name: 'fallow_core::analyze::unused_exports::find_unused_exports',
        line: 3,
        column: 5,
        source: {
          text: SOURCE_TEXT,
          hash: SOURCE_HASH,
          line: 3,
          name: 'crates/core/src/analyze/unused_exports.rs',
        },
        scopes: [{ name: 'Locals', variables: [0, 1] }],
      },
      {
        name: 'fallow_core::analyze::tests::unused_export_is_reported',
        line: 40,
        column: 9,
        recordedLocation: {
          name: 'unused_exports.rs',
          path: 'crates/core/src/analyze/unused_exports.rs',
        },
        scopes: [],
      },
    ],
    variables: [
      {
        name: 'export_name',
        value: '"usedOnlyHere"',
        type: '&str',
        children: [],
      },
      {
        name: 'module',
        value: '{path:"src/lib.rs"}',
        type: 'fallow_core::Module',
        children: [2],
      },
      { name: 'path', value: '"src/lib.rs"', type: '&str', children: [] },
    ],
    limitations: ['Values were recorded for the stopped function only.'],
  })
})

// protects=without a history a declared stop sends exactly the requests of Part 1 (a 5-level stackTrace, scopes, then only the variables its declared paths need) and its capture carries no snapshot; fails_when=a live-only run pays for the replay with a deeper stack, an extra list or a snapshot; no_claim=the real lldb-dap's answers
test('a stop of a run no history records sends only the live run requests and carries no snapshot', async () => {
  // Arrange
  const harness = await launchHarness({ stops: [STOP_WITH_FIELD] })
  const start = harness.dap.requests.length

  // Act
  pauseAt(harness.dap, STOP_WITH_FIELD)
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(requestsSince(harness.dap, start), [
    {
      command: 'stackTrace',
      arguments: { threadId: 1, startFrame: 0, levels: 5 },
    },
    { command: 'scopes', arguments: { frameId: 1 } },
    { command: 'variables', arguments: { variablesReference: 1 } },
    { command: 'variables', arguments: { variablesReference: 7 } },
  ])
  assert.equal(
    'replaySnapshot' in (harness.heard.declared[0]?.capture ?? {}),
    false,
  )
})

// protects=a stop that declares no value still lists its Locals once while a history records the run (the same request a stop with values already sends), and lists nothing without a history (design 10.1); fails_when=the replay of such a stop has no locals, the list is asked twice, or a live-only run lists it; no_claim=how long the real list takes
test('a stop that declares no value lists its Locals once only when a history records the run', async () => {
  // Arrange
  const recorded = await launchHarness({
    stops: [STOP_WITHOUT_VALUES],
    capturesReplay: true,
  })
  const recordedStart = recorded.dap.requests.length
  const live = await launchHarness({ stops: [STOP_WITHOUT_VALUES] })
  const liveStart = live.dap.requests.length

  // Act
  pauseAt(recorded.dap, STOP_WITHOUT_VALUES)
  await declaredOrFailed(recorded.heard)
  pauseAt(live.dap, STOP_WITHOUT_VALUES)
  await declaredOrFailed(live.heard)

  // Assert
  assert.deepEqual(
    requestsSince(recorded.dap, recordedStart).map(
      (request) => request.command,
    ),
    ['stackTrace', 'scopes', 'variables'],
  )
  assert.deepEqual(
    requestsSince(live.dap, liveStart).map((request) => request.command),
    ['stackTrace', 'scopes'],
  )
  const variables =
    recorded.heard.declared[0]?.capture.replaySnapshot?.variables ?? []
  assert.deepEqual(
    variables.map((variable) => variable.name),
    ['export_name', 'module'],
  )
})

// protects=a Locals list the debugger answers only after the bound publishes the stop with its scope as not listed (values unavailable, the run goes on), the late answer changes nothing, and Codebook's continue, whose first request waits behind that read in the one-at-a-time debugger, takes the test to its end once it is answered (design 10.1); fails_when=the timeout fails the run, the snapshot shows values or is missing, or the continue's requests are answered while the read is outstanding; no_claim=the real debugger's timing
test('a Locals list answered only after the bound publishes the stop with its scope not listed and the run reaches its end', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITHOUT_VALUES],
    capturesReplay: true,
  })
  const held = harness.dap.holdFirst(
    (request) => request.command === 'variables',
  )
  pauseAt(harness.dap, STOP_WITHOUT_VALUES)
  await declaredOrFailed(harness.heard)
  const published = plain(harness.heard.declared[0]!.capture)

  // Act
  const continued = harness.debug.continuePause(
    harness.heard.declared[0]!.identity,
  )
  // The continue first removes the stop's breakpoint; that request waits behind the held read.
  await waitUntil(
    () => held.queued().includes('setBreakpoints'),
    'the continue waits behind the held read',
    2_000,
  )
  const waitingWhileHeld = held.queued()
  held.release()
  await continued
  harness.dap.event('exited', { exitCode: 0 })
  harness.dap.event('terminated')
  await settleAnswers()

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(published.replaySnapshot?.frames[0]?.scopes, [
    {
      name: 'Locals',
      variables: [],
      unavailable: 'The locals of this function were not listed in time.',
    },
  ])
  assert.deepEqual(published.replaySnapshot?.variables, [])
  assert.deepEqual(waitingWhileHeld, ['setBreakpoints'])
  assert.deepEqual(plain(harness.heard.declared[0]!.capture), published)
  assert.deepEqual(harness.heard.ended, [0])
})

// protects=a pause the learner resumes while its Locals answer is still outstanding publishes nothing of another pause: lldb-dap writes the held read's answer and the learner's continue answer separately (1 to 9 ms apart, measured), so the stop is either not published or published with that pause's own values, and the next pause's snapshot holds its own values, never an old answer (design 10.1); fails_when=a capture of the resumed pause holds values read after its continue, the resumed pause is published as the learner's, or the new pause's snapshot shows the old values; no_claim=which of the two outcomes the real debugger's timing gives
test('a pause resumed while its Locals answer is outstanding publishes no other pause values and the next pause holds its own values', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITH_FIELD, SECOND_STOP],
    capturesReplay: true,
  })
  const held = harness.dap.holdFirst(
    (request) => request.command === 'variables',
  )
  pauseAt(harness.dap, STOP_WITH_FIELD)
  await waitUntil(() => held.isHeld(), 'the Locals list is held', 2_000)
  harness.sendFromLearner({
    seq: 901,
    type: 'request',
    command: 'continue',
    arguments: { threadId: 1 },
  })

  // Act
  // First turn: the held Locals list answers alone; the walk's next read (the field `module.path`) queues behind the learner's continue.
  held.releaseOne()
  await waitUntil(
    () => held.queued().includes('variables'),
    'the field read waits behind the continue',
    2_000,
  )
  // Second turn: the continue answers; the field read is answered only after it, with the values the test holds once running.
  held.releaseOne()
  await settleAnswers()
  harness.dap.variables = {
    1: [
      {
        name: 'export_name',
        value: '"usedAgain"',
        type: '&str',
        variablesReference: 0,
      },
    ],
  }
  held.release()
  await settleAnswers()
  pauseAt(harness.dap, SECOND_STOP)
  await waitUntil(
    () =>
      harness.heard.declared.some(
        (declared) => declared.capture.stopIndex === 1,
      ) || harness.heard.failed.length > 0,
    'the second stop was published',
    5_000,
  )

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(harness.heard.learner, [])
  const firstPause = harness.heard.declared.filter(
    (declared) => declared.capture.stopIndex === 0,
  )
  assert.ok(firstPause.length <= 1)
  // Published or not: a capture of the resumed pause holds only what was read while it lasted.
  for (const declared of firstPause)
    assert.deepEqual(plain(declared.capture.replaySnapshot?.variables), [
      {
        name: 'export_name',
        value: '"usedOnlyHere"',
        type: '&str',
        children: [],
      },
      {
        name: 'module',
        value: '{path:"src/lib.rs"}',
        type: 'fallow_core::Module',
        children: [2],
      },
      { name: 'path', value: '"src/lib.rs"', type: '&str', children: [] },
    ])
  const secondPause = harness.heard.declared.find(
    (declared) => declared.capture.stopIndex === 1,
  )
  assert.deepEqual(plain(secondPause?.capture.replaySnapshot?.variables), [
    {
      name: 'export_name',
      value: '"usedAgain"',
      type: '&str',
      children: [],
    },
  ])
})

// protects=a stack deeper than the replay keeps is recorded as its first 16 frames with the sentence that the stack below was not recorded, when lldb-dap answers a full page without a total (design 10.1, RUST_REPLAY_DEBUG_MAX_FRAMES); fails_when=a full page reads as the whole stack, or more than 16 frames are kept; no_claim=how the real lldb-dap counts totalFrames
test('a stack deeper than the recorded frames keeps 16 and says the stack below was not recorded', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITHOUT_VALUES],
    capturesReplay: true,
  })
  const callers = Array.from({ length: 20 }, (_unused, index) => ({
    ...TEST_CALLER,
    line: 100 + index,
  }))

  harness.dap.callers = callers

  // Act
  harness.dap.stop(
    {
      path: STOP_FILE,
      line: STOP_WITHOUT_VALUES.line,
      column: 5,
      name: 'fallow_core::analyze::unused_exports::find_unused_exports',
    },
    'breakpoint',
    [harness.dap.breakpointId(STOP_FILE, STOP_WITHOUT_VALUES.line)],
  )
  await declaredOrFailed(harness.heard)

  // Assert
  const snapshot = harness.heard.declared[0]?.capture.replaySnapshot
  assert.equal(snapshot?.frames.length, 16)
  assert.deepEqual(plain(snapshot?.limitations), [
    'Values were recorded for the stopped function only.',
    'The stack below these frames was not recorded.',
  ])
})

/** Locals that belong to caller frame 2, returned when `lldb-dap` overwrites its shared `VARREF_LOCALS` slot on `scopes({ frameId: 2 })`. */
const CALLER_FRAME_LOCALS: DebugProtocol.Variable[] = [
  {
    name: 'export_name',
    value: '"FROM_CALLER_FRAME"',
    type: '&str',
    variablesReference: 0,
  },
  {
    name: 'caller_only',
    value: '{secret:"caller-only"}',
    type: 'fallow_core::CallerState',
    variablesReference: 8,
  },
]

/** Child fields of caller frame 2's `caller_only` struct. */
const CALLER_CHILD_FIELDS: DebugProtocol.Variable[] = [
  {
    name: 'secret',
    value: '"caller-only"',
    type: '&str',
    variablesReference: 0,
  },
]

/** Mirrors LLVM 21.1.0 `lldb-dap/Handler/ScopesRequestHandler.cpp` & `Variables.cpp`: every `scopes(frameId)` overwrites shared `VARREF_LOCALS` (`1`) while preserving already-allocated child variable handles (`7`) in `m_referencedvariables`. */
function sharedLocalsSlotScript(): Pick<FakeDapScript, 'onScopes'> {
  return {
    onScopes: (dap, request): void => {
      const frameId = (request.arguments as { frameId?: number } | undefined)
        ?.frameId
      const current = dap.variables ?? { ...LOCALS.variables }
      if (frameId === 2)
        dap.variables = {
          ...current,
          1: CALLER_FRAME_LOCALS,
          8: CALLER_CHILD_FIELDS,
        }
      else if (frameId === 1)
        dap.variables = { ...current, 1: LOCALS.variables![1]! }
    },
  }
}

/** The live capture reason when another stack frame was selected while Codebook read a stop's locals. */
const LOCALS_FRAME_CHANGED_REASON =
  "Another stack frame was selected while reading this stop's locals, so Codebook recorded none of its values."

/** The replay Locals scope sentence when another stack frame was selected while reading the stopped function's locals. */
const LOCALS_FRAME_CHANGED_SCOPE =
  'Another stack frame was selected while reading the locals of this function, so none were recorded.'

// Value: protects=an intervening learner `scopes(otherFrame)` between Codebook's `scopes(stopFrame)` and `variables(VARREF_LOCALS)` never leaks caller-frame locals into live facts or the Rust replay snapshot, and never blocks the learner's own frame selection (Cycle 0176 PR #445 Major defect, Cycle 0177 Task 1); fails_when=Codebook forwards `variables(1)` after `scopes(2)` overwrote `lldb-dap`'s shared Locals slot and records caller values under the stopped frame; seam=real LldbDebugAdapterHost + LldbSessionGate + VscodeRustLldbDebugger against FakeLldbDap mirroring LLVM 21.1.0 ScopesRequestHandler; no_claim=that other debuggers besides lldb-dap share a mutable VARREF_LOCALS slot
test('an intervening learner scopes request for another frame omits unverified facts and replay locals while answering the learner unobstructed', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITH_FIELD],
    capturesReplay: true,
    script: sharedLocalsSlotScript(),
  })
  const held = harness.dap.holdFirst((request) => request.command === 'scopes')
  const start = harness.dap.requests.length

  // Act
  pauseAt(harness.dap, STOP_WITH_FIELD)
  await waitUntil(() => held.isHeld(), 'Codebook scopes(1) is held', 2_000)
  harness.sendFromLearner({
    seq: 901,
    type: 'request',
    command: 'scopes',
    arguments: { frameId: 2 },
  })
  // Answering Codebook's scopes(1) lets Codebook attempt variables(1) after learner's scopes(2) already passed the gate.
  held.releaseOne()
  await settleAnswers()
  held.release()
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(harness.heard.learner, [])
  const learnerAnswer = harness.editorEvents.find(
    (message): message is DebugProtocol.Response =>
      message.type === 'response' &&
      (message as DebugProtocol.Response).request_seq === 901,
  )
  assert.equal(learnerAnswer?.success, true)
  const sent = requestsSince(harness.dap, start)
  assert.equal(
    sent.some((request) => request.command === 'variables'),
    false,
  )
  const capture = harness.heard.declared[0]?.capture
  assert.deepEqual(plain(capture?.facts), [])
  assert.deepEqual(plain(capture?.unavailableFacts), [
    'value:export_name',
    'value:module.path',
  ])
  assert.equal(capture?.unavailableReason, LOCALS_FRAME_CHANGED_REASON)
  const snapshot = plain(capture?.replaySnapshot)
  assert.equal(snapshot?.frames.length, 2)
  assert.equal(snapshot?.frames[0]?.source?.hash, SOURCE_HASH)
  assert.deepEqual(snapshot?.frames[0]?.scopes, [
    {
      name: 'Locals',
      variables: [],
      unavailable: LOCALS_FRAME_CHANGED_SCOPE,
    },
  ])
  assert.deepEqual(snapshot?.variables, [])
  assert.deepEqual(snapshot?.limitations, [
    'Values were recorded for the stopped function only.',
    'Required fact value:export_name could not be read at this stop.',
    'Required fact value:module.path could not be read at this stop.',
  ])
})

// Value: protects=at a stop declaring no live inspections (`replayLocalsOf` path), an intervening learner `scopes(otherFrame)` omits unverified caller locals from the replay snapshot without adding a live unavailableReason or failing the run (Cycle 0177 Task 1); fails_when=replayLocalsOf reads overwritten `VARREF_LOCALS` from caller frame 2 or labels the scope `refused` instead of `frame-changed`; seam=real adapter + gate + debugger; no_claim=how the UI displays the sentence
test('at a stop without declared values, an intervening learner scopes request omits replay locals with frame-changed and leaves live capture clean', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITHOUT_VALUES],
    capturesReplay: true,
    script: sharedLocalsSlotScript(),
  })
  const held = harness.dap.holdFirst((request) => request.command === 'scopes')

  // Act
  pauseAt(harness.dap, STOP_WITHOUT_VALUES)
  await waitUntil(() => held.isHeld(), 'Codebook scopes(1) is held', 2_000)
  harness.sendFromLearner({
    seq: 902,
    type: 'request',
    command: 'scopes',
    arguments: { frameId: 2 },
  })
  held.releaseOne()
  await settleAnswers()
  held.release()
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  const capture = harness.heard.declared[0]?.capture
  assert.deepEqual(plain(capture?.facts), [])
  assert.deepEqual(plain(capture?.unavailableFacts), [])
  assert.equal(capture?.unavailableReason, undefined)
  const snapshot = plain(capture?.replaySnapshot)
  assert.equal(snapshot?.frames.length, 2)
  assert.equal(snapshot?.frames[0]?.source?.hash, SOURCE_HASH)
  assert.deepEqual(snapshot?.frames[0]?.scopes, [
    {
      name: 'Locals',
      variables: [],
      unavailable: LOCALS_FRAME_CHANGED_SCOPE,
    },
  ])
  assert.deepEqual(snapshot?.variables, [])
})

// Value: protects=a B->A round-trip (learner selects frame 2 before Codebook's `variables(1)` reaches the gate, then selects frame 1 back before publish) never retroactively accepts the rejected scope read (Cycle 0177 Task 1); fails_when=frame ownership is checked only at publish time instead of synchronously when `variables` passes the gate; seam=real adapter + gate + debugger; no_claim=timing of real UI clicks
test('switching back to the stopped frame after an intervening frame change never retroactively accepts the scope read', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITH_FIELD],
    capturesReplay: true,
    script: sharedLocalsSlotScript(),
  })
  const held = harness.dap.holdFirst((request) => request.command === 'scopes')

  // Act
  pauseAt(harness.dap, STOP_WITH_FIELD)
  await waitUntil(() => held.isHeld(), 'Codebook scopes(1) is held', 2_000)
  harness.sendFromLearner({
    seq: 903,
    type: 'request',
    command: 'scopes',
    arguments: { frameId: 2 },
  })
  held.releaseOne()
  await settleAnswers()
  // Learner clicks back to frame 1 right after Codebook's variables(1) was attempted while frame 2 was active.
  harness.sendFromLearner({
    seq: 904,
    type: 'request',
    command: 'scopes',
    arguments: { frameId: 1 },
  })
  held.release()
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  const capture = harness.heard.declared[0]?.capture
  assert.deepEqual(plain(capture?.facts), [])
  assert.equal(capture?.unavailableReason, LOCALS_FRAME_CHANGED_REASON)
  assert.deepEqual(plain(capture?.replaySnapshot?.variables), [])
  assert.deepEqual(plain(capture?.replaySnapshot?.frames[0]?.scopes), [
    {
      name: 'Locals',
      variables: [],
      unavailable: LOCALS_FRAME_CHANGED_SCOPE,
    },
  ])
})

// Value: protects=concurrent editor UI `scopes(stopFrame)` for the SAME stopped frame never false-positives the frame guard (Cycle 0177 Task 1: VS Code itself requests `scopes(1)` as soon as `stopped` arrives); fails_when=a second `scopes` for the same frameId invalidates Codebook's read; seam=real adapter + gate + debugger; no_claim=other UI requests
test('a concurrent editor scopes request for the same stopped frame records verified facts and replay locals normally', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITH_FIELD],
    capturesReplay: true,
    script: sharedLocalsSlotScript(),
  })
  const held = harness.dap.holdFirst((request) => request.command === 'scopes')

  // Act
  pauseAt(harness.dap, STOP_WITH_FIELD)
  await waitUntil(() => held.isHeld(), 'Codebook scopes(1) is held', 2_000)
  harness.sendFromLearner({
    seq: 905,
    type: 'request',
    command: 'scopes',
    arguments: { frameId: 1 },
  })
  held.releaseOne()
  await settleAnswers()
  held.release()
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  const capture = harness.heard.declared[0]?.capture
  assert.deepEqual(plain(capture?.facts), [
    {
      path: 'export_name',
      mode: 'value',
      display: '"usedOnlyHere"',
      type: '&str',
    },
    {
      path: 'module.path',
      mode: 'value',
      display: '"src/lib.rs"',
      type: '&str',
    },
  ])
  assert.equal(capture?.unavailableReason, undefined)
  assert.equal(
    capture?.replaySnapshot?.frames[0]?.scopes[0]?.unavailable,
    undefined,
  )
  assert.deepEqual(plain(capture?.replaySnapshot?.variables), [
    {
      name: 'export_name',
      value: '"usedOnlyHere"',
      type: '&str',
      children: [],
    },
    {
      name: 'module',
      value: '{path:"src/lib.rs"}',
      type: 'fallow_core::Module',
      children: [2],
    },
    { name: 'path', value: '"src/lib.rs"', type: '&str', children: [] },
  ])
})

// Value: protects=a learner `scopes(otherFrame)` arriving AFTER Codebook's `variables(1)` already entered `lldb-dap`'s FIFO queue still keeps the verified frame 1 locals and immutable child variable handles (`m_referencedvariables`) intact (Cycle 0177 Task 1); fails_when=selecting frame 2 during child expansion discards already-verified frame 1 locals or blocks child ref 7; seam=real adapter + gate + debugger; no_claim=debuggers that clear child handles on `scopes`
test('a learner scopes request arriving after variables(1) entered lldb-dap keeps the verified locals and child fields', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITH_FIELD],
    capturesReplay: true,
    script: sharedLocalsSlotScript(),
  })
  const held = harness.dap.holdFirst(
    (request) => request.command === 'variables',
  )

  // Act
  pauseAt(harness.dap, STOP_WITH_FIELD)
  await waitUntil(() => held.isHeld(), 'Codebook variables(1) is held', 2_000)
  // variables(1) is already ahead of learner's scopes(2) in lldb-dap's FIFO queue.
  harness.sendFromLearner({
    seq: 906,
    type: 'request',
    command: 'scopes',
    arguments: { frameId: 2 },
  })
  held.releaseOne()
  await settleAnswers()
  held.release()
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  const capture = harness.heard.declared[0]?.capture
  assert.deepEqual(plain(capture?.facts), [
    {
      path: 'export_name',
      mode: 'value',
      display: '"usedOnlyHere"',
      type: '&str',
    },
    {
      path: 'module.path',
      mode: 'value',
      display: '"src/lib.rs"',
      type: '&str',
    },
  ])
  assert.equal(capture?.unavailableReason, undefined)
  assert.deepEqual(plain(capture?.replaySnapshot?.variables), [
    {
      name: 'export_name',
      value: '"usedOnlyHere"',
      type: '&str',
      children: [],
    },
    {
      name: 'module',
      value: '{path:"src/lib.rs"}',
      type: 'fallow_core::Module',
      children: [2],
    },
    { name: 'path', value: '"src/lib.rs"', type: '&str', children: [] },
  ])
})

// Value: protects=even when no replay history records the run (`capturesReplay: false`), an intervening learner `scopes(otherFrame)` omits unverified live facts instead of reporting caller values as the stopped function's (Cycle 0177 Task 1); fails_when=the frame guard only activates for replay captures; seam=real adapter + gate + debugger; no_claim=how chat words unavailableReason
test('when no history records the run, an intervening learner scopes request still omits unverified live facts', async () => {
  // Arrange
  const harness = await launchHarness({
    stops: [STOP_WITH_FIELD],
    capturesReplay: false,
    script: sharedLocalsSlotScript(),
  })
  const held = harness.dap.holdFirst((request) => request.command === 'scopes')

  // Act
  pauseAt(harness.dap, STOP_WITH_FIELD)
  await waitUntil(() => held.isHeld(), 'Codebook scopes(1) is held', 2_000)
  harness.sendFromLearner({
    seq: 907,
    type: 'request',
    command: 'scopes',
    arguments: { frameId: 2 },
  })
  held.releaseOne()
  await settleAnswers()
  held.release()
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  const capture = harness.heard.declared[0]?.capture
  assert.deepEqual(plain(capture?.facts), [])
  assert.deepEqual(plain(capture?.unavailableFacts), [
    'value:export_name',
    'value:module.path',
  ])
  assert.equal(capture?.unavailableReason, LOCALS_FRAME_CHANGED_REASON)
  assert.equal(capture?.replaySnapshot, undefined)
})

// Value: protects=when a frame exposes multiple allowlisted scopes (`Arguments` + `Locals`) and the learner selects another frame between the first and second top-level scope reads, every earlier fact and opened child is dropped together so mixed-frame state is never recorded (Cycle 0177 Task 1); fails_when=only the second scope fails while the first scope's fact survives alongside `frame-changed`; seam=real adapter + gate + debugger; no_claim=whether lldb-dap itself emits a separate Arguments scope
test('a frame change between two top-level scope reads drops all facts and marks replay locals frame-changed', async () => {
  // Arrange
  const multiScopeScript: Partial<FakeDapScript> = {
    scopes: [
      { name: 'Arguments', variablesReference: 10, expensive: false },
      { name: 'Locals', variablesReference: 1, expensive: false },
    ],
    variables: {
      10: [
        {
          name: 'module',
          value: '{path:"src/lib.rs"}',
          type: 'fallow_core::Module',
          variablesReference: 7,
        },
      ],
      1: LOCALS.variables![1]!,
      7: LOCALS.variables![7]!,
    },
    onScopes: (dap, request) => {
      const frameId = (request.arguments as { frameId?: number } | undefined)
        ?.frameId
      const current = dap.variables ?? { ...multiScopeScript.variables }
      if (frameId === 2)
        dap.variables = {
          ...current,
          1: CALLER_FRAME_LOCALS,
          10: CALLER_FRAME_LOCALS,
        }
    },
  }
  const harness = await launchHarness({
    stops: [STOP_WITH_FIELD],
    capturesReplay: true,
    script: multiScopeScript,
  })
  // Hold the first `variables` read (`Arguments`, ref 10) while the learner switches to frame 2 before `Locals` (ref 1) is read.
  const held = harness.dap.holdFirst(
    (request) =>
      request.command === 'variables' &&
      (request.arguments as { variablesReference?: number } | undefined)
        ?.variablesReference === 10,
  )

  // Act
  pauseAt(harness.dap, STOP_WITH_FIELD)
  await waitUntil(() => held.isHeld(), 'Arguments variables(10) is held', 2_000)
  harness.sendFromLearner({
    seq: 908,
    type: 'request',
    command: 'scopes',
    arguments: { frameId: 2 },
  })
  held.release()
  await declaredOrFailed(harness.heard)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  const capture = harness.heard.declared[0]?.capture
  assert.deepEqual(plain(capture?.facts), [])
  assert.deepEqual(plain(capture?.unavailableFacts), [
    'value:export_name',
    'value:module.path',
  ])
  assert.equal(capture?.unavailableReason, LOCALS_FRAME_CHANGED_REASON)
  assert.deepEqual(plain(capture?.replaySnapshot?.variables), [])
  assert.deepEqual(plain(capture?.replaySnapshot?.frames[0]?.scopes), [
    {
      name: 'Locals',
      variables: [],
      unavailable: LOCALS_FRAME_CHANGED_SCOPE,
    },
  ])
})
