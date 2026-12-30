import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyRecord, StudyService } from '../service'

import { createHarness } from './helpers'
import { createBashScriptHarness } from './utils/bashScriptHarness'
import { scriptMaterialCiting } from './utils/nodeScriptHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import {
  createRustBinHarness,
  recordRustBinHistories,
  startFakeRustBinRun,
} from './utils/rustBinHarness'
import {
  createRustTestHarness,
  recordRustTestHistories,
  RUST_FIXTURE_SOURCE,
  startFakeRustTestRun,
} from './utils/rustTestHarness'
import { startHistoryServerRun } from './utils/startHistoryServerRun'
import {
  recordTwoStops,
  startRecordedExtensionRun,
} from './utils/startRecordedExtensionRun'
import { createSwiftTestHarness } from './utils/swiftTestHarness'

before(async () => {
  await realProcessStart(process.pid)
})

/** Stops a run as the tool does, and gives the part of its answer that tells the chat what to do before it answers. */
async function askedAfterStop(service: StudyService, record: StudyRecord) {
  const { state } = await service.stopForTool({
    instanceId: service.instanceId,
    runId: record.id,
  })
  const { beforeAnswering, explainArguments, nextActions } = state
  return {
    beforeAnswering,
    explainArguments,
    canSave: nextActions.includes('save-node-learning'),
  }
}

/** Reads the run resource, as a chat does that did not stop its run. */
async function readRun(service: StudyService, record: StudyRecord) {
  const resource = await readResource(service, service.uri(record.id))
  return JSON.parse('text' in resource ? resource.text : '{}')
}

/** Starts a Rust test run that is recorded. */
async function startRustTest(context: TestContext) {
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { run } = await recordRustTestHistories(harness, context)
  return { ...(await startFakeRustTestRun(harness, { run })), run }
}

// Each kind of run protects from the same: the chat stops its run, answers well and saves nothing, so the learner's replay explains none of its stops.

test('stopping a Bash script run at its second stop asks the chat to save its explanation before it answers', async (context) => {
  // Arrange
  const { service, start } = await createBashScriptHarness(context)
  const { record, studyId } = await start({ exitCode: '0' })
  const paused = await readRun(service, record)
  await service.continueToNextState(paused.bashScript.continueArguments)

  // Act
  const asked = await askedAfterStop(service, record)

  // Assert
  assert.equal('beforeAnswering' in paused, false)
  assert.deepEqual(asked, {
    beforeAnswering:
      'The learner can replay this run, but nothing explains it yet. Save what you told them now with codebook_explain_node_history, then answer. A step names the recorded entry it rests on, as citableEvents at historyUri lists it; an entry that your explanation does not need gets no step.',
    explainArguments: { studyId, expectedRevision: 0 },
    canSave: true,
  })
})

test('stopping a Swift test run at its first stop asks the chat to save an explanation before it answers', async (context) => {
  // Arrange
  const { service, start } = await createSwiftTestHarness(context)
  const { run, record } = await start()
  run.pauseAt(0, '200')

  // Act
  const asked = await askedAfterStop(service, record)

  // Assert
  assert.match(asked.beforeAnswering ?? '', /nothing explains it yet/)
  assert.equal(asked.explainArguments?.expectedRevision, 0)
})

test('stopping a Rust binary run at its first stop asks the chat to save an explanation before it answers', async (context) => {
  // Arrange
  const harness = await createRustBinHarness()
  context.after(() => harness.close())
  const { run } = await recordRustBinHistories(harness, context)
  const { service, record } = await startFakeRustBinRun(harness, { run })
  run.pauseAt(0, '21')

  // Act
  const asked = await askedAfterStop(service, record)

  // Assert
  assert.match(asked.beforeAnswering ?? '', /nothing explains it yet/)
  assert.equal(asked.explainArguments?.expectedRevision, 0)
})

test('a Rust test run asks for an explanation also before it is stopped, and for nothing more once one of its first stop is saved', async (context) => {
  // Arrange
  const { service, record, run } = await startRustTest(context)
  run.print('running 1 test\n')
  run.pauseAt(0)
  run.pauseAt(1, '9')
  run.exit()
  await waitUntil(
    () => record.rustTest?.history?.sealed !== undefined,
    "the Rust test run's history sealed",
  )
  const studyId = `${service.instanceId}_${record.id}`
  const sourceHash = sha256(RUST_FIXTURE_SOURCE)
  const ended = await readRun(service, record)

  // Act
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: scriptMaterialCiting([{ type: 'stop', sequence: 4, sourceHash }]),
  })
  const explained = await readRun(service, record)

  // Assert
  assert.match(ended.beforeAnswering, /nothing explains it yet/)
  assert.equal(explained.rustTest.learningCoverage, 'saved')
  assert.deepEqual(
    explained.rustTest.learningMissing.map(
      ({ sequence }: { sequence: number }) => sequence,
    ),
    [5, 6],
  )
  assert.equal(explained.nextActions.includes('save-node-learning'), false)
  assert.equal('beforeAnswering' in explained, false)
  assert.equal('explainArguments' in explained, false)
})

test('stopping a server run after its response asks the chat to save an explanation before it answers', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service, record, run } = await startHistoryServerRun(harness, context)
  await run.sendRequest('k1')
  run.pauseAt(0)
  run.respond()

  // Act
  const asked = await askedAfterStop(service, record)

  // Assert
  assert.match(asked.beforeAnswering ?? '', /nothing explains it yet/)
  assert.equal(asked.explainArguments?.expectedRevision, 0)
})

test('stopping a Chrome extension run asks the chat to save an explanation before it answers', async (context) => {
  // Arrange
  const { service, record, run } = await startRecordedExtensionRun(context)
  recordTwoStops(run, record)

  // Act
  const asked = await askedAfterStop(service, record)

  // Assert
  assert.match(asked.beforeAnswering ?? '', /nothing explains it yet/)
  assert.equal(asked.explainArguments?.expectedRevision, 0)
})

// Protects: a run in which nothing paused is kept for its operations, and would stay without a word of the chat.
test('stopping a Chrome extension run in which nothing paused asks for an explanation too, because its operations can be replayed', async (context) => {
  // Arrange
  const { service, record, run, studyId } =
    await startRecordedExtensionRun(context)
  run.history?.operationBegun?.({ index: 1, kind: 'click', title: 'Save' })
  run.history?.operationEnded?.(1, 'done')

  // Act
  const asked = await askedAfterStop(service, record)

  // Assert
  assert.match(asked.beforeAnswering ?? '', /nothing explains it yet/)
  assert.deepEqual(asked.explainArguments, { studyId, expectedRevision: 0 })
  assert.equal(asked.canSave, true)
})

// Protects: a learner who stopped the run early is not told to wait for an explanation of stops there are none of.
test('stopping a run before its first stop asks for no explanation, although its output could be saved', async (context) => {
  // Arrange
  const { service, record, run } = await startRustTest(context)
  run.print('running 1 test\n')

  // Act
  const asked = await askedAfterStop(service, record)

  // Assert
  assert.deepEqual(asked, {
    beforeAnswering: undefined,
    explainArguments: undefined,
    canSave: true,
  })
})

// Protects: a learner who reads what the version changes finds why the chat saves before it answers.
test('the README says that the end of a run asks the chat to save its explanation before it answers', async () => {
  // Act
  const readme = await readFile(join(__dirname, '../../README.md'), 'utf8')

  // Assert
  assert.ok(
    readme.includes(
      'the answer of `codebook_stop` and the run resource tell the chat in `beforeAnswering` to save what it told you before it answers',
    ),
  )
})
