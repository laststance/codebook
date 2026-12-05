import assert from 'node:assert/strict'
import { test } from 'node:test'

import { recordedReaderHarness } from './studyWorkspaceHarness'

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
 * Reads what a learner sees of the replay after a Reload: the controller's state, the reader's error lines, the Application's group and whether the recorded source is shown.
 * @param harness - The recorded-reader harness.
 * @returns The readiness, the presented moment, the failure reason, the error lines, the Application's group and the source's visibility.
 * @example replayAfterReload(harness) // => { readiness: 'ready', presentedMs: 100, reason: undefined, errors: [], application: { tabs: [...], front: '...' }, sourceVisible: true }
 */
function replayAfterReload(harness: Harness) {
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
 * Builds the state of Cycle 0161's native check: a saved replay is read at the recorded stop (100 ms), the learner drags the recorded source's tab into the Application's group, the editor reports the covered Application, and the next recorded stop (228 ms) is refused with "Application ownership changed".
 * @returns The harness with the replay failed at 228 ms and the Application behind the source.
 * @example const harness = await replayFailedBehindDraggedSource()
 */
async function replayFailedBehindDraggedSource(): Promise<Harness> {
  const harness = await recordedReaderHarness(true, true)
  await harness.reader.openRecording(harness.studyId)
  await harness.controller.settle()
  harness.controller.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: harness.controller.state().revision,
    positionMs: 100,
  })
  await harness.controller.settle()
  // The learner drags the source's tab into the Application's group (column 1), where it stands in front of the pane.
  harness.moveSource(1)
  harness
    .nativePanels()
    .find((panel) => panel.kind === 'codebook.scopedBrowser')
    ?.notifyViewState()
  await harness.controller.settle()
  harness.controller.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: harness.controller.state().revision,
    positionMs: 228,
  })
  await harness.controller.settle()
  return harness
}

// Value: protects=the learner's Reload saved recording after the recorded source's tab stands in front of the Application (the covered state of Cycle 0161's native check, left by a hand drag): the replay is ready again at the moment the learner was reading (100 ms) with the Application in front of its own group and the source beside it; fails_when=the Reload loads the recording into the covered pane and the source's show covers the Application again, so the replay reads ready while the Application is still behind the source tab; no_claim=Cursor's own report of the cover (notifyViewState stands in for it), the pixels of the pane and VS Code's own drag of a tab (moveSource stands in for it)
test('Reload saved recording after the source tab was dragged over the Application shows the recording again with the Application in front', async () => {
  // Arrange: the replay stopped at 228 ms with "Application ownership changed", the source tab stands in front of the Application.
  const harness = await replayFailedBehindDraggedSource()
  try {
    assert.equal(harness.controller.state().readiness, 'failed')
    assert.equal(
      harness.controller.state().reason,
      'Error: Application ownership changed. Use Codebook: Focus Application or Restore layout explicitly.',
    )

    // Act: the learner presses Reload saved recording in Playback details.
    await harness.reader.action('reload-recording')
    await harness.controller.settle()

    // Assert
    assert.deepEqual(replayAfterReload(harness), {
      readiness: 'ready',
      presentedMs: 100,
      reason: undefined,
      errors: [],
      application: {
        tabs: [APPLICATION_TAB_LABEL],
        front: APPLICATION_TAB_LABEL,
      },
      sourceVisible: true,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's Reload saved recording over a covered Application when the editor reports the cover while the first frame paints (Cursor's order: its report follows the source's show): the Reload still ends ready at 100 ms with the Application in front, not idle with no moment, no error and a pane that reads "Loading the selected observation…" or the cover's remedy for good; fails_when=the visibility report of the covered pane cancels the Reload's first load (PlaybackController.hide) and nothing brings the Application back to restart it, so the controller ends idle with no moment; no_claim=Cursor's own report timing (notifyViewState after a held paint stands in for it), the pixels of the pane and VS Code's own drag of a tab (moveSource stands in for it)
test('Reload saved recording over a covered Application is not cancelled by the editor reporting the cover while the frame paints', async () => {
  // Arrange: the replay stopped at 228 ms behind the dragged source, and the next frame's paint is held.
  const harness = await replayFailedBehindDraggedSource()
  try {
    const paint = harness.holdNextImage()

    // Act: Reload starts, and while its frame paints the editor reports the Application as covered.
    await harness.reader.action('reload-recording')
    await paint.started
    harness
      .nativePanels()
      .find((panel) => panel.kind === 'codebook.scopedBrowser')
      ?.notifyViewState()
    paint.release()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(replayAfterReload(harness), {
      readiness: 'ready',
      presentedMs: 100,
      reason: undefined,
      errors: [],
      application: {
        tabs: [APPLICATION_TAB_LABEL],
        front: APPLICATION_TAB_LABEL,
      },
      sourceVisible: true,
    })
  } finally {
    await harness.close()
  }
})
