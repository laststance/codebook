import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test } from 'node:test'

import { StudyError } from '../errors'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyRecord, StudyService } from '../service'
import { SwiftTestLearningSave } from '../swiftTestLearningSave'
import { describeSwiftTestViewStatus } from '../utils/describeSwiftTestViewStatus'

import { scriptMaterialCiting } from './utils/nodeScriptHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { SWIFT_PRICE_SOURCE } from './utils/swiftRepositoryFixture'
import {
  createSwiftTestHarness,
  swiftTestDeclaration,
} from './utils/swiftTestHarness'

before(async () => {
  await realProcessStart(process.pid)
})

const PRICE_HASH = sha256(SWIFT_PRICE_SOURCE)

async function readRun(service: StudyService, record: StudyRecord) {
  const resource = await readResource(service, service.uri(record.id))
  return JSON.parse('text' in resource ? resource.text : '{}')
}

async function historySealed(record: StudyRecord): Promise<void> {
  await waitUntil(
    () =>
      record.swiftTest?.history?.status === 'sealed' &&
      record.swiftTest.history.sealed !== undefined,
    "the Swift test run's history sealed",
  )
}

// Protects: the project's script never runs, and nothing is saved, without the learner's answer.
test('a declined Swift test run ends as not confirmed, saves nothing, and blocks other starts only while it asks', async (context) => {
  // Arrange
  const { service, learningDirectory, start } =
    await createSwiftTestHarness(context)
  const { run, record } = await start({ confirms: false })
  const asking = await readRun(service, record)

  // Act
  let busy: unknown
  try {
    service.start({
      instanceId: service.instanceId,
      profile: 'swift-test',
      key: 'second',
      configuration: swiftTestDeclaration(),
    })
  } catch (error) {
    busy = error
  }
  run.answer.resolve(false)
  await record.preparation
  await waitUntil(() => record.stopped, 'the declined run stopped')
  const declined = await readRun(service, record)

  // Assert
  assert.equal(asking.state, 'confirming')
  assert.ok(busy instanceof StudyError)
  assert.equal(busy.code, 'BUSY')
  assert.equal(busy.details?.question, 'swift-test-run')
  assert.equal(declined.state, 'failed')
  assert.equal(declined.error.code, 'SWIFT_TEST_NOT_CONFIRMED')
  assert.equal(
    (await readdir(learningDirectory)).includes('swift-tests.v1'),
    false,
  )
})

// Protects: the whole route a chat takes, from the first pause to a complete replay, and the program's exit code read as an observation.
test('a confirmed Swift test run pauses twice, ends with exit code 1 as a result, and is saved as a complete replay', async (context) => {
  // Arrange
  const { service, repository, learningDirectory, start } =
    await createSwiftTestHarness(context)
  const { run, record, studyId } = await start()
  run.print('ok P1 no discount keeps the price\n')

  // Act
  run.pauseAt(0, '200')
  const paused = await readRun(service, record)
  await service.continue(paused.swiftTest.continueArguments)
  run.pauseAt(1, '200')
  const pausedAgain = await readRun(service, record)
  await service.continue(pausedAgain.swiftTest.continueArguments)
  run.exit({ exitCode: 1 })
  await historySealed(record)
  const ended = await readRun(service, record)
  const { entries } = await repository.swiftTestHistories.read(studyId)
  const stops = entries.filter((entry) => entry.type === 'stop')
  const end = entries.find((entry) => entry.type === 'end')
  assert.ok(stops[0] && stops[1] && end)
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: scriptMaterialCiting([
      { type: 'stop', sequence: stops[0].sequence, sourceHash: PRICE_HASH },
      { type: 'stop', sequence: stops[1].sequence, sourceHash: PRICE_HASH },
      { type: 'end', sequence: end.sequence },
    ]),
  })
  const saved = await readRun(service, record)
  const header = JSON.parse(
    await readFile(
      join(learningDirectory, 'swift-tests.v1', studyId, 'header.json'),
      'utf8',
    ),
  )

  // Assert
  assert.equal(paused.state, 'paused')
  assert.equal(paused.swiftTest.testFunction, 'closure #2 in price tests')
  assert.equal(paused.swiftTest.pause.stopIndex, 0)
  assert.deepEqual(run.calls, ['continue:1', 'continue:2'])
  assert.equal(ended.state, 'ended')
  assert.equal(ended.error, undefined)
  assert.deepEqual(ended.swiftTest.result, {
    testReached: true,
    testFunction: 'closure #2 in price tests',
    exitCode: 1,
    testLines: ['ok P2 a discount cuts the price'],
  })
  assert.deepEqual(ended.swiftTest.captureMissing, [])
  assert.equal(saved.swiftTest.learningCoverage, 'complete')
  assert.equal(header.command, 'scripts/unit-tests')
  assert.equal(header.testName, 'P2')
  assert.deepEqual(header.declaredStops, [
    { path: 'Sources/Price.swift', line: 7 },
    { path: 'Sources/Price.swift', line: 8 },
  ])
})

// Protects: a chat that waits with `answer: "next"` hears about the next pause and the end, and an old pause cannot continue the program twice.
test('continuing a Swift test run answers with the next stop, refuses the old pause, and reads ended when the program exits', async (context) => {
  // Arrange
  const { service, start } = await createSwiftTestHarness(context)
  const { run, record } = await start()
  run.pauseAt(0, '200')
  const first = service.state(record).swiftTest?.continueArguments
  assert.ok(first)

  // Act
  const next = service.continueToNextState(first)
  await waitUntil(() => run.calls.length === 1, 'the program continued')
  run.pauseAt(1, '150')
  const atSecond = await next
  const stale = await service.continue(first).catch((error: unknown) => error)
  const second = service.state(record).swiftTest?.continueArguments
  assert.ok(second)
  const last = service.continueToNextState(second)
  await waitUntil(() => run.calls.length === 2, 'the program continued again')
  run.exit()
  const atEnd = await last

  // Assert
  assert.equal('next' in atSecond && atSecond.next, 'paused')
  assert.ok(stale instanceof StudyError)
  assert.equal(stale.code, 'STALE_PAUSE')
  assert.equal('next' in atEnd && atEnd.next, 'ended')
})

// Protects: a finished Swift run is not reported as a failed history at shutdown, because the browser runs' checkpoint waits for a study it never has.
test('a Swift test run is no candidate for the study checkpoint of browser runs', async (context) => {
  // Arrange
  const { service, start } = await createSwiftTestHarness(context)
  const { run, record } = await start()
  run.pauseAt(0, '200')

  // Act
  const revision = service.beginHistory(
    record,
    service.state(record).materialSignature,
  )

  // Assert
  assert.equal(revision, undefined)
  assert.equal(record.historyReceipt, undefined)
})

// Protects: a program that never ran the declared test is not saved as if the learner had seen it.
test('a Swift test program that never reaches the declared test is saved as partial and says so', async (context) => {
  // Arrange
  const { repository, service, start } = await createSwiftTestHarness(context)
  const { run, record, studyId } = await start()

  // Act
  run.exit({ testReached: false, testFunction: undefined, testLines: [] })
  await historySealed(record)
  const summary = await repository.swiftTestHistories.summarize(studyId)
  const ended = await readRun(service, record)

  // Assert
  assert.equal(summary?.status, 'partial')
  assert.deepEqual(
    summary?.captureMissing.map((reason) => reason.text),
    [
      'The test program ended without reaching the declared test.',
      'Nothing was recorded at declared stop 1.',
      'Nothing was recorded at declared stop 2.',
    ],
  )
  assert.equal(
    describeSwiftTestViewStatus(run.view()),
    'Ended without reaching the test',
  )
  assert.equal(ended.state, 'ended')
})

// Protects: a run left paused does not hold the program and its folder forever.
test('a Swift test run left paused past its time limit fails with run-deadline and is saved as partial', async (context) => {
  // Arrange
  let clock = 1_000
  const { service, repository, start } = await createSwiftTestHarness(context, {
    now: () => clock,
  })
  const { run, record, studyId } = await start()
  run.pauseAt(0, '200')

  // Act
  clock = record.deadlineAt + 1
  service.maintain()
  await waitUntil(() => record.stopped, 'the time limit released the run')
  const summary = await repository.swiftTestHistories.summarize(studyId)

  // Assert
  assert.equal(record.error?.code, 'SWIFT_TEST_FAILED')
  assert.equal(record.error?.details?.reason, 'run-deadline')
  assert.equal(summary?.status, 'partial')
  assert.equal(summary?.endKind, 'failed')
})

// Protects: Save learning replay in the status bar works on a paused Swift test run as on every other run.
test('Save learning replay asks before it stops a paused Swift test run and keeps a partial replay', async (context) => {
  // Arrange
  const { service, repository, start } = await createSwiftTestHarness(context)
  const { run, record } = await start()
  run.pauseAt(0, '200')
  const asked: string[] = []
  const notified: string[] = []
  const save = new SwiftTestLearningSave({
    service: () => service,
    store: () => repository.swiftTestHistories,
    ask: async (text) => {
      asked.push(text)
      return 'Save and stop'
    },
    notify: async (_severity, text) => {
      notified.push(text)
      return undefined
    },
    open: async () => undefined,
    log: () => undefined,
    changed: () => undefined,
  })
  const item = save.item(record, describeSwiftTestViewStatus(run.view()))

  // Act
  await save.save(record)

  // Assert
  assert.match(item?.text ?? '', /Save learning replay/)
  assert.equal(asked.length, 1)
  assert.match(asked[0] ?? '', /Swift test/)
  assert.equal(record.stopped, true)
  assert.match(notified[0] ?? '', /Swift test replay saved as partial/)
})

// The run resource names the manifest, and reading it answered that the run had not frozen one.
test('the manifest a Swift test run names holds its declaration', async (context) => {
  // Arrange
  const { service, start } = await createSwiftTestHarness(context)
  const { record } = await start()
  const run = await readRun(service, record)

  // Act
  const resource = await readResource(service, run.manifestUri)
  const text = 'text' in resource ? resource.text : '{}'
  const manifest = JSON.parse(JSON.parse(text).content)

  // Assert
  assert.equal(manifest.profile, 'swift-test')
  assert.equal(manifest.configurationHash, run.manifestHash)
  assert.equal(manifest.configuration.testName, 'P2')
})
