import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import type { PauseIdentity } from '../runtimeSupport/pauseGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestCapture } from '../rustTestRuntimeTypes'
import type { RustProcessProbe } from '../utils/findRemainingRustProcesses'
import type { CheckedRustStop } from '../utils/planRustTestExecution'
import type {
  RustLldbEditorApi,
  RustLldbLaunchInput,
} from '../vscodeRustLldbDebugger'

import { fakeLldbEditor, type FakeDapScript } from './utils/fakeLldbDap'

/** The file both declared stops lie in (paths are canonical as given: the debugger's canonicalizer is the identity here). */
const STOP_FILE = '/repo/crates/types/src/levenshtein.rs'
/** The test's start the process event's pid answers while the test lives. */
const TEST_START = 'Sat Dec 12 18:42:20 2026'

/** Two declared stops: line 18 reading `typo`, line 5 reading `candidate`. */
const STOPS: CheckedRustStop[] = [
  {
    index: 0,
    declaredPath: 'crates/types/src/levenshtein.rs',
    realPath: STOP_FILE,
    hash: 'a'.repeat(64),
    line: 18,
    column: 9,
    inspections: [{ path: 'typo', mode: 'value', required: true }],
  },
  {
    index: 1,
    declaredPath: 'crates/types/src/levenshtein.rs',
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
  output: string[]
}

/**
 * A fake editor, the real adapter host and the real debugger, with a probe over a table of running processes.
 * @param script - How the fake `lldb-dap` behaves.
 * @param options.running - Processes the probe sees running, with their starts; empty means every process ended.
 * @param options.children - The children the probe lists for a parent pid, changeable during the test; none by default.
 * @param options.pendingStarts - Pids whose start read never settles.
 */
async function rustDebugger(
  script: FakeDapScript = {},
  options: {
    running?: Record<number, string | undefined>
    children?: Record<number, Array<{ pid: number; program: string }>>
    pendingStarts?: number[]
    launchTimeoutMs?: number
  } = {},
) {
  const fake = await fakeLldbEditor({ ...LOCALS, ...script })
  const running = options.running ?? {}
  const children = options.children ?? {}
  const probeReads: string[] = []
  const processProbe: RustProcessProbe = {
    isProcessGone: (pid) => {
      probeReads.push(`gone? ${pid}`)
      return !Object.hasOwn(running, pid)
    },
    readStart: (pid) => {
      probeReads.push(`start? ${pid}`)
      if (options.pendingStarts?.includes(pid))
        return new Promise<string | undefined>(() => undefined)
      return Promise.resolve(running[pid])
    },
    listChildren: async (parentPid) => children[parentPid] ?? [],
  }
  const debug = new fake.debuggerModule.VscodeRustLldbDebugger(
    fake.host,
    fake.editor as unknown as RustLldbEditorApi,
    {
      canonicalizePath: async (path) => path,
      processProbe,
      launchTimeoutMs: options.launchTimeoutMs ?? 5_000,
    },
  )
  const heard: Heard = {
    declared: [],
    learner: [],
    resumed: 0,
    ended: [],
    failed: [],
    output: [],
  }
  const input: RustLldbLaunchInput = {
    runId: 'rust-run-1',
    workspace: '/repo',
    cwd: '/repo/crates/types',
    environment: {
      PATH: '/usr/bin:/bin',
      CARGO_MANIFEST_DIR: '/repo/crates/types',
      RUST_MIN_STACK: '16777216',
    },
    adapterEnvironment: { PATH: '/usr/bin:/bin' },
    lldbDapExecutable: '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    executable: '/repo/target/debug/deps/fallow_types-1a2b3c',
    testName: 'levenshtein::tests::closest_match_finds_typo',
    stops: STOPS,
    initCommands: [
      'command script import "/rust/lib/rustlib/etc/lldb_lookup.py"',
    ],
    citedSources: [],
    onOutput: (text) => heard.output.push(text),
    onDeclaredStop: (identity, capture) =>
      heard.declared.push({ identity, capture }),
    onLearnerPause: (identity, reason) =>
      heard.learner.push({ identity, reason }),
    onResumed: () => (heard.resumed += 1),
    onEnded: (exitCode) => heard.ended.push(exitCode),
    onFailed: (error) => heard.failed.push(error),
  }
  return { ...fake, debug, heard, input, running, children, probeReads }
}

/** Launches and returns what the launch threw, if anything. */
async function launchOf(harness: Awaited<ReturnType<typeof rustDebugger>>) {
  return harness.debug.launch(harness.input, new AbortController().signal).then(
    () => undefined,
    (error: unknown) => error,
  )
}

/** The only fake `lldb-dap` of a harness. */
function dapOf(harness: Awaited<ReturnType<typeof rustDebugger>>) {
  const [dap] = harness.adapters
  assert.ok(dap, 'no lldb-dap was spawned')
  return dap
}

/** Pauses the test at a declared stop's line, naming that stop's breakpoint, and waits for the capture. */
async function hitStop(
  harness: Awaited<ReturnType<typeof rustDebugger>>,
  stop: CheckedRustStop,
): Promise<void> {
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

// protects=each declared stop is placed by line with column 0, since lldb-dap takes a column as an exact line-table column and leaves it unverified (E1); fails_when=the declared column is used; no_claim=VS Code's own column handling
test('declared stops are placed by line at column 0', async () => {
  // Arrange
  const harness = await rustDebugger()

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.equal(failure, undefined)
  assert.deepEqual(
    plain(
      harness
        .breakpoints()
        .map((breakpoint) => breakpoint.location.range.start),
    ),
    [
      { line: 17, character: 0 },
      { line: 4, character: 0 },
    ],
  )
})

// protects=lldb-dap is spawned with the trusted allowlisted environment while the launch request carries the test's captured environment and folder (amendment A1); fails_when=the captured environment reaches the debugger process or the launch loses it; no_claim=how lldb-dap merges its own environment into the target's
test('lldb-dap gets the allowlisted environment and the launch the captured one', async () => {
  // Arrange
  const harness = await rustDebugger()

  // Act
  await launchOf(harness)

  // Assert
  const dap = dapOf(harness)
  assert.deepEqual(plain(dap.environment), { PATH: '/usr/bin:/bin' })
  const launch = dap.requests.find((request) => request.command === 'launch')
  assert.deepEqual(launch?.arguments, {
    program: '/repo/target/debug/deps/fallow_types-1a2b3c',
    args: [
      '--exact',
      'levenshtein::tests::closest_match_finds_typo',
      '--nocapture',
      '--test-threads=1',
    ],
    cwd: '/repo/crates/types',
    env: {
      PATH: '/usr/bin:/bin',
      CARGO_MANIFEST_DIR: '/repo/crates/types',
      RUST_MIN_STACK: '16777216',
    },
    initCommands: [
      'command script import "/rust/lib/rustlib/etc/lldb_lookup.py"',
    ],
  })
})

// protects=a declared line the binary holds no code for refuses the run before configurationDone reaches lldb-dap, so the test never runs, and the refusal names the stop; fails_when=the bind check is skipped or comes after the release; no_claim=why the line has no code
test('a stop that did not bind refuses the run before the test is released', async () => {
  // Arrange
  const harness = await rustDebugger({
    boundLine: (_path, line) => (line === 18 ? undefined : line),
  })

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_FAILED')
  assert.deepEqual(plain(failure.details), {
    reason: 'breakpoint-unbound',
    sideEffects: 'none',
    stops: [{ index: 0, path: 'crates/types/src/levenshtein.rs', line: 18 }],
  })
  assert.equal(dapOf(harness).commands().includes('configurationDone'), false)
})

// protects=a stop the debugger bound on another line is refused with the line it bound, before the test runs; fails_when=any verified line is accepted; no_claim=LLDB's line-table rules
test('a stop bound on another line refuses the run naming that line', async () => {
  // Arrange
  const harness = await rustDebugger({
    boundLine: (_path, line) => (line === 5 ? 7 : line),
  })

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.deepEqual(plain(failure.details?.stops), [
    {
      index: 1,
      path: 'crates/types/src/levenshtein.rs',
      line: 5,
      boundLine: 7,
    },
  ])
  assert.match(
    failure.message,
    /stop 1 \(crates\/types\/src\/levenshtein\.rs:5\) bound on line 7 instead/,
  )
})

// protects=a pause at a declared stop publishes its identity and its capture with the read values; fails_when=the stop is not attributed or its values are not read; no_claim=LLDB's value formatting
test('a declared stop publishes its pause identity and capture', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)

  // Act
  await hitStop(harness, STOPS[0]!)

  // Assert
  assert.equal(harness.heard.declared.length, 1)
  const [declared] = harness.heard.declared
  assert.deepEqual(plain(declared?.identity), {
    sessionId: 'lldb-session-1',
    threadId: 1,
    generation: 1,
  })
  assert.equal(declared?.capture.stopIndex, 0)
  assert.deepEqual(plain(declared?.capture.source), {
    path: 'crates/types/src/levenshtein.rs',
    hash: 'a'.repeat(64),
    line: 18,
    column: 9,
  })
  assert.deepEqual(plain(declared?.capture.facts), [
    { path: 'typo', mode: 'value', display: '"lenght"', type: '&str' },
  ])
})

// protects=a pause for another reason (the learner's step) is the learner's, never captured; fails_when=any pause on a stop line is taken as declared; no_claim=the step itself
test('a pause for another reason is the learner pause', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  dap.stop(
    { path: STOP_FILE, line: 18, column: 9, name: 'closest_match_finds_typo' },
    'step',
  )
  await waitUntil(
    () => harness.heard.learner.length === 1,
    'the learner pause',
    2_000,
  )

  // Assert
  assert.equal(harness.heard.learner[0]?.reason, 'Paused for step.')
  assert.equal(harness.heard.declared.length, 0)
})

// protects=a breakpoint hit that is not one of the run's stops is the learner's pause; fails_when=an unknown breakpoint id is attributed to a stop; no_claim=breakpoints of other sessions
test('a hit of a breakpoint that is no stop of the run is the learner pause', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  dap.stop(
    { path: STOP_FILE, line: 3, column: 5, name: 'closest_match' },
    'breakpoint',
    [999],
  )
  await waitUntil(
    () => harness.heard.learner.length === 1,
    'the learner pause',
    2_000,
  )

  // Assert
  assert.equal(
    harness.heard.learner[0]?.reason,
    'Paused at a breakpoint that is not a stop of this run.',
  )
})

// protects=a declared line that also holds the learner's own breakpoint gives the pause to the learner, so Codebook never resumes it; fails_when=Codebook captures and later continues the learner's pause; no_claim=disabled learner breakpoints
test('a stop line shared with a learner breakpoint is the learner pause', async () => {
  // Arrange
  const harness = await rustDebugger()
  harness.addLearnerBreakpoint(STOP_FILE, 18)
  await launchOf(harness)

  // Act
  await hitStop(harness, STOPS[0]!)

  // Assert
  assert.equal(harness.heard.declared.length, 0)
  assert.equal(
    harness.heard.learner[0]?.reason,
    'Paused on a line that also holds a breakpoint of the learner; the pause is theirs.',
  )
})

// Value: protects=a hit of a stop's breakpoint whose top frame is on another line than the stop is handed to the learner and no values are published for the stop, so the chat never explains a frame the run did not pause in as the declared line; fails_when=the top frame's line is not compared with the stop's before its values are read; why_new=every other stop test pauses on the stop's own line; seam=none; no_claim=a frame in another file (only the line is varied here); when lldb-dap reports such a frame
test('a stop breakpoint hit whose frame is on another line is the learner pause', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  dap.stop(
    {
      path: STOP_FILE,
      line: 20,
      column: 9,
      name: 'fallow_types::levenshtein::tests::closest_match_finds_typo',
    },
    'breakpoint',
    [dap.breakpointId(STOP_FILE, 18)],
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
    'Paused frame did not match the declared Rust stop source and line.',
  )
})

// protects=continuing a declared stop removes that stop's breakpoint and sends `continue` only after lldb-dap acknowledged the removal, so a macro expansion does not stop twice; fails_when=continue goes out before the acknowledgement or the breakpoint stays; no_claim=the 3 s fallback when no acknowledgement comes
test('continue disarms the reached stop and waits for the acknowledgement', async () => {
  // Arrange
  const harness = await rustDebugger({ holdsLaterSetBreakpoints: true })
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)
  const dap = dapOf(harness)
  const identity = harness.heard.declared[0]!.identity

  // Act
  const continuing = harness.debug.continuePause(identity)
  await waitUntil(
    () =>
      dap.commands().filter((command) => command === 'setBreakpoints')
        .length === 2,
    'the removal was sent',
    2_000,
  )
  const continueBeforeAcknowledgement = dap.commands().includes('continue')
  dap.releaseHeldAnswers()
  await continuing

  // Assert
  assert.equal(continueBeforeAcknowledgement, false)
  assert.equal(dap.commands().at(-1), 'continue')
  assert.deepEqual(
    harness
      .breakpoints()
      .map((breakpoint) => breakpoint.location.range.start.line),
    [4],
  )
  assert.equal(harness.heard.resumed, 1)
})

// protects=a continue whose disarm wait outlasts its pause (the learner resumed in the editor and the test reached the next declared stop) is refused as STALE_PAUSE and sends no continue, so the newer pause stays published and can be continued itself (review F2); fails_when=the pause is not checked again after the disarm wait, and the old continue clears the newer pause and resumes past it; no_claim=the 3 s fallback when no acknowledgement comes
test('a continue whose pause ended during the disarm wait is refused and leaves the newer pause', async () => {
  // Arrange
  const harness = await rustDebugger({ holdsLaterSetBreakpoints: true })
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)
  const dap = dapOf(harness)
  const setBreakpointsSent = () =>
    dap.commands().filter((command) => command === 'setBreakpoints').length
  const continuingFirst = harness.debug
    .continuePause(harness.heard.declared[0]!.identity)
    .catch((error: unknown) => error)
  await waitUntil(
    () => setBreakpointsSent() === 2,
    'the first removal was sent',
    2_000,
  )
  dap.event('continued', { threadId: 1 })
  await hitStop(harness, STOPS[1]!)

  // Act
  dap.releaseHeldAnswers()
  const firstFailure = await continuingFirst

  // Assert
  assert.ok(firstFailure instanceof StudyError)
  assert.equal(firstFailure.code, 'STALE_PAUSE')
  assert.equal(dap.commands().includes('continue'), false)
  assert.equal(harness.heard.resumed, 1)
  const continuingSecond = harness.debug.continuePause(
    harness.heard.declared[1]!.identity,
  )
  await waitUntil(
    () => setBreakpointsSent() === 3,
    'the second removal was sent',
    2_000,
  )
  dap.releaseHeldAnswers()
  await continuingSecond
  assert.deepEqual(
    dap.commands().filter((command) => command === 'continue'),
    ['continue'],
  )
})

// protects=a captured stop the learner resumed in the editor and the loop reaches again is Codebook's leftover: it is removed and resumed with no new pause; fails_when=the second hit reads as the learner's pause or is captured twice; no_claim=E1's measured loop
test('a captured stop hit again is removed and resumed without a pause', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)
  const dap = dapOf(harness)
  dap.event('continued', { threadId: 1 })

  // Act
  dap.stop(
    { path: STOP_FILE, line: 18, column: 9, name: 'closest_match_finds_typo' },
    'breakpoint',
    [dap.breakpointId(STOP_FILE, 18)],
  )
  await waitUntil(
    () => dap.commands().includes('continue'),
    'the leftover was resumed',
    2_000,
  )

  // Assert
  assert.equal(harness.heard.declared.length, 1)
  assert.equal(harness.heard.learner.length, 0)
  assert.deepEqual(
    harness
      .breakpoints()
      .map((breakpoint) => breakpoint.location.range.start.line),
    [4],
  )
})

// protects=a continue that names an older pause is refused, so a late chat answer cannot resume a newer pause; fails_when=the generation is not compared; no_claim=the run's own refusal (tested with the run)
test('a continue of a stale pause identity is refused', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)
  await hitStop(harness, STOPS[0]!)

  // Act
  const failure = await harness.debug
    .continuePause({ sessionId: 'lldb-session-1', threadId: 1, generation: 99 })
    .catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'STALE_PAUSE')
  assert.equal(dapOf(harness).commands().includes('continue'), false)
})

// protects=the test's own end (`exited` then the session's end) is reported once with its exit code, also when the adapter exits after; fails_when=the code is lost or the end is reported twice; no_claim=a debugger that sends no exit code
test('exited then terminated reports the exit code once', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  dap.event('exited', { exitCode: 0 })
  dap.event('terminated')
  dap.exit(0)

  // Assert
  assert.deepEqual(harness.heard.ended, [0])
  assert.deepEqual(harness.heard.failed, [])
})

// protects=an lldb-dap that exits without the target's `exited` fails the run (debugger-exited) instead of reading as the test's end (amendment F2); fails_when=the adapter's death reads ended with a verdict; no_claim=why lldb-dap died
test('an adapter exit without the test exit fails the run as debugger-exited', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)

  // Act
  dapOf(harness).exit(1)

  // Assert
  assert.deepEqual(harness.heard.ended, [])
  assert.equal(harness.heard.failed[0]?.details?.reason, 'debugger-exited')
})

// protects=an adapter that exits before the test was released rejects the launch as launch-failed; fails_when=the launch waits for its timeout or the run reads ended; no_claim=why lldb-dap exited
test('an adapter exit before the release rejects the launch', async () => {
  // Arrange
  const harness = await rustDebugger({ onLaunch: (dap) => dap.exit(1) })

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'launch-failed')
  assert.deepEqual(harness.heard.ended, [])
})

// protects=a launch lldb-dap refuses fails the run as launch-failed with the debugger's reason (its private paths hidden) before the test is released, and since a refused launch created no target, the stop confirms cleanup once the adapter group is gone (review F6); fails_when=the refusal is ignored, or the stop still waits for a test process that never existed; no_claim=which launches the real lldb-dap refuses
test('a launch lldb-dap refused fails with its reason and its stop confirms once the adapter is gone', async () => {
  // Arrange
  const harness = await rustDebugger({
    refusesLaunch:
      "unable to find executable '/repo/target/debug/deps/fallow_types-1a2b3c'",
    onDisconnect: (dap, request) => {
      dap.send({
        type: 'response',
        request_seq: request.seq,
        command: 'disconnect',
        success: true,
      })
      dap.event('terminated')
      dap.exit(0)
    },
  })

  // Act
  const failure = await launchOf(harness)
  const stop = await harness.debug.stop(300)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'launch-failed')
  assert.equal(
    failure.message,
    "The debugger refused to start the test (unable to find executable '<workspace>/target/debug/deps/fallow_types-1a2b3c'). The test did not run; fix what the debugger names, then start the run again.",
  )
  assert.equal(dapOf(harness).commands().includes('configurationDone'), false)
  assert.deepEqual(plain(stop), {
    cleanupConfirmed: true,
    remainingProcesses: [],
  })
})

// protects=a refused launch created no test process, but lldb-dap's children are still listed at the stop, so a debug helper that outlived the refusal is named and cleanup reads unconfirmed (review F6, F1); fails_when=the helper listing is skipped after a refused launch; no_claim=whether the real lldb-dap leaves a helper after a refusal
test('a debug helper that outlived a refused launch is named at the stop', async () => {
  // Arrange
  const harness = await rustDebugger(
    { refusesLaunch: 'process launch failed' },
    {
      running: { 4101: 'Sat Dec 12 18:42:19 2026' },
      children: { 4100: [{ pid: 4101, program: 'debugserver' }] },
    },
  )
  await launchOf(harness)

  // Act
  const stop = await harness.debug.stop(300)

  // Assert
  assert.deepEqual(plain(stop), {
    cleanupConfirmed: false,
    remainingProcesses: ['debugserver (pid 4101) is still running'],
  })
})

// protects=a debugger that never answers the launch handshake ends the launch at its time limit as launch-timeout; fails_when=the launch waits forever; no_claim=the real 15 s limit
test('a launch that never starts ends at its time limit', async () => {
  // Arrange
  const harness = await rustDebugger(
    { answersInitialize: false },
    { launchTimeoutMs: 50 },
  )

  // Act
  const failure = await launchOf(harness)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.details?.reason, 'launch-timeout')
})

// protects=after a bind refusal the one cleanup ends the session the registration claimed (no `claimed` yet): it reads unconfirmed while lldb-dap lives and confirmed once it exited with the target's end (amendment F1); fails_when=stop takes a no-claim branch and reports confirmed, or caches the unconfirmed result; no_claim=the real disconnect
test('a stop after a bind refusal is unconfirmed while lldb-dap lives and confirmed after it exits', async () => {
  // Arrange
  const harness = await rustDebugger({
    boundLine: () => undefined,
    endsOn: 'never',
    onDisconnect: () => undefined,
  })
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  const first = await harness.debug.stop(300)
  dap.event('exited', { exitCode: 9 })
  dap.exit(0)
  const second = await harness.debug.stop(300)

  // Assert
  assert.equal(first.cleanupConfirmed, false)
  assert.deepEqual(plain(first.remainingProcesses), [
    'lldb-dap (pid 4100) is still running',
    'the test process may still be running (the debugger reported neither its id nor its end)',
  ])
  assert.deepEqual(plain(second), {
    cleanupConfirmed: true,
    remainingProcesses: [],
  })
  assert.deepEqual(harness.stopDebuggingCalls, [
    'lldb-session-1',
    'lldb-session-1',
  ])
})

// protects=after a bind refusal (a target and its debug helper exist, but no process event came) the stop lists lldb-dap's children while it lives, so a debugserver that survives reads unconfirmed by name, and confirmed once it is gone (review F1); fails_when=the helpers are listed only at the process event, or the stop does not judge them; no_claim=the real ps listing
test('a stop after a bind refusal names a debug helper that survives and confirms once it is gone', async () => {
  // Arrange
  const harness = await rustDebugger(
    { boundLine: () => undefined },
    {
      running: { 4101: 'Sat Dec 12 18:42:19 2026' },
      children: { 4100: [{ pid: 4101, program: 'debugserver' }] },
    },
  )
  await launchOf(harness)

  // Act
  const first = await harness.debug.stop(300)
  delete harness.running[4101]
  const second = await harness.debug.stop(300)

  // Assert
  assert.deepEqual(plain(first), {
    cleanupConfirmed: false,
    remainingProcesses: ['debugserver (pid 4101) is still running'],
  })
  assert.deepEqual(plain(second), {
    cleanupConfirmed: true,
    remainingProcesses: [],
  })
})

// protects=the debug helper is listed when the process event comes, while lldb-dap lives, so a helper that outlives a crashed lldb-dap (reparented, no longer listed as its child) is still named at the stop (review F9); fails_when=the process event lists no helper, or the stop does not hand the helpers to the judgement; no_claim=the real ps listing
test('a debug helper that outlives a crashed lldb-dap is named at the stop', async () => {
  // Arrange
  const harness = await rustDebugger(
    {},
    {
      running: { 4101: 'Sat Dec 12 18:42:19 2026' },
      children: { 4100: [{ pid: 4101, program: 'debugserver' }] },
    },
  )
  await launchOf(harness)
  await waitUntil(
    () => harness.probeReads.includes('start? 4101'),
    'the helper start was read',
    2_000,
  )
  dapOf(harness).exit(1)
  // The helper lost its parent: lldb-dap's children list it no more.
  harness.children[4100] = []

  // Act
  const stop = await harness.debug.stop(500)

  // Assert
  assert.deepEqual(plain(stop), {
    cleanupConfirmed: false,
    remainingProcesses: ['debugserver (pid 4101) is still running'],
  })
})

// protects=a test process still alive after lldb-dap is gone (same pid, same start) is reported unconfirmed by name, and the only signals ever sent go to lldb-dap's own group, never to the test's pid (amendment A2, review F9); fails_when=the test is signalled by pid (any process.kill naming it) or cleanup reads confirmed; no_claim=that LLDB ends its target
test('a test still alive after the adapter is gone is reported and never signalled', async (context) => {
  // Arrange
  const signalled: number[] = []
  context.mock.method(process, 'kill', (pid: number) => {
    signalled.push(pid)
    return true
  })
  const harness = await rustDebugger(
    {
      onDisconnect: (dap, request) => {
        dap.send({
          type: 'response',
          request_seq: request.seq,
          command: 'disconnect',
          success: true,
        })
        dap.event('terminated')
      },
    },
    { running: { 4242: TEST_START } },
  )
  await launchOf(harness)
  await waitUntil(
    () => harness.probeReads.includes('start? 4242'),
    'the test start was read',
    2_000,
  )

  // Act
  const stop = await harness.debug.stop(500)

  // Assert
  assert.deepEqual(plain(stop), {
    cleanupConfirmed: false,
    remainingProcesses: ['fallow_types-1a2b3c (pid 4242) is still running'],
  })
  assert.deepEqual(dapOf(harness).signals, ['SIGTERM'])
  assert.deepEqual(
    signalled.filter((pid) => Math.abs(pid) === 4242),
    [],
  )
})

// protects=a test process whose id now names another process (another start) counts as ended, and the stop confirms cleanup; fails_when=pid reuse reads as the test alive; no_claim=the start reader's precision
test('a test id taken by another process counts as ended', async () => {
  // Arrange
  const harness = await rustDebugger(
    {
      onDisconnect: (dap, request) => {
        dap.send({
          type: 'response',
          request_seq: request.seq,
          command: 'disconnect',
          success: true,
        })
        dap.exit(0)
      },
    },
    { running: { 4242: TEST_START } },
  )
  await launchOf(harness)
  await waitUntil(
    () => harness.probeReads.includes('start? 4242'),
    'the test start was read',
    2_000,
  )
  harness.running[4242] = 'Sat Dec 12 19:03:44 2026'

  // Act
  const stop = await harness.debug.stop(500)

  // Assert
  assert.deepEqual(plain(stop), {
    cleanupConfirmed: true,
    remainingProcesses: [],
  })
})

// protects=a stop that comes while the test's start is still being read names the test the process event reported, by program and pid, as maybe running (review F5); fails_when=the pid waits on the start read and the sentence says the debugger reported neither the id nor the end; no_claim=how long the real start read takes
test('a stop while the test start is still being read names the test by its pid', async () => {
  // Arrange
  const harness = await rustDebugger(
    {
      onDisconnect: (dap, request) => {
        dap.send({
          type: 'response',
          request_seq: request.seq,
          command: 'disconnect',
          success: true,
        })
        dap.event('terminated')
        dap.exit(0)
      },
    },
    { running: { 4242: TEST_START }, pendingStarts: [4242] },
  )
  await launchOf(harness)
  await waitUntil(
    () => harness.probeReads.includes('start? 4242'),
    'the test start read began',
    2_000,
  )

  // Act
  const stop = await harness.debug.stop(300)

  // Assert
  assert.deepEqual(plain(stop), {
    cleanupConfirmed: false,
    remainingProcesses: ['fallow_types-1a2b3c (pid 4242) may still be running'],
  })
})

// protects=a cleanup that throws (a failed probe) is not cached: the next stop tries again and can confirm; fails_when=the rejection is kept as the stop's result; no_claim=which probe fails
test('a cleanup that threw is tried again by the next stop', async () => {
  // Arrange
  const harness = await rustDebugger({
    endsOn: 'never',
    onDisconnect: () => undefined,
  })
  await launchOf(harness)
  const dap = dapOf(harness)
  dap.failNextTreeLook = true

  // Act
  const first = await harness.debug.stop(300).catch((error: unknown) => error)
  dap.event('exited', { exitCode: 0 })
  dap.exit(0)
  const second = await harness.debug.stop(300)

  // Assert
  assert.ok(first instanceof Error)
  assert.equal(first.message, 'the process group probe failed')
  assert.deepEqual(plain(second), {
    cleanupConfirmed: true,
    remainingProcesses: [],
  })
})

// protects=two stops that overlap share one cleanup and one deadline: one disconnect, one result (amendment F1); fails_when=a second stop starts its own cleanup; no_claim=stops after a confirmed one (they return the kept result)
test('two overlapping stops share one cleanup', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)

  // Act
  const [first, second] = await Promise.all([
    harness.debug.stop(1_000),
    harness.debug.stop(1_000),
  ])

  // Assert
  assert.deepEqual(first, second)
  assert.equal(first.cleanupConfirmed, true)
  assert.deepEqual(harness.stopDebuggingCalls, ['lldb-session-1'])
})

// protects=a stop with no budget left waits for nothing and returns unconfirmed while lldb-dap lives; fails_when=a zero budget still grants a graceful wait or reads confirmed; no_claim=how long the editor takes
test('a stop with no budget left returns unconfirmed at once', async () => {
  // Arrange
  const harness = await rustDebugger({
    endsOn: 'never',
    onDisconnect: () => undefined,
  })
  await launchOf(harness)
  const startedAt = Date.now()

  // Act
  const stop = await harness.debug.stop(0)

  // Assert
  assert.equal(stop.cleanupConfirmed, false)
  assert.ok(
    Date.now() - startedAt < 200,
    `the stop waited ${Date.now() - startedAt} ms`,
  )
})

// protects=the test's stdout reaches the run through the adapter's output events, the debugger's console output does not; fails_when=output is dropped or console text is mixed in; no_claim=lldb-dap's chunking
test('the test output reaches the run and the debugger console does not', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)
  const dap = dapOf(harness)

  // Act
  dap.event('output', {
    category: 'console',
    output: 'Launching: fallow_types\r\n',
  })
  dap.event('output', { category: 'stdout', output: 'running 1 test\r\n' })

  // Assert
  assert.deepEqual(harness.heard.output, ['running 1 test\r\n'])
})

// protects=a DAP stream that breaks (an unparsable header) fails the run as pause-failed instead of hanging (A2); fails_when=the broken message is dropped silently; no_claim=the framing rules (adapter tests)
test('a broken debugger message stream fails the run', async () => {
  // Arrange
  const harness = await rustDebugger()
  await launchOf(harness)

  // Act
  dapOf(harness).writeRaw(Buffer.from('Content-Type: text\r\n\r\n{}'))

  // Assert
  assert.equal(harness.heard.failed[0]?.details?.reason, 'pause-failed')
  assert.match(
    harness.heard.failed[0]?.message ?? '',
    /message header without a readable length/,
  )
})
