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
    // The report reached the reader while a layout read was in flight, the order of the take, not by the model's own timer.
    assert.deepEqual(harness.lateTextEditorReportDeliveries(), ['layout read'])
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

// Value: protects=the learner's own selection of another tab of the group while the editor's late report of the tab a Codebook close put in front is still on its way; fails_when=a placement guard takes the late report of the tab the close put in front for no change although the learner has since selected another tab of that group, and places the recording over the learner's choice; no_claim=the fake editor stands in for the order of the reports (the tab model names the learner's tab, then the stale report of the other tab, then the report of the learner's tab), not their timing; why_new=Cycle 0161 final-range review (CodeRabbit CLI, M6) of the fix above; seam=reportTextEditorLateAfterClose with learnerSelects
test('opening Recording leaves the tab the learner selected in the group when the editor reports the tab the closed capture left in front only after that selection', async () => {
  // Arrange: the captured source has the keyboard in front of two learner's files in the same group; closing it puts package.json in front, and the learner selects notes.md before the editor reports package.json as the active text editor.
  const harness = await articleRecordingLayoutHarness(true, true)
  try {
    await harness.reader.openRepositoryEvidence(
      harness.binding,
      false,
      undefined,
      harness.origin,
    )
    const capturedColumn = harness.sourceColumn()
    assert.ok(capturedColumn)
    harness.focusMutableDraft('notes.md', capturedColumn)
    harness.focusMutableDraft('package.json', capturedColumn)
    harness.moveSource(capturedColumn)
    harness.reportTextEditorLateAfterClose({ learnerSelects: 'notes.md' })
    const logged: { surface: string; cause: string }[] = []
    harness.reader.diagnostics = {
      log: (entry) => logged.push(entry),
      show: () => undefined,
    }

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert: the stale report was delivered during a layout read, and the placement refused over the learner's tab.
    const state = harness.reader.inspect()
    assert.deepEqual(harness.lateTextEditorReportDeliveries(), ['layout read'])
    assert.deepEqual(
      logged
        .filter((entry) => entry.surface === 'presentation:placement-refused')
        .map((entry) => /^Failed checks: (.*)$/m.exec(entry.cause)?.[1]),
      ['source'],
    )
    assert.equal(state.view?.recording?.readiness, 'failed')
    assert.equal(
      harness.groups.find((group) =>
        group.tabs.some((tab) => tab.label === 'notes.md'),
      )?.activeTab?.label,
      'notes.md',
    )
  } finally {
    await harness.close()
  }
})
