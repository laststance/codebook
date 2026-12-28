import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { NODE_RECORDED_SOURCE_TEXT } from '../utils/describeNodeRecordedSource'
import { systemTrashName } from '../utils/systemTrashName'

import { workspaceHarness } from './studyWorkspaceHarness'
import { realProcessStart } from './utils/realProcessStart'
import { saveSwiftTestReplay } from './utils/saveSwiftTestReplay'
import {
  moveTo,
  openServerReplay,
  repositoryOf,
  selectEvent,
  slotUri,
} from './utils/serverWorkspaceHarness'
import { shownApplicationView } from './utils/shownTestOutput'
import { SWIFT_PRICE_SOURCE } from './utils/swiftRepositoryFixture'
import { swiftPackageTestDeclaration } from './utils/swiftTestHarness'
import { lastView } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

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

// Protects from: the replay of a package's test, which has a format of its own, is missing in Saved studies or opens without its source and values.
test('the replay of a package’s test is listed by the test’s whole name and opens at its first stop', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await saveSwiftTestReplay(
      repositoryOf(harness),
      harness.directory,
      { configuration: swiftPackageTestDeclaration() },
    )
    await harness.reader.action('retry')
    const row = harness.reader
      .inspect()
      .view?.studies.find((entry) => entry.id === studyId)

    // Act
    await openServerReplay(harness, studyId)
    const debug = harness.historicalDebugPresentations.at(-1)

    // Assert
    assert.equal(
      row?.outcome,
      'Seeding the store · Swift test replay · PriceTests.DiscountTests/testCutsPrice → exit code 0 · 2 of 2 stops · Saved',
    )
    assert.equal(harness.documentTextOf(slotUri(harness)), SWIFT_PRICE_SOURCE)
    assert.equal(
      debug?.label,
      'Recorded Swift test stop 1 · Sources/Price.swift:7',
    )
    assert.deepEqual(
      debug?.snapshot?.variables.map(({ name, value }) => [name, value]),
      [
        ['price', 'Price'],
        ['amount', '200'],
      ],
    )
  } finally {
    await harness.close()
  }
})
