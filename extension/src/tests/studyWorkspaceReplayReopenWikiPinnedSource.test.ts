import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  articleRecordingLayoutHarness,
  recordedReaderHarness,
} from './studyWorkspaceHarness'

/** How long a test waits for the held native document open of a visit it has started; the open comes within milliseconds, so a longer wait only delays the failure of a visit that never reaches it. */
const HELD_SOURCE_TIMEOUT_MS = 5_000

type Harness = Awaited<ReturnType<typeof articleRecordingLayoutHarness>>

/**
 * Leaves a first Wiki recording visit and its Return to Wiki behind, with the layout receipt that the next visit re-enters with, and pins the tab of the recorded source.
 * @param harness - The article-recording harness whose Wiki visit is made.
 * @returns The URI of the recorded source the first visit showed and its pinned tab.
 * @example const { pinnedUri, pinnedTab } = await visitWikiRecordingAndPinItsSource(harness)
 */
async function visitWikiRecordingAndPinItsSource(harness: Harness) {
  await harness.openRepositoryWiki()
  await harness.reader.openRepositoryEvidence(
    harness.binding,
    true,
    undefined,
    harness.origin,
  )
  await harness.controller.settle()
  await harness.reader.action('return-wiki')
  await harness.controller.settle()
  const pinnedUri = harness.reader.inspect().sourceUri
  assert.ok(pinnedUri)
  const pinnedTab = harness.groups
    .flatMap((group) => group.tabs)
    .find((tab) => 'uri' in tab.input && tab.input.uri.toString() === pinnedUri)
  assert.ok(pinnedTab)
  pinnedTab.isPinned = true
  return { pinnedUri, pinnedTab }
}

/**
 * Tells whether the reader's current recorded source has a tab and a visible native editor.
 * @param harness - The article-recording harness.
 * @returns `true` when the reader's current source URI has a tab and a visible editor.
 * @example isRecordedSourceVisible(harness) // => true after the source was shown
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

// Value: protects=the Wiki's View recording after the learner pinned the recorded source's tab: the visit shows the recording's source in a new tab beside the pinned copy, keeps the pinned tab, and tells the learner no refusal on the way; fails_when=the hidden-only recheck inspects the new display that the pin forced (it has no tab before it is shown) instead of the pinned original, so the visit's own render is refused with "The recorded source input is no longer visible", which the Study pane shows until the presentation's next render shows the source; no_claim=the Wiki's own article (the harness's fixture Wiki tab stands in for it), the native layout of a real Return to Wiki (the harness's two-row layout and its Return stand in for it) and VS Code's own pin command (the tab's isPinned flag stands in for it)
test("the Wiki's View recording shows the recorded source in a new tab beside a pinned copy of it and tells no refusal", async () => {
  // Arrange: a first Wiki recording visit and its Return to Wiki leave the replay and its layout receipt behind; the learner pins the recorded source's tab.
  const harness = await articleRecordingLayoutHarness(true)
  try {
    const { pinnedUri, pinnedTab } =
      await visitWikiRecordingAndPinItsSource(harness)
    const postedBefore = harness.postedMessages().length

    // Act: the learner presses View recording in the Wiki again.
    const outcome = await harness.reader
      .openRepositoryEvidence(harness.binding, true, undefined, harness.origin)
      .then(
        () => 'opened',
        (error: unknown) => String(error),
      )
    await harness.controller.settle()

    // Assert: the visit opened, no Study message told a refusal, the pinned copy stays pinned and the source shows in a second tab.
    const shownUri = harness.reader.inspect().sourceUri
    assert.deepEqual(
      {
        outcome,
        errorsTold: harness
          .postedMessages()
          .slice(postedBefore)
          .flatMap((message) => message.errors),
        readiness: harness.controller.state().readiness,
        displayChanged: shownUri !== pinnedUri,
        shownVisible: isRecordedSourceVisible(harness),
        pinnedStillPinned: pinnedTab.isPinned,
        pinnedStillOpen: harness.groups.some((group) =>
          group.tabs.includes(pinnedTab),
        ),
      },
      {
        outcome: 'opened',
        errorsTold: [],
        readiness: 'ready',
        displayChanged: true,
        shownVisible: true,
        pinnedStillPinned: true,
        pinnedStillOpen: true,
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the line between the Wiki's evidence visit and the learner's closing of a pinned recorded-source tab while the visit loads its source: the visit does not recreate the tab the learner closed, not through its own render and not through the presentation's render that follows it (no new native show of the source); fails_when=the render that a pinned copy turns into a new display switches the reader's source view to that display before it is shown, so a refusal leaves the reader without the protected tab and the presentation's next render finds nothing to guard and shows the source again; no_claim=the Wiki's own article (the harness's fixture Wiki tab stands in for it), the native layout of a real Return to Wiki (the harness's two-row layout and its Return stand in for it), the exact document the hold catches (the next native document open of the visit) and VS Code's own tab close button (closeTabByHand stands in for it)
test('a Wiki recording visit beside a pinned recorded source does not recreate the pinned tab the learner closes while the visit loads its source', async () => {
  // Arrange: a first Wiki recording visit and its Return to Wiki leave the replay and its layout receipt behind; the learner pins the recorded source's tab, and the next visit's native document open is held.
  const harness = await articleRecordingLayoutHarness(true)
  let releaseSource = (): void => {}
  try {
    const { pinnedTab } = await visitWikiRecordingAndPinItsSource(harness)
    const heldSource = harness.holdNextSource()
    releaseSource = heldSource.release
    let isSourceHeld = false
    void heldSource.started.then(() => {
      isSourceHeld = true
    })
    const showsBefore = harness.textDocumentShows().length

    // Act: the learner presses View recording in the Wiki again and closes the pinned tab while the visit's source loads.
    const visit = harness.reader
      .openRepositoryEvidence(harness.binding, true, undefined, harness.origin)
      .then(
        () => 'opened',
        (error: unknown) => String(error),
      )
    await waitUntil(
      () => isSourceHeld,
      "the visit's native document open",
      HELD_SOURCE_TIMEOUT_MS,
    )
    harness.closeTabByHand(pinnedTab)
    heldSource.release()
    const outcome = await visit
    await harness.controller.settle()

    // Assert: the visit fails with the existing refusal, and no native show placed the source again.
    assert.deepEqual(
      {
        outcome,
        errors: [...harness.reader.inspect().view!.errors],
        sourceVisible: isRecordedSourceVisible(harness),
        shows: harness.textDocumentShows().slice(showsBefore).length,
      },
      {
        outcome: 'Error: Exact recorded observation could not be presented.',
        errors: [
          'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
        ],
        sourceVisible: false,
        shows: 0,
      },
    )
  } finally {
    releaseSource()
    await harness.close()
  }
})

// Value: protects=the learner's Open replay of the study they are reading after they pinned the recorded source's tab: the replay is ready at the same moment, the pinned tab stays and shows its source; fails_when=the open replaces or closes the pinned tab, opens a second copy of it, or ends in a refusal; no_claim=a move to another recorded moment, which asks the learner to unpin the tab (studyWorkspaceReplaySourceLayout.test.ts), and VS Code's own pin command (the tab's isPinned flag stands in for it)
test('Open replay in the learning library plays the replay again and keeps the recorded source the learner pinned', async () => {
  // Arrange: a saved replay is read and the learner pins the tab of its recorded source.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const pinnedUri = harness.reader.inspect().sourceUri
    const pinnedTab = harness.groups
      .flatMap((group) => group.tabs)
      .find(
        (tab) => 'uri' in tab.input && tab.input.uri.toString() === pinnedUri,
      )
    assert.ok(pinnedTab)
    pinnedTab.isPinned = true

    // Act
    await harness.reader.openLearningReplay(harness.studyId)
    await harness.controller.settle()

    // Assert
    const sourceUri = harness.reader.inspect().sourceUri
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        errors: [...harness.reader.inspect().view!.errors],
        sourceVisible: harness.editor.window.visibleTextEditors.some(
          (editor) => editor.document.uri.toString() === sourceUri,
        ),
        pinnedStillPinned: pinnedTab.isPinned,
        // The one tab of the recorded source in the whole window is the pinned one.
        sourceTabs: harness.groups
          .flatMap((group) => group.tabs)
          .filter(
            (tab) =>
              'uri' in tab.input && tab.input.uri.toString() === sourceUri,
          )
          .map((tab) => tab === pinnedTab),
        sourceIsPinnedCopy: sourceUri === pinnedUri,
      },
      {
        readiness: 'ready',
        errors: [],
        sourceVisible: true,
        pinnedStillPinned: true,
        sourceTabs: [true],
        sourceIsPinnedCopy: true,
      },
    )
  } finally {
    await harness.close()
  }
})
