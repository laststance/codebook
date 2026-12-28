import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { savePhpTestReplay } from './utils/savePhpTestReplay'
import { writeServerHistory } from './utils/sealedServerHistory'
import {
  openServerReplay,
  repositoryOf,
  workspaceKeyOf,
} from './utils/serverWorkspaceHarness'
import { openByOpenReplay } from './utils/testReplayCompositionHarness'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** Counts how often the reader asked the editor for the Keyboard shortcuts list. */
const listsShown = (harness: Harness): number =>
  harness.commands.filter((name) => name === 'codebook.showKeyboardShortcuts')
    .length

// Value: protects=the learner who presses ? in the strip or in the Application pane of an open replay: the editor's list opens, whatever the pane shows, and the replay's moment, its errors and its place stay; the strip is named as the view that gets the keyboard back; fails_when=the pane's listener does not know the message and reports "Unsupported reader message.", it checks a revision the list has nothing to do with, or Escape in the list leaves the slider without the keyboard; why_new=Issue 512, criterion 7; seam=the reader harness's editor; no_claim=the list (keyboardShortcutsCommand.test.ts) and the pages' ? key (shortcutKeyEverywhere.test.ts)
test('? of the strip and of the Application pane opens the editor’s list and leaves the replay where it stands', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    await openByOpenReplay(harness)
    const before = harness.reader.inspect().view

    // Act
    await harness.receivePlaybackPanelHandled({ type: 'keyboard-shortcuts' })
    const fromStrip = listsShown(harness)
    harness.receiveApplication({ type: 'keyboard-shortcuts' })

    // Assert
    const after = harness.reader.inspect().view
    assert.equal(fromStrip, 1)
    assert.equal(listsShown(harness), 2)
    assert.deepEqual(harness.shortcutListOpeners, [
      'codebook.observedMoments.focus',
      undefined,
    ])
    assert.deepEqual(after?.errors, before?.errors)
    assert.deepEqual(after?.nodeHistoryPosition, before?.nodeHistoryPosition)
    assert.equal(after?.revision, before?.revision)
  } finally {
    await harness.close()
  }
})

// Value: protects=the Cursor learner who opens the Learning summary icon during a replay: the view says where the summary stands, and ? there opens the list as in every other pane; fails_when=the message is dropped with those of a place that shows no summary; why_new=the review of 0.2.201: this view came with the summary below the application and had no ?; seam=the reader harness's editor, under Cursor's name; no_claim=the page's own ? key (shortcutKeyEverywhere.test.ts)
test('in Cursor ? of the summary’s own view opens the editor’s list while the summary stands below the application', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useHostAppName('Cursor')
  try {
    await openByOpenReplay(harness)
    await harness.showSummaryViewByEditor()

    // Act
    harness.summaryViewSays({ type: 'keyboard-shortcuts' })

    // Assert
    assert.equal(listsShown(harness), 1)
    assert.deepEqual(harness.shortcutListOpeners, [
      'codebook.learningSummary.focus',
    ])
    assert.ok(
      harness.summaryPart.html.includes('id="learning-material"'),
      'the summary stays below the application',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner who opens the Learning summary icon before any replay: ? there opens the list, once, as in every other pane; fails_when=the message is dropped with those of a place that shows no summary, or the view and the reader both answer it; why_new=the check of 0.2.201: the page without a replay had no ? in any editor; seam=the reader harness's editor; no_claim=the page's own ? key (shortcutKeyEverywhere.test.ts)
for (const host of ['Visual Studio Code', 'Cursor'] as const)
  test(`in ${host} ? of the summary’s own view opens the editor’s list while no replay is open`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    harness.useHostAppName(host)
    try {
      await harness.showSummaryViewByEditor()

      // Act
      harness.summaryViewSays({ type: 'keyboard-shortcuts' })

      // Assert
      assert.match(
        harness.summary.webview.html,
        /Open a replay from the Learning Library to view its summary\./,
      )
      assert.equal(listsShown(harness), 1)
    } finally {
      await harness.close()
    }
  })

// Value: protects=the learner from a list nobody asked for: a pane that was closed, whose last message can still arrive, opens none; fails_when=the message is answered without the check that the pane is the one the reader answers; why_new=Issue 512, the outside review's finding 15: a validated message through each active owner; seam=the reader harness's editor; no_claim=when an editor delivers such a message
test('a ? that arrives from a closed Application pane opens no list', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    await openByOpenReplay(harness)
    const pane = harness
      .nativePanels()
      .find(({ kind }) => kind === 'codebook.scopedBrowser')
    assert.ok(pane)
    pane.dispose()

    // Act
    harness.receiveApplication({ type: 'keyboard-shortcuts' })

    // Assert
    assert.equal(listsShown(harness), 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=the list naming the keys of the replay that is open, and of no other kind: the reader tells which one it is, for a page's recording, a test's, a server's and a PHP test's replay, and none before one is open; fails_when=the reader names the kind of the replay before, or one while none is open; why_new=Issue 512, criterion 7: the list had 48 rows of eight kinds of replay; seam=the reader harness's editor; no_claim=what the list shows for each (keyboardShortcutItems.test.ts)
test('the reader names the profile of the open replay for the list: none, a test, a server, a PHP test and a page’s recording', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const recorded = await recordedReaderHarness(true)
  try {
    const { header } = await writeServerHistory(repositoryOf(harness), {
      workspaceKey: workspaceKeyOf(harness),
      declaredStops: 1,
      hits: [[0, 1]],
    })
    const php = await savePhpTestReplay(
      repositoryOf(harness),
      harness.directory,
    )

    // Act
    const beforeAny = harness.reader.openReplayProfile()
    await openByOpenReplay(harness)
    const ofTest = harness.reader.openReplayProfile()
    await openServerReplay(harness, header.studyId)
    const ofServer = harness.reader.openReplayProfile()
    await openServerReplay(harness, php.studyId)
    const ofPhpTest = harness.reader.openReplayProfile()
    await recorded.reader.openRecording(recorded.studyId)
    await recorded.controller.settle()
    const ofPage = recorded.reader.openReplayProfile()

    // Assert
    assert.deepEqual(
      [beforeAny, ofTest, ofServer, ofPhpTest, ofPage],
      [undefined, 'node-test', 'node-server', 'php-test', 'browser'],
    )
  } finally {
    await harness.close()
    await recorded.close()
  }
})
