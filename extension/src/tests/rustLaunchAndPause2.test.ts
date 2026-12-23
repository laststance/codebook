import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import { StudyError } from '../errors'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestCapture } from '../rustTestRuntimeTypes'
import {
  CODEBOOK_SCOPE_FRAME_ARGUMENT,
  LldbSessionGate,
  type LldbGateNotice,
  type LldbGateStop,
} from '../utils/lldbSessionGate'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor, type FakeDapScript } from './utils/fakeLldbDap'
import { removeTestFolder } from './utils/removeTestFolder'

/** The file both declared stops lie in (paths are canonical as given: the debugger's canonicalizer is the identity here unless a test names its own). */
const STOP_FILE = '/repo/crates/types/src/levenshtein.rs'

/** The same file under another spelling, as a symlinked workspace folder names it. */
const STOP_FILE_OTHER_SPELLING = '/alias/crates/types/src/levenshtein.rs'

/** A file of the same name in another crate, where LLDB can bind a `file:line` request. */
const SAME_NAMED_FILE_ELSEWHERE = '/repo/crates/other/src/levenshtein.rs'

/** Two declared stops: line 18 reading `typo`, line 5 reading `candidate`. */
const STOPS: CheckedRustStop[] = [
  {
    index: 0,
    declaredPath: 'crates/types/src/levenshtein.rs',
    citedPath: 'crates/types/src/levenshtein.rs',
    realPath: STOP_FILE,
    hash: 'a'.repeat(64),
    line: 18,
    column: 9,
    inspections: [{ path: 'typo', mode: 'value', required: true }],
  },
  {
    index: 1,
    declaredPath: 'crates/types/src/levenshtein.rs',
    citedPath: 'crates/types/src/levenshtein.rs',
    realPath: STOP_FILE,
    hash: 'a'.repeat(64),
    line: 5,
    column: 13,
    inspections: [{ path: 'candidate', mode: 'value', required: true }],
  },
]

/** The scopes and variables every pause answers: `typo` and `candidate` among the locals. */
const LOCALS: Pick<FakeDapScript, 'scopes' | 'variables'> = {
  scopes: [{ name: 'Locals', variablesReference: 1, expensive: false }],
  variables: {
    1: [
      { name: 'typo', value: '"lenght"', type: '&str', variablesReference: 0 },
      {
        name: 'candidate',
        value: '"length"',
        type: '&&str',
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
  failed: StudyError[]
}

/** How the editor delivers one of its requests to the adapter: `deliver` hands it over; a test may hand it over later, as the editor's own delivery can be late. */
type EditorDelivery = (
  request: DebugProtocol.Request,
  deliver: () => void,
) => void

/**
 * A fake editor whose requests reach the adapter through `editorDelivery`, the real adapter host and the real debugger, with every process already gone.
 * @param script - How the fake `lldb-dap` behaves.
 * @param options.editorDelivery - How each editor request reaches the adapter; at once by default.
 * @param options.learnerBreakpointsAtStart - Breakpoints the learner sets as the session starts, after Codebook placed its stops.
 * @param options.canonicalizePath - The debugger's canonicalizer; the identity by default.
 * @param options.continueAckTimeoutMs - How long the debugger waits for `lldb-dap` to settle a `continue`.
 */
async function launchHarness(
  script: FakeDapScript = {},
  options: {
    editorDelivery?: EditorDelivery
    learnerBreakpointsAtStart?: Array<{ path: string; line: number }>
    canonicalizePath?: (path: string) => Promise<string | undefined>
    continueAckTimeoutMs?: number
  } = {},
) {
  const fake = await fakeLldbEditor({ ...LOCALS, ...script })
  const adapterOf: { send?: (message: DebugProtocol.Request) => void } = {}
  const delivery: EditorDelivery =
    options.editorDelivery ?? ((_request, deliver): void => deliver())
  const Inline = fake.editor.DebugAdapterInlineImplementation
  // The adapter the host creates gets its editor requests through `delivery`; `adapterOf.send` reaches it directly, as the learner's own request does.
  fake.editor.DebugAdapterInlineImplementation = class extends Inline {
    constructor(implementation: vscode.DebugAdapter) {
      const handle = implementation.handleMessage.bind(implementation)
      adapterOf.send = handle
      implementation.handleMessage = (message): void =>
        delivery(message as DebugProtocol.Request, () => handle(message))
      super(implementation)
    }
  }
  const startDebugging = fake.editor.debug.startDebugging
  fake.editor.debug.startDebugging = async (
    folder: unknown,
    configuration: vscode.DebugConfiguration,
  ): Promise<boolean> => {
    for (const { path, line } of options.learnerBreakpointsAtStart ?? [])
      fake.addLearnerBreakpoint(path, line)
    return startDebugging(folder, configuration)
  }
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    {
      canonicalizePath: options.canonicalizePath ?? (async (path) => path),
      launchTimeoutMs: 5_000,
      continueAckTimeoutMs: options.continueAckTimeoutMs ?? 2_000,
    },
  )
  const heard: Heard = { declared: [], learner: [], resumed: 0, failed: [] }
  const input: RustLldbLaunchInput = {
    runId: 'rust-run-1',
    workspace: '/repo',
    cwd: '/repo/crates/types',
    environment: { PATH: '/usr/bin:/bin' },
    adapterEnvironment: { PATH: '/usr/bin:/bin' },
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: '/repo/target/debug/deps/fallow_types-1a2b3c',
    testName: 'levenshtein::tests::closest_match_finds_typo',
    stops: STOPS,
    initCommands: [],
    citedSources: [],
    onOutput: () => undefined,
    onDeclaredStop: (identity, capture) =>
      heard.declared.push({ identity, capture }),
    onLearnerPause: (identity, reason) =>
      heard.learner.push({ identity, reason }),
    onResumed: () => (heard.resumed += 1),
    onEnded: () => undefined,
    onFailed: (error) => heard.failed.push(error),
  }
  /** Sends a request of the learner (Run and Debug's Continue or Step) straight to the adapter. */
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

/** The command of one framed DAP request the adapter wrote to `lldb-dap`. */
function commandOf(frame: Buffer): string {
  const text = frame.toString('utf8')
  const request = JSON.parse(text.slice(text.indexOf('\r\n\r\n') + 4)) as {
    command: string
  }
  return request.command
}

/** How many `continue` requests reached the fake `lldb-dap`. */
function continuesSent(dap: FakeDap): number {
  return dap.commands().filter((command) => command === 'continue').length
}

/** The learner's Continue in Run and Debug, as the editor sends it. */
const LEARNER_CONTINUE: DebugProtocol.Request = {
  seq: 900,
  type: 'request',
  command: 'continue',
  arguments: { threadId: 1 },
}

/** Pauses the test at a declared stop's line, naming that stop's breakpoint, and waits for the pause to be published. */
async function hitStop(harness: Harness, stop: CheckedRustStop): Promise<void> {
  const dap = dapOf(harness)
  const before = harness.heard.declared.length + harness.heard.learner.length
  dap.stop(
    {
      path: STOP_FILE,
      line: stop.line,
      column: 9,
      name: 'fallow_types::levenshtein::tests::closest_match_finds_typo',
    },
    'breakpoint',
    [dap.breakpointId(STOP_FILE, stop.line)],
  )
  await waitUntil(
    () => harness.heard.declared.length + harness.heard.learner.length > before,
    'the pause was published',
    2_000,
  )
}

/** Pauses the test at a breakpoint of the learner that is no stop of the run, and waits for the learner's pause. */
async function hitLearnerBreakpoint(harness: Harness): Promise<void> {
  const before = harness.heard.learner.length
  dapOf(harness).stop(
    { path: STOP_FILE, line: 3, column: 5, name: 'closest_match' },
    'breakpoint',
    [999],
  )
  await waitUntil(
    () => harness.heard.learner.length > before,
    'the learner pause',
    2_000,
  )
}

/**
 * Makes the fake `lldb-dap` take every `continue` and never answer it, as a debugger whose acknowledgement is late does.
 * @returns How many `continue` requests it took.
 */
function takeContinueWithoutAnswer(dap: FakeDap): () => number {
  let taken = 0
  const answer = dap.writeStdin.bind(dap)
  dap.writeStdin = (frame: Buffer): void => {
    if (commandOf(frame) !== 'continue') {
      answer(frame)
      return
    }
    taken += 1
    dap.requests.push({ seq: taken, type: 'request', command: 'continue' })
  }
  return () => taken
}

/** The refusal details of a run whose two declared stops did not bind in their own file. */
const BOTH_STOPS_UNBOUND = {
  reason: 'breakpoint-unbound',
  sideEffects: 'none',
  stops: [
    { index: 0, path: 'crates/types/src/levenshtein.rs', line: 18 },
    { index: 1, path: 'crates/types/src/levenshtein.rs', line: 5 },
  ],
}

/** The refusal details of a run whose stop 0 (line 18) did not bind. */
const STOP_ZERO_UNBOUND = {
  reason: 'breakpoint-unbound',
  sideEffects: 'none',
  stops: [{ index: 0, path: 'crates/types/src/levenshtein.rs', line: 18 }],
}

// protects=a continue Codebook asks for after the learner resumed the declared stop in Run and Debug is refused as STALE_PAUSE and reaches lldb-dap never, also when lldb-dap acknowledged the learner's continue without a `continued` event, which DAP allows; the adapter sees the learner's request itself (review pass 2, the continue sent on a view of the pause that lags the debugger: codex-structured-p2 P1-4, outside voice 3, red team 5); fails_when=the pause Codebook may resume is taken from lldb-dap's events only, so the learner's request leaves it current and Codebook resumes a running test or a newer pause; no_claim=whether the real lldb-dap sends `continued` for a `continue` request
test('a continue of a declared stop the learner resumed in the editor is refused when the debugger sent no continued event', async () => {
  // Arrange
  const harness = await launchHarness()
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)
  const dap = dapOf(harness)
  harness.sendFromLearner(LEARNER_CONTINUE)

  // Act
  const failure = await harness.debug
    .continuePause(harness.heard.declared[0]!.identity)
    .catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'STALE_PAUSE')
  assert.equal(continuesSent(dap), 1)
  assert.equal(harness.heard.resumed, 1)
  assert.deepEqual(harness.heard.failed, [])
})

// protects=Codebook's continue is judged where it reaches lldb-dap: when the editor delivers it after the learner's own continue and a newer pause (the learner's breakpoint) already reached the adapter, the adapter answers it with an error and sends nothing, so the newer pause stays the learner's and the chat gets STALE_PAUSE (review pass 2: codex-structured-p2 P1-4, held forwarding step as its probe proposes); fails_when=the adapter forwards Codebook's continue without comparing the pause it names with the debugger's current one; no_claim=how long a real editor takes to deliver a customRequest
test('a continue of Codebook that reaches the debugger after the learner resumed and the test paused again resumes nothing', async () => {
  // Arrange
  const heldContinues: Array<() => void> = []
  const harness = await launchHarness(
    {},
    {
      editorDelivery: (request, deliver) => {
        if (request.command === 'continue') heldContinues.push(deliver)
        else deliver()
      },
    },
  )
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)
  const dap = dapOf(harness)
  const continuing = harness.debug
    .continuePause(harness.heard.declared[0]!.identity)
    .catch((error: unknown) => error)
  await waitUntil(
    () => heldContinues.length === 1,
    "Codebook's continue is on its way",
    2_000,
  )
  harness.sendFromLearner(LEARNER_CONTINUE)
  await hitLearnerBreakpoint(harness)

  // Act
  heldContinues[0]!()
  const failure = await continuing

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'STALE_PAUSE')
  assert.equal(continuesSent(dap), 1)
  assert.equal(
    harness.heard.learner[0]?.reason,
    'Paused at a breakpoint that is not a stop of this run.',
  )
  assert.deepEqual(harness.heard.failed, [])
})

// protects=a continue lldb-dap has not acknowledged yet is settled by the test reaching its next stop: the run is not failed as pause-failed and the next declared stop is captured, since the test plainly resumed (review pass 2, codex-structured-p2 P1-5); fails_when=only the `continue` response settles the request within its bound, so a healthy run that resumed and paused again is ended; no_claim=the real 10 s bound
test('a continue whose answer is still pending when the test reaches the next declared stop does not fail the run', async () => {
  // Arrange
  const harness = await launchHarness()
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)
  const dap = dapOf(harness)
  const continuesTaken = takeContinueWithoutAnswer(dap)
  const continuing = harness.debug
    .continuePause(harness.heard.declared[0]!.identity)
    .catch((error: unknown) => error)
  await waitUntil(
    () => continuesTaken() === 1,
    'the continue reached the debugger',
    2_000,
  )

  // Act
  await hitStop(harness, STOPS[1]!)
  const outcome = await continuing

  // Assert
  assert.equal(outcome, undefined)
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(
    harness.heard.declared.map((declared) => declared.capture.stopIndex),
    [0, 1],
  )
})

// protects=the launch gate waits for every `setBreakpoints` answer before it decides: a learner removal of stop 0's breakpoint whose request is still unanswered when the editor sends configurationDone refuses the run as breakpoint-unbound once its answer arrives, and configurationDone never reaches lldb-dap (review pass 2: codex-structured-p2 P1-6, outside voice 4); fails_when=the gate judges the answers already in when configurationDone arrives, so the old verified line releases a test whose stop is gone; no_claim=how a real editor orders a removal and configurationDone
test('a declared stop the learner removed while its removal is unanswered at configurationDone refuses the run', async () => {
  // Arrange
  const heldAnswers: Array<() => void> = []
  let removeStopZeroBreakpoint = (): void => undefined
  const harness = await launchHarness(
    {
      onLaunch: (dap): void => {
        const answer = dap.writeStdin.bind(dap)
        let setBreakpointsSeen = 0
        dap.writeStdin = (frame: Buffer): void => {
          if (commandOf(frame) !== 'setBreakpoints') {
            answer(frame)
            return
          }
          setBreakpointsSeen += 1
          // The first answer comes at once; the learner then removes stop 0, and that removal's answer waits.
          if (setBreakpointsSeen > 1) {
            heldAnswers.push(() => answer(frame))
            return
          }
          answer(frame)
          removeStopZeroBreakpoint()
        }
      },
    },
    {
      editorDelivery: (request, deliver) => {
        deliver()
        // The removal is answered only once configurationDone reached the adapter.
        if (request.command === 'configurationDone')
          for (const release of heldAnswers.splice(0)) release()
      },
    },
  )
  removeStopZeroBreakpoint = (): void => {
    const stopZero = harness
      .breakpoints()
      .find((breakpoint) => breakpoint.location.range.start.line === 17)
    assert.ok(stopZero, 'stop 0 has no breakpoint')
    harness.editor.debug.removeBreakpoints([stopZero])
  }

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(plain(failure.details), STOP_ZERO_UNBOUND)
  assert.equal(dapOf(harness).commands().includes('configurationDone'), false)
})

// protects=a breakpoint the debugger verified on the declared line of a same-named file elsewhere (many crates hold a `lib.rs` or `mod.rs`) does not bind the stop: the answer's own `source.path` must name the stop's file, so the run is refused before the test runs (review pass 2, outside voice 5); fails_when=the gate takes the answer by the request's position and line alone; no_claim=when the real LLDB binds a file:line request in another file
test('a stop the debugger verified in a same-named file elsewhere refuses the run', async () => {
  // Arrange
  const harness = await launchHarness({
    onLaunch: (dap): void => {
      const writeRaw = dap.writeRaw.bind(dap)
      // Every setBreakpoints answer names the same-named file of another crate.
      dap.writeRaw = (chunk: Buffer): void => {
        const text = chunk.toString('utf8')
        const message = JSON.parse(
          text.slice(text.indexOf('\r\n\r\n') + 4),
        ) as DebugProtocol.SetBreakpointsResponse
        if (
          message.type !== 'response' ||
          message.command !== 'setBreakpoints'
        ) {
          writeRaw(chunk)
          return
        }
        for (const breakpoint of message.body.breakpoints)
          breakpoint.source = { path: SAME_NAMED_FILE_ELSEWHERE }
        const body = Buffer.from(JSON.stringify(message), 'utf8')
        writeRaw(
          Buffer.concat([
            Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8'),
            body,
          ]),
        )
      }
    },
  })

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(plain(failure.details), BOTH_STOPS_UNBOUND)
  assert.equal(dapOf(harness).commands().includes('configurationDone'), false)
})

// protects=a breakpoint request of the learner for the stops' file under another spelling (a symlinked folder, /tmp against /private/tmp) belongs to the learner and changes nothing of Codebook's stops: they stay bound and the test is released (review pass 2, specialist testing 5); fails_when=the gate canonicalizes the request path, so the learner's answer, which lacks the declared lines, unbinds every stop of the file; no_claim=how the real lldb-dap keys breakpoints of two spellings
test('a learner breakpoint request for the stop file under another spelling leaves the stops bound', async () => {
  // Arrange
  const harness = await launchHarness(
    {},
    {
      learnerBreakpointsAtStart: [{ path: STOP_FILE_OTHER_SPELLING, line: 3 }],
      canonicalizePath: async (path) => path.replace('/alias/', '/repo/'),
    },
  )

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.equal(failure, undefined)
  await waitUntil(
    () => dapOf(harness).commands().includes('configurationDone'),
    'the test was released',
    2_000,
  )
})

/** The gate's view of the two declared stops: lines 18 and 5 of {@link STOP_FILE}. */
const GATE_STOPS: LldbGateStop[] = [
  { index: 0, realPath: STOP_FILE, line: 18 },
  { index: 1, realPath: STOP_FILE, line: 5 },
]

/** One request of the editor, as the adapter receives it. */
function editorRequest(
  seq: number,
  command: string,
  args?: unknown,
): DebugProtocol.Request {
  return { seq, type: 'request', command, arguments: args }
}

/** One answer of `lldb-dap`. */
function dapResponse(
  requestSeq: number,
  command: string,
  success = true,
  body?: unknown,
): DebugProtocol.Response {
  return {
    seq: 0,
    type: 'response',
    request_seq: requestSeq,
    command,
    success,
    ...(body === undefined ? {} : { body }),
  }
}

/** One event of `lldb-dap`. */
function dapEvent(event: string, body?: unknown): DebugProtocol.Event {
  return { seq: 0, type: 'event', event, body }
}

/** Codebook's `continue` of the pause at `generation` on thread 1, as its `customRequest` reaches the adapter. */
function codebookContinue(
  seq: number,
  generation: number,
  requestId = 70,
): DebugProtocol.Request {
  return editorRequest(seq, 'continue', {
    threadId: 1,
    codebookContinue: { generation, requestId },
  })
}

/**
 * A gate whose two stops were bound by the editor's first `setBreakpoints` (ids 1 and 2) and whose test paused at stop 0 on thread 1: generation 1.
 * @param isCodebookContinueLive - Whether Codebook still waits for its `continue`; always by default.
 */
function gatePausedAtStopZero(
  isCodebookContinueLive: (requestId: number) => boolean = () => true,
): LldbSessionGate {
  const gate = new LldbSessionGate(GATE_STOPS, isCodebookContinueLive)
  gate.admitRequest(
    editorRequest(1, 'setBreakpoints', {
      source: { path: STOP_FILE },
      breakpoints: [{ line: 18 }, { line: 5 }],
    }),
  )
  gate.observe(
    dapResponse(1, 'setBreakpoints', true, {
      breakpoints: [
        { id: 1, verified: true, line: 18, source: { path: STOP_FILE } },
        { id: 2, verified: true, line: 5, source: { path: STOP_FILE } },
      ],
    }),
  )
  gate.observe(
    dapEvent('stopped', {
      reason: 'breakpoint',
      threadId: 1,
      hitBreakpointIds: [1],
    }),
  )
  return gate
}

/** The admission kind a request gets, and the notices, as plain data. */
function admissionOf(gate: LldbSessionGate, request: DebugProtocol.Request) {
  const { admission, notices } = gate.admitRequest(request)
  return { kind: admission.kind, notices: plain(notices) }
}

/** The outcome the adapter gives a refused Codebook continue of request 70. */
const REFUSED_CODEBOOK_CONTINUE = {
  kind: 'refuse',
  notices: [{ kind: 'continue-settled', requestId: 70, outcome: 'refused' }],
}

for (const command of [
  'continue',
  'next',
  'stepIn',
  'stepOut',
  'stepBack',
  'reverseContinue',
  'goto',
  'restartFrame',
])
  // protects=a request of the learner that resumes or moves the test (Run and Debug's Continue, Step, Go To, Restart Frame) takes the pause from Codebook the moment the adapter forwards it, and the run reads resumed once lldb-dap accepts it, with or without a `continued` event (review pass 2: codex-structured-p2 P1-4, red team 5; Codex sketch review, questions 1 and 4); fails_when=that command is missing from the requests that move execution, so Codebook's continue still reaches lldb-dap after it; no_claim=how the real lldb-dap answers each command
  test(`the learner's ${command} request leaves Codebook no pause to resume`, () => {
    // Arrange
    const gate = gatePausedAtStopZero()
    const moving = editorRequest(50, command, { threadId: 1 })

    // Act
    const learnerAdmission = admissionOf(gate, moving)
    const whileOutstanding = admissionOf(gate, codebookContinue(51, 1))
    const accepted = plain(gate.observe(dapResponse(50, command)))

    // Assert
    assert.deepEqual(learnerAdmission, { kind: 'forward', notices: [] })
    assert.deepEqual(whileOutstanding, REFUSED_CODEBOOK_CONTINUE)
    assert.deepEqual(accepted, [{ kind: 'resumed' }])
  })

for (const command of ['stepInTargets', 'pause', 'setVariable', 'threads'])
  // protects=a request that reads or changes values without moving the test (step-in targets, pause, set variable, threads) leaves the pause Codebook's, so its continue still goes on, stripped of Codebook's argument (Codex sketch review, question 1); fails_when=every request reserves the pause; no_claim=lldb-dap's own handling of the request
  test(`the learner's ${command} request leaves the pause Codebook's to resume`, () => {
    // Arrange
    const gate = gatePausedAtStopZero()
    gate.admitRequest(editorRequest(50, command, { threadId: 1 }))

    // Act
    const { admission } = gate.admitRequest(codebookContinue(51, 1))

    // Assert
    assert.equal(admission.kind, 'forward')
    assert.deepEqual(
      admission.kind === 'forward' ? plain(admission.request.arguments) : {},
      { threadId: 1 },
    )
  })

for (const event of ['continued', 'exited', 'terminated'])
  // protects=a `continued`, `exited` or `terminated` event of lldb-dap ends the pause Codebook may resume (review pass 2, the continue sent on a view of the pause that lags the debugger); fails_when=the event leaves the pause current in the adapter; no_claim=which events the real lldb-dap sends
  test(`a ${event} event leaves Codebook no pause to resume`, () => {
    // Arrange
    const gate = gatePausedAtStopZero()
    gate.observe(dapEvent(event, { threadId: 1, allThreadsContinued: true }))

    // Act
    const admission = admissionOf(gate, codebookContinue(51, 1))

    // Assert
    assert.deepEqual(admission, REFUSED_CODEBOOK_CONTINUE)
  })

// protects=a step of the learner that lldb-dap refuses leaves the test where it was: the pause stays published and Codebook may resume it again, instead of the run reading running while the test sits paused (Codex sketch review, question 4); fails_when=a moving request ends the pause when it is forwarded rather than when lldb-dap accepts it; no_claim=when the real lldb-dap refuses a step
test('a step of the learner the debugger refuses leaves the pause Codebook can resume', () => {
  // Arrange
  const gate = gatePausedAtStopZero()
  gate.admitRequest(editorRequest(50, 'next', { threadId: 1 }))

  // Act
  const refusedStep = plain(gate.observe(dapResponse(50, 'next', false)))
  const admission = admissionOf(gate, codebookContinue(51, 1))

  // Assert
  assert.deepEqual(refusedStep, [])
  assert.deepEqual(admission, { kind: 'forward', notices: [] })
})

// protects=a command the learner runs in the Debug Console at a pause (an `evaluate` in the REPL context, which can be `process continue`, `thread step-over` or any alias) makes the pause the learner's: Codebook is told, and its continue is refused, while a hover or watch evaluation changes nothing (Codex sketch review, question 1); fails_when=REPL evaluations are forwarded like any other request; no_claim=which commands move the test
test('a Debug Console command at a pause makes it the learner pause', () => {
  // Arrange
  const gate = gatePausedAtStopZero()
  const hover = editorRequest(49, 'evaluate', {
    expression: 'typo',
    context: 'hover',
  })
  const debugConsole = editorRequest(50, 'evaluate', {
    expression: 'thread step-over',
    context: 'repl',
  })

  // Act
  const hoverAdmission = admissionOf(gate, hover)
  const consoleAdmission = admissionOf(gate, debugConsole)
  const admission = admissionOf(gate, codebookContinue(51, 1))

  // Assert
  assert.deepEqual(hoverAdmission, { kind: 'forward', notices: [] })
  assert.deepEqual(consoleAdmission, {
    kind: 'forward',
    notices: [{ kind: 'taken', generation: 1 }],
  })
  assert.deepEqual(admission, REFUSED_CODEBOOK_CONTINUE)
})

// protects=a `disconnect` of the editor (also a detach that leaves the test running) ends the session for the gate: Codebook's continue is refused and a held configurationDone is answered as ended, so no test starts in a closing session (Codex sketch review, question 1); fails_when=disconnect and terminate pass the gate like other requests; no_claim=lldb-dap's own disconnect handling
test('a disconnect of the editor leaves no pause to resume and starts no test', () => {
  // Arrange
  const gate = gatePausedAtStopZero()

  // Act
  gate.admitRequest(
    editorRequest(50, 'disconnect', { terminateDebuggee: false }),
  )

  // Assert
  assert.deepEqual(
    admissionOf(gate, codebookContinue(51, 1)),
    REFUSED_CODEBOOK_CONTINUE,
  )
  assert.deepEqual(plain(gate.launchVerdict()), { kind: 'ended' })
})

// protects=a stop lldb-dap reports on another thread while the test is paused (each thread of one process stop comes in its own `stopped` event, and one continue resumes every thread) is shared: the gate says so, and Codebook may resume neither the new pause nor the older one (Codex sketch review, question 4); fails_when=the newest `stopped` event alone decides which pause Codebook may resume; no_claim=how many threads the real lldb-dap reports per stop
test('a stop on another thread while the test is paused is shared and Codebook resumes none of it', () => {
  // Arrange
  const gate = gatePausedAtStopZero()

  // Act
  const notices = plain(
    gate.observe(
      dapEvent('stopped', {
        reason: 'breakpoint',
        threadId: 2,
        hitBreakpointIds: [2],
      }),
    ),
  )
  const olderPause = admissionOf(gate, codebookContinue(51, 1))
  const newerPause = admissionOf(
    gate,
    editorRequest(52, 'continue', {
      threadId: 2,
      codebookContinue: { generation: 2, requestId: 71 },
    }),
  )

  // Assert
  assert.deepEqual(notices, [
    {
      kind: 'paused',
      generation: 2,
      threadId: 2,
      reason: 'breakpoint',
      hitStops: [1],
      hitsOtherBreakpoint: false,
      sharedStop: true,
      reachedBy: 'run',
    },
  ])
  assert.deepEqual(olderPause, REFUSED_CODEBOOK_CONTINUE)
  assert.equal(newerPause.kind, 'refuse')
})

// protects=Codebook's continue is settled by a new stop of the thread it resumed (the thread ran and stopped again) and not by a stop of another thread, which can belong to the old process stop (review pass 2, codex-structured-p2 P1-5; Codex sketch review, question 5); fails_when=any later `stopped` settles the continue as resumed; no_claim=the real order of lldb-dap's events
test('a continue of Codebook is settled by a new stop of its own thread only', () => {
  // Arrange
  const gate = gatePausedAtStopZero()
  gate.admitRequest(codebookContinue(51, 1))

  // Act
  const otherThread = plain(
    gate.observe(dapEvent('stopped', { reason: 'signal', threadId: 2 })),
  )
  const ownThread = plain(
    gate.observe(
      dapEvent('stopped', {
        reason: 'breakpoint',
        threadId: 1,
        hitBreakpointIds: [2],
      }),
    ),
  )

  // Assert
  assert.deepEqual(
    otherThread.filter((notice) => notice.kind === 'continue-settled'),
    [],
  )
  assert.deepEqual(
    ownThread.filter((notice) => notice.kind === 'continue-settled'),
    [{ kind: 'continue-settled', requestId: 70, outcome: 'resumed' }],
  )
})

// protects=a continue Codebook gave up (its bound passed, the run ended) is refused when the editor delivers it late, so it never resumes a test whose run already failed (Codex sketch review, question 5); fails_when=the adapter forwards a Codebook continue without asking whether Codebook still waits for it; no_claim=how late a real editor delivers a request
test('a continue Codebook gave up is refused when it arrives late', () => {
  // Arrange
  const gate = gatePausedAtStopZero(() => false)

  // Act
  const admission = admissionOf(gate, codebookContinue(51, 1))

  // Assert
  assert.deepEqual(admission, REFUSED_CODEBOOK_CONTINUE)
})

// protects=once Codebook's breakpoint of a stop is gone from lldb-dap (Codebook's disarm, the learner's removal), a breakpoint the learner later sets on that line is the learner's: its hit names no stop, so Codebook never captures or resumes it (Codex sketch review, question 6); fails_when=each later answer on the declared line adds its id to the stop; no_claim=when the learner sets that breakpoint
test('a learner breakpoint set on a stop line after the stop was disarmed is no stop of the run', () => {
  // Arrange
  const gate = gatePausedAtStopZero()
  gate.admitRequest(
    editorRequest(2, 'setBreakpoints', {
      source: { path: STOP_FILE },
      breakpoints: [{ line: 5 }],
    }),
  )
  const disarmed = plain(
    gate.observe(
      dapResponse(2, 'setBreakpoints', true, {
        breakpoints: [{ id: 2, verified: true, line: 5 }],
      }),
    ),
  )
  gate.admitRequest(
    editorRequest(3, 'setBreakpoints', {
      source: { path: STOP_FILE },
      breakpoints: [{ line: 5 }, { line: 18 }],
    }),
  )
  gate.observe(
    dapResponse(3, 'setBreakpoints', true, {
      breakpoints: [
        { id: 2, verified: true, line: 5 },
        { id: 9, verified: true, line: 18 },
      ],
    }),
  )

  // Act
  const notices = plain(
    gate.observe(
      dapEvent('stopped', {
        reason: 'breakpoint',
        threadId: 1,
        hitBreakpointIds: [9],
      }),
    ),
  )

  // Assert
  assert.deepEqual(disarmed, [{ kind: 'stop-withdrawn', stopIndex: 0 }])
  assert.deepEqual(
    notices.map((notice: LldbGateNotice) =>
      notice.kind === 'paused'
        ? { hitStops: notice.hitStops, other: notice.hitsOtherBreakpoint }
        : notice.kind,
    ),
    [{ hitStops: [], other: true }],
  )
})

// protects=a learner's conditional breakpoint on a declared line is not Codebook's plain one: once Codebook's breakpoint is gone, a verified answer for the conditional one does not bind the stop, since its condition may never fire (Codex sketch review, question 2); fails_when=any request entry on the stop's line binds it; no_claim=how the editor shows a conditional breakpoint
test('a conditional learner breakpoint on a declared line does not bind the stop', () => {
  // Arrange
  const gate = new LldbSessionGate([GATE_STOPS[0]!], () => true)
  gate.admitRequest(
    editorRequest(1, 'setBreakpoints', {
      source: { path: STOP_FILE },
      breakpoints: [{ line: 18, condition: 'typo.len() > 99' }],
    }),
  )
  gate.observe(
    dapResponse(1, 'setBreakpoints', true, {
      breakpoints: [
        { id: 4, verified: true, line: 18, source: { path: STOP_FILE } },
      ],
    }),
  )

  // Act
  const verdict = plain(gate.launchVerdict())

  // Assert
  assert.deepEqual(verdict, { kind: 'unbound', stops: [{ index: 0 }] })
})

// protects=a `setBreakpoints` of a declared stop's file that lldb-dap answers with an error leaves the stop unbound, so the test is not released on the answer before it (review pass 2, the launch gate decided on breakpoint traffic that is still moving); fails_when=an error answer is skipped and the earlier binding stays; no_claim=when the real lldb-dap answers with an error
test('an error answer for a declared stop file leaves its stops unbound', () => {
  // Arrange
  const gate = gatePausedAtStopZero()
  gate.admitRequest(
    editorRequest(2, 'setBreakpoints', {
      source: { path: STOP_FILE },
      breakpoints: [{ line: 18 }, { line: 5 }],
    }),
  )

  // Act
  gate.observe(dapResponse(2, 'setBreakpoints', false))
  const verdict = plain(gate.launchVerdict())

  // Assert
  assert.deepEqual(verdict, {
    kind: 'unbound',
    stops: [{ index: 0 }, { index: 1 }],
  })
})

// protects=a breakpoint lldb-dap reports under another spelling of the stop's own file (a symlinked folder) binds the stop, since the file system names one file, while a same-named file elsewhere does not (review pass 2, outside voice 5; Codex sketch review, question 2: identity by device and inode, no case folding); fails_when=the answer's path is compared as text, or a path that cannot be read counts as the stop's file; no_claim=how the real LLDB spells a path in its answer
test('a breakpoint reported under another spelling of the stop file binds the stop', async () => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-gate-'))
  try {
    const crate = join(await realpath(folder), 'crate')
    await mkdir(join(crate, 'src'), { recursive: true })
    await writeFile(join(crate, 'src', 'lib.rs'), 'fn main() {}\n')
    await symlink(crate, join(folder, 'alias'))
    const realPath = join(crate, 'src', 'lib.rs')
    const gate = new LldbSessionGate(
      [{ index: 0, realPath, line: 1 }],
      () => true,
    )
    gate.admitRequest(
      editorRequest(1, 'setBreakpoints', {
        source: { path: realPath },
        breakpoints: [{ line: 1 }],
      }),
    )

    // Act
    gate.observe(
      dapResponse(1, 'setBreakpoints', true, {
        breakpoints: [
          {
            id: 1,
            verified: true,
            line: 1,
            source: { path: join(folder, 'alias', 'src', 'lib.rs') },
          },
        ],
      }),
    )
    const verdict = plain(gate.launchVerdict())

    // Assert
    assert.deepEqual(verdict, { kind: 'released' })
  } finally {
    await removeTestFolder(folder)
  }
})

// Value: protects=LldbSessionGate strips CODEBOOK_SCOPE_FRAME_ARGUMENT when forwarding matching top-level scope reads, refuses with wasScopeReadFrameChanged=true after another frame's `scopes` or a missing/non-integer `frameId`, and refuses with wasScopeReadFrameChanged=false once the pause ended or moved to a new generation (Cycle 0177 Task 1); fails_when=the internal argument leaks to lldb-dap, a non-integer frameId keeps the previous frame active, or a frame-change marker leaks across pause generations; seam=direct LldbSessionGate state machine; no_claim=how lldb-dap itself handles scopes
test('LldbSessionGate guards tagged scope reads by active scopes frameId and resets across pause generations', () => {
  // Arrange
  const gate = gatePausedAtStopZero()
  const taggedRead = (
    seq: number,
    generation: number,
    frameId: number,
    readId: number,
  ) =>
    editorRequest(seq, 'variables', {
      variablesReference: 1,
      [CODEBOOK_SCOPE_FRAME_ARGUMENT]: { generation, frameId, readId },
    })

  // Act & Assert 1: before any `scopes` at generation 1, a tagged read is refused as frame-changed.
  const beforeScopes = gate.admitRequest(taggedRead(10, 1, 1, 1)).admission
  assert.equal(beforeScopes.kind, 'refuse')
  assert.equal(gate.wasScopeReadFrameChanged(1, 1), true)

  // Act & Assert 2: matching `scopes(1)` lets tagged read through with internal argument stripped.
  const scopesOne = gate.admitRequest(
    editorRequest(11, 'scopes', { frameId: 1 }),
  ).admission
  assert.equal(scopesOne.kind, 'forward')
  const matching = gate.admitRequest(taggedRead(12, 1, 1, 2)).admission
  assert.deepEqual(matching, {
    kind: 'forward',
    request: {
      seq: 12,
      type: 'request',
      command: 'variables',
      arguments: { variablesReference: 1 },
    },
  })
  assert.equal(gate.wasScopeReadFrameChanged(1, 2), false)

  // Act & Assert 3: intervening `scopes(2)` refuses tagged read for frame 1 and records readId 3.
  gate.admitRequest(editorRequest(13, 'scopes', { frameId: 2 }))
  const afterOtherFrame = gate.admitRequest(taggedRead(14, 1, 1, 3)).admission
  assert.equal(afterOtherFrame.kind, 'refuse')
  assert.equal(gate.wasScopeReadFrameChanged(1, 3), true)

  // Act & Assert 4: malformed `scopes` (missing/non-integer frameId) clears active frame fail-closed.
  gate.admitRequest(editorRequest(15, 'scopes', { frameId: 1 }))
  gate.admitRequest(editorRequest(16, 'scopes', { frameId: 1.5 }))
  const afterMalformedScopes = gate.admitRequest(
    taggedRead(17, 1, 1, 4),
  ).admission
  assert.equal(afterMalformedScopes.kind, 'refuse')
  assert.equal(gate.wasScopeReadFrameChanged(1, 4), true)

  // Act & Assert 5: after the pause ends (`continued`), stale tagged read is refused with wasScopeReadFrameChanged=false.
  gate.observe(
    dapEvent('continued', { threadId: 1, allThreadsContinued: true }),
  )
  const afterResume = gate.admitRequest(taggedRead(18, 1, 1, 5)).admission
  assert.equal(afterResume.kind, 'refuse')
  assert.equal(gate.wasScopeReadFrameChanged(1, 5), false)
  assert.equal(gate.wasScopeReadFrameChanged(1, 3), false)

  // Act & Assert 6: a new pause (generation 2) starts with a clean activeScopesFrameId and empty frameChangedScopeReads.
  gate.observe(
    dapEvent('stopped', {
      reason: 'breakpoint',
      threadId: 1,
      hitBreakpointIds: [1],
    }),
  )
  const genTwoBeforeScopes = gate.admitRequest(
    taggedRead(19, 2, 1, 6),
  ).admission
  assert.equal(genTwoBeforeScopes.kind, 'refuse')
  assert.equal(gate.wasScopeReadFrameChanged(2, 6), true)
  assert.equal(gate.wasScopeReadFrameChanged(1, 3), false)
})
