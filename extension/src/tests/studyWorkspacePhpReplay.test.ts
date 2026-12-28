import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NODE_RECORDED_SOURCE_TEXT } from '../utils/describeNodeRecordedSource'
import { systemTrashName } from '../utils/systemTrashName'

import { workspaceHarness } from './studyWorkspaceHarness'
import { PHP_CART_SOURCE } from './utils/fakePhpTestRuntime'
import { savePhpTestReplay } from './utils/savePhpTestReplay'
import {
  moveTo,
  openServerReplay,
  repositoryOf,
  selectEvent,
  slotUri,
} from './utils/serverWorkspaceHarness'
import { shownApplicationView } from './utils/shownTestOutput'
import { lastView } from './utils/twoStopNodeHistory'

// Value: protects=the learner moves through a PHP test replay offline and sees the source, the values and the output of one moment; fails_when=a surface shows another language's words, the source of a stop stands between two stops, or a run is started; no_claim=how the editor draws it, which a native check shows
test('a PHP test replay opens from Saved studies with its source, native debugger values, data set and output, and runs nothing', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId, stops, output, end } = await savePhpTestReplay(
      repositoryOf(harness),
      harness.directory,
    )
    let runs = 0
    harness.service.environment.createPhpTestRun = async () => {
      runs++
      throw new Error('a replay must not create a PHP test run')
    }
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

    // Assert
    assert.equal(row?.profile, 'php-test')
    assert.equal(
      row?.outcome,
      'Seeding the store · PHP test replay · testTotal → exit code 1 (0 expected) · 2 of 2 stops · Saved',
    )
    assert.equal(atFirst?.nodeReplayProfile, 'php-test')
    assert.equal(
      atFirst?.nodeHistorySection?.status,
      'The test ended with exit code 1 (0 expected) · capture complete · 2 of 2 stops explained',
    )
    assert.equal(
      atFirst?.nodeServerEvents?.find(
        ({ sequence }) => sequence === stops[0]!.sequence,
      )?.body,
      'App\\Cart->add\nData set: "one tea"\nvalue:$price: 480',
    )
    assert.equal(firstSource, PHP_CART_SOURCE)
    assert.equal(
      firstDebug?.label,
      'Recorded PHP test stop 1 · src/Cart.php:12',
    )
    assert.deepEqual(
      firstDebug?.snapshot?.frames.map(({ name, line }) => [name, line]),
      [
        ['App\\Cart->add', 12],
        ['CartTest->testTotal', 17],
        ['PHPUnit\\Framework\\TestCase->runTest', 1656],
        ['{main}', 5],
      ],
    )
    assert.equal(
      secondDebug?.label,
      'Recorded PHP test stop 2 · src/Cart.php:14',
    )
    assert.deepEqual(
      secondDebug?.snapshot?.variables.map(({ name, value }) => [name, value]),
      [
        ['$this', 'App\\Cart'],
        ['$item', 'array(1)'],
        ['$price', '480'],
        ['total:private', '480'],
        ["['price']", '480'],
      ],
    )
    assert.equal(betweenStops, NODE_RECORDED_SOURCE_TEXT.phpTestPlaceholder)
    assert.equal(atEnd?.name, 'PHP test replay · testTotal')
    assert.equal(
      atEnd?.response?.state,
      'The test ended with exit code 1 (0 expected)',
    )
    assert.equal(atEnd?.response?.note, undefined)
    assert.equal(runs, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner removes a PHP test replay as every other one; fails_when=the replay stays listed or open, or is named otherwise; no_claim=the system's own Trash
test('an open PHP test replay can be moved to the Trash from Saved studies', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await savePhpTestReplay(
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
        profile: 'php-test',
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
      `PHP test replay moved to the ${systemTrashName()}. The library now holds 0 of 64 saved studies.`,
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
