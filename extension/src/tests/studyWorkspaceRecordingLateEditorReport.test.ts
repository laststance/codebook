/**
 * Opening Recording after the Study showed an observation's captured source (Cycle 0161 QA, VS Code 1.149.0, take `fresh-recording-open`).
 *
 * The recording shows its own recorded source and closes the observation's capture of the same file, which had the keyboard in front of a learner's file. VS Code's tab model named the learner's file at once, but reported it as the active text editor 12 ms after the close had answered, while the next placement measured the editor's layout. That placement's guard took the late report for a change of the learner's and refused: "Recorded playback unavailable" at the first Recording open of every editor session.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { articleRecordingLayoutHarness } from './studyWorkspaceHarness'

// Value: protects=the first Recording open after an observation's captured source was shown with the keyboard; fails_when=a placement guard armed between a Codebook close and the editor's late report of the active text editor it changed takes that report for the learner's and refuses the presentation; no_claim=the fake editor stands in for VS Code 1.149.0's order of that report (during the next layout read, as the take `fresh-recording-open` recorded it), not its timing; why_new=Cycle 0161 QA found it in every fresh VS Code session; seam=reportTextEditorLateAfterClose
test('opening Recording over the focused capture of the same source presents the recording while the editor reports the active text editor late after closing that capture', async () => {
  // Arrange: the Study shows the observation; its captured source has the keyboard in front of a learner's file in the same group.
  const harness = await articleRecordingLayoutHarness(true, true)
  const subscriptions: { dispose(): void }[] = []
  try {
    await harness.reader.openRepositoryEvidence(
      harness.binding,
      false,
      undefined,
      harness.origin,
    )
    const capturedUri = harness.reader.inspect().sourceUri
    assert.ok(capturedUri)
    const capturedColumn = harness.sourceColumn()
    assert.ok(capturedColumn)
    const learnerFile = harness.focusMutableDraft(
      'package.json',
      capturedColumn,
    )
    harness.moveSource(capturedColumn)
    const captured = harness.groups
      .flatMap((group) => group.tabs)
      .find(
        (tab) => 'uri' in tab.input && tab.input.uri.toString() === capturedUri,
      )
    assert.ok(captured)
    // As in the take: the editor reports the learner's file as the active text editor during the layout read that follows the close.
    harness.reportTextEditorLateAfterClose()
    let reportedLearnerFile = false
    subscriptions.push(
      harness.editor.window.onDidChangeActiveTextEditor((editor) => {
        if (editor?.document === learnerFile.document)
          reportedLearnerFile = true
      }),
    )
    const logged: { surface: string; cause: string }[] = []
    harness.reader.diagnostics = {
      log: (entry) => logged.push(entry),
      show: () => undefined,
    }

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert: the capture closed and the recording is presented, with no refusal.
    const state = harness.reader.inspect()
    assert.equal(
      harness.groups.flatMap((group) => group.tabs).includes(captured),
      false,
    )
    assert.equal(reportedLearnerFile, true)
    assert.deepEqual(
      logged.filter(
        (entry) => entry.surface === 'presentation:placement-refused',
      ),
      [],
    )
    assert.deepEqual([...state.view!.errors], [])
    assert.equal(
      state.view?.recording?.readiness,
      'ready',
      state.view?.recording?.reason,
    )
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    for (const subscription of subscriptions) subscription.dispose()
    await harness.close()
  }
})
