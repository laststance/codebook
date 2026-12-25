import assert from 'node:assert/strict'
import { test } from 'node:test'

import { REPLAY_PANEL_CLAIM_KEY } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { readerSeams, workspaceHarness } from './studyWorkspaceHarness'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** Makes a window with the learner's `dw` open and a saved test replay. */
async function windowWithReplay(): Promise<{ harness: Harness; key: string }> {
  const harness = await workspaceHarness()
  const saved = await saveTwoStopNodeHistory(harness.service.nodeHistoryStore!)
  harness.acknowledgeContext()
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  harness.focusMutableDraft('dw', 1)
  return { harness, key: `node-test:${saved.studyId}` }
}

/** Opens the replay, which shows its controls in the bottom panel, and waits until the panel is known as the replay's. */
async function openReplayWithItsPanel(
  harness: Harness,
  key: string,
): Promise<void> {
  await harness.reader.savedReplays.open(key)
  await waitUntil(
    () => harness.reader['replayPanel'].isStillReplays(),
    'the panel to be known as the replay’s',
  )
}

/** The learner goes back to the chat, which comes in front of the Learning summary, and asks the next question. */
function goBackToChat(harness: Harness): void {
  harness.hideSummary()
  harness.focusChatInSecondarySideBar()
}

for (const run of ['a script', 'a page'] as const)
  // protects=the bottom panel a replay opened for its controls takes a third of the window from the next live run (goal version 16); fails_when=the run leaves it open, or the editor's Hide Panel keeps the chat's keyboard, so the learner's next words go into their file.
  test(`${run} that starts after a replay closes the bottom panel the replay opened, and the chat keeps the keyboard`, async () => {
    // Arrange
    const { harness, key } = await windowWithReplay()
    try {
      await openReplayWithItsPanel(harness, key)
      const heightDuringReplay = harness.bottomPanelHeightPx()
      const keptDuringReplay = harness.applicationGroupMarkers.get(
        REPLAY_PANEL_CLAIM_KEY,
      )
      goBackToChat(harness)

      // Act
      await harness.reader.makeWayForRun(run === 'a page')

      // Assert
      assert.equal(heightDuringReplay, 260)
      assert.equal(harness.bottomPanelHeightPx(), 0)
      // What the window after a reload would read.
      assert.equal(keptDuringReplay, true)
      assert.equal(
        harness.applicationGroupMarkers.get(REPLAY_PANEL_CLAIM_KEY),
        undefined,
      )
      const close = harness.commands.indexOf('workbench.action.closePanel')
      // One batch: no key can reach the learner's file between the two.
      assert.deepEqual(harness.commands.slice(close - 1, close + 2), [
        'runCommands',
        'workbench.action.closePanel',
        'workbench.action.focusAuxiliaryBar',
      ])
    } finally {
      await harness.close()
    }
  })

// protects=in Cursor the Agent chat loses its keyboard to the learner's file when a run closes the panel.
test('in Cursor the Agent chat gets the keyboard back when a run closes the replay’s panel', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  harness.useHostAppName('Cursor')
  const agent = harness.addSeparateEditorPart()
  try {
    await openReplayWithItsPanel(harness, key)
    agent.focusTab()

    // Act
    await harness.reader.makeWayForRun(false)

    // Assert
    assert.equal(harness.bottomPanelHeightPx(), 0)
    const close = harness.commands.indexOf('workbench.action.closePanel')
    assert.equal(harness.commands[close + 1], 'composer.focusComposer')
  } finally {
    await harness.close()
  }
})

for (const [sign, act] of [
  [
    'in which their terminal stood before the replay',
    (harness: Harness): void => goBackToChat(harness),
  ],
  [
    'they made higher',
    (harness: Harness): void => {
      harness.resizeBottomPanel(400)
      goBackToChat(harness)
    },
  ],
  [
    'they put their terminal in front of',
    (harness: Harness): void => {
      harness.hidePlaybackPanel()
      goBackToChat(harness)
    },
  ],
  [
    'whose controls they are using',
    (harness: Harness): void => {
      harness.receivePlaybackPanel({ type: 'pane-focus', focused: true })
      harness.hideSummary()
    },
  ],
  // The chat is not where the replay's summary stands, so nothing tells how it would get its keyboard back.
  ['while the Learning summary is still in front', (): void => {}],
] as const)
  // protects=a panel the learner opened, arranged or uses closes because an agent starts a run.
  test(`a run leaves the learner a bottom panel ${sign}`, async () => {
    // Arrange
    const { harness, key } = await windowWithReplay()
    try {
      if (sign === 'in which their terminal stood before the replay') {
        harness.focusTerminalInBottomPanel()
        await harness.reader.savedReplays.open(key)
      } else await openReplayWithItsPanel(harness, key)
      act(harness)
      const height = harness.bottomPanelHeightPx()

      // Act
      await harness.reader.makeWayForRun(false)

      // Assert
      assert.notEqual(height, 0)
      assert.equal(harness.bottomPanelHeightPx(), height)
      assert.equal(
        harness.commands.includes('workbench.action.closePanel'),
        false,
      )
    } finally {
      await harness.close()
    }
  })
