import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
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

// Value: protects=the learner's own first Open owning the move of the Learning summary: an Open that the learner's Return superseded while the first placement status was being stored never issues vscode.moveViews and leaves the profile holding no status, so the next valid Open moves the summary once; fails_when=the superseded Open still issues the move (the following assertCurrent aborts the Open but cannot undo the move or its `moved` record), or its `pending` status stays and blocks the next Open's move; why_new=Cycle 0161 final-range CodeRabbit CLI pass (M7: showLearningSummary awaited the move helper and only then checked its own ownership); seam=workspaceHarness (VS Code), globalState.update held after it stored `pending` as a profile whose write takes time, openLearningReplay superseded by the Return action, the fake vscode.moveViews; no_claim=a real editor's persistence timing (the harness stores at once and answers the held write later) and a newer Open that supersedes the first (it is a valid Open and moves by itself)
test("an Open that the learner's Return superseded while the first placement status is stored issues no move and leaves the move to the next Open", async () => {
  // Arrange
  const harness = await workspaceHarness()
  const storeInProfile = harness.globalState.update
  let enteredPendingWrite = (): void => {}
  let releasePendingWrite = (): void => {}
  const pendingWriteStarted = new Promise<void>((resolve) => {
    enteredPendingWrite = resolve
  })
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
      enteredPendingWrite()
      await pendingWriteHeld
    }
  }
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    const opening = harness.reader.openLearningReplay(history.studyId)
    await pendingWriteStarted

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
    const hasFocusedSummary = harness.viewFocusCommands.some(
      ({ command }) => command === 'codebook.learningSummary.focus',
    )
    resetFakeClock(context)
    // The late answer, then a reopen of the same reader that gives it the turns to act.
    held.release()
    await harness.reader.openLearningReplay(history.studyId)

    // Assert
    assert.deepEqual(noticesAfterOpen, [SUMMARY_MOVE_UNCONFIRMED_NOTICE])
    assert.equal(statusAfterOpen, 'pending')
    assert.equal(harness.summary.visible, true)
    assert.equal(hasFocusedSummary, true)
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
