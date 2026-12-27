import assert from 'node:assert/strict'
import { test } from 'node:test'

import { REPLAY_PANEL_CLAIM_KEY, REPLAY_PANEL_HEIGHT_KEY } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** What the learner's editor holds before a replay: their file, and a saved test replay in the library. The panel opens at 260 px. */
async function windowWithReplay(): Promise<{ harness: Harness; key: string }> {
  const harness = await workspaceHarness()
  const saved = await saveTwoStopNodeHistory(harness.service.nodeHistoryStore!)
  harness.acknowledgeContext()
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  harness.focusMutableDraft('dw', 1)
  // The page reports 76 px for its controls, as measured in Chrome at a width of 1,300 px.
  harness.drawStrip(76)
  return { harness, key: `node-test:${saved.studyId}` }
}

/** Opens the replay and waits until its panel is as low as the controls allow. */
async function openLowReplay(harness: Harness, key: string): Promise<void> {
  await harness.reader.savedReplays.open(key)
  await waitUntil(
    () => harness.bottomPanelHeightPx() === 140,
    'the panel to be as low as the controls allow',
  )
  await harness.reader['replayPanelHeight'].settled()
}

/** The learner goes back to the chat, which comes in front of the Learning summary. */
function goBackToChat(harness: Harness): void {
  harness.hideSummary()
  harness.focusChatInSecondarySideBar()
}

for (const [ends, end] of [
  [
    'a run that starts',
    async (harness: Harness): Promise<void> => {
      goBackToChat(harness)
      await harness.reader.makeWayForRun(false)
    },
  ],
  ['Close', (harness: Harness): Promise<void> => harness.reader.close()],
] as const)
  // protects=the learner's terminal opens 120 px lower after a replay than before it; fails_when=the panel closes at the height of the controls, or Codebook takes its own resize for the learner's and leaves the panel open; no_claim=that an editor moves the border by 60 px.
  test(`${ends} closes the low panel of a replay, and the terminal opens as high as before`, async () => {
    // Arrange
    const { harness, key } = await windowWithReplay()
    try {
      await openLowReplay(harness, key)

      // Act
      await end(harness)

      // Assert
      assert.equal(harness.bottomPanelHeightPx(), 0)
      assert.equal(harness.panelHeightForTerminalPx(), 260)
      const close = harness.commands.indexOf('workbench.action.closePanel')
      // One batch: the panel does not grow before the learner's eyes.
      assert.deepEqual(harness.commands.slice(close - 3, close + 1), [
        'runCommands',
        'workbench.action.decreaseViewHeight',
        'workbench.action.decreaseViewHeight',
        'workbench.action.closePanel',
      ])
    } finally {
      await harness.close()
    }
  })

// protects=the terminal the learner opens during a replay is as low as the controls; fails_when=the view's hiding does not start the way back; no_claim=how the editor reports a hidden view.
test('the terminal a learner puts in front of a replay’s controls is as high as before the replay', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  try {
    await openLowReplay(harness, key)

    // Act
    harness.focusTerminalInBottomPanel()
    harness.hidePlaybackPanel()
    await harness.reader['replayPanelHeight'].settled()

    // Assert
    assert.equal(harness.bottomPanelHeightPx(), 260)
  } finally {
    await harness.close()
  }
})

for (const [ends, end] of [
  ['Close', (harness: Harness): Promise<void> => harness.reader.close()],
  [
    'a run that starts from the chat',
    async (harness: Harness): Promise<void> => {
      goBackToChat(harness)
      await harness.reader.makeWayForRun(false)
    },
  ],
  [
    'a window that closes',
    async (harness: Harness): Promise<void> => {
      goBackToChat(harness)
      await harness.reader.dispose()
    },
  ],
] as const)
  // protects=a learner who hides the controls finds a low terminal after the replay; fails_when=the end of the replay leaves the hidden panel's height; no_claim=that the panel is not seen for a moment.
  test(`${ends} gives a panel the learner hid during a replay its earlier height, and leaves it hidden`, async () => {
    // Arrange
    const { harness, key } = await windowWithReplay()
    try {
      await openLowReplay(harness, key)
      harness.hideBottomPanel()
      await harness.reader['replayPanelHeight'].settled()
      const terminalDuringReplayPx = harness.panelHeightForTerminalPx()

      // Act
      await end(harness)
      await harness.reader['replayPanelHeight'].settled()

      // Assert
      assert.equal(terminalDuringReplayPx, 140)
      assert.equal(harness.panelHeightForTerminalPx(), 260)
      assert.equal(harness.bottomPanelHeightPx(), 0)
    } finally {
      await harness.close()
    }
  })

// protects=a letter the learner types for the chat lands in the panel or in their file, because the panel's height is given back as a run starts; fails_when=the hidden panel is opened with the keyboard, or the chat gets it back in a later batch; no_claim=how long an editor needs for a batch.
test('a run that starts while the panel is hidden raises it in one batch that leaves the keyboard in the chat', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  try {
    await openLowReplay(harness, key)
    harness.hideBottomPanel()
    goBackToChat(harness)
    await harness.reader['replayPanelHeight'].settled()
    const before = harness.commands.length,
      revealsBefore = harness.viewFocusCommands.length

    // Act
    await harness.reader.makeWayForRun(false)

    // Assert
    assert.deepEqual(
      harness.commands
        .slice(before)
        .filter((name) =>
          /^runCommands$|Panel$|ViewHeight$|AuxiliaryBar$|observedMoments/.test(
            name,
          ),
        ),
      [
        'runCommands',
        'codebook.observedMoments.focus',
        'workbench.action.decreaseViewHeight',
        'workbench.action.decreaseViewHeight',
        'workbench.action.closePanel',
        'workbench.action.focusAuxiliaryBar',
      ],
    )
    assert.deepEqual(harness.viewFocusCommands.slice(revealsBefore), [
      { command: 'codebook.observedMoments.focus', preserveFocus: true },
    ])
  } finally {
    await harness.close()
  }
})

for (const [ends, end] of [
  ['Close', (harness: Harness): Promise<void> => harness.reader.close()],
  [
    'a run that starts from the chat',
    async (harness: Harness): Promise<void> => {
      goBackToChat(harness)
      await harness.reader.makeWayForRun(false)
    },
  ],
] as const)
  // protects=a terminal the learner made higher grows by the replay's steps as well; fails_when=the way back is added without a look at the height the panel has; no_claim=who dragged the border.
  test(`${ends} leaves a terminal the learner made 340 px high after they hid the controls`, async () => {
    // Arrange
    const { harness, key } = await windowWithReplay()
    try {
      await openLowReplay(harness, key)
      harness.hideBottomPanel()
      await harness.reader['replayPanelHeight'].settled()
      harness.focusTerminalInBottomPanel()
      await harness.reader['replayPanelHeight'].settled()
      const openedPx = harness.bottomPanelHeightPx()
      harness.resizeBottomPanel(340)

      // Act
      await end(harness)

      // Assert
      assert.equal(openedPx, 260)
      assert.equal(harness.bottomPanelHeightPx(), 340)
    } finally {
      await harness.close()
    }
  })

// protects=the terminal stays low for good, because the way back was spent on a hidden panel; fails_when=the answer of a hidden page counts as the panel's height; no_claim=that the chat's keyboard could not be found (the Learning summary still stands in front of its side bar).
test('a run that starts while nothing tells how the chat gets its keyboard back leaves the hidden panel, and the terminal opens as high as before', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  try {
    await openLowReplay(harness, key)
    harness.hideBottomPanel()
    await harness.reader['replayPanelHeight'].settled()
    const before = harness.commands.length

    // Act
    await harness.reader.makeWayForRun(false)
    await harness.reader['replayPanelHeight'].settled()

    // Assert
    assert.equal(
      harness.commands.slice(before).some((name) => /ViewHeight$/.test(name)),
      false,
    )
    assert.deepEqual(
      harness.applicationGroupMarkers.get(REPLAY_PANEL_HEIGHT_KEY),
      { beforePx: 227, setPx: 107, steps: 2 },
    )
  } finally {
    await harness.close()
  }
})

// protects=a terminal the learner opens while their file covers the replay's application stays low as long as the replay is open; fails_when=nothing looks at the panel once the application is in front again; no_claim=how the editor reports a covered pane.
test('a terminal opened while a file covers the replay’s application is as high as before once the application is in front again', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  try {
    await openLowReplay(harness, key)
    const application = harness
      .nativePanels()
      .find(({ kind }) => kind === 'codebook.scopedBrowser')!
    harness.openAnnouncedKeptFile('pinned-notes.ts', application.viewColumn!)
    application.notifyViewState()
    harness.focusTerminalInBottomPanel()
    harness.hidePlaybackPanel()
    await harness.reader['replayPanelHeight'].settled()
    const whileCoveredPx = harness.bottomPanelHeightPx()

    // Act
    harness.activatePaneByHand('codebook.scopedBrowser')
    await waitUntil(
      () => harness.bottomPanelHeightPx() === 260,
      'the earlier height',
    )

    // Assert
    assert.equal(whileCoveredPx, 140)
  } finally {
    await harness.close()
  }
})

// protects=the terminal stays low for good after a replay that was closed from a floating window; fails_when=the record goes although the editor resized nothing; no_claim=when the controls are shown again.
test('Close from a floating window keeps the way back, and the next look at the controls gives it', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  try {
    await openLowReplay(harness, key)
    harness.useFloatingWindow(true)

    // Act
    await harness.reader.close()
    const afterClosePx = harness.panelHeightForTerminalPx()
    harness.useFloatingWindow(false)
    await harness.editor.commands.executeCommand(
      'codebook.observedMoments.focus',
    )
    await waitUntil(
      () => harness.bottomPanelHeightPx() === 260,
      'the earlier height',
    )

    // Assert
    assert.equal(afterClosePx, 140)
  } finally {
    await harness.close()
  }
})

// protects=Close closes a panel the learner arranged for themselves after a reload; fails_when=a panel that a reload brought back is the replay's whatever its height; no_claim=what an editor restores.
test('Close leaves a panel open that a reload brought back and the learner made higher during the replay', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  try {
    harness.applicationGroupMarkers.set(REPLAY_PANEL_CLAIM_KEY, true)
    await harness.editor.commands.executeCommand(
      'codebook.observedMoments.focus',
    )
    await openLowReplay(harness, key)
    harness.resizeBottomPanel(340)

    // Act
    await harness.reader.close()

    // Assert
    assert.equal(harness.bottomPanelHeightPx(), 340)
  } finally {
    await harness.close()
  }
})

for (const [whose, arrange] of [
  [
    'the learner had opened for their terminal',
    (harness: Harness): void => harness.focusTerminalInBottomPanel(),
  ],
  [
    'under editor groups that stand one above the other',
    (harness: Harness): void => {
      harness.reader['readEditorLayout'] = async (): Promise<unknown> => ({
        orientation: 1,
        groups: [{ size: 400 }, { size: 400 }],
      })
    },
  ],
] as const)
  // protects=a learner's panel or split changes its size because a replay opened; fails_when=the height is fitted without a look at who opened the panel or how the groups stand; no_claim=the sizes an editor gives the groups.
  test(`a replay leaves the height of a bottom panel ${whose}`, async () => {
    // Arrange
    const { harness, key } = await windowWithReplay()
    try {
      arrange(harness)

      // Act
      await harness.reader.savedReplays.open(key)
      await harness.reader['replayPanelHeight'].settled()
      await harness.reader.close()

      // Assert
      assert.equal(harness.panelHeightForTerminalPx(), 260)
      assert.equal(
        harness.commands.includes('workbench.action.increaseViewHeight'),
        false,
      )
    } finally {
      await harness.close()
    }
  })

// protects=closing the window, or another folder, in the middle of a replay leaves the learner's terminal low; fails_when=the reader is disposed before the editor got the steps back; no_claim=how long an editor waits for an extension at its end.
test('a window that closes during a replay gives the bottom panel its earlier height first', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  try {
    await openLowReplay(harness, key)
    const recordDuringReplay = harness.applicationGroupMarkers.get(
      REPLAY_PANEL_HEIGHT_KEY,
    )

    // Act
    await harness.reader.dispose()

    // Assert
    assert.deepEqual(recordDuringReplay, {
      beforePx: 227,
      setPx: 107,
      steps: 2,
    })
    assert.equal(harness.bottomPanelHeightPx(), 260)
    assert.equal(
      harness.applicationGroupMarkers.get(REPLAY_PANEL_HEIGHT_KEY),
      undefined,
    )
  } finally {
    await harness.close()
  }
})

// protects=the reader of the next folder, whose bottom panel an earlier reader moved because its way back came late; fails_when=the work that outlasts the wait of a reader that ends still sends its commands, or takes the record from the next reader; no_claim=how long an editor needs to answer
test('a way back that outlasts the end of its reader moves no panel any more, and the next reader finds the record', async () => {
  // Arrange: the editor does not say how its groups stand until the reader has ended.
  const { harness, key } = await windowWithReplay()
  let answerLayout = (): void => {}
  try {
    await openLowReplay(harness, key)
    const readLayout = harness.reader['readEditorLayout'].bind(harness.reader)
    const held = new Promise<void>((resolve) => (answerLayout = resolve))
    harness.reader['readEditorLayout'] = async () => {
      await held
      return readLayout()
    }

    // Act
    const ending = harness.reader.dispose()
    await waitUntil(
      () => harness.reader['disposed'],
      'the reader stops waiting for the height',
    )
    answerLayout()
    await ending
    await harness.reader['replayPanelHeight'].settled()

    // Assert
    assert.equal(
      harness.commands.includes('workbench.action.decreaseViewHeight'),
      false,
    )
    assert.deepEqual(
      harness.applicationGroupMarkers.get(REPLAY_PANEL_HEIGHT_KEY),
      { beforePx: 227, setPx: 107, steps: 2 },
    )
  } finally {
    answerLayout()
    await harness.close()
  }
})

// protects=the learner's terminal stays low for good after a window that ended without a word in the middle of a replay; fails_when=the record of the earlier window is not read, or the panel waits for a replay to get its height back; no_claim=what an editor restores after a crash.
test('a low panel an ended window left behind gets its earlier height back once its page is there', async () => {
  // Arrange
  const { harness } = await windowWithReplay()
  try {
    harness.applicationGroupMarkers.set(REPLAY_PANEL_HEIGHT_KEY, {
      beforePx: 227,
      setPx: 107,
      steps: 2,
    })
    harness.resizeBottomPanel(140)

    // Act: the editor brings the view back.
    await harness.editor.commands.executeCommand(
      'codebook.observedMoments.focus',
    )
    await waitUntil(
      () => harness.bottomPanelHeightPx() !== 140,
      'the earlier height',
    )

    // Assert
    assert.equal(harness.bottomPanelHeightPx(), 260)
  } finally {
    await harness.close()
  }
})

// protects=a page's replay keeps a third of the window for its controls; fails_when=only the replays of tests report their controls; no_claim=the height a page's controls need (measured in Chrome).
test('the panel of a page’s replay is as low as its controls allow', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.close()
    harness.acknowledgeContext()
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('dw', 1)
    harness.drawStrip(76)

    // Act, Assert
    await openLowReplay(harness, `browser:${harness.studyId}`)
    await harness.reader.close()
    assert.equal(harness.panelHeightForTerminalPx(), 260)
  } finally {
    await harness.close()
  }
})
