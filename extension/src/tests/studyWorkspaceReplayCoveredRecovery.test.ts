import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  articleRecordingLayoutHarness,
  recordedReaderHarness,
} from './studyWorkspaceHarness'

/** The title of the Application pane of a recording, as the reader names it. */
const APPLICATION_TAB_LABEL = 'codebook · Recorded application'

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/**
 * Tells whether the recorded source is open as a tab and visible in a native text editor.
 * @param harness - The recorded-reader harness.
 * @returns `true` when the reader's current source URI has a tab and a visible editor.
 * @example isRecordedSourceVisible(harness) // => true after the source was placed again
 */
function isRecordedSourceVisible(harness: Harness): boolean {
  const sourceUri = harness.reader.inspect().sourceUri
  return (
    harness.groups
      .flatMap((group) => group.tabs)
      .some(
        (tab) => 'uri' in tab.input && tab.input.uri.toString() === sourceUri,
      ) &&
    harness.editor.window.visibleTextEditors.some(
      (editor) => editor.document.uri.toString() === sourceUri,
    )
  )
}

/**
 * Reads what the learner sees of the Application pane's group: the pane's tab and the tab in front of it.
 * @param harness - The recorded-reader harness.
 * @returns The labels of the tabs in the Application's group and the label of the tab in front of them.
 * @example applicationGroup(harness) // => { tabs: ['codebook · Recorded application'], front: 'codebook · Recorded application' }
 */
function applicationGroup(harness: Harness) {
  const group = harness.groups.find((candidate) =>
    candidate.tabs.some((tab) => tab.label === APPLICATION_TAB_LABEL),
  )
  assert.ok(group)
  return {
    tabs: group.tabs.map((tab) => tab.label),
    front: group.activeTab?.label,
  }
}

/**
 * Reads what a learner sees of the replay: the controller's state, the reader's error lines, the Application's group and whether the recorded source is shown.
 * @param harness - The recorded-reader harness.
 * @returns The readiness, the presented moment, the failure reason, the error lines, the Application's group and the source's visibility.
 * @example replayState(harness) // => { readiness: 'ready', presentedMs: 100, reason: undefined, errors: [], application: { tabs: [...], front: '...' }, sourceVisible: true }
 */
function replayState(harness: Harness) {
  return {
    readiness: harness.controller.state().readiness,
    presentedMs: harness.controller.state().presentedMs,
    reason: harness.controller.state().reason,
    errors: [...harness.reader.inspect().view!.errors],
    application: applicationGroup(harness),
    sourceVisible: isRecordedSourceVisible(harness),
  }
}

/**
 * Waits for the replay to read as expected, then asserts it so a replay that never gets there fails with the difference.
 * @param harness - The recorded-reader harness.
 * @param expected - The whole replay picture the learner must see ({@link replayState}).
 * @param description - What the wait is for, named in the timeout.
 * @example await expectReplay(harness, { readiness: 'ready', ... }, 'the committed moment shown again')
 */
async function expectReplay(
  harness: Harness,
  expected: ReturnType<typeof replayState>,
  description: string,
): Promise<void> {
  // The wait only gives a late presentation its time; the assertion below names what differs when it never comes.
  await waitUntil(
    () => isDeepStrictEqual(replayState(harness), expected),
    description,
    2_000,
  ).catch(() => undefined)
  assert.deepEqual(replayState(harness), expected)
}

/**
 * Seeks the replay to a recorded moment as the Learning replay panel does and waits for the controller.
 * @param harness - The recorded-reader harness.
 * @param positionMs - The recorded moment in milliseconds.
 * @example await seekTo(harness, 228)
 */
async function seekTo(harness: Harness, positionMs: number): Promise<void> {
  harness.controller.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: harness.controller.state().revision,
    positionMs,
  })
  await harness.controller.settle()
}

/**
 * Builds the state of Cycle 0161's native check: a saved replay is read at the recorded stop (100 ms), the learner drags the recorded source's tab into the Application's group, the editor reports the covered Application, and the next recorded stop (228 ms) is refused with "Application ownership changed".
 *
 * The fixture asserts its own premise, so a test that builds on it cannot pass when the cover or the refusal never happened; a preparation that fails closes the harness, which its caller never receives.
 * @returns The harness with the replay failed at 228 ms and the Application behind the source.
 * @throws The assertion or the harness error of a preparation step, after the harness was closed.
 * @example const harness = await replayFailedBehindDraggedSource()
 */
async function replayFailedBehindDraggedSource(): Promise<Harness> {
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await seekTo(harness, 100)
    // The learner drags the source's tab into the Application's group (column 1), where it stands in front of the pane.
    harness.moveSource(1)
    harness
      .nativePanels()
      .find((panel) => panel.kind === 'codebook.scopedBrowser')
      ?.notifyViewState()
    await harness.controller.settle()
    await seekTo(harness, 228)
    // The Application stands behind the source's tab, and the move to 228 ms was refused for that.
    assert.deepEqual(applicationGroup(harness), {
      tabs: [APPLICATION_TAB_LABEL, 'Captured-source.mts'],
      front: 'Captured-source.mts',
    })
    assert.equal(harness.controller.state().readiness, 'failed')
    assert.equal(
      harness.controller.state().reason,
      'Error: Application ownership changed. Use Codebook: Focus Application or Restore layout explicitly.',
    )
    return harness
  } catch (error) {
    // The caller's `finally` starts only after this returns, so the harness of a failed preparation is closed here.
    await harness.close()
    throw error
  }
}

/** What the learner sees once the Application and the source stand in their own groups and the moment being read (100 ms) is shown again. */
const REPLAY_RECOVERED_AT_100_MS: ReturnType<typeof replayState> = {
  readiness: 'ready',
  presentedMs: 100,
  reason: undefined,
  errors: [],
  application: {
    tabs: [APPLICATION_TAB_LABEL],
    front: APPLICATION_TAB_LABEL,
  },
  sourceVisible: true,
}

// Value: protects=the learner who follows the first named action of "Application ownership changed" (Codebook: Focus Application) after the recorded source's tab was dragged over the Application: the Application comes in front and the source stands beside it again, and the moment being read (100 ms) is shown again, instead of the source tab staying behind the Application in the same group with the replay still failed; fails_when=Focus Application only brings the Application tab to the front of its group, so the replay stays failed and the source stays hidden behind the pane; no_claim=Cursor's own report of the cover (notifyViewState stands in for it), the pixels of the pane and VS Code's own drag of a tab (moveSource stands in for it)
test('Focus Application after the source tab was dragged over the Application fronts the Application, separates the source and shows the recording again', async () => {
  // Arrange: the replay stopped at 228 ms with "Application ownership changed", the source tab stands in front of the Application.
  const harness = await replayFailedBehindDraggedSource()
  try {
    assert.equal(harness.controller.state().readiness, 'failed')
    assert.equal(
      harness.controller.state().reason,
      'Error: Application ownership changed. Use Codebook: Focus Application or Restore layout explicitly.',
    )

    // Act: the learner runs Codebook: Focus Application, as the refusal names it.
    await harness.reader.action('focus-app')
    await harness.controller.settle()

    // Assert
    await expectReplay(
      harness,
      REPLAY_RECOVERED_AT_100_MS,
      'the committed moment shown again after Focus Application',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the same recovery for the Study pane's Focus application button, whose press follows the pane's own focus rule (fromPane) and not the command's; fails_when=the pane's press only fronts the Application, so the replay stays failed with the source behind the pane; no_claim=Cursor's own report of the cover (notifyViewState stands in for it), the pixels of the pane and VS Code's own drag of a tab (moveSource stands in for it)
test('Focus application in the Study pane after the source tab was dragged over the Application shows the recording again beside the source', async () => {
  // Arrange: the replay stopped at 228 ms with "Application ownership changed", the source tab stands in front of the Application.
  const harness = await replayFailedBehindDraggedSource()
  try {
    // Act: the learner presses Focus application in the Study pane.
    await harness.reader.action('focus-app', true)
    await harness.controller.settle()

    // Assert
    await expectReplay(
      harness,
      REPLAY_RECOVERED_AT_100_MS,
      'the committed moment shown again after the Study pane pressed Focus application',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the next move after Codebook: Focus Application from the covered stop: a seek to the stop that was refused (228 ms) presents it with the source beside the Application, with no "Recorded source has not reached the matching native reader" and no "Run Codebook: Focus Captured Source" line; fails_when=Focus Application leaves the source behind the Application, so the next seek fails on the source and its line sends the learner to Focus Captured Source, which covers the Application again; no_claim=Cursor's own report of the cover (notifyViewState stands in for it) and the pixels of the pane
test('Seeking after Focus Application from the covered stop presents the refused moment without a source error', async () => {
  // Arrange: the replay stopped at 228 ms behind the dragged source and the learner ran Focus Application.
  const harness = await replayFailedBehindDraggedSource()
  try {
    await harness.reader.action('focus-app')
    await harness.controller.settle()

    // Act: the learner moves to the stop that was refused.
    await seekTo(harness, 228)

    // Assert
    await expectReplay(
      harness,
      { ...REPLAY_RECOVERED_AT_100_MS, presentedMs: 228 },
      'the refused moment presented after Focus Application',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner who follows the second named action of "Application ownership changed" (Restore layout, the Study pane's control) after the recorded source's tab was dragged over the Application: the replay is ready again at the moment being read (100 ms) with no layout failure line, instead of a repaired layout over a replay that stays failed with "The recording is not shown: it could not be loaded"; fails_when=Restore layout repairs the layout but nobody presents the committed moment again, so the replay stays failed and its line tells the learner to open the recording again; no_claim=Cursor's own report of the cover (notifyViewState stands in for it) and the pixels of the pane
test('Restore layout after the source tab was dragged over the Application shows the recording ready again without a layout failure line', async () => {
  // Arrange: the replay stopped at 228 ms with "Application ownership changed", the source tab stands in front of the Application.
  const harness = await replayFailedBehindDraggedSource()
  try {
    assert.equal(harness.controller.state().readiness, 'failed')

    // Act: the learner presses Restore layout in the Study pane.
    await harness.reader.action('arrange', true)
    await harness.controller.settle()

    // Assert
    await expectReplay(
      harness,
      REPLAY_RECOVERED_AT_100_MS,
      'the committed moment shown again after Restore layout',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the next move after Restore layout from the covered stop: a seek to the stop that was refused (228 ms) reads ready with the Study pane showing no layout failure line from the Restore; fails_when=the layout failure line of the Restore ("The recording is not shown: it could not be loaded (Application ownership changed…)") outlives the successful presentation and keeps naming a failure that is gone; no_claim=Cursor's own report of the cover (notifyViewState stands in for it) and the pixels of the pane
test('Seeking after Restore layout from the covered stop presents the refused moment and leaves no stale layout failure line', async () => {
  // Arrange: the replay stopped at 228 ms behind the dragged source and the learner pressed Restore layout.
  const harness = await replayFailedBehindDraggedSource()
  try {
    await harness.reader.action('arrange', true)
    await harness.controller.settle()

    // Act: the learner moves to the stop that was refused.
    await seekTo(harness, 228)

    // Assert
    await expectReplay(
      harness,
      { ...REPLAY_RECOVERED_AT_100_MS, presentedMs: 228 },
      'the refused moment presented after Restore layout',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's keyboard when Codebook: Focus Application recovers a covered replay and the learner clicks into a file of another group while the moment is shown again: the learner's file keeps the keyboard; fails_when=Focus Application brings the Application forward with the keyboard after its wait, so the learner's click into notes.ts is taken back by a pane they did not choose; no_claim=Cursor's own report of the cover (notifyViewState stands in for it), the pixels of the pane and a click's exact native events (focusMutableDraft stands in for it)
test('Focus Application from the covered stop leaves the keyboard in the file the learner chose while the moment was shown again', async () => {
  // Arrange: the replay stopped at 228 ms behind the dragged source, and the frame that shows the moment again is held.
  const harness = await replayFailedBehindDraggedSource()
  try {
    const frame = harness.holdNextImage()

    // Act: Focus Application recovers the replay; while its frame is awaited the learner clicks into notes.ts of the third group.
    const focusing = harness.reader.action('focus-app')
    await frame.started
    harness.focusMutableDraft('notes.ts', 3)
    frame.release()
    await focusing
    await harness.controller.settle()

    // Assert
    await expectReplay(
      harness,
      REPLAY_RECOVERED_AT_100_MS,
      'the committed moment shown again after Focus Application',
    )
    assert.deepEqual(
      {
        activeColumn: harness.editor.window.tabGroups.activeTabGroup.viewColumn,
        activeFile: harness.editor.window.activeTextEditor?.document.uri.path
          .split('/')
          .at(-1),
      },
      { activeColumn: 3, activeFile: 'notes.ts' },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the keyboard of Codebook: Focus Application from the covered stop when nobody else moves it: the Application pane ends with the keyboard, as the command promises; fails_when=the recovery's wait is followed by no reveal of the Application, so the pane is in front but the keyboard stays where the Restore left it; no_claim=Cursor's own report of the cover (notifyViewState stands in for it) and the pixels of the pane
test('Focus Application from the covered stop gives the Application pane the keyboard when the learner moves nothing', async () => {
  // Arrange: the replay stopped at 228 ms behind the dragged source.
  const harness = await replayFailedBehindDraggedSource()
  try {
    // Act
    await harness.reader.action('focus-app')
    await harness.controller.settle()

    // Assert
    assert.equal(harness.editor.window.tabGroups.activeTabGroup.viewColumn, 1)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's own layout when Codebook: Focus Application is run while the recording is not covered: the Application is fronted and no tab moves between groups; fails_when=Focus Application restores the Study layout of a replay whose Application is in front already, moving the learner's tabs; no_claim=a live run's Application (its Focus Application tests stay with the live-run files) and the pixels of the pane
test('Focus Application on a recording whose Application is in front leaves every tab where it is', async () => {
  // Arrange: the replay is read at 100 ms and nothing stands over the Application.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await seekTo(harness, 100)
    const tabsBefore = harness.groups.map((group) =>
      group.tabs.map((tab) => tab.label),
    )

    // Act
    await harness.reader.action('focus-app')
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      harness.groups.map((group) => group.tabs.map((tab) => tab.label)),
      tabsBefore,
    )
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal(harness.controller.state().presentedMs, 100)
    assert.equal(isRecordedSourceVisible(harness), true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's Repository Wiki after an article Return that parked the recording's Application in the learner's own group: Codebook: Focus Application on an Application a file of the learner covers there fronts the Application and moves no tab, so the recorded source does not land in front of the Wiki's group; fails_when=Focus Application restores the Study layout for an Application parked in the learner's group, putting Captured-source.mts into the Wiki's group in front of the Wiki; no_claim=the Study layout of an Application that has its own group (the tests above) and the pixels of the panes
test('Focus Application on a parked Application covered by a learner file fronts it and leaves the Wiki group alone', async () => {
  // Arrange: the article Return parked the recording's Application in the learner's group (column 1) beside the Wiki (column 2), and the learner's notes stand in front of it.
  const harness = await articleRecordingLayoutHarness(true, true)
  const notes = harness.focusMutableDraft()
  try {
    await harness.reader.openRepositoryEvidence(
      harness.binding,
      true,
      undefined,
      harness.origin,
    )
    await harness.controller.settle()
    await harness.reader.action('focus-app')
    await harness.reader.action('return-wiki')
    const parkedGroup = harness.groups.find((group) =>
      group.tabs.some((tab) => tab.label === APPLICATION_TAB_LABEL),
    )!
    parkedGroup.activeTab = notes.tab
    harness
      .nativePanels()
      .find((panel) => panel.kind === 'codebook.scopedBrowser')
      ?.notifyViewState()
    await harness.controller.settle()

    // Act
    await harness.reader.action('focus-app')
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      harness.groups.map((group) => ({
        column: group.viewColumn,
        tabs: group.tabs.map((tab) => tab.label),
      })),
      [
        {
          column: 1,
          tabs: [
            'article-source.ts',
            'mutable-notes.txt',
            'Captured-source.mts',
            APPLICATION_TAB_LABEL,
          ],
        },
        { column: 2, tabs: ['codebook · Repository Wiki'] },
      ],
    )
    assert.equal(
      harness.groups.find((group) => group.viewColumn === 1)?.activeTab?.label,
      APPLICATION_TAB_LABEL,
    )
  } finally {
    await harness.close()
  }
})
