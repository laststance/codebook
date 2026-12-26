import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  openRetainedStudy,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { landsOn } from './utils/testReplayCompositionHarness'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/**
 * Makes an editor window with one column and two saved replays in the storage; every test of a change from one replay to another starts here.
 * @param host - The editor; Cursor keeps its Agent chat in an editor part of its own.
 * @param learnersFile - `true` for a window with the learner's `actions.ts` in the column that the recorded source will share; `false` for a window without a file, where that column closes with the source's tab.
 * @returns The window and the id of its test replay.
 */
async function windowWithTwoReplays(
  host: 'VS Code' | 'Cursor',
  learnersFile = true,
) {
  const harness = await recordedReaderHarness(true, true)
  const testReplay = await saveTwoStopNodeHistory(
    harness.service.nodeHistoryStore!,
  )
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  if (learnersFile) harness.focusMutableDraft('actions.ts', 1)
  else
    for (const tab of harness.groups.flatMap((group) => [...group.tabs]))
      harness.closeTabByHand(tab)
  if (host === 'Cursor') {
    harness.useHostAppName('Cursor')
    harness.addSeparateEditorPart()
  }
  harness.closeDisposedPanelTabsLater()
  return { harness, testReplayId: testReplay.studyId }
}

/** Opens the saved test replay as **Codebook: Open Saved Replay** does, and waits for its first stop. */
async function openTestReplay(
  harness: Harness,
  testReplayId: string,
): Promise<void> {
  assert.equal(
    await harness.reader.savedReplays.open(`node-test:${testReplayId}`),
    undefined,
  )
  await landsOn(harness, 2, 'the test replay lands on its first stop')
}

/** Opens the saved browser replay as **Codebook: Open Saved Replay** does, and waits for its first moment. */
async function openBrowserReplay(harness: Harness): Promise<void> {
  assert.equal(
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`),
    undefined,
  )
  await harness.controller.settle()
}

/** Reads the tab in front of every column of the main editor, from left to right. */
function tabsInFront(harness: Harness): (string | undefined)[] {
  return harness.groups
    .slice(0, 2)
    .map((group) => (group.activeTab as { label?: string })?.label)
}

/** Reads what the Learning summary says about the layout of the panes; nothing when they stand right. */
function layoutLineOfSummary(harness: Harness): string | undefined {
  return harness.reader['message']().presentation?.reason
}

/** Closes the tab of the recorded source in the right column with its close button, as a learner does. */
function closeRecordedSourceByHand(harness: Harness): void {
  const source = harness.groups[1]?.activeTab
  assert.ok(source)
  harness.closeTabByHand(source)
}

for (const host of ['VS Code', 'Cursor'] as const) {
  // protects=a learner who opens a page's replay while a test's replay is open reads at the top of the Learning summary that the layout is wrong, although every pane stands right, and the line stays; fails_when=the layout record written for the test replay, whose recorded source is no captured source, is kept for the browser replay that took its panes.
  test(`in ${host} a browser replay opened over a test replay stands arranged, and its Learning summary says nothing about the layout`, async () => {
    // Arrange
    const { harness, testReplayId } = await windowWithTwoReplays(host)
    try {
      await openTestReplay(harness, testReplayId)

      // Act
      await openBrowserReplay(harness)

      // Assert
      assert.deepEqual(tabsInFront(harness), [
        'codebook · Recorded application',
        'Captured-source.mts',
      ])
      assert.equal(layoutLineOfSummary(harness), undefined)
      assert.equal(
        (await harness.reader.readPresentationState()).layoutConfirmed,
        true,
      )
    } finally {
      await harness.close()
    }
  })

  // protects=the same change after the learner had closed the test replay's recorded source by hand; fails_when=the record of the test replay is kept, or the missing source of the replay that is gone is still told.
  test(`in ${host} a browser replay opened over a test replay whose source tab the learner closed stands arranged, and its Learning summary says nothing about the layout`, async () => {
    // Arrange
    const { harness, testReplayId } = await windowWithTwoReplays(host)
    try {
      await openTestReplay(harness, testReplayId)
      closeRecordedSourceByHand(harness)

      // Act
      await openBrowserReplay(harness)

      // Assert
      assert.deepEqual(tabsInFront(harness), [
        'codebook · Recorded application',
        'Captured-source.mts',
      ])
      assert.equal(layoutLineOfSummary(harness), undefined)
      assert.equal(
        (await harness.reader.readPresentationState()).layoutConfirmed,
        true,
      )
    } finally {
      await harness.close()
    }
  })

  // protects=a learner who goes back and forth between a page's replay and a test's replay; fails_when=one of the changes leaves the record of the replay before it.
  test(`in ${host} a test replay opened over a browser replay, and the browser replay opened again over it, each stand arranged without a line about the layout`, async () => {
    // Arrange
    const { harness, testReplayId } = await windowWithTwoReplays(host)
    try {
      harness.answerWarningDialogs(async () => 'Close browser replay')
      await openBrowserReplay(harness)

      // Act
      await openTestReplay(harness, testReplayId)
      const overBrowserReplay = {
        front: tabsInFront(harness),
        line: layoutLineOfSummary(harness),
        confirmed: harness.reader.presentationState().layoutConfirmed,
      }
      await openBrowserReplay(harness)

      // Assert
      assert.deepEqual(overBrowserReplay, {
        front: ['codebook · Application', 'Captured-theme.ts'],
        line: undefined,
        confirmed: true,
      })
      assert.deepEqual(tabsInFront(harness), [
        'codebook · Recorded application',
        'Captured-source.mts',
      ])
      assert.equal(layoutLineOfSummary(harness), undefined)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })

  for (const closesSource of [false, true])
    // protects=the same change in a window without a file of the learner's, where the right column goes with the test replay's source; fails_when=the browser replay's source opens in front of the recorded application (Cursor), or stands in a new column that the layout record does not know.
    test(`in ${host} without a file of the learner's, a browser replay opened over a test replay${closesSource ? ' whose source tab the learner closed' : ''} shows its source beside the application and says nothing about the layout`, async () => {
      // Arrange
      const { harness, testReplayId } = await windowWithTwoReplays(host, false)
      try {
        await openTestReplay(harness, testReplayId)
        if (closesSource) closeRecordedSourceByHand(harness)

        // Act
        await openBrowserReplay(harness)

        // Assert
        assert.deepEqual(tabsInFront(harness), [
          'codebook · Recorded application',
          'Captured-source.mts',
        ])
        assert.equal(layoutLineOfSummary(harness), undefined)
        assert.equal(
          (await harness.reader.readPresentationState()).layoutConfirmed,
          true,
        )
      } finally {
        await harness.close()
      }
    })

  // protects=a learner who closes the recorded source of a browser replay, whose column goes with it, and opens the replay again; fails_when=the source comes back in a new column and the layout record still names the column that closed.
  test(`in ${host} a browser replay whose source column the learner closed stands arranged when it is opened again`, async () => {
    // Arrange
    const { harness } = await windowWithTwoReplays(host, false)
    try {
      await openBrowserReplay(harness)
      closeRecordedSourceByHand(harness)

      // Act
      await openBrowserReplay(harness)

      // Assert
      assert.deepEqual(tabsInFront(harness), [
        'codebook · Recorded application',
        'Captured-source.mts',
      ])
      assert.equal(layoutLineOfSummary(harness), undefined)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })
}

// protects=a test replay over a browser replay whose captured source tab goes after the entry (the learner closes the tab that is no part of this replay); fails_when=the layout of a test replay is judged by a captured source it does not show.
test('a test replay stays arranged when a captured source that is not its own is closed beside it', async () => {
  // Arrange
  const { harness, testReplayId } = await windowWithTwoReplays('VS Code')
  try {
    harness.answerWarningDialogs(async () => 'Close browser replay')
    await openBrowserReplay(harness)
    await openTestReplay(harness, testReplayId)
    const captured = harness.groups
      .flatMap((group) => group.tabs)
      .filter(
        (tab) =>
          String((tab.input as { uri?: unknown }).uri) ===
          harness.reader['sourceUri']?.toString(),
      )

    // Act
    for (const tab of captured) harness.closeTabByHand(tab)
    await waitUntil(
      () =>
        !harness.groups
          .flatMap((group) => group.tabs)
          .some((tab) => captured.includes(tab)),
      'the captured source beside the test replay closes',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.deepEqual(tabsInFront(harness), [
      'codebook · Application',
      'Captured-theme.ts',
    ])
    assert.equal(layoutLineOfSummary(harness), undefined)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// protects=the learner's own column widths across a change of replays (goal version 16: manual layout choices persist across replay opens); fails_when=the record of the new composition is written with the old widths, or the old widths are applied over the learner's.
test('a browser replay opened over a test replay keeps the widths the learner dragged, and stands arranged in them', async () => {
  // Arrange
  const { harness, testReplayId } = await windowWithTwoReplays('VS Code')
  try {
    await openTestReplay(harness, testReplayId)
    harness.changeEditorLayout({
      orientation: 0,
      groups: [{ size: 850 }, { size: 450 }],
    })

    // Act
    await openBrowserReplay(harness)

    // Assert
    assert.deepEqual(harness.editorLayout(), {
      orientation: 0,
      groups: [{ size: 850 }, { size: 450 }],
    })
    assert.equal(
      (await harness.reader.readPresentationState()).layoutConfirmed,
      true,
    )
    assert.equal(layoutLineOfSummary(harness), undefined)
  } finally {
    await harness.close()
  }
})

/** Finds the tab of the Application pane. */
function applicationTab(harness: Harness): Harness['groups'][0]['tabs'][0] {
  const tab = harness.groups
    .flatMap((group) => group.tabs)
    .find(({ label }) => label.startsWith('codebook · '))
  assert.ok(tab)
  return tab
}

// protects=the truth of the record, and the learner's way out: a source that the learner moved is still told, in words a learner knows, and the command those words name puts it back; fails_when=the correction confirms a layout nobody checked, the summary repeats the chat's sentence about receipts and destinations, or the command does not repair the state.
test('a source that the learner moves into the application’s column is told in the Learning summary with the command that puts it back, and the chat keeps its detail', async () => {
  // Arrange
  const { harness, testReplayId } = await windowWithTwoReplays('VS Code')
  try {
    await openTestReplay(harness, testReplayId)
    await openBrowserReplay(harness)

    // Act
    harness.moveSource(1)
    const line = layoutLineOfSummary(harness)
    const readByChat = harness.reader.presentationState()
    await harness.reader.action('arrange')

    // Assert
    assert.equal(
      line,
      'The source is not in its column. Run "Codebook: Arrange Study Workspace" to put it back.',
    )
    assert.equal(readByChat.layoutConfirmed, false)
    assert.equal(
      readByChat.reason,
      'The application or source pane is no longer in its Study destination. Focus the existing Study or Application pane, then restore its layout. Opening Repository Wiki does not repair Study.',
    )
    assert.equal(layoutLineOfSummary(harness), undefined)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// protects=a learner who moved the application's column to the right during a replay: Arrange keeps the order of two columns, so the line names the editor's own command; fails_when=the line sends the learner to a command that changes nothing, or stays after the column is back.
test('an application that the learner moves to the right column is told, and moving its column back ends the line', async () => {
  // Arrange
  const { harness } = await windowWithTwoReplays('VS Code')
  try {
    await openBrowserReplay(harness)
    const [left, right] = harness.groups
    harness.swapEditorGroups(left!, right!)

    // Act
    const line = layoutLineOfSummary(harness)
    harness.swapEditorGroups(left!, right!)

    // Assert
    assert.equal(
      line,
      'The application is not in the left column. Click it, then run "View: Move Editor Group Left".',
    )
    assert.equal(layoutLineOfSummary(harness), undefined)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// protects=the learner who tried Arrange first: the refusal is on the line already, and after the column is back Arrange ends it; fails_when=the refusal stands a second time below it, in the chat's words about receipts and destinations.
test('Arrange pressed while the application stands on the right tells the same one line, and arranges the panes once the column is back', async () => {
  // Arrange
  const { harness } = await windowWithTwoReplays('VS Code')
  try {
    await openBrowserReplay(harness)
    const [left, right] = harness.groups
    harness.swapEditorGroups(left!, right!)

    // Act
    await harness.reader.action('arrange')
    const afterFirst = {
      line: layoutLineOfSummary(harness),
      errors: [...harness.reader['message']().errors],
    }
    harness.swapEditorGroups(left!, right!)
    await harness.reader.action('arrange')

    // Assert
    assert.deepEqual(afterFirst, {
      line: 'The application is not in the left column. Click it, then run "View: Move Editor Group Left".',
      errors: [],
    })
    assert.equal(layoutLineOfSummary(harness), undefined)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

for (const [kind, line, control] of [
  [
    'browser',
    'The application is closed. Use Reload saved recording in Playback details to open it again.',
    'reload-recording',
  ],
  [
    'test',
    'The application is closed. Use Focus application to open it again.',
    'focus-app',
  ],
] as const)
  // protects=a learner who closed the application's tab during a replay; fails_when=the line tells them that the source is missing, or names a control that does not open the application again.
  test(`an application closed during a ${kind} replay is told, and the control the line names opens it again`, async () => {
    // Arrange
    const { harness, testReplayId } = await windowWithTwoReplays('VS Code')
    try {
      if (kind === 'browser') await openBrowserReplay(harness)
      else await openTestReplay(harness, testReplayId)
      harness.closeTabByHand(applicationTab(harness))

      // Act
      const told = layoutLineOfSummary(harness)
      await harness.reader.action(control)
      await harness.controller.settle()

      // Assert
      assert.equal(told, line)
      assert.match(tabsInFront(harness)[0] ?? '', /^codebook · /)
      assert.equal(layoutLineOfSummary(harness), undefined)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })

// protects=the same record in the Study with its three panes; fails_when=a pane that the learner closed and opened again with Codebook's own command stands right while the Study says that the layout is not confirmed.
for (const [pane, tabName] of [
  ['application', /^codebook · Application/],
  ['explanation', /^codebook · Study/],
] as const)
  test(`the ${pane} pane of a saved study that the learner closed and opened again with Open Study Workspace leaves no line about the layout`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    try {
      await openRetainedStudy(harness)
      const tab = harness.groups
        .flatMap((group) => group.tabs)
        .find(({ label }) => tabName.test(label))
      assert.ok(tab)
      harness.closeTabByHand(tab)
      const afterClose = harness.reader.presentationState().layoutConfirmed

      // Act
      await harness.reader.open()

      // Assert
      assert.equal(afterClose, false)
      assert.deepEqual(
        { ...harness.reader.presentationState().panes },
        {
          appColumn: 1,
          sourceColumn: 2,
          contextColumn: 3,
        },
      )
      assert.equal(harness.reader['message']().presentation?.reason, undefined)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })

for (const [control, name] of [
  ['source', 'Focus source'],
  ['return-current', 'Return to current pause'],
] as const)
  // protects=the same record during a live run, where the source's column goes with its only tab; fails_when=the source that the learner's own control brings back stands in a new column that the layout record does not know, and the strip of the run says that the layout is off.
  test(`during a live run, ${name} after the learner closed the source’s column shows the source beside the application and leaves no line about the layout`, async () => {
    // Arrange: a started run stands in two columns, the right one with the captured source alone.
    const harness = await workspaceHarness()
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    let live: { close(): void } | undefined
    try {
      const receipt = harness.service.start({
        instanceId: harness.service.instanceId,
        profile: 'repository-browser',
        configuration: harness.configuration,
        key: randomUUID(),
      })
      await harness.service.record(receipt).preparation
      await harness.reader.open()
      live = await harness.reader.presentation.createViewport(
        receipt.runId,
        () => {},
        () => {},
        'normal',
      )
      // The editor closes a column with its last tab.
      harness.closeDisposedPanelTabsLater()
      for (const tab of [...harness.groups[1]!.tabs])
        harness.closeTabByHand(tab)
      const columnsAfterClose = harness.groups.length

      // Act
      await harness.reader.action(control)

      // Assert
      assert.equal(columnsAfterClose, 1)
      assert.deepEqual(
        { ...harness.reader.presentationState().panes },
        {
          appColumn: 1,
          sourceColumn: 2,
          contextColumn: undefined,
        },
      )
      assert.equal(harness.reader['message']().presentation?.reason, undefined)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      live?.close()
      await harness.close()
    }
  })
