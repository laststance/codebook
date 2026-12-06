import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  recordedReaderHarness,
  saveOneStopNodeHistory,
  workspaceHarness,
} from './studyWorkspaceHarness'
import {
  advanceClockUntilSettled,
  enableFakeClock,
  resetFakeClock,
} from './utils/fakeClock'

/** The `vscode.moveViews` argument that gives the Learning summary a tab of its own in the secondary side bar, as the tests below hard-code it (Cycle 0161, Issue 405, D1). */
const SUMMARY_OWN_TAB_MOVE = {
  viewIds: ['codebook.learningSummary'],
  destinationId: 'workbench.view.extension.codebookLearningSide',
}

/** The notification a profile gets when the move of the summary gave no answer, with its one button; its text claims nothing about where the summary sits. */
const SUMMARY_MOVE_UNCONFIRMED_NOTICE = {
  message:
    'Codebook could not confirm that the Learning summary moved into a tab of its own in the secondary side bar. If it is not there, choose "New Secondary Side Bar Entry" in the list that opens to place it yourself.',
  items: ['Move Learning Summary…'],
}

/** The notification a profile gets at the learner's own first Open replay when the editor showed the Learning summary before it, with its two buttons; its text claims nothing about where the summary sits. */
const SUMMARY_SHOWN_BEFORE_NOTICE = {
  message:
    'Codebook can give the Learning summary a tab of its own in the secondary side bar, beside the chats, where all of it shows.',
  items: ['Move to Own Tab', 'Keep Current Place'],
}

/**
 * Lets everything that an answer already delivered to its caller starts run to its end, as far as it needs no timer or file work.
 * @param turns - How many event-loop turns to give; each drains every pending promise continuation.
 * @example await passEventLoopTurns(2)
 */
async function passEventLoopTurns(turns: number): Promise<void> {
  for (let turn = 0; turn < turns; turn++)
    await new Promise<void>((resolve) => setImmediate(resolve))
}

/**
 * Lists the notifications the reader showed to place the Learning summary, apart from every other information message.
 * @param harness - The workspace harness whose information messages are read.
 * @returns The messages whose buttons are Codebook's placement buttons, in the order shown.
 * @example summaryPlacementNotices(harness) // => [SUMMARY_MOVE_UNCONFIRMED_NOTICE]
 */
const summaryPlacementNotices = (
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
) =>
  harness.informationMessages.filter(
    ({ items }) =>
      items.includes('Move to Own Tab') ||
      items.includes('Move Learning Summary…'),
  )

/**
 * Counts the focus commands the reader sent to the Learning summary view so far.
 * @param harness - The workspace harness whose view focus commands are read.
 * @returns How many times `codebook.learningSummary.focus` ran.
 * @example countSummaryFocusCommands(harness) // => 1 after one Open replay
 */
const countSummaryFocusCommands = (
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
): number =>
  harness.viewFocusCommands.filter(
    ({ command }) => command === 'codebook.learningSummary.focus',
  ).length

// Value: protects=the learner's own first Open owning the move of the Learning summary: an Open that the learner's Return superseded while the first placement status was being stored never issues vscode.moveViews and leaves the profile holding no status, so the next valid Open moves the summary once; fails_when=the superseded Open still issues the move (the following assertCurrent aborts the Open but cannot undo the move or its `moved` record), or its `pending` status stays and blocks the next Open's move; why_new=Cycle 0161 final-range CodeRabbit CLI pass (M7: showLearningSummary awaited the move helper and only then checked its own ownership); seam=workspaceHarness (VS Code), globalState.update held after it stored `pending` as a profile whose write takes time, openLearningReplay superseded by the Return action, the fake vscode.moveViews; no_claim=a real editor's persistence timing (the harness stores at once and answers the held write later) and a newer Open that supersedes the first (it is a valid Open and moves by itself)
test("an Open that the learner's Return superseded while the first placement status is stored issues no move and leaves the move to the next Open", async () => {
  // Arrange
  const harness = await workspaceHarness()
  const storeInProfile = harness.globalState.update
  let releasePendingWrite = (): void => {}
  const pendingWriteHeld = new Promise<void>((resolve) => {
    releasePendingWrite = resolve
  })
  let isPendingWriteHeld = false
  harness.globalState.update = async (key, value): Promise<void> => {
    await storeInProfile(key, value)
    // The profile keeps the value at once and answers the write later, as an editor that persists it does.
    if (
      key === 'codebook.summaryOwnSideBarEntry.v1' &&
      value === 'pending' &&
      !isPendingWriteHeld
    ) {
      isPendingWriteHeld = true
      await pendingWriteHeld
    }
  }
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    let hasFirstOpenEnded = false
    const opening = harness.reader
      .openLearningReplay(history.studyId)
      .finally(() => {
        hasFirstOpenEnded = true
      })
    // The rejection of an Open that fails early is observed from its start; `await opening` below rethrows it.
    opening.catch(() => undefined)
    // The Return below is meant to come while the status write is held; an Open that ends without writing it, or never writes it, fails here with its own message and does not hang the test.
    await waitUntil(
      () => {
        if (hasFirstOpenEnded && !isPendingWriteHeld)
          throw new Error(
            'The first Open ended without writing the pending status.',
          )
        return isPendingWriteHeld
      },
      'the first Open to write the pending status',
      5_000,
    )

    // Act
    const returning = harness.reader.action('return-current')
    releasePendingWrite()
    await opening
    await returning
    const movesAfterSupersededOpen = harness.moveViewsCalls()
    const statusAfterSupersededOpen = harness.profileState.get(
      'codebook.summaryOwnSideBarEntry.v1',
    )
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(movesAfterSupersededOpen, [])
    assert.equal(statusAfterSupersededOpen, undefined)
    assert.deepEqual(harness.moveViewsCalls(), [SUMMARY_OWN_TAB_MOVE])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'moved',
    )
    assert.deepEqual(summaryPlacementNotices(harness), [])
    assert.deepEqual(harness.errorMessages, [])
  } finally {
    releasePendingWrite()
    await harness.close()
  }
})

// Value: protects=the learner's first Open replay keeping the choice of the Learning summary's place when the editor showed the summary while that Open's first placement status was being stored and the Open was then superseded (owner decision O9): the take-back records `shown`, so the next Open replay offers the move instead of making it; fails_when=the take-back deletes the status and so forgets the show, and the next Open moves the summary by itself (vscode.moveViews, `moved` in the profile) over a place the learner may have chosen, asking nothing; why_new=Cycle 0161 third final-range CodeRabbit CLI pass (F22: takeBackPendingSummaryMove deleted `pending` although the summary had been shown during it, and noteSummaryShown ignores a show while a status is held); seam=workspaceHarness (VS Code), globalState.update held after it stored `pending`, showSummaryViewByEditor (the editor shows the view with no command of the reader) during the hold, openLearningReplay superseded by the Return action, a second openLearningReplay, the fake vscode.moveViews; no_claim=a real editor's persistence timing (the harness stores at once and answers the held write later), a show after the move command was issued (the Open is then past its take-back), and where the summary really sits
test("an Open that the learner's Return superseded after the editor showed the Learning summary during the first status write leaves the next Open asking instead of moving", async () => {
  // Arrange
  const harness = await workspaceHarness()
  const storeInProfile = harness.globalState.update
  let releasePendingWrite = (): void => {}
  const pendingWriteHeld = new Promise<void>((resolve) => {
    releasePendingWrite = resolve
  })
  let isPendingWriteHeld = false
  harness.globalState.update = async (key, value): Promise<void> => {
    await storeInProfile(key, value)
    // The profile keeps the value at once and answers the write later, as an editor that persists it does.
    if (
      key === 'codebook.summaryOwnSideBarEntry.v1' &&
      value === 'pending' &&
      !isPendingWriteHeld
    ) {
      isPendingWriteHeld = true
      await pendingWriteHeld
    }
  }
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    let hasFirstOpenEnded = false
    const opening = harness.reader
      .openLearningReplay(history.studyId)
      .finally(() => {
        hasFirstOpenEnded = true
      })
    // The rejection of an Open that fails early is observed from its start; `await opening` below rethrows it.
    opening.catch(() => undefined)
    // The show and the Return below are meant to come while the status write is held; an Open that ends without writing it, or never writes it, fails here with its own message and does not hang the test.
    await waitUntil(
      () => {
        if (hasFirstOpenEnded && !isPendingWriteHeld)
          throw new Error(
            'The first Open ended without writing the pending status.',
          )
        return isPendingWriteHeld
      },
      'the first Open to write the pending status',
      5_000,
    )

    // Act
    await harness.showSummaryViewByEditor()
    const returning = harness.reader.action('return-current')
    releasePendingWrite()
    await opening
    await returning
    const movesAfterSupersededOpen = harness.moveViewsCalls()
    const statusAfterSupersededOpen = harness.profileState.get(
      'codebook.summaryOwnSideBarEntry.v1',
    )
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(movesAfterSupersededOpen, [])
    assert.equal(statusAfterSupersededOpen, 'shown')
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'shown',
    )
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_SHOWN_BEFORE_NOTICE,
    ])
    assert.deepEqual(harness.errorMessages, [])
  } finally {
    releasePendingWrite()
    await harness.close()
  }
})

// Value: protects=the learner's first Open replay keeping the choice of the Learning summary's place when the editor showed the summary while that Open's first placement status was being stored and the Open then stayed current (owner decision O9): the Open issues no vscode.moveViews, keeps `shown` in the profile and offers Move to Own Tab / Keep Current Place; fails_when=the Open still issues the move right after the status write (vscode.moveViews, `moved` in the profile) over a place the learner may have chosen with the editor's own Move View command, asking nothing; why_new=Cycle 0161 fifth final-range CodeRabbit CLI pass (Q5: moveSummaryToOwnSideBarEntry dropped the show it had recorded in summaryShownBeforeMoveCommand right before issuing the command); seam=workspaceHarness (VS Code), globalState.update held after it stored `pending`, showSummaryViewByEditor (the editor shows the view with no command of the reader) during the hold, one openLearningReplay that stays current, the fake vscode.moveViews; no_claim=a real editor's persistence timing (the harness stores at once and answers the held write later), and where the summary really sits
test('an Open replay that stays current after the editor showed the Learning summary during the first status write moves no view and asks the learner', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const storeInProfile = harness.globalState.update
  let releasePendingWrite = (): void => {}
  const pendingWriteHeld = new Promise<void>((resolve) => {
    releasePendingWrite = resolve
  })
  let isPendingWriteHeld = false
  harness.globalState.update = async (key, value): Promise<void> => {
    await storeInProfile(key, value)
    // The profile keeps the value at once and answers the write later, as an editor that persists it does.
    if (
      key === 'codebook.summaryOwnSideBarEntry.v1' &&
      value === 'pending' &&
      !isPendingWriteHeld
    ) {
      isPendingWriteHeld = true
      await pendingWriteHeld
    }
  }
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    let hasOpenEnded = false
    const opening = harness.reader
      .openLearningReplay(history.studyId)
      .finally(() => {
        hasOpenEnded = true
      })
    // The rejection of an Open that fails early is observed from its start; `await opening` below rethrows it.
    opening.catch(() => undefined)
    // The show below is meant to come while the status write is held; an Open that ends without writing it, or never writes it, fails here with its own message and does not hang the test.
    await waitUntil(
      () => {
        if (hasOpenEnded && !isPendingWriteHeld)
          throw new Error('The Open ended without writing the pending status.')
        return isPendingWriteHeld
      },
      'the Open to write the pending status',
      5_000,
    )

    // Act
    await harness.showSummaryViewByEditor()
    releasePendingWrite()
    await opening
    await passEventLoopTurns(3)

    // Assert
    assert.deepEqual(harness.moveViewsCalls(), [])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'shown',
    )
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_SHOWN_BEFORE_NOTICE,
    ])
    assert.equal(harness.summary.visible, true)
    assert.deepEqual(harness.errorMessages, [])
  } finally {
    releasePendingWrite()
    await harness.close()
  }
})

// Value: protects=the learner's explicit Move to Own Tab keeping its move when the editor showed the Learning summary again while that answer's `pending` status was being stored: the learner chose the place by pressing the button, so the move is issued and the profile ends as `moved` (owner decision O9 protects an automatic move only); fails_when=the explicit answer is turned into a second question (no vscode.moveViews, `shown` or no `moved` in the profile) because the editor showed the view during the write; why_new=Cycle 0161 fifth final-range CodeRabbit CLI pass (Q5: the fix must not reach the learner's own choice); seam=workspaceHarness (VS Code), a profile whose summary was shown before the first Open replay, the notice's Move to Own Tab button, globalState.update held after it stored `pending`, hideSummary and showSummaryViewByEditor during the hold, the fake vscode.moveViews; no_claim=a real editor's persistence timing (the harness stores at once and answers the held write later), and where the summary really sits
test('Move to Own Tab still moves the Learning summary when the editor showed it again during the status write', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.answerInformationMessages(async ([moveButton]) => moveButton)
  const storeInProfile = harness.globalState.update
  let releasePendingWrite = (): void => {}
  const pendingWriteHeld = new Promise<void>((resolve) => {
    releasePendingWrite = resolve
  })
  let isPendingWriteHeld = false
  harness.globalState.update = async (key, value): Promise<void> => {
    await storeInProfile(key, value)
    // The profile keeps the value at once and answers the write later, as an editor that persists it does.
    if (
      key === 'codebook.summaryOwnSideBarEntry.v1' &&
      value === 'pending' &&
      !isPendingWriteHeld
    ) {
      isPendingWriteHeld = true
      await pendingWriteHeld
    }
  }
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await harness.showSummaryViewByEditor()
    // The Open replay asks about the shown summary, and the harness's learner answers Move to Own Tab at once.
    await harness.reader.openLearningReplay(history.studyId)
    await waitUntil(
      () => isPendingWriteHeld,
      'the answer to write the pending status',
      5_000,
    )

    // Act
    harness.hideSummary()
    await harness.showSummaryViewByEditor()
    releasePendingWrite()
    await waitUntil(
      () =>
        harness.profileState.get('codebook.summaryOwnSideBarEntry.v1') ===
        'moved',
      'the moved status stored after the learner pressed the button',
      5_000,
    )

    // Assert
    assert.deepEqual(harness.moveViewsCalls(), [SUMMARY_OWN_TAB_MOVE])
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_SHOWN_BEFORE_NOTICE,
    ])
    assert.deepEqual(harness.errorMessages, [])
  } finally {
    releasePendingWrite()
    await harness.close()
  }
})

// Value: protects=an Open whose vscode.moveViews never answers: the Open does not stay stuck before the Learning summary shows, the learner is told the move is unconfirmed (never that it was refused), the profile keeps `pending`, and a late answer of the command does not resume the abandoned Open or change what the profile says; fails_when=the Open waits for the command for ever (the summary never shows), the timeout is told as a refusal or not told, the status becomes `refused` or `moved`, or the late answer moves the Open on or runs the move again; why_new=Cycle 0161 final-range CodeRabbit CLI pass (M9: the move command had no deadline, and hasStartedSummaryMove hid the unconfirmed notice from a reopen in the same reader); seam=workspaceHarness (VS Code), holdNextCommand('vscode.moveViews') never released until the end, the fake clock past the move's bound, the harness's information messages, a reopen of the same reader; no_claim=a real editor that never answers vscode.moveViews, and where the summary then sits
test('an Open whose vscode.moveViews never answers shows the summary and tells the learner the move is unconfirmed, and a late answer changes nothing', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  const held = harness.holdNextCommand('vscode.moveViews')
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    enableFakeClock(context)

    // Act
    const opening = harness.reader.openLearningReplay(history.studyId)
    // Throws when the Open still waits for the command at the limit, so a regression fails here and does not hang.
    await advanceClockUntilSettled(context, opening, 20_000)
    const noticesAfterOpen = summaryPlacementNotices(harness)
    const statusAfterOpen = harness.profileState.get(
      'codebook.summaryOwnSideBarEntry.v1',
    )
    // What the first Open itself did to the summary, read before the late answer and the reopen can add to it.
    const isSummaryVisibleAfterOpen = harness.summary.visible
    const summaryFocusCommandsAfterOpen = countSummaryFocusCommands(harness)
    resetFakeClock(context)
    // The late answer reaches the command's caller; the turns let everything it starts run before the reopen.
    held.release()
    await passEventLoopTurns(3)
    const summaryFocusCommandsAfterLateAnswer =
      countSummaryFocusCommands(harness)
    // A reopen of the same reader that gives the profile's status its next look.
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(noticesAfterOpen, [SUMMARY_MOVE_UNCONFIRMED_NOTICE])
    assert.equal(statusAfterOpen, 'pending')
    assert.equal(isSummaryVisibleAfterOpen, true)
    assert.equal(summaryFocusCommandsAfterOpen, 1)
    assert.equal(summaryFocusCommandsAfterLateAnswer, 1)
    assert.deepEqual(harness.moveViewsCalls(), [SUMMARY_OWN_TAB_MOVE])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'pending',
    )
    assert.deepEqual(summaryPlacementNotices(harness), [
      SUMMARY_MOVE_UNCONFIRMED_NOTICE,
    ])
    assert.deepEqual(harness.errorMessages, [])
  } finally {
    resetFakeClock(context)
    held.release()
    await harness.close()
  }
})

// Value: protects=an Antigravity IDE window (application name `Antigravity IDE`, URI scheme `antigravity-ide`) taking the VS Code layout path, not Cursor's: the learner's first Open replay gives the Learning summary a tab of its own in the secondary side bar, a move Cursor alone skips; fails_when=the layout code reads an Antigravity window as Cursor (its editor identity answers `cursor`, or any editor but VS Code counts as Cursor), so the first Open replay moves no view and records no placement status; why_new=Cycle 0165 Task 4 item 2 (Issue 417: the layout code reads utils/editorHost.ts's identity, so `antigravity` is an explicit case; no behavior change, so this pins unchanged behavior and was shown red with a mutant that answers true for `antigravity`); seam=workspaceHarness with useHostAppName('Antigravity IDE') and useHostUriScheme('antigravity-ide'), openLearningReplay, the fake vscode.moveViews and the profile state; no_claim=where Antigravity really shows the summary beside its Agent panel (experiment E2-2 decides that), any other Cursor-only branch of the layout code, or the real placement (the harness fakes `vscode.moveViews`, so green proves only the command and its argument)
test('the first Open replay in Antigravity IDE gives the Learning summary a tab of its own as VS Code does, and does not skip the move as Cursor does', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useHostAppName('Antigravity IDE')
  harness.useHostUriScheme('antigravity-ide')
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')

    // Act
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(harness.moveViewsCalls(), [SUMMARY_OWN_TAB_MOVE])
    assert.equal(
      harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      'moved',
    )
    assert.deepEqual(summaryPlacementNotices(harness), [])
  } finally {
    await harness.close()
  }
})

/** The harness of a saved recording, which the learner's show-only actions below run against. */
type RecordedReaderHarness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** The learner's three actions that only show the Learning summary, each as the reader receives it: Focus Explanation and Read Explanation are the pane actions of the Study's commands and buttons, Show Learning Summary is the body of the command of that name. */
const SUMMARY_SHOW_ONLY_ACTIONS: readonly {
  name: string
  run: (harness: RecordedReaderHarness) => Promise<void>
}[] = [
  {
    name: 'Focus Explanation',
    run: (harness): Promise<void> => harness.reader.action('focus-context'),
  },
  {
    name: 'Read Explanation',
    run: (harness): Promise<void> => harness.reader.action('read-context'),
  },
  {
    name: 'Show Learning Summary',
    run: (harness): Promise<void> => harness.reader.showLearningSummary(),
  },
]

for (const { name, run } of SUMMARY_SHOW_ONLY_ACTIONS)
  // Value: protects=the learner's first Open replay keeping the choice of the Learning summary's place: an agent opened a replay in an unplaced VS Code profile and left the summary behind the chat, and the learner's action that only shows the summary (Focus Explanation, Read Explanation, Show Learning Summary) moves no view and spends no first move, so the profile records that the summary was shown and the first Open replay offers the move instead of making it (owner decision O9); fails_when=the show-only action runs the first automatic move (vscode.moveViews, `moved` in the profile), so the learner never chose the place and the first Open replay asks nothing; why_new=Cycle 0161 final-range CodeRabbit CLI pass 2 (m7: showLearningSummary() with no argument counted as the learner's own replay entry); seam=recordedReaderHarness (VS Code), the service's playback (the codebook_playback handler) as the agent's open with the chat in front of the secondary side bar, the reader's pane actions and showLearningSummary as the learner's show-only actions, the learner's openRecording, the fake vscode.moveViews and the profile state; no_claim=an agent's real MCP call, a real editor's chat, and where the summary sits (the harness has no real views)
  test(`${name} on a replay an agent opened with the chat in front shows the Learning summary, moves no view and leaves the first Open replay asking`, async () => {
    // Arrange: a fresh profile, the chat in front of the secondary side bar, and an agent's open that leaves the summary behind it.
    const harness = await recordedReaderHarness()
    try {
      await harness.reader.close()
      harness.focusChatInSecondarySideBar()
      harness.service.playback({
        instanceId: harness.service.instanceId,
        studyId: harness.studyId,
        action: 'open',
        expectedRevision: harness.controller.state().revision,
      })
      await harness.controller.settle()
      const placementAfterAgent = {
        isSummaryVisible: harness.summary.visible,
        moves: harness.moveViewsCalls(),
        status: harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      }

      // Act
      await run(harness)
      const placementAfterShowOnly = {
        isSummaryVisible: harness.summary.visible,
        moves: harness.moveViewsCalls(),
        notices: summaryPlacementNotices(harness),
        status: harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
      }
      await harness.reader.openRecording(harness.studyId)
      await harness.controller.settle()

      // Assert
      assert.deepEqual(placementAfterAgent, {
        isSummaryVisible: false,
        moves: [],
        status: undefined,
      })
      assert.deepEqual(placementAfterShowOnly, {
        isSummaryVisible: true,
        moves: [],
        notices: [],
        status: 'shown',
      })
      assert.deepEqual(harness.moveViewsCalls(), [])
      assert.deepEqual(summaryPlacementNotices(harness), [
        SUMMARY_SHOWN_BEFORE_NOTICE,
      ])
      assert.equal(
        harness.profileState.get('codebook.summaryOwnSideBarEntry.v1'),
        'shown',
      )
    } finally {
      await harness.close()
    }
  })
