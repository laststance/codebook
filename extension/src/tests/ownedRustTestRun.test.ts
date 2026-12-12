import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RUST_TEST_RUN_TIMEOUT_MS } from '../constants'
import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { defer } from './utils/defer'
import type { RustCommandScripts } from './utils/rustCommandSpawner'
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
  assert.equal(input?.cwd, workspace.packageRoots['fallow-types'])
  assert.equal(input?.environment.RUST_MIN_STACK, '16777216')
  assert.equal(
    input?.environment.CARGO_MANIFEST_DIR,
    workspace.packageRoots['fallow-types'],
  )
  assert.deepEqual(input?.adapterEnvironment, {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/learner',
  })
  assert.deepEqual(input?.initCommands, [
    'command script import "/rust/lib/rustlib/etc/lldb_lookup.py"',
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
          control.stdout('levenshtein::tests::other: test\n')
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

// protects=the running-time limit fails a run that runs too long with run-timeout, and the time paused at a stop does not count; fails_when=paused time counts or the limit never fires; no_claim=the 60 s value
test('the running-time limit fails the run and does not count paused time', async (context) => {
  // Arrange
  const workspace = await createRustWorkspace(context)
  const harness = rustTestRunHarness(workspace)
  await harness.run.prepare()
  harness.clock.advance(RUST_TEST_RUN_TIMEOUT_MS - 10_000)
  const identity = harness.debug.hit(0)
  harness.clock.advance(5 * RUST_TEST_RUN_TIMEOUT_MS)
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
    remainingProcesses: ['fallow_types-1a2b3c (pid 4242) is still running'],
  })

  // Act
  const first = await harness.run.stop().catch((error: unknown) => error)
  await harness.run.stop()

  // Assert
  assert.ok(first instanceof StudyError)
  assert.equal(first.details?.reason, 'cleanup-unconfirmed')
  assert.match(
    first.message,
    /fallow_types-1a2b3c \(pid 4242\) is still running/,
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
  harness.debug.output(
    'connecting to postgres://app:hunter2@db:5432/orders\r\n',
  )

  // Assert
  assert.deepEqual(harness.run.view().outputTail, [
    'connecting to postgres://app:[masked]@db:5432/orders',
  ])
  assert.ok(
    harness.terminals[0]?.written.every((text) => !text.includes('hunter2')),
  )
})
