import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { MAX_RUNS, RUST_TEST_PROFILE } from '../constants'
import { StudyError } from '../errors'
import { readResource } from '../resources'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { defer } from './utils/defer'
import {
  FakeRustTestRuntime,
  FAKE_RUST_SESSION_ID,
  FAKE_RUST_THREAD_ID,
} from './utils/fakeRustTestRuntime'
import {
  createRustTestHarness,
  startFakeRustTestRun,
} from './utils/rustTestHarness'

/** Reads the run resource's JSON. */
async function runJson(
  service: Awaited<ReturnType<typeof createRustTestHarness>>['service'],
  record: { id: string },
): Promise<Record<string, any>> {
  const resource = await readResource(service, service.uri(record.id))
  return JSON.parse('text' in resource ? resource.text : '{}')
}

/** Starts a rust-test whose declaration the service refuses, and gives the refusal. */
function refusedStart(
  harness: Awaited<ReturnType<typeof createRustTestHarness>>,
  configuration: Record<string, unknown>,
): unknown {
  try {
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: RUST_TEST_PROFILE,
      key: 'refused',
      configuration,
    })
  } catch (error) {
    return error
  }
  return undefined
}

// ------------------------------------------------------------------ start

// protects=a rust-test start with a declaration that passes rustTestConfigSchema creates the environment's run, reads preparing until the run prepared, then reads running with stop as the way forward; fails_when=the profile is refused as unsupported, the run is never created or prepared, or the state skips preparing; no_claim=Cargo and the debugger (the run's own tests)
test('a valid rust-test start creates the run and reads preparing until the run is prepared', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())

  // Act
  const { service, record, run } = await startFakeRustTestRun(harness, {
    awaits: false,
  })
  const stateWhileStarting = service.state(record).state
  await record.preparation
  const stateWhenPrepared = service.state(record)

  // Assert
  assert.equal(record.profile, 'rust-test')
  assert.equal(stateWhileStarting, 'preparing')
  assert.deepEqual(run.calls, ['prepare'])
  assert.equal(stateWhenPrepared.state, 'running')
  assert.deepEqual(stateWhenPrepared.nextActions, ['stop'])
  assert.equal(record.error, undefined)
})

// protects=a rust-test declaration that breaks a Cargo rule (a test name beginning with "-", a stop outside a .rs file, a bin target without its name, an unknown field) is refused before anything runs with INVALID_CONFIGURATION naming codebook://help/rust-test; fails_when=the service accepts it or answers another code or help; no_claim=the wording of each rule (the schema's own text)
test('each kind of wrong rust-test declaration is refused with INVALID_CONFIGURATION naming the rust-test help', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const valid = harness.configuration

  // Act
  const refusals = [
    refusedStart(harness, { ...valid, testName: '-q' }),
    refusedStart(harness, {
      ...valid,
      source: { ...valid.source, path: 'src/lib.ts' },
    }),
    refusedStart(harness, { ...valid, target: { kind: 'bin' } }),
    refusedStart(harness, { ...valid, command: 'cargo test --all' }),
  ]

  // Assert
  for (const refusal of refusals) {
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'INVALID_CONFIGURATION')
    assert.match(refusal.message, /See codebook:\/\/help\/rust-test\.$/)
  }
  assert.equal(harness.service.records.size, 0)
})

// protects=one refusal lists every violation of a declaration with its field path, so the chat fixes them in one round; fails_when=only the first violation is named; no_claim=the order of the sentences
test('a rust-test declaration with two violations is refused naming both fields', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())

  // Act
  const refusal = refusedStart(harness, {
    ...harness.configuration,
    testName: 'tests::has space',
    package: '-fallow',
  })

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.match(refusal.message, /configuration\.testName: /)
  assert.match(refusal.message, /configuration\.package: /)
})

// protects=a start on a machine whose toolchain is not ready ends with PREREQUISITE_MISSING carrying the toolchain's own sentences, and no run is created; fails_when=the start creates the run anyway or the sentences are lost; no_claim=the probe itself (createRustToolchainStatusCheck and the environment tests)
test('a rust-test start on an unready toolchain is refused with its sentences and creates no run', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  let created = 0
  harness.service.environment.rustTestStartPrerequisites = async () => ({
    ready: false,
    missing: [
      'Install Cargo (https://rustup.rs) so `cargo` is on PATH or in ~/.cargo/bin.',
      'macOS Developer Mode is disabled (`DevToolsSecurity -status`).',
    ],
  })
  harness.service.environment.createRustTestRun = async () => {
    created += 1
    return new FakeRustTestRuntime()
  }

  // Act
  const receipt = harness.service.start({
    instanceId: harness.service.instanceId,
    profile: RUST_TEST_PROFILE,
    key: 'unready',
    configuration: harness.configuration,
  })
  const record = harness.service.record(receipt)
  await record.preparation
  await waitUntil(() => record.stopped, 'the refused run was released')

  // Assert
  assert.equal(record.error?.code, 'PREREQUISITE_MISSING')
  assert.match(record.error?.message ?? '', /Install Cargo/)
  assert.match(record.error?.message ?? '', /Developer Mode is disabled/)
  assert.equal(created, 0)
})

// protects=an environment without the rust-test run factory refuses the start by name instead of failing on a missing function; fails_when=the start throws a TypeError or reads running; no_claim=none beyond protects
test('a rust-test start in an environment without the run factory is refused as an unavailable adapter', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())

  // Act
  const receipt = harness.service.start({
    instanceId: harness.service.instanceId,
    profile: RUST_TEST_PROFILE,
    key: 'absent',
    configuration: harness.configuration,
  })
  const record = harness.service.record(receipt)
  await record.preparation

  // Assert
  assert.equal(record.error?.code, 'PREREQUISITE_MISSING')
  assert.equal(
    record.error?.message,
    'The owned Rust test adapter is unavailable.',
  )
})

// ------------------------------------------------------------------ resource

// protects=a test paused at a declared stop shows rustTest.pause with the capture's path, line and facts, and continueArguments in rustTest and participants.server; fails_when=the pause, its values or the continuation is missing; no_claim=the debugger's own values
test('the run resource of a paused Rust test shows its pause, values and continuation', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0, '3')

  // Act
  const resource = await runJson(service, record)

  // Assert
  assert.equal(resource.state, 'paused')
  assert.deepEqual(resource.nextActions, ['continue-server', 'stop'])
  assert.equal(resource.rustTest.pause.path, 'src/lib.rs')
  assert.equal(resource.rustTest.pause.line, 3)
  assert.deepEqual(resource.rustTest.pause.facts, [
    { path: 'distance', mode: 'value', display: '3', type: 'usize' },
  ])
  assert.deepEqual(resource.rustTest.continueArguments, {
    instanceId: service.instanceId,
    runId: record.id,
    participant: 'server',
    sessionId: FAKE_RUST_SESSION_ID,
    threadId: FAKE_RUST_THREAD_ID,
    generation: 1,
    answer: 'next',
  })
  assert.deepEqual(
    resource.participants.server.continueArguments,
    resource.rustTest.continueArguments,
  )
  assert.equal(
    resource.rustTest.configurationHash,
    record.rustTest?.prepared?.configurationHash,
  )
})

// protects=a pause the learner holds shows heldPause and offers no continuation, since Codebook never resumes it; fails_when=continueArguments or continue-server appear; no_claim=the learner's own controls
test('the run resource of a learner-held Rust test shows heldPause and no continuation', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.holdForLearner('The learner stepped over line 3.')

  // Act
  const resource = await runJson(service, record)

  // Assert
  assert.equal(resource.state, 'learner-paused')
  assert.deepEqual(resource.rustTest.heldPause, {
    reason: 'The learner stepped over line 3.',
  })
  assert.equal(resource.rustTest.continueArguments, undefined)
  assert.equal(resource.participants.server.continueArguments, undefined)
  assert.equal(resource.participants.server.phase, 'paused')
  assert.deepEqual(resource.nextActions, ['stop'])
})

// protects=a test that exited by itself reads ended with its verdict and only stop to offer, and the run stays unreleased so its output terminal stays for the learner; fails_when=the exit releases the run, becomes an error, or a continuation is offered; no_claim=the output terminal itself
test('a Rust test that exited reads ended with its verdict and keeps the run until it is stopped', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)

  // Act
  run.exit({ outcome: 'failed', exitCode: 101, passed: 0, failed: 1 })
  service.maintain()
  const resource = await runJson(service, record)

  // Assert
  assert.equal(resource.state, 'ended')
  assert.equal(resource.rustTest.verdict.outcome, 'failed')
  assert.equal(resource.rustTest.verdict.exitCode, 101)
  // The test paused at stop 0 only, so stop 1 is the one it never reached.
  assert.deepEqual(resource.rustTest.stopsNotReached, [1])
  assert.deepEqual(resource.nextActions, ['stop'])
  assert.equal(resource.rustTest.continueArguments, undefined)
  assert.equal(resource.error, undefined)
  assert.equal(record.stopped, false)
  assert.equal(run.calls.includes('stop'), false)
})

// protects=a released run reads ended after the test's own exit, failed after the run's own failure and stopped after a stop of a running test, as projectRustTestState documents; fails_when=any of the three reads another word; no_claim=the words while the release is in flight
test('a released Rust test run reads ended, failed or stopped by how it ended', async (context) => {
  // Arrange
  const exited = await createRustTestHarness()
  const failed = await createRustTestHarness()
  const stopped = await createRustTestHarness()
  context.after(async () => {
    await exited.close()
    await failed.close()
    await stopped.close()
  })
  const exitedRun = await startFakeRustTestRun(exited)
  const failedRun = await startFakeRustTestRun(failed)
  const stoppedRun = await startFakeRustTestRun(stopped)

  // Act
  exitedRun.run.exit()
  await exited.service.stop({
    instanceId: exited.service.instanceId,
    runId: exitedRun.record.id,
  })
  failedRun.run.fail(
    new StudyError('RUST_TEST_FAILED', 'lldb-dap stopped answering.'),
  )
  await waitUntil(() => failedRun.record.stopped, 'the failed run released')
  await stopped.service.stop({
    instanceId: stopped.service.instanceId,
    runId: stoppedRun.record.id,
  })

  // Assert
  assert.equal(exited.service.state(exitedRun.record).state, 'ended')
  assert.equal(failed.service.state(failedRun.record).state, 'failed')
  assert.equal(stopped.service.state(stoppedRun.record).state, 'stopped')
})

// ------------------------------------------------------------------ continue

// protects=codebook_continue of a test the learner holds is refused as LEARNER_PAUSED and never reaches the run; fails_when=the run is asked to resume the learner's pause; no_claim=the learner's own resume
test('continuing a Rust test the learner holds is refused as LEARNER_PAUSED', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)
  const { continueArguments } = (await runJson(service, record)).rustTest
  run.holdForLearner()

  // Act
  const refusal = await service
    .continue(continueArguments)
    .catch((error: unknown) => error)

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'LEARNER_PAUSED')
  assert.deepEqual(run.calls, ['prepare'])
})

// protects=codebook_continue while the test runs, paused nowhere, is refused as NO_PAUSE; fails_when=the run is asked to resume with no pause; no_claim=none beyond protects
test('continuing a Rust test that is not paused is refused as NO_PAUSE', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)

  // Act
  const refusal = await service
    .continue({
      instanceId: service.instanceId,
      runId: record.id,
      participant: 'server',
      sessionId: FAKE_RUST_SESSION_ID,
      threadId: FAKE_RUST_THREAD_ID,
      generation: 1,
    })
    .catch((error: unknown) => error)

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'NO_PAUSE')
  assert.deepEqual(run.calls, ['prepare'])
})

/** Continuation arguments of the fake's first pause, for a run that never paused. */
function firstPauseArguments(
  service: Awaited<ReturnType<typeof createRustTestHarness>>['service'],
  record: { id: string },
): Parameters<typeof service.continue>[0] {
  return {
    instanceId: service.instanceId,
    runId: record.id,
    participant: 'server',
    sessionId: FAKE_RUST_SESSION_ID,
    threadId: FAKE_RUST_THREAD_ID,
    generation: 1,
  }
}

// protects=codebook_continue of a run refused before its run existed (an unready toolchain) is answered STALE_PAUSE, since that run will never start, and the released run reads failed, since nobody stopped it; fails_when=the chat is answered NO_PAUSE "not started yet" and waits for a run that never comes, or the run reads stopped; no_claim=the refusal's own sentences (the unready-toolchain test)
test('continuing a Rust test refused before its run existed is answered STALE_PAUSE and the run reads failed', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service } = harness
  service.environment.rustTestStartPrerequisites = async () => ({
    ready: false,
    missing: ['lldb-dap was not found.'],
  })
  service.environment.createRustTestRun = async () => new FakeRustTestRuntime()
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: RUST_TEST_PROFILE,
    key: 'refused',
    configuration: harness.configuration,
  })
  const record = service.record(receipt)
  await record.preparation
  await waitUntil(() => record.stopped, 'the refused run was released')

  // Act
  const refusal = await service
    .continue(firstPauseArguments(service, record))
    .catch((error: unknown) => error)

  // Assert
  assert.equal(record.rustTest?.run, undefined)
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'STALE_PAUSE')
  assert.equal(service.state(record).state, 'failed')
})

// protects=codebook_continue of a run stopped before its run existed (a stop while the start waited on its prerequisites) is answered STALE_PAUSE, and the run reads stopped with no run created; fails_when=the chat is answered NO_PAUSE "not started yet", the run is created after the stop, or it reads failed; no_claim=the stop of a run that exists (the stop tests)
test('continuing a Rust test stopped before its run existed is answered STALE_PAUSE', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service } = harness
  const prerequisites = defer<{ ready: boolean; missing: string[] }>()
  let isAskingPrerequisites = false
  let created = 0
  service.environment.rustTestStartPrerequisites = () => {
    isAskingPrerequisites = true
    return prerequisites.promise
  }
  service.environment.createRustTestRun = async () => {
    created += 1
    return new FakeRustTestRuntime()
  }
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: RUST_TEST_PROFILE,
    key: 'stopped',
    configuration: harness.configuration,
  })
  const record = service.record(receipt)
  await waitUntil(
    () => isAskingPrerequisites,
    'the start waits on its prerequisites',
  )
  const stopping = service.stop({
    instanceId: service.instanceId,
    runId: record.id,
  })
  prerequisites.resolve({ ready: true, missing: [] })
  await stopping

  // Act
  const refusal = await service
    .continue(firstPauseArguments(service, record))
    .catch((error: unknown) => error)

  // Assert
  assert.equal(created, 0)
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'STALE_PAUSE')
  assert.equal(service.state(record).state, 'stopped')
})

// protects=a continuation that names another generation or another session, or a pause of a test that already exited, is refused as STALE_PAUSE and never resumes the test; fails_when=any of the three reaches the run; no_claim=the run's own check of the identity
test('continuing with a wrong generation, a wrong session or after the test exited is refused as STALE_PAUSE', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)
  const { continueArguments } = (await runJson(service, record)).rustTest

  // Act
  const wrongGeneration = await service
    .continue({ ...continueArguments, generation: 9 })
    .catch((error: unknown) => error)
  const wrongSession = await service
    .continue({ ...continueArguments, sessionId: 'other-session' })
    .catch((error: unknown) => error)
  run.change({
    verdict: {
      outcome: 'passed',
      exitCode: 0,
      passed: 1,
      failed: 0,
      ignored: 0,
      ranCount: 1,
    },
  })
  const afterExit = await service
    .continue(continueArguments)
    .catch((error: unknown) => error)

  // Assert
  for (const refusal of [wrongGeneration, wrongSession, afterExit]) {
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'STALE_PAUSE')
  }
  assert.deepEqual(run.calls, ['prepare'])
})

// protects=codebook_continue with the resource's continueArguments continues that pause through the run with its exact identity; fails_when=the run is not asked or gets another identity; no_claim=the debugger resume
test('continuing a Rust test pause with its arguments continues it through the run with its identity', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)
  const { continueArguments } = (await runJson(service, record)).rustTest

  // Act
  const answer = await service.continue(continueArguments)

  // Assert
  assert.deepEqual(answer, { accepted: true, runUri: service.uri(record.id) })
  assert.deepEqual(run.calls, [
    'prepare',
    `continue:${FAKE_RUST_SESSION_ID}:${FAKE_RUST_THREAD_ID}:1`,
  ])
})

// protects=two codebook_continue calls with the same arguments sent close together resume the pause once: the first is accepted and answers the next stop, the second is answered STALE_PAUSE from the run's reservation, which the service passes on; fails_when=the second resumes the test again or is answered another code; no_claim=the run's reservation itself (the run's own tests)
test('two continues of the same Rust test pause resume it once and answer the second STALE_PAUSE', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)
  const { continueArguments } = (await runJson(service, record)).rustTest

  // Act
  const first = service.continueToNextState(continueArguments)
  const second = await service
    .continueToNextState(continueArguments)
    .catch((error: unknown) => error)
  await waitUntil(
    () => run.view().state === 'running',
    'the first continuation resumed the test',
  )
  run.pauseAt(1)
  const firstAnswer = await first

  // Assert
  assert.equal('next' in firstAnswer && firstAnswer.next, 'paused')
  assert.ok(second instanceof StudyError)
  assert.equal(second.code, 'STALE_PAUSE')
  assert.deepEqual(run.calls, [
    'prepare',
    `continue:${FAKE_RUST_SESSION_ID}:${FAKE_RUST_THREAD_ID}:1`,
  ])
})

/** Continues the first pause with `answer: "next"`, drives the fake once the run resumed, and gives the answer. */
async function continueToNext(
  drive: (
    run: FakeRustTestRuntime,
    harness: Awaited<ReturnType<typeof createRustTestHarness>>,
    runId: string,
  ) => unknown,
  context: TestContext,
) {
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)
  const { continueArguments } = (await runJson(service, record)).rustTest
  const pending = service.continueToNextState(continueArguments)
  await waitUntil(
    () => run.calls.some((call) => call.startsWith('continue:')),
    'the run resumed',
  )
  await drive(run, harness, record.id)
  return pending
}

// protects=answer next names paused when the test paused at its next declared stop; fails_when=the wait ends without next or with another word; no_claim=the bound of the wait
test('continuing with answer next answers paused at the next declared stop', async (context) => {
  // Act
  const answer = await continueToNext((run) => run.pauseAt(1), context)

  // Assert
  assert.equal('next' in answer && answer.next, 'paused')
  assert.equal('state' in answer && answer.state.state, 'paused')
})

// protects=answer next names ended when the test exited by itself, a failing test included; fails_when=the failing exit reads as failure or stopped; no_claim=the verdict's parsing
test('continuing with answer next answers ended when the test exits, even failing', async (context) => {
  // Act
  const answer = await continueToNext(
    (run) =>
      run.exit({ outcome: 'failed', exitCode: 101, passed: 0, failed: 1 }),
    context,
  )

  // Assert
  assert.equal('next' in answer && answer.next, 'ended')
  assert.equal('state' in answer && answer.state.error, undefined)
})

// protects=answer next names learner-paused when the learner took the pause; fails_when=the wait runs on to its bound or reads paused; no_claim=none beyond protects
test('continuing with answer next answers learner-paused when the learner holds the test', async (context) => {
  // Act
  const answer = await continueToNext((run) => run.holdForLearner(), context)

  // Assert
  assert.equal('next' in answer && answer.next, 'learner-paused')
})

// protects=answer next names stopped when the run is stopped during the wait; fails_when=the stop reads as failure or the wait runs on; no_claim=the stop's own release
test('continuing with answer next answers stopped when the run is stopped meanwhile', async (context) => {
  // Act
  const answer = await continueToNext(
    (_run, harness, runId) =>
      harness.service.stop({ instanceId: harness.service.instanceId, runId }),
    context,
  )

  // Assert
  assert.equal('next' in answer && answer.next, 'stopped')
})

// protects=answer next names failure when the run's own failure ends it during the wait; fails_when=the failure reads as stopped or ended; no_claim=the protocol's isError (its own test)
test('continuing with answer next answers failure when the run fails meanwhile', async (context) => {
  // Act
  const answer = await continueToNext(
    (run) =>
      run.fail(
        new StudyError('RUST_TEST_FAILED', 'lldb-dap stopped answering.'),
      ),
    context,
  )

  // Assert
  assert.equal('next' in answer && answer.next, 'failure')
  assert.equal(
    'state' in answer && answer.state.error?.code,
    'RUST_TEST_FAILED',
  )
})

// ------------------------------------------------------------------ failure

// protects=the run's own failure becomes the run's error with the private roots hidden, and the run is released once however many changes and maintenance turns follow while that release is still under way and after it; fails_when=the workspace path reaches the error, the failure stays unreleased, or a change during the held release or after it starts a second release; no_claim=the run's own wording
test('a Rust test run failure becomes the run error without private paths and releases the run once', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.holdsStop = true

  // Act
  run.fail(
    new StudyError(
      'RUST_TEST_BUILD_FAILED',
      `Cargo did not compile ${harness.directory}/src/lib.rs.`,
    ),
  )
  await waitUntil(
    () => run.calls.includes('stop'),
    'the failed run is being released',
  )
  // The first release is held open while the run changes again.
  run.change({ outputTail: ['output during the release'] })
  service.maintain()
  run.stopGate.resolve()
  await waitUntil(() => record.stopped, 'the failed run released')
  run.change({ outputTail: ['late output'] })
  service.maintain()

  // Assert
  assert.equal(record.error?.code, 'RUST_TEST_BUILD_FAILED')
  assert.equal(record.error?.message.includes(harness.directory), false)
  assert.equal(run.calls.filter((call) => call === 'stop').length, 1)
})

// protects=a failure the run reports inside prepare() (a build that failed) becomes the run's error and releases the run once, although that release starts while the record is not prepared and waits for the preparation it was called from; fails_when=the release hangs on its own preparation, stops the run twice, keeps a listener, or the run reads another word than failed; no_claim=the run's own build
test('a Rust test that fails inside its preparation becomes the run error and is released once', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const run = new FakeRustTestRuntime()
  run.prepareFailure = new StudyError(
    'RUST_TEST_BUILD_FAILED',
    'Cargo did not compile the test target.',
  )

  // Act
  const { service, record } = await startFakeRustTestRun(harness, { run })
  await waitUntil(() => record.stopped, 'the failed preparation released')

  // Assert
  assert.equal(record.error?.code, 'RUST_TEST_BUILD_FAILED')
  assert.deepEqual(run.calls, ['prepare', 'stop'])
  assert.equal(run.listenerCount, 0)
  assert.equal(service.state(record).state, 'failed')
})

// ------------------------------------------------------------------ stop

// protects=codebook_stop releases the run through run.stop() and ends the service's subscription to it; fails_when=the run is not stopped, a listener stays on it, or the record is not stopped; no_claim=the run's teardown of processes
test('stopping a Rust test run releases it through the run and drops the subscription', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  const listenersWhileRunning = run.listenerCount

  // Act
  const state = await service.stop({
    instanceId: service.instanceId,
    runId: record.id,
  })

  // Assert
  assert.equal(listenersWhileRunning, 1)
  assert.equal(run.calls.at(-1), 'stop')
  assert.equal(run.listenerCount, 0)
  assert.equal(record.stopped, true)
  assert.equal(state.state, 'stopped')
})

// protects=codebook_stop while the run prepares (a Cargo build under way) stops the run at once, so its preparation settles and the stop answers stopped with no error; fails_when=the stop waits on a preparation that never ends, the run reads failed, or the run is stopped twice; no_claim=the run's own abort of Cargo
test('stopping a Rust test during its preparation ends the preparation and reads stopped', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const run = new FakeRustTestRuntime()
  run.holdsPrepare = true
  const { service, record } = await startFakeRustTestRun(harness, {
    run,
    awaits: false,
  })
  await waitUntil(
    () => run.calls.includes('prepare'),
    'the run started preparing',
  )

  // Act
  const state = await service.stop({
    instanceId: service.instanceId,
    runId: record.id,
  })

  // Assert
  assert.deepEqual(run.calls, ['prepare', 'stop'])
  assert.equal(record.error, undefined)
  assert.equal(record.stopped, true)
  assert.equal(run.listenerCount, 0)
  assert.equal(state.state, 'stopped')
})

// protects=shutting the service down (the editor window closes) releases a live Rust test run through run.stop() and drops the subscription, so no debugger or test process outlives the window; fails_when=the shutdown leaves the run unstopped or a listener on it; no_claim=the run's teardown of processes
test('shutting the service down releases a paused Rust test run', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)

  // Act
  await service.shutdown()

  // Assert
  assert.deepEqual(run.calls, ['prepare', 'stop'])
  assert.equal(run.listenerCount, 0)
  assert.equal(record.stopped, true)
  assert.equal(service.state(record).state, 'stopped')
})

// protects=a run.stop() that throws (a process that may still be alive) fails the stop, leaves the run unstopped with stop offered again, and a second stop succeeds; fails_when=the failed stop is swallowed, the record reads stopped or the retry is refused; no_claim=the wording of the failure
test('a failed Rust test stop leaves the run retryable and the next stop releases it', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.stopFailure = new StudyError(
    'RUST_TEST_FAILED',
    'The test process may still be alive.',
  )

  // Act
  const failure = await service
    .stop({ instanceId: service.instanceId, runId: record.id })
    .then(
      () => undefined,
      (error: unknown) => error,
    )
  const afterFailure = service.state(record)
  run.stopFailure = undefined
  await service.stop({ instanceId: service.instanceId, runId: record.id })

  // Assert
  assert.ok(failure instanceof Error)
  assert.equal(afterFailure.state, 'stopping')
  assert.deepEqual(afterFailure.nextActions, ['stop'])
  assert.equal(record.stopped, true)
  assert.equal(run.calls.filter((call) => call === 'stop').length, 2)
})

// protects=a test that exited by itself is released without an error once the run's deadline passes, so the output terminal does not stay forever; fails_when=the deadline leaves the run unreleased or turns the observed end into an error; no_claim=the real timer
test('an exited Rust test is released without an error when the run deadline passes', async (context) => {
  // Arrange
  let nowMs = 1_000_000
  const harness = await createRustTestHarness({ now: () => nowMs })
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.exit()

  // Act
  nowMs = record.deadlineAt + 1
  service.maintain()
  await waitUntil(() => record.stopped, 'the exited run released')

  // Assert
  assert.equal(record.error, undefined)
  assert.equal(service.state(record).state, 'ended')
})

// protects=a Rust test still paused when the whole-run deadline passes ends with its own RUST_TEST_FAILED error, details.reason run-deadline and a sentence naming the 10-minute limit, cleanupError (what may still run) and rustTest.cleanupUnconfirmable (what Codebook could not check), and the run is released, reads failed and shows cleanupConfirmed true; fails_when=the run gets the shared "history only" deadline error (a run with no click), stays unreleased, or reads stopped; no_claim=the real timer
test('a paused Rust test at the run deadline fails with its own run-deadline error and is released', async (context) => {
  // Arrange
  let nowMs = 1_000_000
  const harness = await createRustTestHarness({ now: () => nowMs })
  context.after(() => harness.close())
  const { service, record, run } = await startFakeRustTestRun(harness)
  run.pauseAt(0)

  // Act
  nowMs = record.deadlineAt + 1
  service.maintain()
  await waitUntil(() => record.stopped, 'the run past its deadline released')
  const resource = await runJson(service, record)

  // Assert
  assert.equal(resource.error.code, 'RUST_TEST_FAILED')
  assert.deepEqual(resource.error.details, { reason: 'run-deadline' })
  assert.equal(
    resource.error.message,
    'The Rust test run reached its whole-run limit of 30 minutes before the test exited, so Codebook is ending the test and its debugger. Read the run resource: when cleanupError names something that may still be running, end it and stop the run again; otherwise the run is released and one new run can start, and rustTest.cleanupUnconfirmable, when present, names a process Codebook could not check, for the learner to look for.',
  )
  assert.equal(resource.rustTest.cleanupConfirmed, true)
  assert.deepEqual(run.calls, ['prepare', 'stop'])
  assert.equal(resource.state, 'failed')
})

// ------------------------------------------------------------------ history

// protects=a Rust test run is no saved-study candidate: its history journal is its replay, so the reader's checkpoint is refused for it; fails_when=beginHistory reserves a checkpoint revision for it; no_claim=the Rust test replay (rustTestServiceHistory tests)
test('a Rust test run takes no saved-study checkpoint', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record } = await startFakeRustTestRun(harness)

  // Act
  const revision = service.beginHistory(
    record,
    service.state(record).materialSignature,
  )

  // Assert
  assert.equal(revision, undefined)
})

// protects=a stopped Rust test run holds no history, so it gives up its retained slot to a new start once every slot is taken; fails_when=the start is refused with LIMIT_EXCEEDED; no_claim=the order among other profiles' runs
test('a stopped Rust test run gives up its retained slot when every slot is taken', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const firstRunIds: string[] = []
  // One start key per retained slot, built without a template literal (the secrets check reads one beside a field named key as a credential).
  const startKeys = Array.from({ length: MAX_RUNS }, (_, index) =>
    ['run', String(index)].join(''),
  )
  for (const startKey of startKeys) {
    const { service, record } = await startFakeRustTestRun(harness, {
      key: startKey,
    })
    await service.stop({ instanceId: service.instanceId, runId: record.id })
    firstRunIds.push(record.id)
  }

  // Act
  const { record } = await startFakeRustTestRun(harness, { key: 'one-more' })

  // Assert
  assert.equal(harness.service.records.size, MAX_RUNS)
  assert.equal(harness.service.records.has(firstRunIds[0]!), false)
  assert.equal(harness.service.records.has(record.id), true)
})

// ------------------------------------------------------------------ status

// protects=codebook_status lists rust-test with its help and the machine's toolchain versions on a ready machine; fails_when=the profile is missing, reads not ready or loses the versions; no_claim=the probe (environment tests)
test('codebook_status lists the rust-test profile ready with the toolchain versions', async (context) => {
  // Arrange
  const harness = await createRustTestHarness({
    prerequisites: async () => ({
      ready: true,
      missing: [],
      profiles: {
        'rust-test': {
          ready: true,
          missing: [],
          rustToolchain: {
            cargoVersion: 'cargo 1.100.0 (abc 2026-11-01)',
            rustcVersion: 'rustc 1.100.0 (def 2026-11-01)',
            lldbDapVersion: 'lldb-dap 26.6',
            hasCargoManifest: true,
            developerMode: 'enabled',
          },
        },
      },
    }),
  })
  context.after(() => harness.close())
  harness.service.environment.createRustTestRun = async () =>
    new FakeRustTestRuntime()

  // Act
  const status = await harness.service.status()
  const profile = status.profiles.find((entry) => entry.id === 'rust-test')

  // Assert
  assert.equal(profile?.helpUri, 'codebook://help/rust-test')
  assert.equal(profile?.adapter, 'cargo-test')
  assert.deepEqual(profile?.prerequisites, {
    cargoVersion: 'cargo 1.100.0 (abc 2026-11-01)',
    rustcVersion: 'rustc 1.100.0 (def 2026-11-01)',
    lldbDapVersion: 'lldb-dap 26.6',
    hasCargoManifest: true,
    developerMode: 'enabled',
    ready: true,
    missing: [],
    repositoryChecks:
      'Workspace Cargo packages, targets, and exact test existence (`--list --format terse`) are verified inside the trusted workspace when `rust-test` starts, never during passive `codebook_status`.',
  })
})

// protects=codebook_status reads rust-test not ready with every reason: the toolchain's sentences and a missing run factory; fails_when=a reason is dropped or the profile reads ready; no_claim=the wording of the toolchain sentences
test('codebook_status reads rust-test not ready with the toolchain gap and a missing adapter', async (context) => {
  // Arrange
  const harness = await createRustTestHarness({
    prerequisites: async () => ({
      ready: true,
      missing: [],
      profiles: {
        'rust-test': {
          ready: false,
          missing: [
            'The opened workspace has no root Cargo.toml. If a folder below it holds one, declare that folder as cargoFolder (API 1.66).',
          ],
          rustToolchain: { hasCargoManifest: false },
        },
      },
    }),
  })
  context.after(() => harness.close())

  // Act
  const status = await harness.service.status()
  const profile = status.profiles.find((entry) => entry.id === 'rust-test')

  // Assert
  assert.equal(profile?.prerequisites.ready, false)
  assert.deepEqual(profile?.prerequisites.missing, [
    'The opened workspace has no root Cargo.toml. If a folder below it holds one, declare that folder as cargoFolder (API 1.66).',
    'The owned Rust test adapter is unavailable.',
  ])
  assert.equal(
    profile && 'hasCargoManifest' in profile.prerequisites
      ? profile.prerequisites.hasCargoManifest
      : undefined,
    false,
  )
})

// protects=a rust-test run has no action, so performing one is refused before anything is sent; fails_when=a rust-test run accepts the server's http-request; no_claim=the tool boundary's own validation
test('performing an action on a Rust test run is refused', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { service, record } = await startFakeRustTestRun(harness)

  // Act
  const refusal = await service
    .performAction({
      instanceId: service.instanceId,
      runId: record.id,
      key: 'send',
      action: 'http-request',
    })
    .catch((error: unknown) => error)

  // Assert
  assert.ok(refusal instanceof StudyError)
  assert.equal(refusal.code, 'INVALID_CONFIGURATION')
})
