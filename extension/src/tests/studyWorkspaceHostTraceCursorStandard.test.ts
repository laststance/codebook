/**
 * Replays the marked windows of the two Cursor 3.29.9 takes recorded on nextjs-dashboard with the part 2 recorder (Cycle 0094 task 12, decisions D11 to D13).
 *
 * - `cursor-standard-chat-closed` (Agent chat closed: its editor part is an empty second group). Marks: `open-study`, `arrange`, `restore`, `recording`, `reload-window`.
 * - `cursor-reload-chat-open` (the Study open beside the Agent chat). Mark: `reload-window`.
 *
 * Observations of the takes these tests carry:
 * - The first Codebook: Arrange Study Workspace of the chat-closed take (about 12 s after Open Study Workspace, before the `arrange` mark was written) sits inside the `open-study` window; it and then the marked `arrange` and `restore` all showed "A presentation change or reader close is pending. Read its state before another control."; `recording` then worked.
 * - After Reload Window the Study panes do not come back (by design since 0.2.73.1) and the Study's editor groups stay empty; the recorder writes a `reload` event with the unrecorded interval.
 *
 * A window whose replay diverges is a `todo` test with its full intended body and its first divergence named; none is weakened.
 *
 * The final-state equality of these tests is not independent evidence for the active group and front tabs: the replay makes the fake follow each delivered event's recorded snapshot (`applyActiveState`), so only the groups, tabs, layout and the two alignment counts are evidence; the active flags are compared as a consistency check.
 *
 * Every window runs under the editor name its take recorded: the harness's `vscode.env.appName` is the header's `host` (Cursor), so the Study goes through its Cursor branches.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  openRetainedStudy,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import {
  hostTraceWindow,
  parseHostTrace,
  roleNormalize,
  startSnapshot,
} from './utils/hostTraceReplay'
import type { HostTraceWindow } from './utils/hostTraceReplay'

/** The sanitized native take of Cursor 3.29.9 with the Agent chat closed, read from the source tree because the compiled test runs from `dist`. */
const CHAT_CLOSED_TAKE = 'cursor-standard-chat-closed-cursor-3.29.9.jsonl'
/** The sanitized native take of Cursor 3.29.9 with the Agent chat open at the Reload Window. */
const CHAT_OPEN_TAKE = 'cursor-reload-chat-open-cursor-3.29.9.jsonl'

/** What the harness's fixture adds that the native takes did not have: the article source tab and the Repository Wiki tab of the first groups. Dropped from both sides. */
const FIXTURE_ONLY_TABS = ['article-source.ts', 'codebook · Repository Wiki']

/** The captured-source file name of the retained study the harness opens ({@link openRetainedStudy}). */
const RETAINED_CAPTURED_NAME = 'Captured-overview.mts'
/** The captured-source file name of the saved recording's study ({@link recordedReaderHarness}). */
const RECORDED_CAPTURED_NAME = 'Captured-theme.ts'

/** The refusal every Arrange and Restore of the chat-closed take answered with. */
const PENDING_REFUSAL =
  'A presentation change or reader close is pending. Read its state before another control.'

/**
 * Cuts one window out of a sanitized take.
 * @param fileName - The fixture's file name.
 * @param startLabel - The mark the window starts at.
 * @param endLabel - The mark that ends it, or `undefined` for the take's end.
 * @param capturedName - The file name the harness study's captured source slot has, replacing the take's `Captured-cards.tsx` (the retained study's slot is `Captured-overview.mts`, the saved recording's `Captured-theme.ts`); only that file name changes. `undefined` keeps the take's.
 * @returns The window.
 * @example takeWindow(
      CHAT_CLOSED_TAKE,
      'arrange',
      'restore',
      RETAINED_CAPTURED_NAME,
    )
 */
function takeWindow(
  fileName: string,
  startLabel: string,
  endLabel?: string,
  capturedName?: string,
): HostTraceWindow {
  const text = readFileSync(
    join(
      __dirname,
      '..',
      '..',
      'src',
      'tests',
      'fixtures',
      'host-traces',
      fileName,
    ),
    'utf8',
  )
  return hostTraceWindow(
    parseHostTrace(
      capturedName === undefined
        ? text
        : text.replaceAll('Captured-cards.tsx', capturedName),
    ),
    startLabel,
    endLabel,
  )
}

/**
 * Builds a harness whose fake Cursor replays `window`, with the Agent chat's editor part closed (an empty second group) the way the chat-closed take starts.
 * @param window - The window to replay.
 * @returns The harness, with the replay still bypassed; its `vscode.env.appName` reads the take header's `host`.
 */
async function chatClosedHarness(window: HostTraceWindow) {
  const harness = await workspaceHarness(false, false, undefined, {
    hostOrder: window.trace,
    hostOrderDelivery: 'with-operation',
  })
  // A setup step that throws must not leave the harness open for the next test.
  try {
    // The recorder wrote `vscode.env.appName` as the header's host, and the Study takes Cursor's own branches only under that name.
    harness.useHostAppName(window.trace.header.host)
    assert.equal(harness.editor.env.appName, 'Cursor')
    harness.hostOrder!.bypass(true)
    harness.useNativeLayout({ orientation: 1, groups: [{ size: 678 }] })
    harness.addSeparateEditorPart()
    // Chat closed: the editor part stays as an empty group.
    harness.leaveEmptyGroup(2)
    return harness
  } catch (error) {
    await harness.close()
    throw error
  }
}

/**
 * Builds the Study workspace the `arrange`, `restore` and `recording` marks start from: Application and captured source stacked in a narrow first column, the Study wide beside them, the Study group active, the chat part empty.
 * @param window - The window to replay.
 * @returns The harness with the replay switched on again.
 */
async function arrangedStudyHarness(window: HostTraceWindow) {
  const harness = await chatClosedHarness(window)
  try {
    await openRetainedStudy(harness)
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [
        { size: 220, groups: [{ size: 608 }, { size: 70 }] },
        { size: 1486 },
      ],
    })
    harness.hostOrder!.bypass(false)
    return harness
  } catch (error) {
    await harness.close()
    throw error
  }
}

/**
 * Builds the Study workspace of {@link arrangedStudyHarness} over a saved recording, so the Study pane's Recording has a recording to open; the recording's own setup runs while the replay is bypassed from the harness's creation.
 * @param window - The window to replay.
 * @returns The recorded harness with the replay switched on again; its `vscode.env.appName` reads the take header's `host`.
 */
async function recordedArrangedStudyHarness(window: HostTraceWindow) {
  const harness = await recordedReaderHarness(false, false, 1, undefined, {
    hostOrder: window.trace,
    hostOrderDelivery: 'with-operation',
    startBypassed: true,
  })
  try {
    harness.useHostAppName(window.trace.header.host)
    assert.equal(harness.editor.env.appName, 'Cursor')
    // The recording's own setup closed the reader; the take starts with the learner's one group and the chat part closed.
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 1, groups: [{ size: 678 }] })
    harness.addSeparateEditorPart()
    harness.leaveEmptyGroup(2)
    await harness.reader.open()
    harness.receive({
      type: 'history',
      revision: harness.reader.inspect().view!.revision,
      studyId: harness.studyId,
    })
    // The reader selects the study on the next turns of its own queue.
    await waitUntil(
      () =>
        harness.reader.inspect().view!.model.selection.studyId ===
          harness.studyId && !harness.reader.inspect().view!.loading,
      'the saved study selected in the reader',
      1_000,
    )
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 0,
      groups: [
        { size: 220, groups: [{ size: 608 }, { size: 70 }] },
        { size: 1486 },
      ],
    })
    return harness
  } catch (error) {
    await harness.close()
    throw error
  }
}

// Value: protects=Open Study Workspace and the first Arrange after it on the order Cursor 3.29.9 reported them with the Agent chat closed (the open-study window): the entry reserves its panes although the host's layout report recorded before its own answer arrives after the reader's layout command, and the groups, active group and layout end as the take's at the arrange mark; fails_when=the harness start state differs from the take at the open-study mark, the replay applies the stale recorded layout over the reader's layout command (the fake reverts to one group and Open throws "The editor could not reserve separate Codebook panes"), or the final role-normalized groups, active group or layout differ from the take's; why_new=Cycle 0094 task 12 (D11 windowed replay of the part 2 takes; the recorded layout no longer overrides the product's own layout command); seam=workspaceHarness hostOrder with-operation delivery, useNativeLayout, addSeparateEditorPart, the reader's open and arrange; no_claim=the refusal text of the first Arrange (the take showed the pending refusal, the fake answers with another sentence: the todo test below), Cursor's timing beyond the 2 s gap cap, the layout between two events (the fake's layout follows the layout recorded after each delivered event, so a layout read inside a window holds by construction)
test('Open Study Workspace and the first Arrange end in the groups and layout of the Cursor 3.29.9 take with the Agent chat closed', async () => {
  // Arrange: the take's state at its open-study mark, built with harness helpers while the replay is bypassed.
  const window = takeWindow(
    CHAT_CLOSED_TAKE,
    'open-study',
    'arrange',
    RETAINED_CAPTURED_NAME,
  )
  const harness = await chatClosedHarness(window)
  const replay = harness.hostOrder!
  try {
    replay.bypass(false)
    const options = { dropTabLabels: FIXTURE_ONLY_TABS }
    assert.deepEqual(
      replay.roleNormalizedState(options),
      roleNormalize(startSnapshot(window), options),
      'the harness state at the window start must equal the take at its open-study mark (fixture drift, not a product failure)',
    )

    // Act
    await harness.reader.open()
    await harness.reader.action('arrange')
    await replay.settled()
    await replay.deliverTrailing()
    const result = replay.windowResult(options)

    // Assert
    assert.deepEqual(result.fakeState, result.traceState)
    // Four model bursts find no covering run and five trace events (the host's own later reports) reach no burst. Since Cycle 0159 the fake's Arrange takes the Application's group, which the fake names active 1 ms after the placement's source show, for the editor's echo and completes, where it refused before; its last two bursts have no counterpart in the take, whose Arrange was refused as pending.
    assert.equal(result.unmatchedModelBursts, 4)
    assert.equal(result.unreachedTraceBursts, 5)
  } finally {
    await harness.close()
  }
})

// Value: protects=the pending refusal the take's first Arrange showed on Cursor 3.29.9 with the Agent chat closed; fails_when=the fake's first Arrange after Open is refused with another sentence than "A presentation change or reader close is pending. Read its state before another control."; why_new=Cycle 0094 task 12 (D11 windowed replay of the part 2 takes); seam=workspaceHarness hostOrder with-operation delivery, the reader's open and arrange; no_claim=the groups and layout (the test above), Cursor's timing
test(
  'the first Arrange of the chat-closed take is refused as pending',
  {
    todo: 'first divergence: the window now replays to the take\'s groups and layout (the test above), but the first Arrange confirms the layout (layoutConfirmed true, no reason) where the take showed "A presentation change or reader close is pending. Read its state before another control." (layoutConfirmed false). Before Cycle 0159 it refused with "Native pane, group or focus changed while presentation waited; the learner arrangement was preserved."; since then the Application\'s group, which the fake names active 1 ms after the placement\'s source show, is taken for the editor\'s echo',
  },
  async () => {
    // Arrange
    const window = takeWindow(
      CHAT_CLOSED_TAKE,
      'open-study',
      'arrange',
      RETAINED_CAPTURED_NAME,
    )
    const harness = await chatClosedHarness(window)
    const replay = harness.hostOrder!
    try {
      replay.bypass(false)

      // Act
      await harness.reader.open()
      await harness.reader.action('arrange')
      await replay.settled()
      await replay.deliverTrailing()

      // Assert
      assert.equal(harness.reader.presentationState().reason, PENDING_REFUSAL)
    } finally {
      await harness.close()
    }
  },
)

// Value: protects=Codebook: Arrange Study Workspace answering the pending refusal the chat-closed take showed while Cursor 3.29.9 still reported its group focus and layout flips; fails_when=the harness start state differs from the take at the arrange mark, the fake's final role-normalized state differs from the take's, a burst or event is left unaligned, or Arrange confirms the layout where the take was refused; why_new=Cycle 0094 task 12 (D11 windowed replay of the part 2 takes); seam=workspaceHarness hostOrder with-operation delivery, openRetainedStudy, the reader's arrange action; no_claim=Cursor's timing beyond the 2 s gap cap, the layout between two events, what left the presentation change pending (it began in the open-study window's Arrange, which does not replay)
test(
  'the marked Arrange of the chat-closed take is refused as pending and ends in the recorded window',
  {
    todo: 'first divergence: the start state equals the take at the arrange mark, but the take answered "A presentation change or reader close is pending" (left by the open-study window\'s Arrange, whose replay refuses with another sentence, see the todo above) while the fake confirms the layout (layoutConfirmed true, reason undefined). The final role-normalized state equals the take\'s; the counts reached are 4 unmatched model bursts and 2 unreached trace events',
  },
  async () => {
    // Arrange
    const window = takeWindow(
      CHAT_CLOSED_TAKE,
      'arrange',
      'restore',
      RETAINED_CAPTURED_NAME,
    )
    const harness = await arrangedStudyHarness(window)
    const replay = harness.hostOrder!
    try {
      const options = { dropTabLabels: FIXTURE_ONLY_TABS }
      assert.deepEqual(
        replay.roleNormalizedState(options),
        roleNormalize(startSnapshot(window), options),
        'the harness state at the window start must equal the take at its arrange mark (fixture drift, not a product failure)',
      )

      // Act
      await harness.reader.action('arrange')
      await replay.settled()
      await replay.deliverTrailing()
      const result = replay.windowResult(options)

      // Assert
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, 4)
      assert.equal(result.unreachedTraceBursts, 2)
      assert.equal(harness.reader.presentationState().reason, PENDING_REFUSAL)
    } finally {
      await harness.close()
    }
  },
)

// Value: protects=Restore answering the pending refusal the chat-closed take showed on Cursor 3.29.9; fails_when=the harness start state differs from the take at the restore mark, the fake's final role-normalized state differs from the take's, a burst or event is left unaligned, or Restore confirms the layout where the take was refused; why_new=Cycle 0094 task 12 (D11 windowed replay of the part 2 takes); seam=workspaceHarness hostOrder with-operation delivery, openRetainedStudy, the reader's arrange action with the restore value; no_claim=Cursor's timing beyond the 2 s gap cap, the layout between two events, what left the presentation change pending
test(
  'the marked Restore of the chat-closed take is refused as pending and ends in the recorded window',
  {
    todo: 'first divergence: as in the arrange window, the take answered "A presentation change or reader close is pending" and the fake answers with no refusal, because the pending change the take carried came from the open-study window\'s Arrange, which the fake refuses with another sentence (layoutConfirmed true, reason undefined, 4 unmatched model bursts, 2 unreached trace events)',
  },
  async () => {
    // Arrange
    const window = takeWindow(
      CHAT_CLOSED_TAKE,
      'restore',
      'recording',
      RETAINED_CAPTURED_NAME,
    )
    const harness = await arrangedStudyHarness(window)
    const replay = harness.hostOrder!
    try {
      const options = { dropTabLabels: FIXTURE_ONLY_TABS }
      assert.deepEqual(
        replay.roleNormalizedState(options),
        roleNormalize(startSnapshot(window), options),
        'the harness state at the window start must equal the take at its restore mark (fixture drift, not a product failure)',
      )

      // Act
      await harness.reader.action('arrange', true)
      await replay.settled()
      await replay.deliverTrailing()
      const result = replay.windowResult(options)

      // Assert
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, 4)
      assert.equal(result.unreachedTraceBursts, 2)
      assert.equal(harness.reader.presentationState().reason, PENDING_REFUSAL)
    } finally {
      await harness.close()
    }
  },
)

// Value: protects=Open Recording replacing the Study panes by the Recorded application beside the captured source on the order Cursor 3.29.9 reported it with the Agent chat closed; fails_when=the recording is refused, or the final role-normalized groups, active group or layout differ from the take's, or a burst or event is left unaligned; why_new=Cycle 0094 task 12 (D11 windowed replay of the part 2 takes); seam=workspaceHarness hostOrder with-operation delivery, openRetainedStudy, the reader's openRecording; no_claim=Cursor's timing beyond the 2 s gap cap, the layout between two events
test(
  'Open Recording closes the Study and shows the Recorded application beside the captured source in the order Cursor 3.29.9 reported it',
  {
    todo: 'first divergence: the start state is built (recordedReaderHarness, bypassed from its creation) and equals the take at the recording mark; seq 92 (groupsChanged closed the emptied Study group, groupIndex -1) now maps, and the replay then fails at seq 120 (tabsChanged closed "codebook · Application" in group 0 after Cursor had opened a second Application tab in the new group at seq 112) with trace-mapping-failed: the fake never had that tab there, because it keeps the empty unlocked Study group Cursor removed (the harness modelling gap of the VS Code open-study window)',
  },
  async () => {
    // Arrange
    const window = takeWindow(
      CHAT_CLOSED_TAKE,
      'recording',
      'reload-window',
      RECORDED_CAPTURED_NAME,
    )
    const harness = await recordedArrangedStudyHarness(window)
    const replay = harness.hostOrder!
    try {
      replay.bypass(false)
      const options = { dropTabLabels: FIXTURE_ONLY_TABS }
      assert.deepEqual(
        replay.roleNormalizedState(options),
        roleNormalize(startSnapshot(window), options),
        'the harness state at the window start must equal the take at its recording mark (fixture drift, not a product failure)',
      )

      // Act
      await harness.reader.openRecording(harness.studyId)
      // The recording opens its panes on the playback controller's own turns.
      await harness.controller.settle()
      await replay.settled()
      await replay.deliverTrailing()
      const result = replay.windowResult(options)

      // Assert
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, 0)
      assert.equal(result.unreachedTraceBursts, 0)
    } finally {
      await harness.close()
    }
  },
)

// Value: protects=the Study's editor groups staying empty after Reload Window with the Agent chat closed (the Study panes do not come back, by design since 0.2.73.1); fails_when=the harness start state (the Recorded application beside the captured source) differs from the take at the reload-window mark, or the post-reload groups differ from the take's; why_new=Cycle 0094 task 12 (D11 windowed replay of the part 2 takes); seam=hostTraceWindow at the reload event, the fake editor's leaveEmptyGroup; no_claim=the product's reload path (the post-reload groups are emptied by this test's own harness operations), the events of the reload itself (the recorder wrote none for the unrecorded interval), a reader that restores panes
test(
  "the window state the harness builds for Reload Window with the Agent chat closed equals the take's: Study panes closed, groups empty",
  {
    todo: "first divergence: the start state differs from the take at the reload-window mark in one tab. The take keeps the Study's captured source (Captured-cards.tsx) open beside the new Captured-source.mts, two captured-source tabs in the first group; the fake's Open Recording replaces the Study's slot, so its group holds one (recordedReaderHarness builds the Recorded application, the layout and the active group as the take has them). The window itself holds no event, because the reload event ends the segment",
  },
  async () => {
    // Arrange
    const window = takeWindow(
      CHAT_CLOSED_TAKE,
      'reload-window',
      undefined,
      RECORDED_CAPTURED_NAME,
    )
    const harness = await recordedArrangedStudyHarness(window)
    const replay = harness.hostOrder!
    try {
      // The take's state at the mark: the Recording open beside the captured source.
      await harness.reader.openRecording(harness.studyId)
      await harness.controller.settle()
      // The take's two columns stand at 339 px each at the mark.
      harness.changeEditorLayout({
        orientation: 1,
        groups: [{ size: 339 }, { size: 339 }],
      })
      replay.bypass(false)
      const options = { dropTabLabels: FIXTURE_ONLY_TABS }
      assert.deepEqual(
        replay.roleNormalizedState(options),
        roleNormalize(startSnapshot(window), options),
        'the harness state at the window start must equal the take at its reload-window mark (fixture drift, not a product failure)',
      )

      // Act: the editor restores the three main groups empty.
      for (const column of [1, 2, 3]) harness.leaveEmptyGroup(column)
      await replay.settled()
      await replay.deliverTrailing()
      const result = replay.windowResult(options)

      // Assert
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, 0)
      assert.equal(result.unreachedTraceBursts, 0)
    } finally {
      await harness.close()
    }
  },
)

// Value: protects=the Study's editor groups staying empty after Reload Window with the Study open beside the Agent chat (the Study panes do not come back, by design since 0.2.73.1, and the chat's group stays the active one); fails_when=the harness start state (Application, captured source, Study, chat) differs from the take at the reload-window mark, or the groups the editor restores after the reload differ from the take's; why_new=Cycle 0094 task 12 (D11 windowed replay of the part 2 takes); seam=hostTraceWindow at the reload event, openRetainedStudy, addSeparateEditorPart, leaveEmptyGroup, focusTab; no_claim=the product's own behavior at the reload (the window holds no event and the groups are emptied by the harness, so only the start state, the final state and the counts carry the evidence), the events of the reload itself (the recorder wrote none for the unrecorded interval), that a fresh reader opens nothing by itself (its own tests), Cursor's timing
test("the window state the harness builds for Reload Window with the Agent chat open equals the take's: Study groups empty, chat group active", async () => {
  // Arrange
  const window = takeWindow(CHAT_OPEN_TAKE, 'reload-window')
  const harness = await workspaceHarness(false, false, undefined, {
    hostOrder: window.trace,
    hostOrderDelivery: 'with-operation',
  })
  const replay = harness.hostOrder!
  try {
    harness.useHostAppName(window.trace.header.host)
    assert.equal(harness.editor.env.appName, 'Cursor')
    replay.bypass(true)
    harness.useNativeLayout({ orientation: 0, groups: [{}] })
    const chat = harness.addSeparateEditorPart()
    // The editor answers layout reads for the chat's own part while it is the active part, as the take's single 993 px group shows.
    harness.reportSeparatePartLayout({
      orientation: 1,
      groups: [{ size: 993 }],
    })
    await openRetainedStudy(harness)
    chat.focus()
    harness.changeEditorLayout({ orientation: 1, groups: [{ size: 993 }] })
    replay.bypass(false)
    const options = { dropTabLabels: FIXTURE_ONLY_TABS }
    assert.deepEqual(
      replay.roleNormalizedState(options),
      roleNormalize(startSnapshot(window), options),
      'the harness state at the window start must equal the take at its reload-window mark (fixture drift, not a product failure)',
    )

    // Act: the editor restores the three main groups empty and names the chat's group active.
    for (const column of [1, 2, 3]) harness.leaveEmptyGroup(column)
    chat.focusTab()
    await replay.settled()
    await replay.deliverTrailing()
    const result = replay.windowResult(options)

    // Assert
    assert.deepEqual(result.fakeState, result.traceState)
    // The window holds no event (the reload ends the segment), so the one burst of the fake's own emptied groups matches nothing.
    assert.equal(result.unmatchedModelBursts, 1)
    assert.equal(result.unreachedTraceBursts, 0)
  } finally {
    await harness.close()
  }
})
