import assert from 'node:assert/strict'
import { before, test, type TestContext } from 'node:test'

import { RUST_BIN_PROFILE } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { RustBinLearningSave } from '../rustBinLearningSave'
import { describeRustBinViewStatus } from '../utils/describeRustBinViewStatus'

import { FakeRustBinRuntime } from './utils/fakeRustBinRuntime'
import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import {
  createRustBinHarness,
  RUST_BIN_FIXTURE_SOURCE,
} from './utils/rustBinHarness'

before(async () => {
  await realProcessStart(process.pid)
})

async function saveOverRustBinRun(
  context: TestContext,
  options: { answer?: string } = {},
) {
  const harness = await createRustBinHarness()
  context.after(() => harness.close())
  const { repository } = await openServerRepository(context)
  harness.service.nodeServerHistoryStartBoundMs = 60_000
  harness.service.nodeHistoryRepository = repository
  harness.service.nodeHistoryStore = repository.testHistories
  const run = new FakeRustBinRuntime()
  run.sourceText = RUST_BIN_FIXTURE_SOURCE
  harness.service.environment.createRustBinRun = async (...creation) => {
    run.onConfirmed = creation[5]
    return run
  }
  const receipt = harness.service.start({
    instanceId: harness.service.instanceId,
    profile: RUST_BIN_PROFILE,
    key: 'save-bin',
    configuration: harness.configuration,
  })
  const record = harness.service.record(receipt)
  await record.preparation
  const asked: string[] = []
  const notified: Array<{ severity: string; text: string }> = []
  const opened: string[] = []
  const save = new RustBinLearningSave({
    service: () => harness.service,
    store: () => repository.rustBinHistories,
    ask: async (text) => {
      asked.push(text)
      return options.answer
    },
    notify: async (severity, text) => {
      notified.push({ severity, text })
      return undefined
    },
    open: async (studyId) => {
      opened.push(studyId)
    },
    log: () => undefined,
    changed: () => undefined,
  })
  return { harness, record, run, repository, save, asked, notified, opened }
}

test('RustBinLearningSave asks before stopping a paused run and saves a partial Rust binary replay', async (context) => {
  // Arrange
  const { record, run, save, asked, notified } = await saveOverRustBinRun(
    context,
    { answer: 'Save and stop' },
  )
  run.pauseAt(0, '21')
  const liveItem = save.item(record, describeRustBinViewStatus(run.view()))
  assert.ok(liveItem?.text.includes('Save learning replay'))

  // Act
  await save.save(record)

  // Assert
  assert.equal(asked.length, 1)
  assert.match(asked[0] ?? '', /Rust binary/)
  assert.equal(record.stopped, true)
  assert.equal(notified.length, 1)
  assert.match(notified[0]?.text ?? '', /Rust binary replay saved as partial/)
})

test('RustBinLearningSave joins an already ended Rust binary run without asking a stop question', async (context) => {
  // Arrange
  const { record, run, save, asked, notified } =
    await saveOverRustBinRun(context)
  run.pauseAt(0, '21')
  run.pauseAt(1, '42')
  run.exit(0)
  await waitUntil(
    () => record.rustBin?.history?.status === 'sealed',
    'rust-bin history sealed',
  )
  const endedItem = save.item(record, describeRustBinViewStatus(run.view()))
  assert.ok(endedItem?.text.includes('Save learning replay'))

  // Act
  await save.save(record)

  // Assert
  assert.equal(asked.length, 0)
  assert.equal(notified.length, 1)
  assert.match(
    notified[0]?.text ?? '',
    /Rust binary replay saved; the chat's explanation is not saved yet\./,
  )
})
