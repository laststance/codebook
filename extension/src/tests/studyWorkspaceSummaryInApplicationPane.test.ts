import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { pastSummaryFocusRelease } from './utils/pastSummaryFocusRelease'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import {
  REPLAY_KINDS,
  type ReplayKind,
  windowWithSavedReplay,
} from './utils/savedReplayOfKind'
import {
  type Harness,
  compositionOf,
  landsOn,
  openByOpenReplay,
} from './utils/testReplayCompositionHarness'
import { lastView, saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

const SUMMARY_FOCUS = 'codebook.learningSummary.focus'

/** Opens a saved test replay in Cursor by the learner's own open and waits for its first stop. @returns The replay's study id. */
async function openTestReplay(harness: Harness): Promise<string> {
  const { studyId } = await saveTwoStopNodeHistory(
    harness.service.nodeHistoryStore!,
  )
  await harness.reader.action('retry')
  await harness.reader.openLearningReplay(studyId)
  await landsOn(harness, 2, 'the replay lands on its first stop')
  return studyId
}

/** Makes a reader in Cursor. */
async function cursorHarness(): Promise<Harness> {
  const harness = await workspaceHarness()
  harness.useHostAppName('Cursor')
  return harness
}

/** What a learner sees of the summary's place, and what the editor was asked for it. */
function summaryPlaceOf(harness: Harness) {
  return {
    belowApplication: harness.summaryPart.html.includes(
      'id="learning-material"',
    ),
    isShown: harness.isSummaryShown(),
    viewCommands: harness.viewFocusCommands
      .map((call) => call.command)
      .filter((command) => command === SUMMARY_FOCUS),
    notices: harness.informationMessages.map((notice) => notice.message),
    lists: harness.quickPicks.length,
    columns: harness.groups
      .filter((group) => group.tabs.length)
      .map((group) => group.tabs.map((tab) => tab.label).join()),
  }
}

// Value: protects=criterion 4 of the cycle: the learner's first open of a replay in Cursor shows the Learning summary below the application, beside the recorded source, with nothing to press; fails_when=the summary opens in the side bar where Run and Debug stands, a notice or a list asks for a place, or a third editor group is made; no_claim=that Cursor draws the page so (the Reader DOM check and the native check)
test('the first open of a replay in Cursor shows the Learning summary below the application, without a notice, a list or a third column', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    // Act
    await openByOpenReplay(harness)

    // Assert
    assert.deepEqual(summaryPlaceOf(harness), {
      belowApplication: true,
      isShown: true,
      viewCommands: [],
      notices: [],
      lists: 0,
      columns: [
        'codebook · Application',
        'Captured-overview.mts,Captured-theme.ts',
      ],
    })
    assert.equal(harness.summaryPart.keyboardTaken, 1)
  } finally {
    await harness.close()
  }
})

for (const kind of Object.keys(REPLAY_KINDS) as ReplayKind[])
  // Value: protects=the same place for the replay of every kind of run, whose recorded output or picture stands above the summary; fails_when=the page of one kind has no room for the summary, so it opens in the side bar where Run and Debug stands; no_claim=that Cursor draws the page so
  test(`a ${kind}'s replay opened in Cursor shows the Learning summary below the application, and not in the side bar`, async (context) => {
    // Arrange
    const { harness, key } = await windowWithSavedReplay(kind, context)
    harness.useHostAppName('Cursor')
    try {
      // Act
      await harness.reader.savedReplays.open(key)

      // Assert
      const { belowApplication, isShown, viewCommands, notices, lists } =
        summaryPlaceOf(harness)
      assert.deepEqual(
        { belowApplication, isShown, viewCommands, notices, lists },
        {
          belowApplication: true,
          isShown: true,
          viewCommands: [],
          notices: [],
          lists: 0,
        },
      )
    } finally {
      await harness.close()
    }
  })

// Value: protects=the chat's keyboard when an agent opens a page's replay in Cursor: the summary shows at once and takes no key; fails_when=the summary asks for the keyboard, waits behind a notice as in VS Code, or opens the side bar's view; no_claim=Cursor's own keyboard (measured in Cursor 3.36.4, 36 of 36 letters stayed in the chat)
test('a replay opened by the chat in Cursor shows the Learning summary below the application and leaves the keyboard in the chat', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  harness.useHostAppName('Cursor')
  try {
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    const chat = harness.addSeparateEditorPart()
    harness.leaveEmptyGroup(1)
    chat.focus()

    // Act
    harness.service.playback({
      instanceId: harness.service.instanceId,
      studyId: harness.studyId,
      action: 'open',
      expectedRevision: harness.controller.state().revision,
    })
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        isShown: harness.isSummaryShown(),
        keyboardTaken: harness.summaryPart.keyboardTaken,
        summaryViewCommands: harness.viewFocusCommands.filter(
          (call) => call.command === SUMMARY_FOCUS,
        ),
      },
      {
        readiness: 'ready',
        isShown: true,
        keyboardTaken: 0,
        summaryViewCommands: [],
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the replay's controls in the summary below the application: a step pressed there moves the replay; fails_when=the reader takes the pane's summary for a retired pane and drops its messages; no_claim=the page's own buttons
test('a stop chosen in the Learning summary below the application moves the replay', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    const studyId = await openTestReplay(harness)

    // Act
    harness.summaryPart.say({
      type: 'node-history-stop',
      studyId,
      revision: lastView(harness)!.revision,
      sequence: 4,
    })

    // Assert
    await landsOn(harness, 4, 'the replay lands on its second stop')
  } finally {
    await harness.close()
  }
})

// Value: protects=Hide for one replay: the learner's Hide lasts while the replay stands, and the next replay shows its summary; fails_when=another replay opens with a hidden summary, or a moment waits for the hidden summary; no_claim=the bar's look
test('a summary the learner hid stays hidden at the next stop and shows again with another replay', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    const studyId = await openTestReplay(harness)
    const second = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )

    // Act
    harness.summaryPart.report({ kind: 'hidden', isHidden: true })
    harness.receivePlaybackPanel({
      type: 'node-history-stop',
      studyId,
      revision: lastView(harness)!.revision,
      sequence: 4,
    })
    await landsOn(harness, 4, 'the replay lands on its second stop')
    const hiddenAtNextStop = harness.isSummaryShown()
    await harness.reader.openLearningReplay(second.studyId)
    await waitUntil(
      () => lastView(harness)?.nodeHistory?.header.studyId === second.studyId,
      'the second replay is shown',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.deepEqual(
      { hiddenAtNextStop, shownWithAnother: harness.isSummaryShown() },
      { hiddenAtNextStop: false, shownWithAnother: true },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the share the learner gave the summary with the divider, also in a later window of the profile; fails_when=the next replay comes with the default half, or a share out of bounds is kept; no_claim=the divider itself (Reader DOM check)
test('the next replay opens with the height the learner gave the Learning summary', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    await openTestReplay(harness)
    const firstShare = harness.summaryPart.share

    // Act
    harness.summaryPart.report({ kind: 'share', share: 0.65 })
    harness.summaryPart.report({ kind: 'share', share: 0.95 })
    await openTestReplay(harness)

    // Assert
    assert.deepEqual(
      { firstShare, nextShare: harness.summaryPart.share },
      { firstShare: 0.5, nextShare: 0.65 },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's own place: a profile that chose the view keeps it, also at the first open after a restart, and so does a workspace where an earlier release's Move View step was taken; fails_when=Codebook puts the summary below the application over the learner's choice; no_claim=where Cursor keeps the view
for (const [name, choose] of [
  [
    'in this profile',
    (harness: Harness): Promise<void> =>
      harness.globalState.update('codebook.learningSummary.place.v1', 'view'),
  ],
  [
    'in this workspace with an earlier release',
    (harness: Harness): Promise<void> =>
      harness.workspaceState.update(
        'codebook.summaryPlacementAnswered.v1',
        true,
      ),
  ],
] as const)
  test(`a learner who placed the Learning summary in a view ${name} finds it there at the first open`, async () => {
    // Arrange
    const harness = await cursorHarness()
    try {
      await choose(harness)

      // Act
      await openTestReplay(harness)

      // Assert
      const { belowApplication, isShown, viewCommands, notices } =
        summaryPlaceOf(harness)
      assert.deepEqual(
        { belowApplication, isShown, viewCommands, notices },
        {
          belowApplication: false,
          isShown: true,
          viewCommands: [SUMMARY_FOCUS],
          notices: [],
        },
      )
    } finally {
      await harness.close()
    }
  })

// Value: protects=Move Learning Summary… in Cursor during a replay: the view gets the replay, then the place below the application again, and the choice is kept; fails_when=both places show the replay, the old place goes on answering, or the editor's list opens for the place in the pane; no_claim=the editor's own Move View list
test('Move Learning Summary… moves the summary of the open replay to a view and back below the application', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    await openTestReplay(harness)
    await harness.showSummaryViewByEditor()
    const besideThePane = harness.summary.webview.html

    // Act
    harness.chooseQuickPickRow('In a view of its own…')
    await harness.reader.moveLearningSummary()
    const inView = {
      belowApplication: harness.summaryPart.html,
      view: harness.summary.webview.html.includes('id="learning-material"'),
      place: harness.profileState.get('codebook.learningSummary.place.v1'),
      moveViewLists: harness.commands.filter(
        (command) => command === 'workbench.action.moveFocusedView',
      ).length,
    }
    harness.chooseQuickPickRow('Below the application')
    await harness.reader.moveLearningSummary()
    await waitUntil(
      () => harness.isSummaryShown(),
      'the summary is back in the pane',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.match(
      besideThePane,
      /During a replay, the Learning summary stands below the application\./,
    )
    assert.deepEqual(inView, {
      belowApplication: '',
      view: true,
      place: 'view',
      moveViewLists: 1,
    })
    assert.deepEqual(harness.quickPicks, [
      ['Below the application', 'In a view of its own…'],
      ['Below the application', 'In a view of its own…'],
    ])
    assert.equal(
      harness.profileState.get('codebook.learningSummary.place.v1'),
      'pane',
    )
    assert.match(
      harness.summary.webview.html,
      /During a replay, the Learning summary stands below the application\./,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=Show it here in the summary's own view, the learner's shortest way to have the summary there; fails_when=the press is dropped as a message of a place that shows no summary; no_claim=the button's page
test('Show it here in the summary’s view brings the open replay’s summary there', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    await openTestReplay(harness)
    await harness.showSummaryViewByEditor()

    // Act
    harness.summaryViewSays({ type: 'summary-here' })
    await waitUntil(
      () => harness.summary.webview.html.includes('id="learning-material"'),
      'the view shows the summary',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(harness.summaryPart.html, '')
    assert.deepEqual([...harness.reader.inspect().view!.errors], [])
  } finally {
    await harness.close()
  }
})

// Value: protects=a learner who chooses a view of its own and then leaves the editor's list with Escape: the replay still has its summary; fails_when=the summary leaves the pane and stands nowhere, or its view takes the keyboard, which closes the editor's list as soon as the view's page has loaded; no_claim=the editor's own Move View list
test('In a view of its own… shows the summary in its view before the editor’s list opens', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    await openTestReplay(harness)
    const commandsBefore = harness.commands.length,
      viewCommandsBefore = harness.viewFocusCommands.length

    // Act: the fake editor's list closes without a choice.
    harness.chooseQuickPickRow('In a view of its own…')
    await harness.reader.moveLearningSummary()

    // Assert
    assert.deepEqual(
      {
        isShown: harness.isSummaryShown(),
        inView: harness.summary.webview.html.includes('id="learning-material"'),
        commands: harness.commands.slice(commandsBefore),
        viewCommands: harness.viewFocusCommands.slice(viewCommandsBefore),
      },
      {
        isShown: true,
        inView: true,
        commands: [SUMMARY_FOCUS, 'workbench.action.moveFocusedView'],
        viewCommands: [{ command: SUMMARY_FOCUS, preserveFocus: true }],
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the replay itself on a busy machine: a summary whose page needs longer than the wait, or never runs, holds nothing back; fails_when=the open is refused with "Timed out waiting for learning summary sidebar" and the reader closes; no_claim=how long the page needs in Cursor
test('a replay opens although the Learning summary’s page does not start, and Output says so', async () => {
  // Arrange
  const harness = await cursorHarness()
  const logged: { surface: string; cause?: string }[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  try {
    harness.summaryPart.staysSilent = true
    const { studyId } = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act: the page starts only after the replay stands at its first stop.
    await harness.reader.openLearningReplay(studyId)
    await waitUntil(
      () =>
        harness.reader.inspect().view?.nodeHistoryPosition?.sequence === 2 &&
        !harness.reader.inspect().view?.loading,
      'the replay stands at its first stop',
      READER_RESULT_BOUND_MS,
    )
    const shownBeforeItStarts = lastView(harness)?.nodeHistoryPosition?.sequence
    harness.summaryPart.staysSilent = false
    harness.summaryPart.say({ type: 'ready' })
    await landsOn(harness, 2, 'the summary shows the first stop once it runs')

    // Assert
    assert.deepEqual(
      {
        shownBeforeItStarts,
        opened: harness.reader.inspect().opened,
        errors: harness.errorMessages,
        lines: logged
          .filter(
            (entry) => entry.surface === 'layout:summary-in-application-pane',
          )
          .map((entry) => entry.cause),
      },
      {
        shownBeforeItStarts: undefined,
        opened: true,
        errors: [],
        lines: ['Timed out waiting for learning summary sidebar'],
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's keyboard in the chat while the pane's page is written again and needs its time; fails_when=the reader still believes the old page's word that the summary has the keyboard, and sends the keyboard to the active editor group; no_claim=the browser, which removes the old page without a blur (measured by the review in Chrome)
test('a page written again over a summary that had the keyboard moves no keyboard while it loads', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    await openTestReplay(harness)
    harness.summaryPart.say({ type: 'pane-focus', focused: true })
    const commandsBefore = harness.commands.length

    // Act: the next page stays silent for longer than the reader waits for a hidden summary's word.
    harness.summaryPart.staysSilent = true
    harness.applicationPane().webview.html =
      harness.applicationPane().webview.html
    await pastSummaryFocusRelease()

    // Assert
    assert.deepEqual(harness.commands.slice(commandsBefore), [])
  } finally {
    await harness.close()
  }
})

// Value: protects=Codebook: Focus Application after a step in the summary: the application gets the keyboard; fails_when=the pane gives it to the summary, which had it last; no_claim=the page's own part of it (Reader DOM check)
test('Focus Application means the application, not the Learning summary in its pane', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    await openTestReplay(harness)
    const takenBefore = harness.summaryPart.keyboardTaken

    // Act
    await harness.reader.action('focus-app')

    // Assert
    assert.deepEqual(
      {
        application: harness.summaryPart.applicationKeyboard,
        summary: harness.summaryPart.keyboardTaken - takenBefore,
      },
      { application: 1, summary: 0 },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner who clicks into Cursor's Agent chat while an opened replay still opens the first scope of Variables: the chat keeps the keyboard; fails_when=the summary gets the borrowed keyboard back although it is no longer there; no_claim=a click into a terminal or another side bar view, which the editor does not tell
test('the keyboard Codebook borrowed from the Learning summary stays in the chat when the learner went there meanwhile', async () => {
  // Arrange: the replay stands beside the chat; Variables did not open its scope by itself.
  const harness = await recordedReaderHarness(true, true)
  harness.useHostAppName('Cursor')
  let release = (): void => {}
  try {
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    const chat = harness.addSeparateEditorPart()
    harness.leaveEmptyGroup(1)
    const key = `browser:${harness.studyId}`
    await harness.reader.savedReplays.open(key)
    harness.hideNativeVariables('never-opened')
    harness.summaryPart.say({ type: 'pane-focus', focused: true })
    const held = harness.holdNextCommand('list.expand')
    release = held.release

    // Act
    await harness.reader.savedReplays.open(key)
    await held.started
    const takenBefore = harness.summaryPart.keyboardTaken
    chat.focus()
    held.release()
    await waitUntil(
      () => harness.nativeVariablesView().valuesListed,
      'the first scope is open',
      READER_RESULT_BOUND_MS,
    )
    await new Promise<void>((resolve) => setImmediate(resolve))

    // Assert
    assert.deepEqual(
      {
        chatHasKeyboard: chat.focused(),
        taken: harness.summaryPart.keyboardTaken - takenBefore,
      },
      { chatHasKeyboard: true, taken: 0 },
    )
  } finally {
    release()
    await harness.close()
  }
})

// Value: protects=the way back when the learner closed the Application pane, whose lower part held the summary: Show Learning Summary opens the summary's view, and the pane takes the summary back when it stands again; fails_when=the command waits for a pane that is gone, or the view goes on showing an old moment beside the pane, with buttons that do nothing; no_claim=the native side bar
test('with the Application pane closed the summary stands in its own view, and leaves it when the pane is back', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    await openTestReplay(harness)
    const applicationTab = harness.groups
      .flatMap((group) => group.tabs)
      .find((tab) => tab.label === 'codebook · Application')!

    // Act
    await harness.editor.window.tabGroups.close([applicationTab])
    await harness.reader.showLearningSummary()
    const withoutPane = {
      view: harness.summary.visible,
      summary: harness.summary.webview.html.includes('id="learning-material"'),
    }
    await harness.reader.action('focus-app')
    await waitUntil(
      () => harness.summaryPart.html !== '',
      'the pane has the summary again',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.deepEqual(withoutPane, { view: true, summary: true })
    assert.match(
      harness.summary.webview.html,
      /During a replay, the Learning summary stands below the application\./,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner in Cursor who once opened the summary's own view and then closes the replay: that view says how to open a replay; fails_when=the pane that closes gives the view the summary's page, which takes no message any more, or the view goes on naming the pane that is gone; no_claim=the native side bar
test('closing the replay leaves the sentence without a replay in the Learning summary’s own view', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    await openTestReplay(harness)
    await harness.showSummaryViewByEditor()
    const during = harness.summary.webview.html

    // Act
    await harness.reader.close()

    // Assert
    assert.match(
      during,
      /During a replay, the Learning summary stands below the application\./,
    )
    assert.match(
      harness.summary.webview.html,
      /Open a replay from the Learning Library to view its summary\./,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a replay whose summary cannot load in the pane: its moments still come, because no moment waits for a summary nobody sees; fails_when=a summary that is loading counts as shown, and each stop ends with "matching recorded context presentation"; no_claim=why a page would not load
test('a recorded moment does not wait for a Learning summary whose page never starts', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  harness.useHostAppName('Cursor')
  try {
    await harness.reader.close()
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Act: the page is written again, and its summary stays silent.
    harness.summaryPart.staysSilent = true
    harness.applicationPane().webview.html =
      harness.applicationPane().webview.html
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 20,
    })
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        presentedMs: harness.controller.state().presentedMs,
      },
      { readiness: 'ready', presentedMs: 20 },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=leaving a replay in Cursor: the Application pane gives its whole height back; fails_when=the summary of a closed replay stays below a live run or an article; no_claim=the live page
test('leaving the replay takes the Learning summary out of the Application pane', async () => {
  // Arrange
  const harness = await cursorHarness()
  try {
    await openTestReplay(harness)
    const during = compositionOf(harness),
      withdrawalsBefore = harness.summaryPart.withdrawals

    // Act
    await harness.reader.action('return-current')

    // Assert
    assert.equal(during.summary, true)
    assert.equal(harness.summaryPart.html, '')
    // At once, also while the run's own page is not there yet.
    assert.equal(harness.summaryPart.withdrawals, withdrawalsBefore + 1)
  } finally {
    await harness.close()
  }
})

// Value: protects=the other editors: their pages and their summary stay as they were; fails_when=the Application pane of VS Code, Devin Desktop or Antigravity gets a lower part, or the view's command is not run there; no_claim=their placement notices (their own tests)
for (const [editor, scheme] of [
  ['Visual Studio Code', undefined],
  ['Devin', 'devin'],
  ['Antigravity IDE', 'antigravity-ide'],
] as const)
  test(`a replay in ${editor} opens the Learning summary in its own view and leaves the Application pane to the application`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    harness.useHostAppName(editor)
    if (scheme) harness.useHostUriScheme(scheme)
    try {
      // Act
      await openTestReplay(harness)

      // Assert
      assert.deepEqual(
        {
          view: harness.summary.visible,
          viewCommands: harness.viewFocusCommands.filter(
            (call) => call.command === SUMMARY_FOCUS,
          ).length,
          part: harness
            .applicationPane()
            .webview.html.includes('id="summary-part"'),
        },
        { view: true, viewCommands: 1, part: false },
      )
    } finally {
      await harness.close()
    }
  })
