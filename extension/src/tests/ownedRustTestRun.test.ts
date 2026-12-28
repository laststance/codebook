import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'

import {
  EXTENSION_BUILD_KILL_GRACE_MS,
  NODE_SERVER_STOP_DEADLINE_MS,
  PROGRAM_RUNNING_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'
import type * as OwnedRustTestRunModule from '../ownedRustTestRun'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { planRustTestExecution } from '../utils/planRustTestExecution'
import { rustSummaryBoundCommand } from '../utils/rustSummaryBoundCommand'

import { defer } from './utils/defer'
import { loadModule } from './utils/loadModule'
import type {
  RustCommandScripts,
  RustProcessControl,
} from './utils/rustCommandSpawner'
import { rustTestRunHarness } from './utils/rustTestRunHarness'
import {
  createRustWorkspace,
  RUST_TEST_NAME,
  type RustWorkspace,
} from './utils/rustWorkspaceFixture'

/** The libtest output of the fixture's test passing. */
const PASSING_OUTPUT = `running 1 test\r\ntest ${RUST_TEST_NAME} ... ok\r\n\r\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.00s\r\n\r\n`

/** Prepares a run and returns what the preparation threw. */
async function preparedFailure(harness: ReturnType<typeof rustTestRunHarness>) {
  return harness.run.prepare().then(
    () => undefined,
    (error: unknown) => error,
  )
}

// protects=a passing run with two stops reads preparing, building, running, paused, running, paused, running, ended, with both stops reached in order, the verdict passed, and the terminal still open; fails_when=a state is skipped, a stop is not recorded or the verdict is not read; no_claim=the real debugger (a fake reports the pauses)
test('a passing run with two stops moves through its states to ended with a passed verdict', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  const first = harness.debug.hit(0)
  await harness.run.continue(first)
  const second = harness.debug.hit(1)
  await harness.run.continue(second)
  harness.debug.output(PASSING_OUTPUT)
  harness.debug.end(0)

  // Assert
  assert.deepEqual(harness.states, [
    'building',
    'running',
    'paused',
    'running',
    'paused',
    'running',
    'ended',
  ])
  const view = harness.run.view()
  assert.deepEqual(view.stopsReached, [0, 1])
  assert.equal(view.captures.length, 2)
  assert.equal(view.verdict?.outcome, 'passed')
  assert.equal(view.prettyPrintersLoaded, true)
  assert.equal(harness.terminals[0]?.disposed, false)
})

// protects=the debugger starts the test with Cargo's recorded environment and folder, lldb-dap with the allowlisted environment, and the formatter commands (A1, A4); fails_when=the run hands the debugger another environment or drops the init commands; no_claim=the capture itself (builder tests)
test('the launch gets the recorded environment, the allowlisted adapter environment and the formatters', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)

  // Act
  await harness.run.prepare()

  // Assert
  const input = harness.debug.input
  assert.equal(input?.cwd, workspace.packageRoots['pantry-types'])
  assert.equal(input?.environment.RUST_MIN_STACK, '16777216')
  assert.equal(
    input?.environment.CARGO_MANIFEST_DIR,
    workspace.packageRoots['pantry-types'],
  )
  assert.deepEqual(input?.adapterEnvironment, {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/learner',
  })
  assert.deepEqual(input?.initCommands, [
    'command script import "/rust/lib/rustlib/etc/lldb_lookup.py"',
    rustSummaryBoundCommand(),
  ])
})

/** Each failing stage of the preparation, with how it fails and the code it answers. */
const FAILING_STAGES: Array<{
  stage: string
  code: string
  arrange: (
    workspace: RustWorkspace,
  ) => Parameters<typeof rustTestRunHarness>[1]
}> = [
  {
    stage: 'a missing lldb-dap (toolchain)',
    code: 'PREREQUISITE_MISSING',
    arrange: () => ({ hasLldbDap: false }),
  },
  {
    stage: 'a changed source (plan)',
    code: 'SOURCE_CHANGED',
    arrange: () => ({ configuration: { testHash: 'f'.repeat(64) } }),
  },
  {
    stage: 'a compile error (build)',
    code: 'RUST_TEST_BUILD_FAILED',
    arrange: () => ({
      scripts: {
        build: (control) => control.exit(101),
      } satisfies RustCommandScripts,
    }),
  },
  {
    stage: 'a test the binary does not list (list)',
    code: 'RUST_TEST_NOT_FOUND',
    arrange: () => ({
      scripts: {
        list: (control) => {
          control.stdout('near_misses::tests::other: test\n')
          control.exit(0)
        },
      } satisfies RustCommandScripts,
    }),
  },
  {
    stage: 'the workspace own runner (capture)',
    code: 'RUST_TEST_BUILD_FAILED',
    arrange: () => ({
      scripts: {
        capture: (control) => control.exit(0),
      } satisfies RustCommandScripts,
    }),
  },
  {
    stage: 'a stop that did not bind (launch)',
    code: 'RUST_TEST_FAILED',
    arrange: () => ({
      launch: new StudyError(
        'RUST_TEST_FAILED',
        'stop 0 did not bind',
        undefined,
        undefined,
        undefined,
        {
          reason: 'breakpoint-unbound',
        },
      ),
    }),
  },
]

for (const failing of FAILING_STAGES)
  // protects=a preparation that fails at this stage rejects with the stage's code, leaves the debugger stopped and the output terminal closed, and the run reads failed with its cleanup confirmed; fails_when=the stage's code is lost or the failure leaves the debugger or the terminal; no_claim=the stage's own checks (their module tests), the order of rejection and release (its own test)
  test(`a preparation failing at ${failing.stage} rejects with ${failing.code} and releases the debugger and terminal`, async (context) => {
    // Arrange
    const workspace = await createRustWorkspace(context)
    const harness = rustTestRunHarness(workspace, failing.arrange(workspace))

    // Act
    const failure = await preparedFailure(harness)

    // Assert
    assert.ok(failure instanceof StudyError)
    assert.equal(failure.code, failing.code)
    const view = harness.run.view()
    assert.equal(view.state, 'failed')
    assert.equal(view.runFailure, failure)
    assert.equal(view.cleanupConfirmed, true)
    assert.equal(harness.debug.stops.length, 1)
    assert.ok(harness.terminals.every((terminal) => terminal.disposed))
  })

// protects=prepare rejects only once the failure's release ended, so the view the caller reads then says whether cleanup was confirmed; fails_when=prepare rejects while the debugger stop is still under way; no_claim=the stop's own bound
test('a failed preparation rejects only after its release ended', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, {
    scripts: { build: (control) => control.exit(101) },
  })
  const stopGate = defer<void>()
  harness.debug.stopGate = stopGate.promise
  let hasSettled = false
  const preparing = harness.run.prepare().catch((error: unknown) => error)
  void preparing.then(() => (hasSettled = true))
  await waitUntil(
    () => harness.debug.stops.length === 1,
    'the release began',
    5_000,
  )

  // Act
  const settledDuringRelease = hasSettled
  stopGate.resolve()
  const failure = await preparing

  // Assert
  assert.equal(settledDuringRelease, false)
  assert.ok(failure instanceof StudyError)
  assert.equal(harness.run.view().cleanupConfirmed, true)
})

// protects=a missing tool answers PREREQUISITE_MISSING before any Cargo command runs; fails_when=Cargo runs without lldb-dap; no_claim=the probe's sentences (toolchain tests)
test('a missing lldb-dap refuses the run before Cargo runs', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, { hasLldbDap: false })

  // Act
  const failure = await preparedFailure(harness)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'PREREQUISITE_MISSING')
  assert.equal(harness.cargo.requests.length, 0)
})

// protects=Developer Mode turned off refuses the run before Cargo runs, since lldb-dap would hang at the first pause; fails_when=the build starts first; no_claim=the macOS prompt
test('Developer Mode turned off refuses the run before Cargo runs', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, { developerMode: 'disabled' })

  // Act
  const failure = await preparedFailure(harness)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUST_TEST_FAILED')
  assert.equal(failure.details?.reason, 'developer-mode-disabled')
  assert.equal(harness.cargo.requests.length, 0)
})

// protects=the output terminal stays open after the test ended, so the learner reads the result, and closes on stop; fails_when=the end closes it or the stop leaves it; no_claim=the editor's terminal rendering
test('the output terminal stays open after the end and closes on stop', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.output(PASSING_OUTPUT)
  harness.debug.end(0)
  const openAfterEnd = harness.terminals[0]?.disposed === false

  // Act
  await harness.run.stop()

  // Assert
  assert.equal(openAfterEnd, true)
  assert.equal(harness.terminals[0]?.disposed, true)
  assert.equal(harness.run.view().state, 'ended')
  assert.equal(harness.run.view().cleanupConfirmed, true)
})

// protects=a pause the learner holds in the native debugger is never resumed by Codebook: continue answers LEARNER_PAUSED; fails_when=the debugger is asked to continue; no_claim=the learner's own continue
test('a continue while the learner holds a pause is refused as learner-paused', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  const identity = harness.debug.learnerPause('Paused for step.')

  // Act
  const failure = await harness.run
    .continue(identity)
    .catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'LEARNER_PAUSED')
  assert.equal(harness.run.view().state, 'learner-paused')
  assert.deepEqual(harness.debug.continued, [])
})

// protects=a continue naming another pause than the current one is refused as STALE_PAUSE; fails_when=the identity is not compared; no_claim=the debugger's own check
test('a continue of a pause that is not the current one is refused as stale', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  const identity = harness.debug.hit(0)

  // Act
  const failure = await harness.run
    .continue({ ...identity, generation: identity.generation + 1 })
    .catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'STALE_PAUSE')
  assert.deepEqual(harness.debug.continued, [])
})

// protects=the running-time limit fails a run that runs too long with run-timeout, and the time paused at a stop does not count; fails_when=paused time counts or the limit never fires; no_claim=the limit's length
test('the running-time limit fails the run and does not count paused time', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.clock.advance(PROGRAM_RUNNING_TIMEOUT_MS - 10_000)
  const identity = harness.debug.hit(0)
  harness.clock.advance(5 * PROGRAM_RUNNING_TIMEOUT_MS)
  const stateWhilePaused = harness.run.view().state
  await harness.run.continue(identity)

  // Act
  harness.clock.advance(9_999)
  const stateBeforeLimit = harness.run.view().state
  harness.clock.advance(1)

  // Assert
  assert.equal(stateWhilePaused, 'paused')
  assert.equal(stateBeforeLimit, 'running')
  assert.equal(harness.run.view().state, 'failed')
  assert.equal(harness.run.view().runFailure?.details?.reason, 'run-timeout')
})

// protects=a stop during the build resolves prepare (no failure), reads stopped, and ends Cargo's process tree; fails_when=prepare rejects, the run reads failed, or the build tree is left; no_claim=the real process group
test('a stop during the build resolves prepare and reads stopped', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace, {
    scripts: { build: () => undefined },
  })
  const preparing = harness.run.prepare()
  await waitUntil(
    () => harness.cargo.requestsOf('build').length === 1,
    'the build started',
    5_000,
  )

  // Act
  await harness.run.stop()
  await preparing

  // Assert
  assert.equal(harness.run.view().state, 'stopped')
  assert.equal(harness.run.view().cleanupConfirmed, true)
  assert.deepEqual(harness.cargo.signals, [
    { kind: 'build', signal: 'SIGTERM' },
  ])
})

// protects=a stop that cannot confirm cleanup throws cleanup-unconfirmed naming what may still run, and a second stop tries again; fails_when=the unconfirmed stop resolves or is cached; no_claim=the debugger's evidence (debugger tests)
test('a stop that cannot confirm cleanup throws and a second stop retries', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.debug.stopResults.push({
    cleanupConfirmed: false,
    remainingProcesses: ['pantry_types-1a2b3c (pid 4242) is still running'],
  })

  // Act
  const first = await harness.run.stop().catch((error: unknown) => error)
  await harness.run.stop()

  // Assert
  assert.ok(first instanceof StudyError)
  assert.equal(first.details?.reason, 'cleanup-unconfirmed')
  assert.match(
    first.message,
    /pantry_types-1a2b3c \(pid 4242\) is still running/,
  )
  assert.equal(harness.debug.stops.length, 2)
  assert.equal(harness.run.view().cleanupConfirmed, true)
})

// protects=output over the capture bound sets outputTruncated and the verdict reads unverified, since a summary may be lost; fails_when=the bound is not enforced or truncated output is judged; no_claim=the 256 KiB value
test('output over the bound is truncated and the verdict reads unverified', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`${'x'.repeat(300 * 1024)}\n`)
  harness.debug.output(PASSING_OUTPUT)
  harness.debug.end(0)

  // Assert
  const view = harness.run.view()
  assert.equal(view.outputTruncated, true)
  assert.equal(view.verdict?.outcome, 'unverified')
})

// protects=a credential the test prints is masked in the output tail and the terminal; fails_when=output reaches the view unmasked; no_claim=every secret shape (redactSecretText owns them)
test('a credential in the test output is masked', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output('connecting to smtps://mailer:pw@smtp:465\r\n')

  // Assert
  assert.deepEqual(harness.run.view().outputTail, [
    'connecting to smtps://mailer:[masked]@smtp:465',
  ])
  assert.ok(
    harness.terminals[0]?.written.every((text) => !text.includes('mailer:pw@')),
  )
})

/**
 * Loads the run with its plan held once it returned, so a test can stop the run after `cargo metadata` exited and before the build, while a real plan would still read the workspace's files.
 * @returns The loaded run class, a promise that settles once the plan returned, and the release of the held plan.
 */
async function loadRunWithHeldPlan() {
  const planReturned = defer<void>()
  const planRelease = defer<void>()
  const heldPlanModule = {
    planRustTestExecution: async (
      ...planArguments: Parameters<typeof planRustTestExecution>
    ) => {
      const plan = await planRustTestExecution(...planArguments)
      planReturned.resolve()
      await planRelease.promise
      return plan
    },
  }
  const loaded = await loadModule<typeof OwnedRustTestRunModule>(
    resolve(__dirname, '../ownedRustTestRun.js'),
    { './utils/planRustTestExecution': heldPlanModule },
  )
  return {
    RunClass: loaded.OwnedRustTestRun,
    planReturned: planReturned.promise,
    releasePlan: planRelease.resolve,
  }
}

// protects=a stop that lands after `cargo metadata` exited and before the build (the plan still canonicalizes a large workspace's members) ends the run as stopped: prepare resolves, no failure is recorded, the run never reads building and no build starts; fails_when=the plan's return moves the stopped run to building, so the build's cancellation reads as the run's failure; no_claim=the length of the real window; seam=the plan the loaded run calls, held after it returned
test('a stop after cargo metadata exited and before the build leaves the run stopped', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const held = await loadRunWithHeldPlan()
  const harness = rustTestRunHarness(workspace, { runClass: held.RunClass })
  const preparing = harness.run.prepare().then(
    () => 'resolved',
    (error: unknown) => error,
  )
  await held.planReturned

  // Act
  const stopping = harness.run.stop()
  held.releasePlan()
  const prepared = await preparing
  await stopping

  // Assert
  assert.equal(prepared, 'resolved')
  const view = harness.run.view()
  assert.equal(view.state, 'stopped')
  assert.equal(view.runFailure, undefined)
  assert.equal(view.cleanupConfirmed, true)
  assert.deepEqual(harness.states, ['stopped'])
  assert.equal(harness.cargo.requestsOf('metadata').length, 1)
  assert.equal(harness.cargo.requestsOf('build').length, 0)
})

// protects=a Cargo process tree that outlives the stop's own end is signalled again and named by its program and pid in cleanup-unconfirmed, and a later stop resolves once the tree is gone, so the run can be released and a new start is not BUSY until the window reloads; fails_when=one unconfirmed Cargo cleanup leaves every later stop refused, or the sentence names no pid; no_claim=a real process group (the fake ignores both signals)
test('a Cargo tree that outlives a stop is named by its pid and a later stop resolves once it is gone', async (context) => {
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
  const firstStop = harness.run.stop().catch((error: unknown) => error)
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
    () => harness.cargo.signals.length === 3,
    'the stop signalled the tree again',
    5_000,
  )
  harness.clock.advance(NODE_SERVER_STOP_DEADLINE_MS)
  const first = await firstStop
  await preparing

  // Act
  build?.exit(null)
  await harness.run.stop()

  // Assert
  assert.ok(first instanceof StudyError)
  assert.equal(first.details?.reason, 'cleanup-unconfirmed')
  assert.deepEqual(first.details?.remainingProcesses, [
    'cargo (process group 4102) may still be running',
  ])
  assert.deepEqual(harness.cargo.signals, [
    { kind: 'build', signal: 'SIGTERM' },
    { kind: 'build', signal: 'SIGKILL' },
    { kind: 'build', signal: 'SIGKILL' },
  ])
  assert.equal(harness.run.view().state, 'stopped')
  assert.equal(harness.run.view().cleanupConfirmed, true)
})

/** libtest's summary of the fixture's test failing. */
const FAILED_SUMMARY =
  'test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 41 filtered out; finished in 0.01s'

// protects=past the 256 KiB bound the output tail keeps rolling, so the chat reads the end of the run (the panic, libtest's summary), while the verdict's input stays frozen and reads unverified; fails_when=the tail freezes at the bound, or truncated output is judged; no_claim=the 80-line and 256 KiB values
test('output past the bound keeps a rolling tail with the run end and the verdict unverified', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  // 1,024 bytes a line: 256 lines fill the bound exactly, so no later chunk fits in it.
  const filler = `${'filler '.repeat(146)}\r\n`

  // Act
  for (let chunk = 0; chunk < 300; chunk++) harness.debug.output(filler)
  harness.debug.output(
    `thread '${RUST_TEST_NAME}' panicked at crates/types/src/near_misses.rs:33:9\n`,
    'stderr',
  )
  harness.debug.output(`${FAILED_SUMMARY}\r\n`)
  harness.debug.end(101)

  // Assert
  const view = harness.run.view()
  assert.equal(view.outputTruncated, true)
  assert.equal(view.verdict?.outcome, 'unverified')
  assert.equal(view.outputTail.length, 80)
  assert.deepEqual(view.outputTail.slice(-2), [
    `[stderr] thread '${RUST_TEST_NAME}' panicked at crates/types/src/near_misses.rs:33:9`,
    FAILED_SUMMARY,
  ])
})

// protects=an unfinished line written before output went past the bound is never joined to text written after it, so the tail shows no line the test never wrote; fails_when=the line before the gap joins the next small chunk (`test … ... ok`); no_claim=where a long line is cut
test('a line unfinished before the bound is never joined to output after it', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()

  // Act
  harness.debug.output(`running 1 test\r\ntest ${RUST_TEST_NAME} ... `)
  harness.debug.output(`${'x'.repeat(300 * 1024)}\n`)
  harness.debug.output('ok\r\n')
  harness.debug.end(0)

  // Assert
  const view = harness.run.view()
  assert.equal(view.verdict?.outcome, 'unverified')
  assert.equal(view.outputTail.at(-1), 'ok')
  assert.ok(
    view.outputTail.every((line) => line !== `test ${RUST_TEST_NAME} ... ok`),
    'a line joined text from both sides of the bound',
  )
})

// protects=two continues of one pause reach the debugger once: the second, sent while the first still waits on the debugger, is refused as STALE_PAUSE at once, and the first resumes the test; fails_when=the pause is reserved only after the debugger's continue, so a second continue fails the run or resumes past the next stop; no_claim=the debugger's own recheck after its disarm wait
test('a second continue of a pause that is being continued is refused as stale', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  const identity = harness.debug.hit(0)
  const continueGate = defer<void>()
  harness.debug.continueGate = continueGate.promise

  // Act
  const first = harness.run.continue(identity)
  let second: unknown = 'pending'
  void harness.run.continue(identity).then(
    () => (second = 'resolved'),
    (error: unknown) => (second = error),
  )
  await waitUntil(
    () => second !== 'pending',
    'the second continue was answered while the first waited',
    5_000,
  )
  continueGate.resolve()
  await first

  // Assert
  assert.ok(second instanceof StudyError)
  assert.equal(second.code, 'STALE_PAUSE')
  assert.deepEqual(harness.debug.continued, [identity])
  assert.equal(harness.run.view().state, 'running')
})

// protects=a continue the debugger refused leaves the pause current, so the same pause can be continued again; fails_when=a refused continue keeps the pause reserved and every later continue of it is stale; no_claim=why the adapter refused
test('a pause whose continue the debugger refused can be continued again', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  const identity = harness.debug.hit(0)
  const refusedGate = defer<void>()
  harness.debug.continueGate = refusedGate.promise
  const refusing = harness.run
    .continue(identity)
    .catch((error: unknown) => error)
  refusedGate.reject(new Error('the adapter refused the continue'))
  const refused = await refusing
  harness.debug.continueGate = undefined

  // Act
  await harness.run.continue(identity)

  // Assert
  assert.ok(refused instanceof Error)
  assert.equal(refused.message, 'the adapter refused the continue')
  assert.deepEqual(harness.debug.continued, [identity, identity])
  assert.equal(harness.run.view().state, 'running')
})
