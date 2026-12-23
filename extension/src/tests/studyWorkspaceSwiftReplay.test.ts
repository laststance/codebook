import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { before, test } from 'node:test'

import type { NodeHistoryRepository } from '../nodeHistoryRepository'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { NODE_RECORDED_SOURCE_TEXT } from '../utils/describeNodeRecordedSource'
import { startSwiftTestHistory } from '../utils/startSwiftTestHistory'
import { systemTrashName } from '../utils/systemTrashName'

import { workspaceHarness } from './studyWorkspaceHarness'
import { swiftStopCapture } from './utils/fakeSwiftTestRuntime'
import { scriptMaterialCiting } from './utils/nodeScriptHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import {
  moveTo,
  openServerReplay,
  repositoryOf,
  selectEvent,
  slotUri,
} from './utils/serverWorkspaceHarness'
import { shownApplicationView } from './utils/shownTestOutput'
import { SWIFT_PRICE_SOURCE } from './utils/swiftRepositoryFixture'
import { swiftTestDeclaration } from './utils/swiftTestHarness'
import { lastView } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

const PRICE_HASH = sha256(SWIFT_PRICE_SOURCE)

/** Saves a sealed Swift test run with two stops and the chat's explanation of both and of the end; `atPause` saves it before the program ended, after a hit nobody can call the test's. */
async function saveSwiftTestReplay(
  repository: NodeHistoryRepository,
  workspace: string,
  { atPause = false } = {},
) {
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const begun = await startSwiftTestHistory({
    repository,
    workspace,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 24, 2, 0, 0),
      question: 'How does a discount cut the price?',
      configuration: swiftTestDeclaration(),
      configurationHash: 'a'.repeat(64),
    },
    hideRoots: (text) => text,
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in begun)
  const { sink } = begun.recorder
  sink.target(0, { toolchain: {}, sourceFileCount: 2 })
  sink.output(10, 'stdout', 'ok P1 no discount keeps the price\n')
  const first = swiftStopCapture(0, '200')
  sink.stop(20, 1, first.capture, first.snapshot)
  const second = swiftStopCapture(1, '200')
  sink.stop(30, 2, second.capture, second.snapshot)
  if (atPause) sink.unattributedHit(1)
  else
    sink.end(40, {
      kind: 'exited',
      result: {
        testReached: true,
        testFunction: 'closure #2 in price tests',
        exitCode: 0,
        testLines: ['ok P2 a discount cuts the price'],
      },
      stopsReached: [0, 1],
      stopsNotReached: [],
    })
  await begun.recorder.seal(undefined, 10_000)
  const { entries } = await repository.swiftTestHistories.read(studyId)
  const stops = entries.filter((entry) => entry.type === 'stop')
  const output = entries.find((entry) => entry.type === 'output')!
  const end = entries.find((entry) => entry.type === 'end')!
  await repository.swiftTestHistories.saveLearningMaterial(
    studyId,
    0,
    scriptMaterialCiting([
      { type: 'stop', sequence: stops[0]!.sequence, sourceHash: PRICE_HASH },
      { type: 'stop', sequence: stops[1]!.sequence, sourceHash: PRICE_HASH },
      { type: 'end', sequence: end.sequence },
    ]),
  )
  return { studyId, stops, output, end }
}

// Protects: the learner opens a Swift replay from Saved studies and sees the recorded source, stack, values and output of one moment, and nothing stale between two stops.
test('a Swift test replay opens from Saved studies with its source, native debugger values and output, and clears them between stops, without building or running anything', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId, stops, output, end } = await saveSwiftTestReplay(
      repositoryOf(harness),
      harness.directory,
    )
    let runs = 0
    harness.service.environment.createSwiftTestRun = async () => {
      runs++
      throw new Error('a replay must not create a Swift test run')
    }
    const terminalsBefore = harness.createdTerminals.length
    await harness.reader.action('retry')
    const row = harness.reader
      .inspect()
      .view?.studies.find((entry) => entry.id === studyId)

    // Act
    await openServerReplay(harness, studyId)
    const atFirst = lastView(harness)
    const firstDebug = harness.historicalDebugPresentations.at(-1)
    const firstSource = harness.documentTextOf(slotUri(harness))
    await moveTo(
      harness,
      studyId,
      { direction: 'next', unit: 'stop' },
      stops[1]!.sequence,
    )
    const secondDebug = harness.historicalDebugPresentations.at(-1)
    await selectEvent(harness, studyId, output.sequence)
    const betweenStops = harness.documentTextOf(slotUri(harness))
    await selectEvent(harness, studyId, end.sequence)
    const atEnd = shownApplicationView(harness)
    await moveTo(
      harness,
      studyId,
      { direction: 'previous', unit: 'stop' },
      stops[1]!.sequence,
    )
    const againDebug = harness.historicalDebugPresentations.at(-1)

    // Assert
    assert.equal(row?.profile, 'swift-test')
    assert.equal(
      row?.outcome,
      'Seeding the store · Swift test replay · P2 → exit code 0 · 2 of 2 stops · Saved',
    )
    assert.equal(atFirst?.nodeReplayProfile, 'swift-test')
    assert.equal(atFirst?.nodeHistorySection?.position, 'Stop 1 · 0.02 s')
    assert.equal(
      atFirst?.nodeHistorySection?.status,
      'Test program exited with code 0 · capture complete · 2 of 2 stops explained',
    )
    assert.equal(firstSource, SWIFT_PRICE_SOURCE)
    assert.equal(
      firstDebug?.label,
      'Recorded Swift test stop 1 · Sources/Price.swift:7',
    )
    assert.deepEqual(
      firstDebug?.snapshot?.variables.map(({ name, value }) => [name, value]),
      [
        ['price', 'Price'],
        ['amount', '200'],
      ],
    )
    assert.equal(firstDebug?.snapshot?.frames[0]?.name, 'discounted(_:by:)')
    assert.equal(
      secondDebug?.label,
      'Recorded Swift test stop 2 · Sources/Price.swift:8',
    )
    assert.equal(betweenStops, NODE_RECORDED_SOURCE_TEXT.swiftTestPlaceholder)
    assert.equal(atEnd?.response?.state, 'Test program exited with code 0')
    assert.equal(
      atEnd?.response?.note,
      'The program printed about this test: ok P2 a discount cuts the price',
    )
    assert.deepEqual(againDebug?.snapshot, secondDebug?.snapshot)
    assert.equal(runs, 0)
    assert.equal(harness.createdTerminals.length, terminalsBefore)
  } finally {
    await harness.close()
  }
})

// Protects from: a learner who opens a replay saved at a pause and never learns that a stop was hit without a value.
test('a Swift test replay saved at a pause says at its end that a stop was hit on another thread', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId, end } = await saveSwiftTestReplay(
      repositoryOf(harness),
      harness.directory,
      { atPause: true },
    )

    // Act
    await openServerReplay(harness, studyId)
    await selectEvent(harness, studyId, end.sequence)
    const atEnd = shownApplicationView(harness)

    // Assert
    assert.equal(
      atEnd?.response?.state,
      'Stopped by Codebook before the test program ended',
    )
    assert.equal(
      atEnd?.response?.note,
      'Stop 2 was hit once on a thread that did not hold the test, while the test ran. Codebook cannot tell whose work that was, so it recorded no values there.',
    )
  } finally {
    await harness.close()
  }
})

// Protects: Delete saved study works on a Swift test replay as on every other one, open or not.
test('an open Swift test replay can be moved to the Trash from Saved studies', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await saveSwiftTestReplay(
      repositoryOf(harness),
      harness.directory,
    )
    await openServerReplay(harness, studyId)
    harness.answerWarningDialogs(async ([confirm]) => confirm)

    // Act
    await harness.reader['receive'](
      {
        type: 'delete-study',
        revision: harness.reader.inspect().view!.revision,
        studyId,
        profile: 'swift-test',
      },
      'context',
    )
    const view = harness.reader.inspect().view

    // Assert
    assert.equal(harness.trashMoves.length, 1)
    assert.equal(
      view?.studyRemoval && 'text' in view.studyRemoval
        ? view.studyRemoval.text
        : undefined,
      `Swift test replay moved to the ${systemTrashName()}. The library now holds 0 of 64 saved studies.`,
    )
    assert.equal(view?.nodeHistory, undefined)
    assert.equal(
      view?.studies.some((entry) => entry.id === studyId),
      false,
    )
  } finally {
    await harness.close()
  }
})
