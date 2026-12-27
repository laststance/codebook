import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  BOTTOM_PANEL_PROOF_ATTEMPTS,
  BOTTOM_PANEL_PROOF_INTERVAL_MS,
  REPLAY_PANEL_CLAIM_KEY,
} from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { ReplayBottomPanel } from '../studyWorkspace/replayBottomPanel'

import {
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { writeExtensionHistoryFor } from './utils/extensionWorkspaceHarness'
import { runScriptHistory } from './utils/nodeScriptHistoryFixture'
import { savePhpTestReplay } from './utils/savePhpTestReplay'
import { writeServerHistory } from './utils/sealedServerHistory'
import { repositoryOf } from './utils/serverWorkspaceHarness'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** An Extension run of one stop in its popup, for a replay. */
const EXTENSION_RUN = [
  { at: 10, type: 'frame', kind: 'stream', salt: 'a' },
  { at: 100, type: 'open', pauseId: 'p1', stopIndex: 1, context: 'page' },
  { at: 101, type: 'capture', pauseId: 'p1', stopIndex: 1, context: 'page' },
  { at: 200, type: 'close', pauseId: 'p1' },
  { at: 300, type: 'result' },
] as const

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

// protects=the next run closes the panel with the learner's terminal, because the pane's height of an agent's earlier open is compared with the pane above that terminal; fails_when=a height read before the learner opened the panel is taken for the one before the reveal.
test('a bottom panel the learner opened after an agent’s replay stays during the next run', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.close()
    harness.acknowledgeContext()
    readerSeams(harness).stopOwnTimer()
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
    harness.focusMutableDraft('dw', 1)
    harness.reader.markAgentRecordingOpen(harness.studyId)
    harness.controller.command({
      studyId: harness.studyId,
      action: 'open',
      expectedRevision: harness.controller.state().revision,
    })
    await harness.controller.settle()
    harness.focusTerminalInBottomPanel()
    const heightWithTerminal = harness.bottomPanelHeightPx()
    await harness.reader.openLearningReplay(harness.studyId)
    // Long enough for every reading of the pane's height that could claim the panel.
    await delay(
      BOTTOM_PANEL_PROOF_ATTEMPTS * BOTTOM_PANEL_PROOF_INTERVAL_MS + 200,
    )
    goBackToChat(harness)

    // Act
    await harness.reader.makeWayForRun(false)

    // Assert
    assert.equal(heightWithTerminal, 260)
    assert.equal(harness.bottomPanelHeightPx(), 260)
  } finally {
    await harness.close()
  }
})

// protects=the chat's keyboard goes to a side bar, which even opens for it, when the learner keeps the chat as an editor tab.
test('a run that a chat in an editor tab started closes the replay’s panel and leaves the side bar closed', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  try {
    harness.modelSideBars({ primary: true, auxiliary: true })
    await openReplayWithItsPanel(harness, key)
    harness.hideSummary()
    harness.modelSideBars({ primary: true, auxiliary: false })
    harness.focusChatEditorTab(harness.groups.at(-1)!.viewColumn)

    // Act
    await harness.reader.makeWayForRun(false)

    // Assert
    assert.equal(harness.bottomPanelHeightPx(), 0)
    assert.deepEqual(harness.sideBars(), {
      primary: true,
      auxiliary: false,
      hasKeyboard: false,
    })
  } finally {
    await harness.close()
  }
})

for (const [where, leaveReplay] of [
  [
    'in the primary side bar while the learner closed the other one',
    (harness: Harness): void => {
      harness.hideSummary()
      harness.modelSideBars({ primary: true, auxiliary: false })
    },
  ],
  [
    'in another extension’s editor tab',
    (harness: Harness): void => {
      harness.hideSummary()
      harness.addForeignWebviewTab(
        'claudeVSCodePanel',
        'Claude Code',
        harness.editor.window.tabGroups.activeTabGroup.viewColumn,
      )
    },
  ],
] as const)
  // protects=a run opens the secondary side bar the learner closed and takes the keyboard from their chat.
  test(`a run that a chat started ${where} opens no side bar and leaves the replay’s panel`, async () => {
    // Arrange
    const { harness, key } = await windowWithReplay()
    try {
      harness.modelSideBars({ primary: true, auxiliary: true })
      await openReplayWithItsPanel(harness, key)
      leaveReplay(harness)
      const sideBars = harness.sideBars()

      // Act
      await harness.reader.makeWayForRun(false)

      // Assert
      assert.equal(harness.bottomPanelHeightPx(), 260)
      assert.deepEqual(harness.sideBars(), sideBars)
      assert.equal(harness.reader.presentationState().state, 'closed')
    } finally {
      await harness.close()
    }
  })

// protects=a learner without a side bar on the left who closes the one on the right after the open: the next run of their chat leaves both as they are; fails_when=the bar they closed is measured against the editor area of before Run and Debug opened its own, so the run opens it again; no_claim=how wide a real editor's bars are
test('a side bar the learner closed stays closed at the next run also when the open of the replay had opened another one', async () => {
  // Arrange: both bars are as wide as each other, so one that opened hides one that closed.
  const { harness, key } = await windowWithReplay()
  try {
    harness.modelSideBars(
      { primary: false, auxiliary: true },
      { primary: 400, auxiliary: 400 },
    )
    await openReplayWithItsPanel(harness, key)
    const afterOpen = harness.sideBars()
    harness.hideSummary()
    harness.modelSideBars({ primary: true, auxiliary: false })

    // Act
    await harness.reader.makeWayForRun(false)

    // Assert
    assert.equal(afterOpen.primary, true)
    assert.equal(harness.sideBars().auxiliary, false)
    assert.equal(harness.reader.presentationState().state, 'closed')
  } finally {
    await harness.close()
  }
})

for (const kind of [
  'test replay',
  'server replay',
  'script replay',
  'PHP test replay',
  'Extension replay',
  'browser replay',
] as const)
  // protects=the bottom panel of a replay never closes, and its controls come 1.5 s late, because the new Application pane has no page yet that could answer how high it is (measured in VS Code 1.151.1); fails_when=the pane is asked before anything wrote its page.
  test(`the bottom panel a ${kind} opens beside a new Application is known as the replay’s, and goes at the next run`, async (context) => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      await harness.reader.close()
      harness.acknowledgeContext()
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
      harness.focusMutableDraft('dw', 1)
      const repository = repositoryOf(harness),
        workspaceKey = harness.service.nodeHistoryStore!.workspaceKey
      const keyOf = {
        'test replay': async (): Promise<string> =>
          `node-test:${(await saveTwoStopNodeHistory(harness.service.nodeHistoryStore!)).studyId}`,
        'server replay': async (): Promise<string> =>
          `node-server:${(await writeServerHistory(repository, { workspaceKey })).header.studyId}`,
        'script replay': async (): Promise<string> =>
          `node-script:${(await runScriptHistory(context, { declaredStops: 1, hits: [0] }, repository)).studyId}`,
        'PHP test replay': async (): Promise<string> =>
          `php-test:${(await savePhpTestReplay(repository, harness.directory)).studyId}`,
        'Extension replay': async (): Promise<string> =>
          `chrome-extension:${(await writeExtensionHistoryFor(harness, EXTENSION_RUN)).studyId}`,
        'browser replay': async (): Promise<string> =>
          `browser:${harness.studyId}`,
      }
      const key = await keyOf[kind]()

      // Act
      await openReplayWithItsPanel(harness, key)
      const heightDuringReplay = harness.bottomPanelHeightPx()
      goBackToChat(harness)
      await harness.reader.makeWayForRun(false)

      // Assert
      assert.equal(heightDuringReplay, 260)
      assert.equal(harness.bottomPanelHeightPx(), 0)
    } finally {
      await harness.close()
    }
  })

// protects=a replay's controls wait for a pane that has no page and so cannot answer.
test('a pane without a page holds the replay’s controls up for no moment', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  try {
    await openReplayWithItsPanel(harness, key)
    await harness.editor.commands.executeCommand('workbench.action.closePanel')
    harness.reader['app']!.webview.html = ''
    const askedAtMs = performance.now()

    // Act
    await harness.reader['replayPanel'].reveal(async () => undefined)

    // Assert
    assert.equal(performance.now() - askedAtMs < 100, true)
  } finally {
    await harness.close()
  }
})

for (const kind of ['test replay', 'browser replay'] as const)
  // protects=the bottom panel goes on showing the title, the question and the summary of a replay the learner closed (seen natively in VS Code), against what the README says.
  test(`a bottom panel the learner opened reads "No study is open" once they closed a ${kind}, and shows it again when they open the Study`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      await harness.reader.close()
      harness.acknowledgeContext()
      readerSeams(harness).stopOwnTimer()
      harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
      harness.focusMutableDraft('dw', 1)
      await harness.editor.commands.executeCommand(
        'codebook.observedMoments.focus',
      )
      const { studyId } = await saveTwoStopNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      await harness.reader.savedReplays.open(
        kind === 'test replay'
          ? `node-test:${studyId}`
          : `browser:${harness.studyId}`,
      )
      await harness.controller.settle()
      const duringReplay = harness.playbackPanelMessages.at(-1)!

      // Act
      await harness.reader.close()
      const afterClose = harness.playbackPanelMessages.at(-1)!
      await harness.reader.open()
      const afterOpen = harness.playbackPanelMessages.at(-1)!

      // Assert
      const shown = (message: typeof afterClose): unknown => ({
        replay: message.nodeHistory?.header.studyId,
        study: message.study?.id,
        isEmpty: Boolean(message.model.noStudySelected),
      })
      assert.equal(harness.bottomPanelHeightPx(), 260)
      assert.ok(duringReplay.nodeHistory ?? duringReplay.recording)
      assert.deepEqual(shown(afterClose), {
        replay: undefined,
        study: undefined,
        isEmpty: true,
      })
      assert.equal(afterClose.recording, undefined)
      assert.equal(afterClose.nodeHistoryLearningSummary, undefined)
      assert.equal(afterClose.nodeReplayProfile, undefined)
      // The closed reader forgot nothing.
      assert.notDeepEqual(shown(afterOpen), shown(afterClose))
    } finally {
      await harness.close()
    }
  })

// protects=about one replay in four after a window reload leaves its bottom panel open, because the new pane's page answers with the 150 px an iframe has before the editor gave it its place, and nothing gets lower than that (measured in VS Code 1.151.1).
test('a pane that first answers with the height of an iframe nobody laid out yet still proves the replay’s panel', async () => {
  // Arrange
  const { harness, key } = await windowWithReplay()
  try {
    let hasAnsweredEarly = false
    harness.onNextPanel('codebook.scopedBrowser', (app) => {
      const post = app.webview.postMessage.bind(app.webview)
      app.webview.postMessage = async (message) => {
        if (
          hasAnsweredEarly ||
          !app.webview.html ||
          message.type !== 'codebook-focus' ||
          message.phase !== 'inspect'
        )
          return post(message)
        hasAnsweredEarly = true
        app.emit({
          type: 'codebook-focus-receipt',
          phase: 'prepared',
          requestId: message.requestId,
          epoch: randomUUID(),
          focused: false,
          height: 150,
          windowHeight: 1_000,
        })
        return true
      }
    })

    // Act
    await openReplayWithItsPanel(harness, key)
    const heightDuringReplay = harness.bottomPanelHeightPx()
    goBackToChat(harness)
    await harness.reader.makeWayForRun(false)

    // Assert
    assert.equal(hasAnsweredEarly, true)
    assert.equal(heightDuringReplay, 260)
    assert.equal(harness.bottomPanelHeightPx(), 0)
  } finally {
    await harness.close()
  }
})

// protects=the first replay of a window opens the bottom panel; fails_when=the editor reports the controls' view, which it never showed before, only after its command answered, and that report takes the panel from the replay: the next run and Close leave it open.
test('the first replay of a window keeps its panel when the editor reports the controls after its command answered', async () => {
  // Arrange
  let isShown = false
  const panel = new ReplayBottomPanel({
    isShown: () => isShown,
    hasPane: () => true,
    readPaneHeight: async () => (isShown ? 653 : 949),
    hasKeptClaim: () => false,
    keepClaim: () => undefined,
    heightSettled: async () => undefined,
    claimed: () => undefined,
  })

  // Act
  await panel.reveal(async () => {
    setTimeout(() => {
      isShown = true
      panel.noteFirstShown()
    }, 20)
  })

  // Assert
  await waitUntil(
    () => panel.isStillReplays(),
    'the panel to be known as the replay’s',
  )
})
