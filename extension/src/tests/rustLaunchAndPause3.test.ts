import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import type { StudyError } from '../errors'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestCapture } from '../rustTestRuntimeTypes'
import { LldbSessionGate } from '../utils/lldbSessionGate'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor, type FakeDapScript } from './utils/fakeLldbDap'
import { removeTestFolder } from './utils/removeTestFolder'

/** The file both declared stops lie in (paths are canonical as given: the debugger's canonicalizer is the identity here unless a test names its own). */
const STOP_FILE = '/repo/crates/types/src/levenshtein.rs'

/** Another file of the workspace where the learner keeps a breakpoint on line 18, the line of stop 0: Codebook canonicalizes its path while it attributes a hit of stop 0. */
const LEARNER_FILE = '/repo/crates/types/src/lib.rs'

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
  ended: Array<number | null>
  failed: StudyError[]
}

/**
 * A fake editor whose requests reach the real adapter host and the real debugger, with every process already gone; the learner's own requests reach the adapter directly.
 * @param script - How the fake `lldb-dap` behaves.
 * @param options.canonicalizePath - The debugger's canonicalizer; the identity by default.
 */
async function launchHarness(
  script: FakeDapScript = {},
  options: {
    canonicalizePath?: (path: string) => Promise<string | undefined>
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
      canonicalizePath: options.canonicalizePath ?? (async (path) => path),
      launchTimeoutMs: 5_000,
      continueAckTimeoutMs: 2_000,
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
    onEnded: (exitCode) => heard.ended.push(exitCode),
    onFailed: (error) => heard.failed.push(error),
  }
  /** Sends a request of the learner (Run and Debug's Continue, a Debug Console command) straight to the adapter. */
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

/** How many requests of one command reached the fake `lldb-dap`. */
function sentCount(dap: FakeDap, command: string): number {
  return dap.commands().filter((sent) => sent === command).length
}

/** The learner's Continue in Run and Debug, as the editor sends it. */
const LEARNER_CONTINUE: DebugProtocol.Request = {
  seq: 900,
  type: 'request',
  command: 'continue',
  arguments: { threadId: 1 },
}

/** The learner's second Continue, from a later pause. */
const LEARNER_SECOND_CONTINUE: DebugProtocol.Request = {
  seq: 901,
  type: 'request',
  command: 'continue',
  arguments: { threadId: 1 },
}

/** A command the learner types in the Debug Console that resumes the test, as the editor sends it. */
const DEBUG_CONSOLE_PROCESS_CONTINUE: DebugProtocol.Request = {
  seq: 902,
  type: 'request',
  command: 'evaluate',
  arguments: { expression: 'process continue', context: 'repl', frameId: 1 },
}

/** The reason of a pause at a breakpoint of the learner that is no stop of the run. */
const NOT_A_STOP = 'Paused at a breakpoint that is not a stop of this run.'

/** Pauses the test at a declared stop's line, naming that stop's breakpoint, without waiting for anything. */
function pauseAtStop(dap: FakeDap, stop: CheckedRustStop): void {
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
}

/**
 * Pauses the test at a breakpoint of the learner that is no stop of the run and waits until the debugger handled it: its pause is published, or the run failed first. Pauses are handled in order, so every earlier pause was handled by then.
 */
async function pauseAtLearnerBreakpoint(harness: Harness): Promise<void> {
  const before = harness.heard.learner.length
  dapOf(harness).stop(
    { path: STOP_FILE, line: 3, column: 5, name: 'closest_match' },
    'breakpoint',
    [999],
  )
  await waitUntil(
    () =>
      harness.heard.learner.length > before || harness.heard.failed.length > 0,
    'the learner pause was handled',
    2_000,
  )
}

/** The test reports its exit with code 0 and the session ends. */
function testExits(dap: FakeDap): void {
  dap.event('exited', { exitCode: 0 })
  dap.event('terminated')
}

/**
 * A canonicalizer that holds its first call for one path until `release`, as a slow file-system read does while Codebook attributes a pause; every other call answers at once with the path.
 * @param heldPath - The path whose first canonicalization waits.
 */
function holdFirstCanonicalization(heldPath: string) {
  let releaseHeld: (() => void) | undefined
  let isHolding = false
  return {
    canonicalizePath: async (path: string): Promise<string> => {
      if (path === heldPath && !isHolding && !releaseHeld) {
        isHolding = true
        await new Promise<void>((resolve) => {
          releaseHeld = resolve
        })
      }
      return path
    },
    isHolding: (): boolean => isHolding,
    release: (): void => {
      isHolding = false
      releaseHeld?.()
    },
  }
}

/**
 * Makes the fake `lldb-dap` answer every `stackTrace` after the first `continue` with its error for a running process, as the real debugger does for a thread that runs (the test using it reads no stack of a later pause).
 * @returns The `onLaunch` hook of a {@link FakeDapScript}.
 */
function refusesStackTraceAfterContinue(): NonNullable<
  FakeDapScript['onLaunch']
> {
  return (dap): void => {
    let isTestRunning = false
    const answer = dap.writeStdin.bind(dap)
    dap.writeStdin = (frame: Buffer): void => {
      const request = requestOf(frame)
      if (request.command === 'continue') isTestRunning = true
      if (request.command !== 'stackTrace' || !isTestRunning) {
        answer(frame)
        return
      }
      dap.requests.push(request)
      dap.send({
        type: 'response',
        request_seq: request.seq,
        command: 'stackTrace',
        success: false,
        message: 'Process is running.',
      })
    }
  }
}

/** How a test answers the request {@link holdsFirstRequest} holds. */
type HeldRequest = {
  /** Whether the request reached the fake and waits. */
  isHeld(): boolean
  /** Answers it as the fake `lldb-dap` does at this moment. */
  answer(): void
  /** Answers it with the error of a thread that is no longer stopped there. */
  answerWithError(): void
}

/**
 * Makes the fake `lldb-dap` take the first request of one command and answer it only when the test says so, as a debugger busy with a slow read does.
 * @param command - The command whose first request waits.
 * @param onHeld - Receives the handle of the held request once the launch reached the fake.
 * @returns The `onLaunch` hook of a {@link FakeDapScript}.
 */
function holdsFirstRequest(
  command: string,
  onHeld: (held: HeldRequest) => void,
): NonNullable<FakeDapScript['onLaunch']> {
  return (dap): void => {
    let heldFrame: Buffer | undefined
    const answer = dap.writeStdin.bind(dap)
    dap.writeStdin = (frame: Buffer): void => {
      if (requestOf(frame).command !== command || heldFrame) {
        answer(frame)
        return
      }
      heldFrame = frame
    }
    onHeld({
      isHeld: () => heldFrame !== undefined,
      answer: () => {
        assert.ok(heldFrame, `no ${command} was held`)
        answer(heldFrame)
      },
      answerWithError: () => {
        assert.ok(heldFrame, `no ${command} was held`)
        const request = requestOf(heldFrame)
        dap.requests.push(request)
        dap.send({
          type: 'response',
          request_seq: request.seq,
          command,
          success: false,
          message: 'The thread is not stopped at that frame any more.',
        })
      },
    })
  }
}

// protects=a declared stop's pause the learner continues in Run and Debug while it still waits in Codebook's pause queue is dropped: Codebook asks the adapter's gate whether that pause is still the current one before it reads anything, so it asks the running test for no stack and publishes nothing, and the run ends healthy at the test's exit (review pass 3: codex-structured-p3 P1-1, outside voice 3, adversarial native c 2); fails_when=the handler reads and publishes a pause that is queued when the learner resumes it, because only a capture already under way is invalidated by the resume; no_claim=how long a real pause waits in the queue
test('a pause the learner continues before Codebook reads it publishes nothing and the run ends healthy', async () => {
  // Arrange
  const harness = await launchHarness()
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  pauseAtStop(dap, STOPS[0]!)
  harness.sendFromLearner(LEARNER_CONTINUE)
  await pauseAtLearnerBreakpoint(harness)
  harness.sendFromLearner(LEARNER_SECOND_CONTINUE)
  testExits(dap)

  // Assert
  assert.deepEqual(harness.heard.declared, [])
  assert.deepEqual(
    harness.heard.learner.map((pause) => pause.reason),
    [NOT_A_STOP],
  )
  assert.equal(sentCount(dap, 'stackTrace'), 0)
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(harness.heard.ended, [0])
})

// protects=a declared stop's pause the learner continues while Codebook still attributes it (a canonicalization of the learner's breakpoints is pending) is not read from the running test: the debugger would refuse that stackTrace, and the refusal must not fail a healthy run as pause-failed (review pass 3: codex-structured-p3 P1-1, outside voice 3); fails_when=the pause is not checked against the adapter's current pause after its attribution, so the handler reads a running test and fails the run; no_claim=the real debugger's refusal text
test('a pause the learner continues while Codebook attributes it is not read from the running test and fails nothing', async () => {
  // Arrange
  const canonicalizer = holdFirstCanonicalization(LEARNER_FILE)
  const harness = await launchHarness(
    { onLaunch: refusesStackTraceAfterContinue() },
    { canonicalizePath: canonicalizer.canonicalizePath },
  )
  await launchOf(harness)
  harness.addLearnerBreakpoint(LEARNER_FILE, 18)
  const dap = dapOf(harness)
  pauseAtStop(dap, STOPS[0]!)
  await waitUntil(
    () => canonicalizer.isHolding(),
    'Codebook attributes the pause',
    2_000,
  )
  harness.sendFromLearner(LEARNER_CONTINUE)

  // Act
  canonicalizer.release()
  await pauseAtLearnerBreakpoint(harness)

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(harness.heard.declared, [])
  assert.equal(sentCount(dap, 'stackTrace'), 0)
  assert.deepEqual(
    harness.heard.learner.map((pause) => pause.reason),
    [NOT_A_STOP],
  )
})

// protects=a stackTrace the debugger refuses while Codebook reads a declared stop that the test already left (a Debug Console command resumed it and the test reached the next declared stop, with no `continued` event, so nothing aborted the read) fails nothing: after the request Codebook asks the adapter whether the pause is still current, drops it, and captures the next stop as usual (review pass 3: codex-structured-p3 P1-1); fails_when=a failed inspection request fails the run whenever the debugger's own pause count still names the pause, without asking the adapter's gate; no_claim=which events the real lldb-dap sends after a Debug Console command
test('a stack read the debugger refuses after a Debug Console command moved the test on fails nothing', async () => {
  // Arrange
  const stackTrace: { held?: HeldRequest } = {}
  const harness = await launchHarness({
    onLaunch: holdsFirstRequest('stackTrace', (held) => {
      stackTrace.held = held
    }),
  })
  await launchOf(harness)
  const dap = dapOf(harness)
  pauseAtStop(dap, STOPS[0]!)
  await waitUntil(
    () => stackTrace.held?.isHeld(),
    'Codebook reads the stack of stop 0',
    2_000,
  )
  harness.sendFromLearner(DEBUG_CONSOLE_PROCESS_CONTINUE)
  pauseAtStop(dap, STOPS[1]!)

  // Act
  stackTrace.held?.answerWithError()
  await waitUntil(
    () => harness.heard.declared.length > 0 || harness.heard.failed.length > 0,
    'the next declared stop was handled',
    2_000,
  )

  // Assert
  assert.deepEqual(harness.heard.failed, [])
  assert.deepEqual(
    harness.heard.declared.map((declared) => declared.capture.stopIndex),
    [1],
  )
  assert.deepEqual(harness.heard.learner, [])
})

// protects=a declared stop the test left while Codebook read its values (a Debug Console command resumed it and the test reached the next declared stop, with no `continued` event, so nothing aborted the read, and every read succeeded) is not published: right before the publication Codebook asks the adapter whether the pause is still current, so the run never shows values of a pause the test is no longer at, and the next stop is captured as usual (review pass 3: codex-structured-p3 P1-1, adversarial native c 2); fails_when=the publication checks only the debugger's own pause count, which no `stopped` event still queued has changed; no_claim=which events the real lldb-dap sends after a Debug Console command
test('a declared stop the test left while Codebook read its values is not published', async () => {
  // Arrange
  const scopes: { held?: HeldRequest } = {}
  const harness = await launchHarness({
    onLaunch: holdsFirstRequest('scopes', (held) => {
      scopes.held = held
    }),
  })
  await launchOf(harness)
  const dap = dapOf(harness)
  pauseAtStop(dap, STOPS[0]!)
  await waitUntil(
    () => scopes.held?.isHeld(),
    'Codebook reads the scopes of stop 0',
    2_000,
  )
  harness.sendFromLearner(DEBUG_CONSOLE_PROCESS_CONTINUE)
  pauseAtStop(dap, STOPS[1]!)

  // Act
  scopes.held?.answer()
  await waitUntil(
    () => harness.heard.declared.length > 0 || harness.heard.failed.length > 0,
    'the next declared stop was handled',
    2_000,
  )

  // Assert
  assert.deepEqual(
    harness.heard.declared.map((declared) => declared.capture.stopIndex),
    [1],
  )
  assert.deepEqual(harness.heard.learner, [])
  assert.deepEqual(harness.heard.failed, [])
})

// protects=when the learner continues a declared stop's first pause before Codebook read it and the test reaches the same line again, the stop is published once, under the second pause: its identity is the one Codebook's continue resumes, and Codebook sends no continue of its own for the first (review pass 3: codex-structured-p3 P1-1, outside voice 3, the later pause published under the earlier stop); fails_when=the first pause's handler reads the second pause's frame and publishes it under the first pause, after which the second hit is taken as the captured stop's leftover and resumed by Codebook; no_claim=how often a real test reaches the line
test('a declared stop reached again after the learner continued its first pause is published once under the second pause', async () => {
  // Arrange
  const canonicalizer = holdFirstCanonicalization(LEARNER_FILE)
  const harness = await launchHarness(
    {},
    { canonicalizePath: canonicalizer.canonicalizePath },
  )
  await launchOf(harness)
  harness.addLearnerBreakpoint(LEARNER_FILE, 18)
  const dap = dapOf(harness)
  pauseAtStop(dap, STOPS[0]!)
  await waitUntil(
    () => canonicalizer.isHolding(),
    'Codebook attributes the first pause',
    2_000,
  )
  harness.sendFromLearner(LEARNER_CONTINUE)
  pauseAtStop(dap, STOPS[0]!)

  // Act
  canonicalizer.release()
  await waitUntil(
    () => harness.heard.declared.length > 0 || harness.heard.failed.length > 0,
    'a declared stop was handled',
    2_000,
  )
  const continued = await harness.debug
    .continuePause(harness.heard.declared[0]!.identity)
    .catch((error: unknown) => error)

  // Assert
  assert.equal(continued, undefined)
  assert.deepEqual(
    harness.heard.declared.map((declared) => declared.capture.stopIndex),
    [0],
  )
  assert.deepEqual(harness.heard.learner, [])
  assert.deepEqual(harness.heard.failed, [])
  assert.equal(sentCount(dap, 'continue'), 2)
})

// protects=a declared stop nobody resumed is read and published as before the currency checks: its capture carries the declared values, and Codebook's continue of it reaches the debugger (review pass 3: the checks before inspection and publication must not drop a current pause); fails_when=a check treats the adapter's current pause as over, so no stop is ever captured; no_claim=the real debugger's values
test('a declared stop nobody resumed is published with its values and resumed by its continue', async () => {
  // Arrange
  const harness = await launchHarness()
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  pauseAtStop(dap, STOPS[0]!)
  await waitUntil(
    () => harness.heard.declared.length > 0 || harness.heard.failed.length > 0,
    'the declared stop was handled',
    2_000,
  )
  const continued = await harness.debug
    .continuePause(harness.heard.declared[0]!.identity)
    .catch((error: unknown) => error)

  // Assert
  assert.deepEqual(
    harness.heard.declared.map((declared) => ({
      identity: plain(declared.identity),
      stopIndex: declared.capture.stopIndex,
      facts: plain(declared.capture.facts),
    })),
    [
      {
        identity: { sessionId: 'lldb-session-1', threadId: 1, generation: 1 },
        stopIndex: 0,
        facts: [
          { path: 'typo', mode: 'value', display: '"lenght"', type: '&str' },
        ],
      },
    ],
  )
  assert.equal(continued, undefined)
  assert.equal(sentCount(dap, 'continue'), 1)
  assert.deepEqual(harness.heard.failed, [])
})

// protects=a breakpoint request of the learner for the stop file under a real symlinked spelling belongs to the learner and changes nothing of Codebook's stop: the stop stays bound and the test is released; the existing case in rustLaunchAndPause2 uses paths that do not exist, so only this one fails for a gate that keys requests by the file system's identity (realpath, device and inode) instead of the exact path Codebook placed its breakpoint at (review pass 3, specialist testing on rustLaunchAndPause2 line 476); fails_when=the gate canonicalizes a request path, so the learner's request, which lacks the declared line, unbinds the stop; no_claim=how the real lldb-dap keys breakpoints of two spellings
test('a learner breakpoint request under a real symlink of the stop file leaves the stop bound', async () => {
  // Arrange
  const folder = await mkdtemp(join(tmpdir(), 'codebook-gate-'))
  try {
    const crate = join(await realpath(folder), 'crate')
    await mkdir(join(crate, 'src'), { recursive: true })
    const realPath = join(crate, 'src', 'lib.rs')
    await writeFile(realPath, 'fn main() {\n    let typo = "lenght";\n}\n')
    await symlink(crate, join(folder, 'alias'))
    const gate = new LldbSessionGate(
      [{ index: 0, realPath, line: 2 }],
      () => true,
    )
    gate.admitRequest({
      seq: 1,
      type: 'request',
      command: 'setBreakpoints',
      arguments: { source: { path: realPath }, breakpoints: [{ line: 2 }] },
    })
    gate.observe({
      seq: 1,
      type: 'response',
      request_seq: 1,
      command: 'setBreakpoints',
      success: true,
      body: {
        breakpoints: [
          { id: 1, verified: true, line: 2, source: { path: realPath } },
        ],
      },
    } as DebugProtocol.Response)
    const learnerPath = join(folder, 'alias', 'src', 'lib.rs')

    // Act
    gate.admitRequest({
      seq: 2,
      type: 'request',
      command: 'setBreakpoints',
      arguments: { source: { path: learnerPath }, breakpoints: [{ line: 3 }] },
    })
    gate.observe({
      seq: 2,
      type: 'response',
      request_seq: 2,
      command: 'setBreakpoints',
      success: true,
      body: {
        breakpoints: [
          { id: 2, verified: true, line: 3, source: { path: learnerPath } },
        ],
      },
    } as DebugProtocol.Response)
    const verdict = plain(gate.launchVerdict())

    // Assert
    assert.deepEqual(verdict, { kind: 'released' })
  } finally {
    await removeTestFolder(folder)
  }
})
