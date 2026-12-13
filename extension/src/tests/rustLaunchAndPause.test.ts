import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import { StudyError } from '../errors'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestCapture } from '../rustTestRuntimeTypes'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor, type FakeDapScript } from './utils/fakeLldbDap'

/** The file both declared stops lie in (paths are canonical as given: the debugger's canonicalizer is the identity here). */
const STOP_FILE = '/repo/crates/types/src/levenshtein.rs'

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

/** The environment Cargo gives the test, as the capture recorded it. */
const CAPTURED_ENVIRONMENT = {
  PATH: '/usr/bin:/bin',
  CARGO_MANIFEST_DIR: '/repo/crates/types',
  RUST_MIN_STACK: '16777216',
}

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}

/**
 * Substitutes the editor's variables in every string of a debug configuration, as VS Code does before the adapter factory runs: `${workspaceFolder}` reads the folder, and `${command:…}` runs that command (recorded here) and reads its answer.
 * @param value - A configuration or one of its values.
 * @param commandsRun - Receives each command a variable ran.
 * @returns The value with every variable replaced.
 */
function substituteLikeTheEditor(
  value: unknown,
  commandsRun: string[],
): unknown {
  if (typeof value === 'string')
    return value
      .replaceAll('${workspaceFolder}', '/repo')
      .replaceAll(/\$\{command:([^}]+)\}/g, (_variable, command: string) => {
        commandsRun.push(command)
        return 'the command answer'
      })
  if (Array.isArray(value))
    return value.map((item) => substituteLikeTheEditor(item, commandsRun))
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        substituteLikeTheEditor(item, commandsRun),
      ]),
    )
  return value
}

/** What the run hears from the debugger. */
type Heard = {
  declared: Array<{ identity: PauseIdentity; capture: RustTestCapture }>
  learner: Array<{ identity: PauseIdentity; reason: string }>
  resumed: number
  failed: StudyError[]
}

/** One call of the editor's `startDebugging`, as Codebook made it. */
type StartDebuggingCall = {
  configuration: vscode.DebugConfiguration
  options: vscode.DebugSessionOptions | undefined
}

/**
 * A fake editor whose `startDebugging` records each call, the real adapter host and the real debugger, with every process already gone.
 * @param script - How the fake `lldb-dap` behaves.
 * @param options.environment - The test's captured environment; {@link CAPTURED_ENVIRONMENT} by default.
 * @param options.substitutesVariables - Whether the editor substitutes its variables in the configuration before the adapter factory runs, as VS Code does.
 * @param options.learnerLinesAtStart - Lines of {@link STOP_FILE} where the learner sets a breakpoint as the session starts, after Codebook placed its stops.
 * @param options.continueAckTimeoutMs - How long the debugger waits for `lldb-dap` to acknowledge a `continue`.
 */
async function launchHarness(
  script: FakeDapScript = {},
  options: {
    environment?: Record<string, string>
    substitutesVariables?: boolean
    learnerLinesAtStart?: number[]
    continueAckTimeoutMs?: number
  } = {},
) {
  const fake = await fakeLldbEditor({ ...LOCALS, ...script })
  const started: StartDebuggingCall[] = []
  const commandsRun: string[] = []
  const startDebugging = fake.editor.debug.startDebugging
  fake.editor.debug.startDebugging = async (
    folder: unknown,
    configuration: vscode.DebugConfiguration,
    startOptions?: vscode.DebugSessionOptions,
  ): Promise<boolean> => {
    started.push({ configuration: { ...configuration }, options: startOptions })
    for (const line of options.learnerLinesAtStart ?? [])
      fake.addLearnerBreakpoint(STOP_FILE, line)
    const resolved = options.substitutesVariables
      ? (substituteLikeTheEditor(
          configuration,
          commandsRun,
        ) as vscode.DebugConfiguration)
      : configuration
    return startDebugging(folder, resolved)
  }
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    {
      canonicalizePath: async (path) => path,
      launchTimeoutMs: 5_000,
      continueAckTimeoutMs: options.continueAckTimeoutMs ?? 2_000,
    },
  )
  const heard: Heard = { declared: [], learner: [], resumed: 0, failed: [] }
  const input: RustLldbLaunchInput = {
    runId: 'rust-run-1',
    workspace: '/repo',
    cwd: '/repo/crates/types',
    environment: options.environment ?? CAPTURED_ENVIRONMENT,
    adapterEnvironment: { PATH: '/usr/bin:/bin' },
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: '/repo/target/debug/deps/fallow_types-1a2b3c',
    testName: 'levenshtein::tests::closest_match_finds_typo',
    stops: STOPS,
    initCommands: [
      'command script import "/rust/lib/rustlib/etc/lldb_lookup.py"',
    ],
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
  return { ...fake, debug, heard, input, started, commandsRun }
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

/** How many `setBreakpoints` requests reached the fake `lldb-dap`. */
function setBreakpointsSent(dap: FakeDap): number {
  return dap.commands().filter((command) => command === 'setBreakpoints').length
}

/**
 * Makes the fake `lldb-dap` take every `continue` and never answer it, as a stalled debugger does.
 * @returns How many `continue` requests it took.
 */
function neverAnswerContinue(dap: FakeDap): () => number {
  let taken = 0
  const answer = dap.writeStdin.bind(dap)
  dap.writeStdin = (frame: Buffer): void => {
    if (commandOf(frame) === 'continue') taken += 1
    else answer(frame)
  }
  return () => taken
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

/**
 * Makes the fake `lldb-dap` run `afterAnswer` once, right after it answered its first `setBreakpoints` and before the editor sends `configurationDone`: inside the bind window.
 * @param afterAnswer - What happens then.
 * @returns The `onLaunch` hook of a {@link FakeDapScript}.
 */
function afterFirstSetBreakpoints(
  afterAnswer: (dap: FakeDap) => void,
): NonNullable<FakeDapScript['onLaunch']> {
  return (dap): void => {
    const answer = dap.writeStdin.bind(dap)
    let hasRun = false
    dap.writeStdin = (frame: Buffer): void => {
      answer(frame)
      if (hasRun || commandOf(frame) !== 'setBreakpoints') return
      hasRun = true
      afterAnswer(dap)
    }
  }
}

/** Where the debugger binds each line: the learner's line 17 holds no code and moves onto 18; every other line binds as asked. */
function learnerLineMovesOntoStop(_path: string, line: number): number {
  return line === 17 ? 18 : line
}

/** Where the debugger binds each line: the learner's line 17 moves onto 18, Codebook's own line 18 holds no code, line 5 binds as asked. */
function learnerLineMovesOntoUnboundStop(
  _path: string,
  line: number,
): number | undefined {
  if (line === 17) return 18
  if (line === 18) return undefined
  return line
}

/** The test reaches stop 0's line again after the learner resumed it in the editor: a hit of Codebook's leftover breakpoint, which Codebook removes and resumes. */
function hitCapturedStopAgain(dap: FakeDap): void {
  dap.stop(
    { path: STOP_FILE, line: 18, column: 9, name: 'closest_match_finds_typo' },
    'breakpoint',
    [dap.breakpointId(STOP_FILE, 18)],
  )
}

// protects=the configuration given to the editor's startDebugging carries the session's identity only (type, name, request, console option, token), never the test's program, arguments, folder, environment or init commands, which every other extension could read through session.configuration (review pass 1, debug configuration finding); fails_when=registerLaunch puts a launch field or the captured environment into the configuration again; no_claim=what a real editor adds to the configuration itself
test('the debug configuration given to the editor names the session and carries no launch field or environment', async () => {
  // Arrange
  const harness = await launchHarness()

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.equal(failure, undefined)
  const [start] = harness.started
  assert.ok(start, 'startDebugging was not called')
  const { codebookRustOwner, ...identity } = start.configuration
  assert.equal(typeof codebookRustOwner, 'string')
  assert.deepEqual(plain(identity), {
    type: 'codebook-lldb',
    name: 'codebook rust test rust-run-1',
    request: 'launch',
    internalConsoleOptions: 'neverOpen',
  })
})

// protects=a captured environment value holding editor variables (`${workspaceFolder}`, `${command:…}`) never reaches the editor's substitution: no editor command runs, the launch is not refused, and lldb-dap gets the value as Cargo set it (review pass 1, debug configuration finding); fails_when=the environment travels in the configuration the editor substitutes; no_claim=VS Code's full variable syntax (the fake substitutes two forms)
test('a captured environment value holding editor variables launches unchanged and runs no editor command', async () => {
  // Arrange
  const harness = await launchHarness(
    {},
    {
      substitutesVariables: true,
      environment: {
        ...CAPTURED_ENVIRONMENT,
        CARGO_PKG_DESCRIPTION:
          'Reads ${workspaceFolder}/data, see ${command:workbench.action.reloadWindow}',
      },
    },
  )

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.equal(failure, undefined)
  assert.deepEqual(harness.commandsRun, [])
  const launch = dapOf(harness).requests.find(
    (request) => request.command === 'launch',
  )
  assert.deepEqual(plain(launch?.arguments).env, {
    PATH: '/usr/bin:/bin',
    CARGO_MANIFEST_DIR: '/repo/crates/types',
    RUST_MIN_STACK: '16777216',
    CARGO_PKG_DESCRIPTION:
      'Reads ${workspaceFolder}/data, see ${command:workbench.action.reloadWindow}',
  })
})

// protects=starting the run's debug session asks the editor not to save the learner's modified editors, as every other Codebook startDebugging call does (review pass 1, save-before-start finding); fails_when=the Rust startDebugging call drops `suppressSaveBeforeStart: true`, so the editor's default `debug.saveBeforeStart` writes the learner's documents to disk after the build; no_claim=how a real editor applies the option
test('starting the debugger never saves the learner modified editors', async () => {
  // Arrange
  const harness = await launchHarness()

  // Act
  await launchOf(harness)

  // Assert
  assert.deepEqual(
    harness.started.map((start) => ({ ...start.options })),
    [{ suppressSaveBeforeStart: true }],
  )
})

// protects=Codebook's `continue` of a captured stop's leftover names the pause that hit made, and the adapter's gate refuses it once that pause is no longer current: when the test reached a newer pause (the learner's own breakpoint) while the leftover waited for its removal, no `continue` reaches lldb-dap, and the newer pause stays the learner's (review pass 1, stale-stop continue finding; defect class: a continue sent after an await without looking at the pause again); fails_when=the gate forwards a Codebook `continue` whose generation is not its current pause, or passStaleStop's continue names no pause; no_claim=the 3 s fallback when no acknowledgement comes
test('a captured stop hit again is not resumed by Codebook once a newer pause arrived during its removal', async () => {
  // Arrange
  const harness = await launchHarness({ holdsLaterSetBreakpoints: true })
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)
  const dap = dapOf(harness)
  dap.event('continued', { threadId: 1 })
  hitCapturedStopAgain(dap)
  await waitUntil(
    () => setBreakpointsSent(dap) === 2,
    'the leftover removal was sent',
    2_000,
  )
  dap.stop(
    { path: STOP_FILE, line: 3, column: 5, name: 'closest_match' },
    'breakpoint',
    [999],
  )

  // Act
  dap.releaseHeldAnswers()
  await waitUntil(
    () => harness.heard.learner.length === 1,
    'the learner pause',
    2_000,
  )

  // Assert
  assert.equal(dap.commands().includes('continue'), false)
  assert.equal(
    harness.heard.learner[0]?.reason,
    'Paused at a breakpoint that is not a stop of this run.',
  )
  assert.deepEqual(harness.heard.failed, [])
})

// protects=when lldb-dap reported the test continued (a `continued` event) while a captured stop's leftover waited for its removal and the test then reached the next declared stop, the adapter's gate refuses Codebook's `continue` of the leftover's pause, nothing reaches lldb-dap, and the next declared stop is captured as usual (review pass 1, stale-stop continue finding); fails_when=a `continued` event leaves the leftover's pause current in the gate, so Codebook's continue resumes a running test; no_claim=a resume by the learner's own request, which ends the pause at its answer (rustLaunchAndPause2 covers it)
test('a captured stop hit again is not resumed by Codebook once the learner resumed it during its removal', async () => {
  // Arrange
  const harness = await launchHarness({ holdsLaterSetBreakpoints: true })
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)
  const dap = dapOf(harness)
  dap.event('continued', { threadId: 1 })
  hitCapturedStopAgain(dap)
  await waitUntil(
    () => setBreakpointsSent(dap) === 2,
    'the leftover removal was sent',
    2_000,
  )
  dap.event('continued', { threadId: 1 })

  // Act
  dap.releaseHeldAnswers()
  await hitStop(harness, STOPS[1]!)

  // Assert
  assert.equal(dap.commands().includes('continue'), false)
  assert.deepEqual(
    harness.heard.declared.map((declared) => declared.capture.stopIndex),
    [0, 1],
  )
  assert.deepEqual(harness.heard.failed, [])
})

// protects=a `continued` event of lldb-dap during the disarm of a declared stop ends that pause in the adapter's gate: Codebook's continue of it is refused as STALE_PAUSE, nothing reaches the test that already runs, and the run reads resumed once (review pass 1, stale-stop continue finding; defect class: a continue sent after an await without looking at the pause again); fails_when=the gate leaves the pause current after a `continued` event that covers its thread, so Codebook's continue resumes a running test; no_claim=whether lldb-dap sends `continued` for the editor's own continue (the gate also ends the pause at the answer to that request)
test('a continue of a declared stop the learner resumed during its disarm is refused and sends nothing', async () => {
  // Arrange
  const harness = await launchHarness({ holdsLaterSetBreakpoints: true })
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)
  const dap = dapOf(harness)
  const continuing = harness.debug
    .continuePause(harness.heard.declared[0]!.identity)
    .catch((error: unknown) => error)
  await waitUntil(
    () => setBreakpointsSent(dap) === 2,
    'the removal was sent',
    2_000,
  )
  dap.event('continued', { threadId: 1 })

  // Act
  dap.releaseHeldAnswers()
  const failure = await continuing

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'STALE_PAUSE')
  assert.equal(dap.commands().includes('continue'), false)
  assert.equal(harness.heard.resumed, 1)
})

// protects=a `continue` lldb-dap never acknowledges ends at its bound and fails the run as pause-failed with a sentence saying the test's state is unknown, instead of leaving codebook_continue waiting for ever (review pass 1, unbounded continue finding); fails_when=the acknowledgement is awaited without a deadline; no_claim=the real 10 s bound
test('a continue the debugger never acknowledges fails the run saying the test state is unknown', async () => {
  // Arrange
  const harness = await launchHarness({}, { continueAckTimeoutMs: 50 })
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)
  const continuesTaken = neverAnswerContinue(dapOf(harness))
  let isSettled = false

  // Act
  const continuing = harness.debug
    .continuePause(harness.heard.declared[0]!.identity)
    .catch((error: unknown) => error)
    .finally(() => {
      isSettled = true
    })
  await waitUntil(() => isSettled, 'the continue settled', 2_000)
  const failure = await continuing

  // Assert
  assert.equal(continuesTaken(), 1)
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_FAILED')
  assert.equal(failure.details?.reason, 'pause-failed')
  assert.equal(
    failure.message,
    'The debugger did not confirm within 0.05 s that it resumed the test, so whether the test is running is unknown. Codebook is ending what is left of the run; start the run again.',
  )
  assert.equal(harness.heard.failed[0], failure)
})

/** The refusal details of a run whose stop 0 (line 18) did not bind. */
const STOP_ZERO_UNBOUND = {
  reason: 'breakpoint-unbound',
  sideEffects: 'none',
  stops: [{ index: 0, path: 'crates/types/src/levenshtein.rs', line: 18 }],
}

// protects=a learner breakpoint on a line with no code that LLDB moves onto a declared line never binds that stop: the stop takes only the answer to Codebook's own request, so a stop with no code of its own refuses the run (review pass 1, breakpoint binding finding); fails_when=any verified answer whose line equals the declared line binds the stop; no_claim=where the real LLDB moves a breakpoint
test('a learner breakpoint the debugger moves onto a declared line does not bind that stop', async () => {
  // Arrange
  const harness = await launchHarness(
    { boundLine: learnerLineMovesOntoUnboundStop },
    { learnerLinesAtStart: [17] },
  )

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(plain(failure.details), STOP_ZERO_UNBOUND)
  assert.equal(dapOf(harness).commands().includes('configurationDone'), false)
})

// protects=a stop whose breakpoint the learner removed (or disabled) inside the bind window reads unbound, since the latest answer for its file no longer carries it, and the run is refused before the test runs (review pass 1, breakpoint binding finding); fails_when=a verified line stays on the stop after a later answer omits Codebook's breakpoint; no_claim=how a real editor sends a disabled breakpoint
test('a declared stop whose breakpoint the learner removed before the test starts refuses the run', async () => {
  // Arrange
  let removeStopZeroBreakpoint = (): void => undefined
  const harness = await launchHarness({
    onLaunch: afterFirstSetBreakpoints(() => removeStopZeroBreakpoint()),
  })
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

// protects=a stop whose own breakpoint the debugger reports removed inside the bind window reads unbound and refuses the run, also when the removed breakpoint still reads verified on the line (review pass 1, breakpoint binding finding); fails_when=a `breakpoint` event with reason `removed` is applied like a change and leaves the stop bound; no_claim=when the real lldb-dap sends such an event
test('a declared stop the debugger reports removed before the test starts refuses the run', async () => {
  // Arrange
  const harness = await launchHarness({
    onLaunch: afterFirstSetBreakpoints((dap) =>
      dap.event('breakpoint', {
        reason: 'removed',
        breakpoint: {
          id: dap.breakpointId(STOP_FILE, 18),
          verified: true,
          line: 18,
          source: { path: STOP_FILE },
        },
      }),
    ),
  })

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(plain(failure.details), STOP_ZERO_UNBOUND)
})

// protects=a stop whose own breakpoint the debugger verifies by a later `breakpoint` event (matched by the id of Codebook's answer) binds, and the test is released; fails_when=breakpoint events no longer reach the stop that carries their id; no_claim=when the real lldb-dap verifies a breakpoint late
test('a declared stop the debugger verifies after its first answer binds and the test runs', async () => {
  // Arrange
  const harness = await launchHarness({
    boundLine: (_path, line) => (line === 18 ? undefined : line),
    onLaunch: afterFirstSetBreakpoints((dap) =>
      dap.event('breakpoint', {
        reason: 'changed',
        breakpoint: {
          id: dap.breakpointId(STOP_FILE, 18),
          verified: true,
          line: 18,
          source: { path: STOP_FILE },
        },
      }),
    ),
  })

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

// protects=a hit of a learner breakpoint that LLDB moved onto a declared line is the learner's pause, since the stop carries the id of Codebook's own breakpoint, never the learner's (review pass 1, breakpoint binding finding); fails_when=the learner's answer on the declared line overwrites the stop's id, and Codebook captures and later resumes the learner's pause; no_claim=which ids the real lldb-dap names in a hit
test('a hit of a learner breakpoint the debugger moved onto a declared line is the learner pause', async () => {
  // Arrange
  const harness = await launchHarness(
    { boundLine: learnerLineMovesOntoStop },
    { learnerLinesAtStart: [17] },
  )
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  dap.stop(
    { path: STOP_FILE, line: 18, column: 9, name: 'closest_match_finds_typo' },
    'breakpoint',
    [dap.breakpointId(STOP_FILE, 17)],
  )
  await waitUntil(
    () => harness.heard.learner.length === 1,
    'the learner pause',
    2_000,
  )

  // Assert
  assert.equal(harness.heard.declared.length, 0)
  assert.equal(
    harness.heard.learner[0]?.reason,
    'Paused at a breakpoint that is not a stop of this run.',
  )
})

// protects=a hit that names both a stop's own breakpoint and a learner breakpoint LLDB moved onto the same line gives the pause to the learner, as the existing rule does for a learner breakpoint on the same editor line, so Codebook never captures or resumes it (review pass 1, breakpoint binding finding); fails_when=only the editor's line of the learner's breakpoint is compared; no_claim=whether the real lldb-dap names every breakpoint of an address in one hit
test('a hit naming a stop and a learner breakpoint moved onto its line is the learner pause', async () => {
  // Arrange
  const harness = await launchHarness(
    { boundLine: learnerLineMovesOntoStop },
    { learnerLinesAtStart: [17] },
  )
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  dap.stop(
    { path: STOP_FILE, line: 18, column: 9, name: 'closest_match_finds_typo' },
    'breakpoint',
    [dap.breakpointId(STOP_FILE, 18), dap.breakpointId(STOP_FILE, 17)],
  )
  await waitUntil(
    () => harness.heard.learner.length === 1,
    'the learner pause',
    2_000,
  )

  // Assert
  assert.equal(harness.heard.declared.length, 0)
  assert.equal(
    harness.heard.learner[0]?.reason,
    'Paused on a line that also holds a breakpoint of the learner; the pause is theirs.',
  )
})

// protects=an `important` output of lldb-dap (its warning that LLDB has no Rust language plugin, sent at every run) reaches the editor as `console` output with the same text, so it lands in the Debug Console and raises no notification, while the test's stdout reaches the editor unchanged (native run in Cursor on the QA build of 681c5917b); fails_when=the adapter passes the `important` category on to the editor, or changes another category; no_claim=how a real editor shows each category
test('an important output of lldb-dap reaches the editor as console output with the same text', async () => {
  // Arrange
  const harness = await launchHarness()
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  dap.event('output', {
    category: 'important',
    output:
      'warning: This version of LLDB has no plugin for the language "rust". Inspection of frame variables will be limited.',
  })
  dap.event('output', { category: 'stdout', output: 'running 1 test\r\n' })

  // Assert
  const outputs = harness.editorEvents
    .filter(
      (message) =>
        message.type === 'event' &&
        (message as DebugProtocol.Event).event === 'output',
    )
    .map((message) => plain((message as DebugProtocol.OutputEvent).body))
  assert.deepEqual(outputs, [
    {
      category: 'console',
      output:
        'warning: This version of LLDB has no plugin for the language "rust". Inspection of frame variables will be limited.',
    },
    { category: 'stdout', output: 'running 1 test\r\n' },
  ])
})
