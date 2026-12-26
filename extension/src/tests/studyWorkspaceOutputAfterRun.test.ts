import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { holdKeyboardInUnlistedChat } from './utils/holdKeyboardInUnlistedChat'
import { startRunOutput } from './utils/startRunOutput'
import { lastView, saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** The terminals of the first and the second run of a test. */
const FIRST_OUTPUT = 'Codebook · Script output 19500001',
  SECOND_OUTPUT = 'Codebook · Script output 19500002'

/** Reads the widths of the editor's columns from left to right. */
function widths(harness: Harness): number[] {
  return (harness.editorLayout() as { groups: { size: number }[] }).groups.map(
    ({ size }) => size,
  )
}

/** Reads the tabs of the editor's columns from left to right. */
function columns(harness: Harness): string[][] {
  return harness.groups.map((group) => group.tabs.map(({ label }) => label))
}

/** Makes a window with the learner's `dw` in its only column. */
async function windowWithDw(): Promise<Harness> {
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  harness.focusMutableDraft('dw', 1)
  return harness
}

/** Runs a script that prints one line and is over, as when the chat called `codebook_stop` after its answer. */
async function runThatPrinted(
  harness: Harness,
  runId?: string,
): ReturnType<typeof startRunOutput> {
  const run = await startRunOutput(harness, undefined, undefined, runId)
  run.slot.writeText('rules: 12\n')
  await run.slot.close()
  return run
}

for (const host of ['VS Code', 'Cursor'])
  // protects=the output of a run closes when the chat ends the run, just as the learner wants to compare the answer with it (seen natively in every profile); fails_when=the run's end closes the terminal.
  test(`in ${host} the output of a run that is over stays in the left column beside the source`, async () => {
    // Arrange
    const harness = await windowWithDw()
    if (host === 'Cursor') {
      harness.useHostAppName('Cursor')
      holdKeyboardInUnlistedChat(harness)
    }
    try {
      // Act
      await runThatPrinted(harness)

      // Assert
      assert.deepEqual(columns(harness), [
        [FIRST_OUTPUT],
        ['article-source.ts', 'dw'],
      ])
      assert.deepEqual(widths(harness), [650, 650])
      assert.deepEqual(harness.createdTerminals[0]!.output, ['rules: 12\r\n'])
      assert.equal(harness.createdTerminals[0]!.disposed, false)
    } finally {
      await harness.close()
    }
  })

for (const host of ['VS Code', 'Cursor'])
  // protects=beside an open Study the pane reads "No application observation yet" where a finished test's output stood (seen natively in Cursor); fails_when=the run's end closes its terminal, or brings the Application in front of it.
  test(`in ${host} the output of a run that is over stays in front of an open Study’s Application`, async () => {
    // Arrange
    const harness = await windowWithDw()
    if (host === 'Cursor') {
      harness.useHostAppName('Cursor')
      holdKeyboardInUnlistedChat(harness)
    }
    try {
      const state = harness.reader.presentationState()
      await harness.reader.changePresentation(
        {
          presentationId: state.presentationId,
          expectedRevision: state.presentationControlRevision,
          mode: 'study-workspace',
          action: 'select',
        },
        'agent',
      )
      await harness.reader.makeWayForRun(false)

      // Act
      await runThatPrinted(harness)
      await readerSeams(harness).refresh()

      // Assert
      const left = harness.groups.find((group) => group.viewColumn === 1)!
      assert.deepEqual(
        left.tabs.map(({ label }) => label),
        ['codebook · Application', FIRST_OUTPUT],
      )
      assert.equal(left.activeTab?.label, FIRST_OUTPUT)
    } finally {
      await harness.close()
    }
  })

// protects=an empty terminal takes half of the window after a run that was stopped before it printed anything.
test('a run that printed nothing takes its output column with it', async () => {
  // Arrange
  const harness = await windowWithDw()
  try {
    const { slot } = await startRunOutput(harness)
    slot.writeText('\n')

    // Act
    await slot.close()

    // Assert
    assert.deepEqual(columns(harness), [['article-source.ts', 'dw']])
  } finally {
    await harness.close()
  }
})

// protects=every run leaves one more output column, or its output opens behind the old one.
test('the next run’s output takes the column of the one before it', async () => {
  // Arrange
  const harness = await windowWithDw()
  try {
    await runThatPrinted(harness)

    // Act
    await runThatPrinted(harness, '19500002-bash-run')

    // Assert
    assert.deepEqual(columns(harness), [
      [SECOND_OUTPUT],
      ['article-source.ts', 'dw'],
    ])
    assert.deepEqual(widths(harness), [650, 650])
    assert.equal(harness.createdTerminals[0]!.disposed, true)
  } finally {
    await harness.close()
  }
})

// protects=an old output stays readable while the next run cannot show its own, and is then in its place; fails_when=a refused reservation closes the kept output first.
test('in Cursor an output stays while the next run waits for the window’s focus', async () => {
  // Arrange
  const harness = await windowWithDw()
  harness.useHostAppName('Cursor')
  try {
    await runThatPrinted(harness)
    harness.changeWindowFocus(false)

    // Act
    const { slot } = await startRunOutput(
      harness,
      undefined,
      undefined,
      '19500002-bash-run',
    )
    const columnsBehindDialog = columns(harness)
    slot.writeText('rules: 13\n')
    harness.changeWindowFocus(true)
    await waitUntil(
      () => harness.createdTerminals[1]?.output.length,
      'the output of the second run',
    )

    // Assert
    assert.deepEqual(columnsBehindDialog[0], [FIRST_OUTPUT])
    assert.deepEqual(columns(harness)[0], [SECOND_OUTPUT])
    await slot.close()
  } finally {
    await harness.close()
  }
})

// protects=the learner's 900 beside 400 px come back as other widths, or an empty column stays, after they closed the output themselves.
test('closing the output of a run that is over gives the learner’s columns their widths back', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 900 }, { size: 400 }],
    })
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusMutableDraft('schema.ts', 2)
    const { journal } = await runThatPrinted(harness)
    const columnsWithOutput = columns(harness)

    // Act
    harness.createdTerminals[0]!.closeAsUser()
    await waitUntil(
      () => harness.groups.length === 2 && widths(harness)[0] === 900,
      'the columns of before the run',
    )

    // Assert
    assert.deepEqual(columnsWithOutput[0], [FIRST_OUTPUT])
    assert.deepEqual(widths(harness), [900, 400])
    // The run is over: its journal says nothing of a tab the learner closed later.
    assert.deepEqual(journal, [])
  } finally {
    await harness.close()
  }
})

// protects=the learner's 900 beside 400 px comes back in the shares of the run's three columns, because a replay took the output's column.
test('the learner’s columns have their widths again once a replay that took the output’s column closes', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const saved = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    harness.acknowledgeContext()
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 900 }, { size: 400 }],
    })
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusMutableDraft('schema.ts', 2)
    harness.closeDisposedPanelTabsLater()
    await runThatPrinted(harness)
    await harness.reader.savedReplays.open(`node-test:${saved.studyId}`)
    const firstTabOfReplay = columns(harness)[0]

    // Act
    await harness.reader.close()

    // Assert
    assert.deepEqual(firstTabOfReplay, ['codebook · Application'])
    assert.equal(harness.groups.length, 2)
    assert.deepEqual(widths(harness), [900, 400])
  } finally {
    await harness.close()
  }
})

for (const kind of ['browser replay', 'test replay'] as const)
  // protects=a replay opened after a run stands beside or behind that run's output.
  test(`a ${kind} opened from the Learning Library takes the column of a finished run’s output`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      const saved = await saveTwoStopNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      await harness.reader.close()
      harness.acknowledgeContext()
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
      harness.focusMutableDraft('dw', 1)
      harness.closeDisposedPanelTabsLater()
      await runThatPrinted(harness)
      const [application, source, key] =
        kind === 'browser replay'
          ? [
              'codebook · Recorded application',
              'Captured-source.mts',
              `browser:${harness.studyId}`,
            ]
          : [
              'codebook · Application',
              'Captured-theme.ts',
              `node-test:${saved.studyId}`,
            ]
      const columnsAfterRun = columns(harness)

      // Act
      await harness.reader.savedReplays.open(key)
      await waitUntil(
        () => columns(harness).flat().includes(source),
        'the recorded source',
      )

      // Assert
      assert.deepEqual(columnsAfterRun[0], [FIRST_OUTPUT])
      assert.deepEqual(columns(harness), [
        [application],
        ['article-source.ts', 'dw', source],
      ])
      assert.deepEqual(widths(harness), [650, 650])
      assert.equal(harness.groups[0]!.locked, true)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })

for (const way of ['presses its row again', 'moves it'] as const)
  // protects=the output of a run made while a replay stood open covers the recorded output for good, although the learner went back to the replay.
  test(`a replay that stood before the run comes back in front of its output when the learner ${way}`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      const saved = await saveTwoStopNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      harness.acknowledgeContext()
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
      harness.focusMutableDraft('dw', 1)
      await harness.reader.savedReplays.open(`node-test:${saved.studyId}`)
      await waitUntil(
        () => columns(harness).flat().includes('Captured-theme.ts'),
        'the recorded source',
      )
      await runThatPrinted(harness)
      const frontAfterRun = harness.groups[0]!.activeTab?.label

      // Act
      if (way === 'presses its row again')
        await harness.reader.savedReplays.open(`node-test:${saved.studyId}`)
      else
        harness.receiveContext({
          type: 'node-history-step',
          revision: lastView(harness)!.revision,
          studyId: saved.studyId,
          direction: 'next',
          unit: 'stop',
        })
      await waitUntil(
        () => harness.createdTerminals[0]!.disposed,
        'the replay to take its column',
      )

      // Assert
      assert.equal(frontAfterRun, FIRST_OUTPUT)
      assert.deepEqual(columns(harness)[0], ['codebook · Application'])
    } finally {
      await harness.close()
    }
  })

// protects=Play on a browser replay that a finished run's output covers plays nothing, or plays behind the output.
test('a browser replay that a finished run’s output covers plays in front of the learner when they press Play', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.close()
    harness.acknowledgeContext()
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('dw', 1)
    harness.closeDisposedPanelTabsLater()
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)
    await harness.controller.settle()
    const application = harness.viewportInstances.find(
      (candidate) => candidate.mode === 'recording',
    )!.panel
    await runThatPrinted(harness)
    application.notifyViewState()
    const isCoveredAfterRun = lastView(harness)?.recording?.applicationCovered

    // Act
    harness.receiveContext({
      type: 'playback',
      action: 'play',
      revision: lastView(harness)!.revision,
      expectedRevision: harness.controller.state().revision,
    })
    await waitUntil(
      () => harness.createdTerminals[0]!.disposed,
      'the replay to take its column',
    )
    application.notifyViewState()
    await waitUntil(
      () => harness.controller.state().presentedMs === 1_000,
      'the end of the recording',
    )

    // Assert
    assert.equal(isCoveredAfterRun, true)
    assert.deepEqual(columns(harness)[0], ['codebook · Recorded application'])
    assert.equal(harness.controller.state().cleared, false)
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// protects=the page of a browser run opens behind the output an earlier run left.
test('a browser run’s page takes the column of a finished run’s output', async () => {
  // Arrange
  const harness = await windowWithDw()
  try {
    await runThatPrinted(harness)

    // Act
    await harness.reader.presentation.createViewport(
      'run-with-page',
      () => {},
      () => {},
      'normal',
    )
    await waitUntil(
      () => harness.createdTerminals[0]!.disposed,
      'the page to take the column',
    )

    // Assert
    assert.deepEqual(columns(harness), [
      ['codebook · Application run-with'],
      ['article-source.ts', 'dw'],
    ])
    assert.deepEqual(widths(harness), [650, 650])
  } finally {
    await harness.close()
  }
})

// protects=closing the Study throws away the output of the run it was opened for, or leaves a column nobody gives back.
test('an output outlives Close Study Workspace, and its column goes once the learner closes it', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('dw', 1)
    await runThatPrinted(harness)

    // Act
    await harness.reader.close()
    const columnsAfterClose = columns(harness)
    harness.createdTerminals[0]!.closeAsUser()
    await waitUntil(
      () => harness.groups.length === 1,
      'the output column to go',
    )

    // Assert
    assert.deepEqual(columnsAfterClose[0], [FIRST_OUTPUT])
    assert.equal(columns(harness)[0]!.includes('dw'), true)
  } finally {
    await harness.close()
  }
})

// protects=a terminal nobody can close any more, after the window's folders changed or Codebook was turned off.
test('outputs go with the reader that keeps them, and a run that ends afterwards closes its own', async () => {
  // Arrange
  const harness = await windowWithDw()
  try {
    await runThatPrinted(harness)
    const { slot } = await startRunOutput(
      harness,
      harness.reader.presentation.prepareOutputTerminalPlace,
      undefined,
      '19500002-bash-run',
    )
    slot.writeText('rules: 13\n')

    // Act
    await harness.reader.dispose()
    await slot.close()

    // Assert
    assert.deepEqual(
      harness.createdTerminals.map(({ disposed }) => disposed),
      [true, true],
    )
  } finally {
    await harness.close()
  }
})

// protects=the learner drags the sash between a script's output and its source, and the next replay evens the two again.
test('the widths the learner gave a finished run’s output and the source stay when a replay takes the column', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const saved = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    harness.acknowledgeContext()
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('dw', 1)
    harness.closeDisposedPanelTabsLater()
    await runThatPrinted(harness)
    const widthsAfterRun = widths(harness)
    harness.changeEditorLayout({
      orientation: 0,
      groups: [{ size: 400 }, { size: 900 }],
    })

    // Act
    await harness.reader.savedReplays.open(`node-test:${saved.studyId}`)

    // Assert
    assert.deepEqual(widthsAfterRun, [650, 650])
    assert.deepEqual(columns(harness)[0], ['codebook · Application'])
    assert.deepEqual(widths(harness), [400, 900])
  } finally {
    await harness.close()
  }
})

// protects=closing a replay gives the learner's columns the widths they had before an older run, although they sized them anew after they had closed that run's page.
test('closing a replay gives back the widths the learner chose after they closed the page of an earlier run', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const saved = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    harness.acknowledgeContext()
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 900 }, { size: 400 }],
    })
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusMutableDraft('schema.ts', 2)
    harness.closeDisposedPanelTabsLater()
    const page =
      await harness.reader.presentation.createChromeExtensionViewport!(
        'extension-run-1',
      )
    page.close()
    const columnsAfterRun = columns(harness).length
    // The learner closes the page's tab, and the editor its column.
    harness.reader['app']!.dispose()
    await waitUntil(() => harness.groups.length === 2, 'the page’s column')
    harness.changeEditorLayout({
      orientation: 0,
      groups: [{ size: 500 }, { size: 800 }],
    })
    await harness.reader.savedReplays.open(`node-test:${saved.studyId}`)

    // Act
    await harness.reader.close()

    // Assert
    assert.equal(columnsAfterRun, 3)
    assert.deepEqual(widths(harness), [500, 800])
  } finally {
    await harness.close()
  }
})

for (const [control, extra] of [
  ['node-history-understanding', { understood: true }],
  ['node-history-page', { page: 0 }],
] as const)
  // protects=the output the learner reads is gone when they tick "understood" or turn a page of the replay's event list, although no moment changed.
  test(`the output of a run that is over stays when the learner uses ${control} of the replay beside it`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      const saved = await saveTwoStopNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      harness.acknowledgeContext()
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
      harness.focusMutableDraft('dw', 1)
      harness.closeDisposedPanelTabsLater()
      await harness.reader.savedReplays.open(`node-test:${saved.studyId}`)
      await runThatPrinted(harness)

      // Act
      await readerSeams(harness).receive(
        {
          type: control,
          revision: lastView(harness)!.revision,
          studyId: saved.studyId,
          ...extra,
        },
        'context',
      )
      await delay(100)

      // Assert
      assert.equal(harness.createdTerminals[0]!.disposed, false)
      assert.equal(harness.groups[0]!.activeTab?.label, FIRST_OUTPUT)
    } finally {
      await harness.close()
    }
  })
