import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

import { codebookStopLedger } from '../runtimeSupport/codebookStopLedger'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { holdKeyboardInUnlistedChat } from './utils/holdKeyboardInUnlistedChat'
import { openRunOutputColumn } from './utils/openRunOutputColumn'

/** The Study's three columns in a 1,300 px editor area, as the running editors answer them. */
const STUDY_COLUMNS = {
  orientation: 0,
  groups: [{ size: 455 }, { size: 455 }, { size: 390 }],
}

/** Reads the widths of the editor's columns from left to right. */
function widths(harness: { editorLayout(): unknown }): number[] {
  return (harness.editorLayout() as { groups: { size: number }[] }).groups.map(
    ({ size }) => size,
  )
}

/** Reads the tabs of the editor's columns from left to right. */
function columns(harness: {
  groups: { tabs: { label: string }[] }[]
}): string[][] {
  return harness.groups.map((group) => group.tabs.map(({ label }) => label))
}

/** Makes a window with a saved browser replay, a closed reader and the learner's `actions.ts` in the first column. */
async function windowWithReplay(columnWidths: number[] = [1300]) {
  const harness = await recordedReaderHarness(true, true)
  await harness.reader.close()
  harness.acknowledgeContext()
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({
    orientation: 0,
    groups: columnWidths.map((size) => ({ size })),
  })
  harness.focusMutableDraft('actions.ts', 1)
  harness.closeDisposedPanelTabsLater()
  return harness
}

/** Opens the window's replay and waits for its first moment. */
async function openReplay(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): Promise<void> {
  await harness.reader.openRecording(harness.studyId)
  await harness.controller.settle()
}

for (const host of ['VS Code', 'Cursor with its Agent chat open'])
  // protects=a replay opened from the Study (the outline, the status bar) shows the Application in 18 % of the window (Cycle 0190's and Cycle 0191's stills); fails_when=the closed columns' width stays with the source.
  test(`in ${host} a replay opened from the open Study gives the Application and the recorded source half of the window each`, async () => {
    // Arrange
    const harness = await windowWithReplay()
    if (host !== 'VS Code') {
      harness.useHostAppName('Cursor')
      holdKeyboardInUnlistedChat(harness)
    }
    try {
      await harness.reader.open()
      harness.changeEditorLayout(STUDY_COLUMNS)

      // Act
      await openReplay(harness)

      // Assert
      assert.deepEqual(widths(harness), [650, 650])
      assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
      assert.equal(columns(harness)[1]!.includes('Captured-source.mts'), true)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })

// protects=a learner who widened the Application in the Study gets Codebook's width at the replay; fails_when=the share is even whatever the learner chose.
test('a replay opened after the learner widened the Application in the Study keeps that width, and Restore evens it', async () => {
  // Arrange
  const harness = await windowWithReplay()
  try {
    await harness.reader.open()
    harness.changeEditorLayout({
      orientation: 0,
      groups: [{ size: 780 }, { size: 220 }, { size: 300 }],
    })

    // Act
    await openReplay(harness)
    const replayWidths = widths(harness)
    await harness.reader.action('arrange')

    // Assert
    assert.deepEqual(replayWidths, [780, 520])
    assert.deepEqual(widths(harness), [650, 650])
  } finally {
    await harness.close()
  }
})

// protects=a live run from an open Study shows the running page in a strip (16 to 18 %, Cycles 0173 and 0190); fails_when=the Study pane's width goes to the source alone, whichever of the two comes first.
for (const first of ['the Live entry', 'the run’s view'])
  test(`a live run started from an open Study gives the Application and the source half of the window each when ${first} comes first`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    const showRun = async (): Promise<unknown> =>
      harness.reader.presentation.createViewport(
        'live-from-study',
        () => {},
        () => {},
        'normal',
      )
    try {
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
      harness.focusMutableDraft('actions.ts', 1)
      await harness.reader.open()
      harness.changeEditorLayout(STUDY_COLUMNS)
      harness.closeDisposedPanelTabsLater()
      harness.service.start({
        instanceId: harness.service.instanceId,
        profile: 'repository-browser',
        configuration: harness.configuration,
        key: randomUUID(),
      })
      await [...harness.service.records.values()][0]!.preparation

      // Act
      if (first === 'the run’s view') await showRun()
      const widthsBesideStudy = widths(harness)
      await harness.reader.open()
      if (first === 'the Live entry') await showRun()

      // Assert: the Study keeps its own widths until its pane closes.
      assert.deepEqual(widthsBesideStudy, [455, 455, 390])
      assert.deepEqual(widths(harness), [650, 650])
      assert.equal(harness.panelColumn('codebook.scopedBrowser'), 1)
    } finally {
      await harness.close()
    }
  })

// protects=a width the learner chose, and Codebook already took over at the last Open Study Workspace, is taken for Codebook's own at the next run.
test('a run that closes the Study keeps the width the learner gave the Application before they opened the Study again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('actions.ts', 1)
    await harness.reader.presentation.createViewport(
      'run-before-study',
      () => {},
      () => {},
      'normal',
    )
    await harness.reader.open()
    harness.changeEditorLayout({
      orientation: 0,
      groups: [{ size: 780 }, { size: 260 }, { size: 260 }],
    })
    await harness.reader.open()
    harness.closeDisposedPanelTabsLater()
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    await [...harness.service.records.values()][0]!.preparation

    // Act
    await harness.reader.open()

    // Assert
    assert.deepEqual(widths(harness), [780, 520])
  } finally {
    await harness.close()
  }
})

// protects=a run's output column that becomes the Application's leaves 35 % to it once the run closes the Study.
test('the output column of a run that closes the Study gets half of the window', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let output: Awaited<ReturnType<typeof openRunOutputColumn>> | undefined
  try {
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('actions.ts', 1)
    output = await openRunOutputColumn(harness)
    await harness.reader.open()
    harness.changeEditorLayout(STUDY_COLUMNS)
    harness.closeDisposedPanelTabsLater()
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    await [...harness.service.records.values()][0]!.preparation

    // Act
    await harness.reader.open()

    // Assert
    assert.deepEqual(widths(harness), [650, 650])
    assert.deepEqual(columns(harness)[0], [
      'Codebook · Script output 19600001',
      'codebook · Application',
    ])
  } finally {
    await output?.end()
    await harness.close()
  }
})

// protects=the learner's two columns come back as 83 % and 17 % after a run whose output stood beside them.
test('the learner’s two columns have their widths again once a run’s output is gone', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 900 }, { size: 400 }],
    })
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusMutableDraft('schema.ts', 2)
    const output = await openRunOutputColumn(harness)
    const widthsOfTheRun = widths(harness)

    // Act
    await output.end()

    // Assert
    assert.deepEqual(widthsOfTheRun, [450, 630, 220])
    assert.deepEqual(widths(harness), [900, 400])
  } finally {
    await harness.close()
  }
})

// protects=the learner's two columns come back as 83 % and 17 % after a browser run they watched without the Study.
test('the learner’s two columns have their widths again once a run without an open Study took its view away', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 900 }, { size: 400 }],
    })
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusMutableDraft('schema.ts', 2)
    harness.closeDisposedPanelTabsLater()
    const view = await harness.reader.presentation.createViewport(
      'run-without-study',
      () => {},
      () => {},
      'normal',
    )
    const columnCountOfTheRun = harness.groups.length

    // Act
    view.close()
    await waitUntil(
      () => harness.groups.length === 2 && widths(harness)[0] === 900,
      'the columns of before the run',
    )

    // Assert
    assert.equal(columnCountOfTheRun, 3)
    assert.deepEqual(widths(harness), [900, 400])
  } finally {
    await harness.close()
  }
})

// protects=widths the learner sets while a run's output is open are thrown away when it closes.
test('columns the learner resized during a run stay as they are once its output is gone', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    harness.useNativeLayout({
      orientation: 0,
      groups: [{ size: 900 }, { size: 400 }],
    })
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusMutableDraft('schema.ts', 2)
    const output = await openRunOutputColumn(harness)
    harness.changeEditorLayout({
      orientation: 0,
      groups: [{ size: 300 }, { size: 400 }, { size: 600 }],
    })

    // Act
    await output.end()

    // Assert
    assert.deepEqual(widths(harness), [700, 600])
  } finally {
    await harness.close()
  }
})

/**
 * Makes a debug session stop once in `dw`, which the editor's debugger opens as a preview in column 2, and end; the editor adds that column when the window has one.
 * @param harness - The window.
 * @param run - Whether the learner had the file open there already, whose stop it was, and whether the session is paused still; left out, a run's stop in a file that was open nowhere, and over.
 * @returns The file's tab.
 */
async function sessionThatStoppedInDw(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
  run: {
    openedBefore?: boolean
    isLearners?: boolean
    isPausedStill?: boolean
  } = {},
) {
  const open = async () => {
    // Every column has a lock: the editor opens the file in a new one to the side.
    if (harness.groups.length === 1)
      await harness.editor.commands.executeCommand(
        'workbench.action.newGroupRight',
      )
    return harness.openAnnouncedTextTab('dw', 2, {
      isPreview: true,
      isDirty: false,
    })
  }
  const learners = run.openedBefore ? await open() : undefined
  harness.pauseDebugger({
    session: 'bash-run',
    pausedFile: 'dw',
    staysInBackground: true,
  })
  const tab = learners ?? (await open())
  harness.reportStopFrame('bash-run')
  codebookStopLedger.recordStop('bash-run', !run.isLearners)
  // The next change of the tabs reads the ledger, as in a run whose stop is over.
  harness.announceTabChange()
  if (run.isPausedStill) return tab
  harness.continueDebugSession('bash-run')
  harness.endDebugSession('bash-run')
  return tab
}

/**
 * Makes a window whose first column is an empty one with a lock that no record names; the recorded source of a replay opens in it, so a stopped file beside it ends in a third column.
 * @param columnWidths - The window's columns, all of them empty.
 * @returns The window with its replay.
 */
async function windowWithEmptyColumns(columnWidths: number[]) {
  const harness = await windowWithReplay(columnWidths)
  for (const { viewColumn } of [...harness.groups])
    if (viewColumn === 1) harness.leaveEmptyLockedGroup(1)
    else harness.leaveEmptyGroup(viewColumn)
  return harness
}

// protects=a replay opened right after a run shows the same source twice, in two of three narrow columns (Cycle 0195's `cursor-bash-replay.png`); fails_when=the live file's column stays, or the two columns do not share its width.
test('a replay opened after a run closes the column in which only the run’s stopped file stood', async () => {
  // Arrange
  const harness = await windowWithEmptyColumns([1300])
  try {
    await sessionThatStoppedInDw(harness)

    // Act
    await openReplay(harness)

    // Assert
    assert.deepEqual(columns(harness), [
      ['codebook · Recorded application'],
      ['Captured-source.mts'],
    ])
    assert.deepEqual(widths(harness), [650, 650])
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

for (const sign of [
  'in the learner’s empty column',
  'the learner had open before the stop',
  'the learner kept open',
  'the learner pinned',
  'the learner edited',
  'of a stop that was not Codebook’s',
  'a session is paused in still',
  'that shares its column with the learner’s notes',
] as const)
  // protects=a file the learner works with, or a column they opened, is closed after a run.
  test(`a replay opened after a run leaves the stopped file ${sign}`, async () => {
    // Arrange
    const harness = await windowWithEmptyColumns(
      sign === 'in the learner’s empty column' ? [650, 650] : [1300],
    )
    try {
      const tab = await sessionThatStoppedInDw(harness, {
        openedBefore: sign === 'the learner had open before the stop',
        isLearners: sign === 'of a stop that was not Codebook’s',
        isPausedStill: sign === 'a session is paused in still',
      })
      if (sign === 'the learner kept open') tab.isPreview = false
      if (sign === 'the learner pinned') tab.isPinned = true
      if (sign === 'the learner edited') tab.isDirty = true
      if (sign === 'that shares its column with the learner’s notes')
        harness.openAnnouncedTextTab('notes.ts', 2, {
          isPreview: false,
          isDirty: false,
        })

      // Act
      await openReplay(harness)

      // Assert
      assert.equal(columns(harness).length, 3)
      assert.equal(columns(harness)[2]!.includes('dw'), true)
    } finally {
      await harness.close()
    }
  })
