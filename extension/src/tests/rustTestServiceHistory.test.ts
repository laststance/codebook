import assert from 'node:assert/strict'
import { readdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import { RUST_TEST_HISTORY_DIRECTORY } from '../constants'
import { StudyError } from '../errors'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { rustTestHelp } from '../rustTestHelp'
import { describeRustTestProfile } from '../rustTestProfile'
import { startServer } from '../server'
import type { StudyRecord, StudyService } from '../service'

import { scriptMaterialCiting } from './utils/nodeScriptHistoryFixture'
import {
  createRustTestHarness,
  recordRustTestHistories,
  RUST_FIXTURE_SOURCE,
  startFakeRustTestRun,
} from './utils/rustTestHarness'

/** The SHA-256 of the cited `src/lib.rs`, which every recorded stop names. */
const SOURCE_HASH = sha256(RUST_FIXTURE_SOURCE)

/**
 * Reads a run's resource as the chat reads it.
 * @param service - The service that holds the run.
 * @param record - The run.
 * @returns The parsed run resource.
 */
async function readRun(service: StudyService, record: StudyRecord) {
  const resource = await readResource(service, service.uri(record.id))
  return JSON.parse('text' in resource ? resource.text : '{}')
}

/**
 * Reads the JSON a one-page history resource carries in its `content`.
 * @param resource - What {@link readResource} answered.
 * @returns The parsed content.
 */
function readPageContent(resource: Awaited<ReturnType<typeof readResource>>) {
  assert.ok('text' in resource)
  return JSON.parse(JSON.parse(resource.text).content)
}

/**
 * Waits until a Rust test run's history sealed and its summary was read.
 * @param record - The rust-test run.
 */
async function historySealed(record: StudyRecord): Promise<void> {
  await waitUntil(
    () =>
      record.rustTest?.history?.status === 'sealed' &&
      record.rustTest.history.sealed !== undefined,
    "the Rust test run's history sealed",
  )
}

/**
 * Reads the codes of the reasons the one Rust test history the repository lists is partial for.
 * @param repository - The repository the service wrote to.
 * @returns The summary and its reason codes, in the seal's order.
 */
async function onlyRustSummary(
  repository: Awaited<ReturnType<typeof recordRustTestHistories>>['repository'],
) {
  const { rustTests } = await repository.listByProfile()
  assert.equal(rustTests.length, 1)
  const summary = rustTests[0]!
  return {
    summary,
    codes: summary.captureMissing.map((reason) => reason.code),
  }
}

// protects=a Rust test run that reaches both stops and passes is recorded and sealed at its verdict while the output terminal stays open, its run resource reads the sealed history with nothing missing and offers save-node-learning before the run is released; fails_when=the service does not begin the history, does not hand the run its sink, seals only at the release, or leaves save-node-learning out of nextActions; no_claim=the real run's reports to the sink (ownedRustTestRun tests)
test('a passing Rust test run with two stops is sealed at its verdict and offers save-node-learning before its release', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })

  // Act
  run.print('running 1 test\n')
  run.pauseAt(0)
  run.pauseAt(1, '9')
  run.exit()
  await historySealed(record)
  const state = await readRun(service, record)
  const { summary, codes } = await onlyRustSummary(repository)

  // Assert
  assert.equal(record.stopped, false)
  assert.equal(state.state, 'ended')
  assert.equal(state.rustTest.history, 'sealed')
  assert.equal(
    state.rustTest.historyUri,
    `codebook://node-history/${service.instanceId}_${record.id}`,
  )
  assert.deepEqual(state.rustTest.captureMissing, [])
  assert.equal(state.rustTest.captureMissingCount, 0)
  assert.equal(state.rustTest.learningCoverage === 'complete', false)
  assert.deepEqual(state.nextActions, ['stop', 'save-node-learning'])
  assert.deepEqual(codes, [])
  assert.equal(summary.status, 'complete')
  assert.equal(summary.testName, 'tests::closest_match_finds_typo')
  assert.equal(summary.packageName, 'fixture-crate')
  assert.equal(summary.outcome, 'passed')
  assert.equal(summary.reachedStopCount, 2)
  assert.equal(summary.declaredStopCount, 2)
})

// protects=codebook_stop at a pause seals the Rust history with a derived stopped end, read as partial with RUN_STOPPED and the stop never reached; fails_when=stopRecord does not seal the Rust history, or the seal names a failure for a clean stop; no_claim=the Save click (slice D)
test('a Rust test run stopped at its first pause is saved as partial with RUN_STOPPED and its second stop not reached', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  run.pauseAt(0)

  // Act
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const state = await readRun(service, record)
  const { summary, codes } = await onlyRustSummary(repository)

  // Assert
  assert.equal(record.rustTest?.history?.status, 'sealed')
  assert.equal(summary.status, 'partial')
  assert.equal(summary.endKind, 'stopped')
  assert.deepEqual(codes, [
    'RUST_TEST_HISTORY_RUN_STOPPED',
    'RUST_TEST_HISTORY_STOP_NOT_REACHED',
  ])
  assert.equal(state.rustTest.history, 'sealed')
  assert.equal(state.rustTest.captureMissingCount, 2)
})

// Value: protects=closing the editor window (the service's shutdown) at a pause seals the Rust history with a derived stopped end, read as partial with RUN_STOPPED, so a closed window leaves a replay and no unsealed folder; fails_when=the shutdown releases the run without sealing its history (a seal skipped while the service shuts down), so the folder lists as recording or interrupted; why_new=every other Rust seal test ends the run through codebook_stop, the verdict, a failure or the deadline, never the shutdown; seam=none; no_claim=the editor's own deactivation order
test('closing the window at a pause seals the Rust test history as partial with RUN_STOPPED', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  run.pauseAt(0)

  // Act
  await service.shutdown()
  const { summary, codes } = await onlyRustSummary(repository)

  // Assert
  assert.equal(record.rustTest?.history?.status, 'sealed')
  assert.equal(summary.status, 'partial')
  assert.equal(summary.endKind, 'stopped')
  assert.deepEqual(codes, [
    'RUST_TEST_HISTORY_RUN_STOPPED',
    'RUST_TEST_HISTORY_STOP_NOT_REACHED',
  ])
})

// Value: protects=a stop (the stop path codebook_stop, Save and the learner share) that lands while the Rust history is starting creates no run (no Cargo, no debugger) and the stop seals the begun history, which leaves no folder since nothing was recorded; fails_when=the run is still created once the history began (the check after the history's start is dropped), or the begun history is left unsealed on disk; why_new=the other stop tests stop before the start or during the run's own preparation, never while the history starts; seam=none; no_claim=the real storage's start time
test('a stop while the Rust test history starts creates no run and leaves no history folder', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, learningDirectory, run } = await recordRustTestHistories(
    harness,
    context,
  )
  const histories = repository.rustTestHistories
  const startHistory = histories.start.bind(histories)
  let releaseStart = (): void => undefined
  const startHeld = new Promise<void>((resolve) => {
    releaseStart = resolve
  })
  let startAsked = false
  histories.start = async (...input: Parameters<typeof startHistory>) => {
    startAsked = true
    await startHeld
    return startHistory(...input)
  }
  const { service, record } = await startFakeRustTestRun(harness, {
    run,
    awaits: false,
  })
  await waitUntil(() => startAsked, 'the Rust test history start was asked')

  // Act
  const stopped = service.stop({
    instanceId: service.instanceId,
    runId: record.id,
  })
  await waitUntil(() => record.stopping, 'the stop reached the run')
  releaseStart()
  const state = await stopped
  const folders = await readdir(
    join(learningDirectory, RUST_TEST_HISTORY_DIRECTORY),
  ).catch(() => [])

  // Assert
  assert.equal(state.state, 'stopped')
  assert.deepEqual(run.calls, [])
  assert.equal(run.history, undefined)
  assert.equal(record.rustTest?.history?.status, 'sealed')
  assert.deepEqual(folders, [])
})

// protects=a stop whose required value could not be read keeps the Rust history partial with VALUE_UNAVAILABLE although the test passed; fails_when=the unread value is dropped on its way to the history, so the run reads complete; no_claim=how the debugger fails to read a value (vscodeRustLldbDebugger tests)
test('a Rust test run with an unread required value reads partial with VALUE_UNAVAILABLE', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })

  // Act
  run.pauseAt(0, '3', { unavailable: ['value:distance'] })
  run.pauseAt(1)
  run.exit()
  await historySealed(record)
  const state = await readRun(service, record)
  const { summary, codes } = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.status, 'partial')
  assert.deepEqual(codes, ['RUST_TEST_HISTORY_VALUE_UNAVAILABLE'])
  assert.deepEqual(
    state.rustTest.captureMissing.map(
      (reason: { code: string }) => reason.code,
    ),
    ['RUST_TEST_HISTORY_VALUE_UNAVAILABLE'],
  )
})

// protects=a stop whose Locals the debugger did not list in time keeps the Rust history partial with SNAPSHOT_MISSING; fails_when=a snapshot without values counts as presentable, so the run reads complete; no_claim=the snapshot's construction from the debugger's answers (buildRustStopSnapshot tests)
test('a Rust test run whose stop listed no Locals reads partial with SNAPSHOT_MISSING', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, run } = await recordRustTestHistories(harness, context)
  const { record } = await startFakeRustTestRun(harness, { run })

  // Act
  run.pauseAt(0, '3', { localsListed: false })
  run.pauseAt(1)
  run.exit()
  await historySealed(record)
  const { summary, codes } = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.status, 'partial')
  assert.deepEqual(codes, ['RUST_TEST_HISTORY_SNAPSHOT_MISSING'])
})

// protects=when the whole-run deadline is accepted before the test exited, the Rust history's end is settled as failed with RUST_TEST_FAILED and run-deadline at once, so an exit that arrives during the release does not become the journal's end; fails_when=endRustTestAtDeadline settles no end and the late exit is recorded as a passing test, or the end reads stopped; no_claim=the real timer and the real run's exit
test('a Rust test that exits after the deadline was accepted is recorded as failed at run-deadline', async (context) => {
  // Arrange
  let nowMs = 1_000_000
  const harness = await createRustTestHarness({ now: () => nowMs })
  context.after(() => harness.close())
  const { repository, run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  run.pauseAt(0)
  run.holdsStop = true

  // Act
  nowMs = record.deadlineAt + 1
  service.maintain()
  await waitUntil(
    () => run.calls.includes('stop'),
    'the release of the run past its deadline started',
  )
  run.exit()
  run.stopGate.resolve()
  await record.stopPromise
  const { summary, codes } = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.endKind, 'failed')
  assert.equal(summary.outcome, undefined)
  assert.deepEqual(codes, [
    'RUST_TEST_HISTORY_RUN_FAILED',
    'RUST_TEST_HISTORY_STOP_NOT_REACHED',
  ])
  assert.deepEqual(summary.captureMissing[0]?.params, {
    code: 'RUST_TEST_FAILED',
    reason: 'run-deadline',
  })
})

// protects=a test that exited before the whole-run deadline keeps its own exit as the history's end when the deadline later releases the run, with no error; fails_when=the deadline overwrites an exited end or marks the run failed; no_claim=the real timer
test('a Rust test that exited before the deadline keeps its passing end when the deadline releases the run', async (context) => {
  // Arrange
  let nowMs = 1_000_000
  const harness = await createRustTestHarness({ now: () => nowMs })
  context.after(() => harness.close())
  const { repository, run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  run.pauseAt(0)
  run.pauseAt(1)
  run.exit()

  // Act
  nowMs = record.deadlineAt + 1
  service.maintain()
  await waitUntil(() => record.stopped, 'the run past its deadline released')
  const { summary, codes } = await onlyRustSummary(repository)

  // Assert
  assert.equal(record.error, undefined)
  assert.equal(summary.endKind, 'exited')
  assert.equal(summary.outcome, 'passed')
  assert.deepEqual(codes, [])
})

// protects=a Rust test run whose build failed before anything was recorded leaves no history folder; fails_when=a run that never reached its test is listed as a Rust test replay; no_claim=which failures the real build raises
test('a Rust test run that failed before its first stop leaves no history', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, learningDirectory, run } = await recordRustTestHistories(
    harness,
    context,
  )
  run.prepareFailure = new StudyError(
    'RUST_TEST_BUILD_FAILED',
    'The build failed.',
    undefined,
    undefined,
    undefined,
    { reason: 'build-error' },
  )

  // Act
  const { record } = await startFakeRustTestRun(harness, { run })
  await waitUntil(() => record.stopped, 'the failed run released')
  const { rustTests } = await repository.listByProfile()
  const folders = await readdir(
    join(learningDirectory, RUST_TEST_HISTORY_DIRECTORY),
  ).catch(() => [])

  // Assert
  assert.deepEqual(rustTests, [])
  assert.deepEqual(folders, [])
})

// protects=storage that refuses the history's start leaves the Rust test run running unrecorded, and its run resource says history unavailable with the cause; fails_when=a refused start fails or refuses the run, or the resource claims a recording; no_claim=a real full disk
test('a Rust test run whose history storage refuses the start runs on with history unavailable', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, run } = await recordRustTestHistories(harness, context)
  repository.rustTestHistories.start = async () => {
    throw new Error('The learning folder refused the history.')
  }

  // Act
  const { service, record } = await startFakeRustTestRun(harness, { run })
  const state = await readRun(service, record)

  // Assert
  assert.equal(state.state, 'running')
  assert.equal(run.history, undefined)
  assert.equal(state.rustTest.history, 'unavailable')
  assert.equal(state.rustTest.historyIssue.code, 'HISTORY_UNAVAILABLE')
  assert.equal(
    state.rustTest.historyIssue.message,
    'The learning folder refused the history.',
  )
})

// protects=codebook_explain_node_history saves an explanation of a Rust test history whose steps cite a stop with its source hash, an output with its channel and the end, and the run resource then reads complete coverage and stops offering save-node-learning; fails_when=a Rust history is still refused, goes to another store, or the run resource keeps the coverage the seal read; no_claim=the Study pane's display of the material (slice D)
test('codebook_explain_node_history saves a Rust test explanation citing a stop, an output and the end, and coverage turns complete', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  run.print('running 1 test\n')
  run.pauseAt(0)
  run.pauseAt(1, '9')
  run.exit()
  await historySealed(record)
  const studyId = `${service.instanceId}_${record.id}`

  // Act
  // Journal: target 1, output 2, source 3, stops 4 and 5, end 6.
  const saved = await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: scriptMaterialCiting([
      { type: 'stop', sequence: 4, sourceHash: SOURCE_HASH },
      { type: 'stop', sequence: 5, sourceHash: SOURCE_HASH },
      { type: 'output', sequence: 2, channel: 'stdout' },
      { type: 'end', sequence: 6 },
    ]),
  })
  const state = await readRun(service, record)

  // Assert
  assert.equal(saved.revision, 1)
  assert.equal(state.rustTest.learningCoverage, 'complete')
  assert.deepEqual(state.rustTest.learningMissing, [])
  assert.equal(state.rustTest.materialRevision, 1)
  assert.deepEqual(state.nextActions, ['stop'])
})

// protects=a step of a Rust test explanation that cites a sequence the journal does not hold, a stop with another source hash, or a node-test result is refused with INVALID_REFERENCE and nothing is saved; fails_when=a wrong citation is saved or answers as a failed study operation; no_claim=the wording of each refusal beyond its code
test('codebook_explain_node_history refuses an unknown sequence, a wrong source hash and a result reference for a Rust test history', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  run.pauseAt(0)
  run.pauseAt(1)
  run.exit()
  await historySealed(record)
  const studyId = `${service.instanceId}_${record.id}`
  // Journal: target 1, source 2, stops 3 and 4, end 5.
  const save = (
    content: Parameters<StudyService['explainNodeHistory']>[0]['content'],
  ) =>
    service
      .explainNodeHistory({ studyId, expectedRevision: 0, content })
      .catch((error: unknown) => error)

  // Act
  const unknownSequence = await save(
    scriptMaterialCiting([{ type: 'end', sequence: 40 }]),
  )
  const wrongHash = await save(
    scriptMaterialCiting([
      { type: 'stop', sequence: 3, sourceHash: 'b'.repeat(64) },
    ]),
  )
  const resultReference = await save({
    ...scriptMaterialCiting([{ type: 'end', sequence: 5 }]),
    steps: [
      {
        id: 'step-1',
        from: 'script',
        to: 'script',
        label: 'result 1',
        explanation: 'The result happens.',
        evidence: 'observed',
        reference: { type: 'result', sequence: 5 },
      },
    ],
  })
  const state = await readRun(service, record)

  // Assert
  for (const refusal of [unknownSequence, wrongHash, resultReference]) {
    assert.ok(refusal instanceof StudyError)
    assert.equal(refusal.code, 'INVALID_REFERENCE')
  }
  assert.equal(state.rustTest.materialRevision, 0)
})

// protects=a direct service save of a Rust test explanation answers an observed step without a reference, and a stop whose sourceHash is no SHA-256, with the material schema's parse error naming that field, and only a step citing a node-test result with INVALID_REFERENCE; nothing is saved; fails_when=a missing reference or a malformed field of a stop reads "cites an entry a Rust test history does not hold" (any issue at a step's reference taken for a foreign kind), or the foreign kind loses its INVALID_REFERENCE; no_claim=the MCP tool's input schema, which refuses a missing reference before the service parses
test('a Rust test explanation step without a reference or with a malformed stop gets the parse error, and one citing a result gets INVALID_REFERENCE', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  run.pauseAt(0)
  run.pauseAt(1)
  run.exit()
  await historySealed(record)
  const studyId = `${service.instanceId}_${record.id}`
  // Journal: target 1, source 2, stops 3 and 4, end 5.
  const material = scriptMaterialCiting([
    { type: 'stop', sequence: 3, sourceHash: SOURCE_HASH },
  ])
  const { reference: _reference, ...stepWithoutReference } = material.steps[0]!
  const saveStep = (
    step: Parameters<
      StudyService['explainNodeHistory']
    >[0]['content']['steps'][number],
  ) =>
    service
      .explainNodeHistory({
        studyId,
        expectedRevision: 0,
        content: { ...material, steps: [step] },
      })
      .catch((error: unknown) => error)

  // Act
  const missing = await saveStep(stepWithoutReference)
  const malformedStop = await saveStep({
    ...stepWithoutReference,
    reference: { type: 'stop', sequence: 3, sourceHash: 'not-a-hash' },
  })
  const foreign = await saveStep({
    ...stepWithoutReference,
    reference: { type: 'result', sequence: 5 },
  })
  const state = await readRun(service, record)

  // Assert
  assert.ok(missing instanceof z.ZodError)
  assert.deepEqual(
    missing.issues.map(({ path, message }) => ({ path, message })),
    [
      {
        path: ['steps', 0, 'reference'],
        message:
          'content.steps[0] (step-1) is observed and has no reference. Give it the reference of a stop, an output or the end of this history ({type, sequence}, with sourceHash for a stop and channel for an output), or label it unknown.',
      },
    ],
  )
  assert.ok(malformedStop instanceof z.ZodError)
  assert.deepEqual(
    malformedStop.issues.map(({ path }) => path),
    [['steps', 0, 'reference', 'sourceHash']],
  )
  assert.ok(foreign instanceof StudyError)
  assert.equal(foreign.code, 'INVALID_REFERENCE')
  assert.equal(
    foreign.message,
    `Step 1 cites an entry a Rust test history does not hold: cite a stop (with its sourceHash), an output (with its channel) or the end. (history codebook://node-history/${studyId})`,
  )
  assert.equal(state.rustTest.materialRevision, 0)
})

// protects=saving a Rust test explanation stores the chat's interpretation only and never marks the learner's understanding; fails_when=the save writes a learning decision into the history folder; no_claim=the Study pane's own understanding controls
test('a saved Rust test explanation writes no learning decision', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { learningDirectory, run } = await recordRustTestHistories(
    harness,
    context,
  )
  const { service, record } = await startFakeRustTestRun(harness, { run })
  run.pauseAt(0)
  run.pauseAt(1)
  run.exit()
  await historySealed(record)
  const studyId = `${service.instanceId}_${record.id}`

  // Act
  // Journal: target 1, source 2, stops 3 and 4, end 5.
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: scriptMaterialCiting([
      { type: 'stop', sequence: 3, sourceHash: SOURCE_HASH },
      { type: 'stop', sequence: 4, sourceHash: SOURCE_HASH },
      { type: 'end', sequence: 5 },
    ]),
  })
  const files = await readdir(
    join(learningDirectory, RUST_TEST_HISTORY_DIRECTORY, studyId),
  )

  // Assert
  assert.ok(files.includes('learning-material.json'))
  assert.equal(files.includes('learning-decision.json'), false)
})

// protects=codebook://node-history/<id> serves a Rust test history's citable events, one stop's whole detail with its snapshot, and the saved material; fails_when=the route still refuses a Rust history or reads it from the test store; no_claim=the paging of a long history (readNodeRunHistoryResource tests)
test('codebook://node-history serves a Rust test history’s events, one stop’s detail and its material', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  run.print('running 1 test\n')
  run.pauseAt(0)
  run.pauseAt(1, '9')
  run.exit()
  await historySealed(record)
  const studyId = `${service.instanceId}_${record.id}`
  // Journal: target 1, output 2, source 3, stops 4 and 5, end 6.
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: scriptMaterialCiting([{ type: 'end', sequence: 6 }]),
  })

  // Act
  const events = readPageContent(
    await readResource(service, `codebook://node-history/${studyId}/events`),
  )
  const stop = readPageContent(
    await readResource(service, `codebook://node-history/${studyId}/events/5`),
  )
  const stopState = readPageContent(
    await readResource(service, stop.debuggerSnapshotUri),
  )
  const material = readPageContent(
    await readResource(
      service,
      `codebook://node-history/${studyId}/learning-material`,
    ),
  )

  // Assert
  assert.deepEqual(
    events.map((event: { type: string }) => event.type),
    ['output', 'stop', 'stop', 'end'],
  )
  assert.equal(stop.type, 'stop')
  assert.equal(stop.declaredStopIndex, 1)
  assert.deepEqual(stop.facts, { 'value:distance': '9' })
  assert.equal(
    stopState.debuggerSnapshot.frames[0].source.text,
    RUST_FIXTURE_SOURCE,
  )
  assert.equal(material.revision, 1)
  assert.equal(material.content.title, 'Seeding the store')
})

// protects=a Rust history seal that passes its bound is abandoned without holding the release: the run is stopped, its resource reads history failed with HISTORY_SEAL_FAILED, and a new start is accepted instead of BUSY; fails_when=the release waits for the stalled seal or the slot stays taken; no_claim=a stall on a real disk
test('a Rust history seal past its bound leaves the run released, reads failed, and a later start is accepted', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  service.nodeServerHistorySealBoundMs = 30
  run.pauseAt(0)
  const writer = record.rustTest?.history?.writer
  assert.ok(writer)
  writer.seal = () => new Promise<never>(() => undefined)

  // Act
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const state = await readRun(service, record)
  const later = await startFakeRustTestRun(harness, { key: 'second' })
  const laterState = await readRun(service, later.record)

  // Assert
  assert.equal(record.stopped, true)
  assert.equal(state.rustTest.history, 'failed')
  assert.equal(state.rustTest.historyIssue.code, 'HISTORY_SEAL_FAILED')
  assert.equal(
    state.rustTest.historyIssue.message,
    'Learning replay could not be saved: timed out after 0.03 s.',
  )
  assert.equal(later.record.error, undefined)
  assert.equal(laterState.state, 'running')
})

// protects=a Rust history whose seal at the test's verdict runs out of time tells the chat the truth about a run that still holds its output terminal: stop stays in nextActions, the HISTORY_SEAL_FAILED issue asks for that stop instead of forbidding it, and codebook_stop then frees the slot so a later start runs; fails_when=the issue says the run is stopped or must not be stopped again, so a chat that obeys leaves the run holding the slot and every later start answers BUSY; no_claim=a stall on a real disk
test('a Rust history seal that runs out of time at the verdict asks for the stop, and after codebook_stop a later start runs', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  service.nodeServerHistorySealBoundMs = 30
  run.pauseAt(0)
  run.pauseAt(1)
  const writer = record.rustTest?.history?.writer
  assert.ok(writer)
  writer.seal = () => new Promise<never>(() => undefined)

  // Act
  run.exit()
  await waitUntil(
    () => record.rustTest?.history?.status === 'failed',
    'the seal at the verdict ran out of time',
  )
  const atVerdict = await readRun(service, record)
  await service.stopForTool({
    instanceId: service.instanceId,
    runId: record.id,
  })
  const later = await startFakeRustTestRun(harness, { key: 'second' })
  const laterState = await readRun(service, later.record)

  // Assert
  assert.equal(atVerdict.state, 'ended')
  assert.deepEqual(atVerdict.nextActions, ['stop'])
  assert.equal(atVerdict.rustTest.history, 'failed')
  assert.deepEqual(atVerdict.rustTest.historyIssue, {
    code: 'HISTORY_SEAL_FAILED',
    message: 'Learning replay could not be saved: timed out after 0.03 s.',
    preserved:
      'The learning replay could not be saved; what was recorded stays on disk. The run is not released yet and still holds its output terminal.',
    next: 'Do not claim saved learning; tell the learner the learning replay could not be saved, then stop the run as nextActions says (codebook_stop).',
  })
  assert.equal(record.stopped, true)
  assert.equal(later.record.error, undefined)
  assert.equal(laterState.state, 'running')
})

// protects=a Rust history sealed at the stopped transition of a stop whose cleanup is unconfirmed, and whose seal fails, reads no contradiction: the issue asks for the stop as nextActions and cleanupError do; fails_when=the issue says the run is stopped and must not be stopped again while cleanupError asks to stop it again; no_claim=the real run's process checks (ownedRustTestRun tests)
test('a failed Rust history seal at a stop whose cleanup is unconfirmed asks for the stop again, as the cleanup error does', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })
  service.nodeServerHistorySealBoundMs = 30
  run.pauseAt(0)
  const writer = record.rustTest?.history?.writer
  assert.ok(writer)
  writer.seal = () => new Promise<never>(() => undefined)
  // As the real run's stop: the view turns stopped first, which seals the history, then the stop fails because lldb-dap may still run; a later stop (the harness's shutdown) confirms its cleanup.
  const confirmedStop = run.stop.bind(run)
  let stopCalls = 0
  run.stop = async (): Promise<void> => {
    stopCalls++
    if (stopCalls > 1) return confirmedStop()
    run.change({ state: 'stopped', pause: undefined, cleanupConfirmed: false })
    throw new StudyError(
      'RUST_TEST_FAILED',
      'Codebook could not confirm that every process of the Rust test run ended: lldb-dap (process group 4242) may still be running. End the processes this message names, then stop the run again.',
      undefined,
      undefined,
      undefined,
      {
        reason: 'cleanup-unconfirmed',
        remainingProcesses: [
          'lldb-dap (process group 4242) may still be running',
        ],
      },
    )
  }

  // Act
  const stopFailure = await service
    .stop({ instanceId: service.instanceId, runId: record.id })
    .catch((error: unknown) => error)
  await waitUntil(
    () => record.rustTest?.history?.status === 'failed',
    'the seal at the stopped transition ran out of time',
  )
  const state = await readRun(service, record)

  // Assert
  assert.ok(stopFailure instanceof StudyError)
  assert.equal(record.stopped, false)
  assert.deepEqual(state.nextActions, ['stop'])
  assert.match(state.cleanupError.message, /then stop the run again\.$/)
  assert.deepEqual(state.rustTest.historyIssue, {
    code: 'HISTORY_SEAL_FAILED',
    message: 'Learning replay could not be saved: timed out after 0.03 s.',
    preserved:
      'The learning replay could not be saved; what was recorded stays on disk. The run is not released yet and still holds its output terminal.',
    next: 'Do not claim saved learning; tell the learner the learning replay could not be saved, then stop the run as nextActions says (codebook_stop).',
  })
})

// protects=an ignored Rust test keeps a history with its output and its end, and its run resource offers save-node-learning from the history's own summary although no stop was captured; fails_when=the offer still requires a captured stop, so the chat is never asked to explain a kept history; no_claim=the Save item of the status bar (rustTestLearningSave tests)
test('an ignored Rust test that reached no stop offers save-node-learning for its sealed history', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })

  // Act
  run.print('running 1 test\n')
  run.exit({ outcome: 'ignored', passed: 0, ignored: 1 })
  await historySealed(record)
  const state = await readRun(service, record)
  const { summary } = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.outcome, 'ignored')
  assert.equal(summary.reachedStopCount, 0)
  assert.equal(state.rustTest.learningCoverage, 'none')
  assert.deepEqual(state.nextActions, ['stop', 'save-node-learning'])
})

// protects=a Rust test that passed without reaching a declared line keeps a history with its output and its end, and its run resource offers save-node-learning from the history's own summary; fails_when=the offer still requires a captured stop; no_claim=why the test skipped the line (the stops list names it)
test('a Rust test that passed without reaching a declared line offers save-node-learning for its sealed history', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, run } = await recordRustTestHistories(harness, context)
  const { service, record } = await startFakeRustTestRun(harness, { run })

  // Act
  run.print('running 1 test\n')
  run.exit()
  await historySealed(record)
  const state = await readRun(service, record)
  const { summary } = await onlyRustSummary(repository)

  // Assert
  assert.equal(summary.outcome, 'passed')
  assert.equal(summary.reachedStopCount, 0)
  assert.equal(state.rustTest.learningCoverage, 'none')
  assert.deepEqual(state.nextActions, ['stop', 'save-node-learning'])
})

// protects=a Rust test run that failed before anything was recorded leaves no history, and its run resource offers no save-node-learning for it; fails_when=the offer reads an absent summary as not complete and asks the chat to explain a history that was removed at its seal; no_claim=the history fields of such a run's resource
test('a Rust test run that left no history offers no save-node-learning', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { run } = await recordRustTestHistories(harness, context)
  run.prepareFailure = new StudyError(
    'RUST_TEST_BUILD_FAILED',
    'The build failed.',
    undefined,
    undefined,
    undefined,
    { reason: 'build-error' },
  )

  // Act
  const { service, record } = await startFakeRustTestRun(harness, { run })
  await waitUntil(() => record.stopped, 'the failed run released')
  await waitUntil(
    () => record.rustTest?.history?.status === 'sealed',
    "the failed run's empty history sealed",
  )
  const state = await readRun(service, record)

  // Assert
  assert.deepEqual(state.nextActions, [])
})

// protects=a Rust run's failure the run did not report to its history is sealed from the service's cause with its code alone, so neither its message nor a path in its reason reaches header.json, events.jsonl or sealed.json, and printed output names the folder by its placeholder; fails_when=the seal derives a stopped end, or a message or an unknown reason word is written; no_claim=the real run's own failure report (ownedRustTestRun tests)
test('a Rust history keeps no private folder of a failure message, a failure reason or the output', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository, learningDirectory, run } = await recordRustTestHistories(
    harness,
    context,
  )
  const { service, record } = await startFakeRustTestRun(harness, { run })
  const workspace = await realpath(harness.directory)
  run.print(`reading ${workspace}/src/lib.rs\n`)
  run.pauseAt(0)
  // The run fails without telling its history, so the service's seal names the end.
  run.history = undefined
  run.fail(
    new StudyError(
      'RUST_TEST_FAILED',
      `The debugger at ${workspace}/target stopped answering.`,
      undefined,
      undefined,
      undefined,
      { reason: `${workspace}/target` },
    ),
  )

  // Act
  await waitUntil(() => record.stopped, 'the failed run released')
  const studyId = `${service.instanceId}_${record.id}`
  const folder = join(learningDirectory, RUST_TEST_HISTORY_DIRECTORY, studyId)
  const files = await Promise.all(
    ['header.json', 'events.jsonl', 'sealed.json'].map((name) =>
      readFile(join(folder, name), 'utf8'),
    ),
  )
  const history = await repository.rustTestHistories.read(studyId)
  const end = history.entries.at(-1)

  // Assert
  for (const text of files) {
    assert.equal(text.includes(workspace), false)
    assert.equal(text.includes(harness.directory), false)
    assert.equal(text.includes('stopped answering'), false)
  }
  // The harness keeps the service's storage in the workspace folder, so the folder reads as <storage>.
  assert.ok(files[1]?.includes('reading <storage>/src/lib.rs'))
  assert.equal(end?.type === 'end' && end.kind, 'failed')
  assert.deepEqual(end?.type === 'end' && end.failure, {
    code: 'RUST_TEST_FAILED',
  })
})

// protects=the help a chat follows after a Rust test's verdict sends it to the recorded run and codebook_explain_node_history, and its save section says what is recorded, when a replay is partial, and that caller frames and undeclared values cannot be opened; fails_when=the walkthrough still ends with "Nothing is saved", or the save section is missing or claims values the replay does not hold; no_claim=that a chat follows the steps (native checks)
test('the rust-test help ends with the saved explanation and its save section states what a Rust test replay holds', () => {
  // Arrange / Act
  const help = rustTestHelp()

  // Assert
  assert.equal(help.walkthrough.length, 9)
  assert.match(
    help.walkthrough[6] ?? '',
    /^7\. After the verdict \(or once the run reads `stopped` or `failed`\), read `rustTest\.history` and `rustTest\.historyIssue`/,
  )
  assert.match(
    help.walkthrough[7] ?? '',
    /^8\. Explain the recorded run with `codebook_explain_node_history` \(see save\): its steps cite only what the history lists/,
  )
  assert.match(
    help.walkthrough[7] ?? '',
    /Never mark or claim the learner's understanding\.$/,
  )
  assert.match(
    help.walkthrough[8] ?? '',
    /^9\. Tell the learner that \*\*Save learning replay\*\* in the status bar keeps the replay, and how they open it \(see save\)\./,
  )
  assert.equal(
    help.save.requires,
    // pregate-literal: API_VERSION=1.52 names API 1.52, the last API that saves nothing of a Rust test, which stays 1.52 after the current API moved on
    // pregate-literal: API_VERSION=1.53 names API 1.53, the API that added Rust test replays, which stays 1.53 after the current API moved on
    'codebook_status reports API 1.53 or later (compare the number after the dot as a whole number); on API 1.52 a Rust test is explained live only and nothing of it is saved.',
  )
  assert.match(
    help.save.recorded[2] ?? '',
    /A value the chat did not declare shows its summary as the debugger wrote it during the run \(nested at most three levels when Codebook could limit the toolchain's formatters, see stops\) and cannot be opened further in the replay \(it reads `Not opened during the run\.`\)\. Caller frames carry their function name and place, and no values\./,
  )
  assert.match(
    help.save.recorded[3] ?? '',
    /A function with more than 256 locals records none of them, a value longer than 4,096 characters reads `\[value not shown: longer than 4,096 characters\]`, and a Locals list that did not answer in time reads `The locals of this function were not listed in time\.` and leaves the replay partial, as a declared value whose read did not answer in time after the list answered does with `A declared value of this function was not read in time, so none of its locals were recorded\.` When another stack frame is selected while Codebook reads a stop's locals, Codebook records none of them and leaves the replay partial with `Another stack frame was selected while reading the locals of this function, so none were recorded\.`$/,
  )
  assert.match(
    help.save.partial[4] ?? '',
    /were skipped because another stack frame was selected while reading them/,
  )
  assert.match(
    help.save.complete,
    /A failing test is complete too: its failure is the observed result\./,
  )
  assert.equal(help.save.partial.length, 9)
  assert.match(
    help.save.replay,
    /A caller frame shows no values \(`Values were recorded for the stopped function only\.`\), and a stack deeper than 16 frames ends with `The stack below these frames was not recorded\.`$/,
  )
  assert.match(
    help.summary,
    /the learner keeps it with \*\*Save learning replay\*\* and opens it from the Learning Library as a Rust test replay \(see save\)\.$/,
  )
})

// protects=codebook_status tells a chat that a rust-test run is saved as a Rust test replay; fails_when=the profile still reads recording unavailable with the live-only sentence; no_claim=the replay itself (slice D)
test('the rust-test status profile says a run is saved as a Rust test replay', () => {
  // Arrange / Act
  const profile = describeRustTestProfile({ ready: true, missing: [] })

  // Assert
  assert.deepEqual(profile.recording, {
    available: true,
    reason:
      'A Rust test run is saved as a Rust test replay by Save learning replay or codebook_explain_node_history (see codebook://help/rust-test, section save): its output, the executed source and the stack and values of each stop, and its result. It has no application video.',
  })
})

// protects=the server instructions and the tool descriptions an MCP client lists route a Rust test explanation to codebook_explain_node_history and name what its steps cite; fails_when=the instructions still say rust-test saves no history, codebook_explain still says a Rust stop is not saved, or codebook_explain_node_history leaves rust-test out of its profiles; no_claim=the save itself (the service tests above)
test('the server instructions and the explain tools route a Rust test explanation to the saved history', async (context) => {
  // Arrange
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const endpoint = await startServer(harness.service)
  context.after(() => endpoint.close())
  const client = new Client({ name: 'rust-history-test', version: '1.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint.descriptor.url), {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    }),
  )
  context.after(() => client.close())

  // Act
  const { tools } = await client.listTools()
  const describe = (name: string): string =>
    tools.find((tool) => tool.name === name)?.description ?? ''
  const instructions = client.getInstructions() ?? ''

  // Assert
  assert.ok(
    instructions.includes(
      // pregate-literal: API_VERSION=1.52 names API 1.52, the last API that saves nothing of a Rust test, which stays 1.52 after the current API moved on
      // pregate-literal: API_VERSION=1.53 names API 1.53, the API that added Rust test replays, which stays 1.53 after the current API moved on
      'since API 1.53 the run is saved as a Rust test replay: after the run ends, read codebook://help/rust-test (section save), save its explanation through codebook_explain_node_history and claim it saved only when rustTest.learningCoverage is complete and rustTest.captureMissing is empty (API 1.52 saves nothing of it)',
    ),
  )
  // pregate-literal: API_VERSION=1.52 the retired sentence named API 1.52, which must be gone from the instructions
  assert.equal(instructions.includes('saves no history in API 1.52'), false)
  assert.match(
    describe('codebook_explain'),
    /a stop of a rust-test run is explained in chat from rustTest\.pause in the run resource and saved after the run ends through codebook_explain_node_history \(codebook:\/\/help\/rust-test, section save; this tool refuses it\)/,
  )
  assert.match(
    describe('codebook_explain_node_history'),
    /whose profile is node-test, node-server, node-script, rust-test, rust-bin, swift-test, bash-script, php-test or chrome-extension/,
  )
  assert.match(
    describe('codebook_explain_node_history'),
    /rust-test steps cite type stop \(with the stop's sourceHash\), output \(with its channel\) or end, as node-script steps do; save once the run reads ended, stopped or failed, cite only entries the history's events list, and claim a saved Rust test replay only when rustTest\.learningCoverage is complete and rustTest\.captureMissing is empty/,
  )
})
