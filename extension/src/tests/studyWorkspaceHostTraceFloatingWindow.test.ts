/**
 * Reads the six VS Code 1.149.0 takes of a replay beside a floating window of text editors (nextjs-dashboard, Codebook 0.2.156, recorded in the macOS Space on 2026-12-05; Cycle 0162, Issue 409 Task 2, defect N9).
 *
 * In every take the main window holds the Recorded application in its only group and the captured source stands in a floating window (View: Move Editor into New Window); with two floating groups the second holds the captured source again and `package.json` (the floating window was split). The marks name the step that starts next:
 * - `close-main-tab`: the learner closes only the main window's Recorded application tab. `outline-click`: a click on the Learning Outline item. `reload-saved-recording` (one take): Reload saved recording in Playback details.
 * - `close-all`: View: Close All Editor Groups, then `outline-click`.
 * `chat-closed` in a file name means the Chat view was not the selected one (in the one-group Close All take the secondary side bar was hidden); `chat-open` means it was shown.
 *
 * What the takes show, asserted below with their counts: the close of the Recorded application tab leaves column 1 empty and active with one tab event and no group event, whatever the floating window holds; beside two floating groups Codebook 0.2.156 then produced no editor event at all for the click and the reload (the failing state of N9: its retirement of the empty group asked for a close the editor never performs), while beside one floating group the click placed the Application again. View: Close All Editor Groups closes the floating window too and leaves one empty group, after which the click places the Application and the captured source again.
 *
 * These tests read the takes; they do not drive the Study. The window tests of `studyWorkspaceReplayReopenFloatingWindow.test.ts` drive it on a fake editor whose kept empty group and missing group event are the ones recorded here. The two replays of the `close-main-tab` window are skipped: the fake cannot build the takes' start state.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { recordedReaderHarness } from './studyWorkspaceHarness'
import {
  hostTraceWindow,
  parseHostTrace,
  roleNormalize,
  startSnapshot,
  type HostTraceWindow,
  type ParsedHostTrace,
  type TabGroupsSnapshot,
} from './utils/hostTraceReplay'

/**
 * Parses one committed take, read from the source tree because the compiled test runs from `dist`.
 * @param name - The fixture's file name.
 * @returns The parsed take.
 * @example takeTrace('vscode-close-application-tab-one-floating-group-chat-closed-vscode-1.149.0.jsonl').marks.length // => 2
 */
function takeTrace(name: string): ParsedHostTrace {
  return parseHostTrace(
    readFileSync(
      join(
        __dirname,
        '..',
        '..',
        'src',
        'tests',
        'fixtures',
        'host-traces',
        name,
      ),
      'utf8',
    ),
  )
}

/**
 * Lists a recorded state's groups in the order the editor listed them, each with its column, whether it is the active one and its tab labels.
 * @param snapshot - A `tabGroups` snapshot of a take.
 * @returns One entry per group; `undefined` when the take recorded no snapshot there.
 * @example groupsOf(window.start.snapshot) // => [{ column: 1, active: true, tabs: ['codebook · Recorded application'] }, …]
 */
function groupsOf(snapshot: TabGroupsSnapshot | undefined) {
  return snapshot?.groups.map((group) => ({
    column: group.viewColumn,
    active: group.isActive,
    tabs: group.tabs.map((tab) => tab.label),
  }))
}

/**
 * Counts a window's listener events by kind, so a test states how many tab and group events the editor sent in it.
 * @param window - A window of {@link hostTraceWindow}.
 * @returns The number of events per kind; a kind the window lacks is absent.
 * @example eventCounts(window) // => { tabsChanged: 1 }
 */
function eventCounts(window: HostTraceWindow): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const event of window.trace.segments.flatMap(
    (segment) => segment.events,
  ))
    counts[event.kind] = (counts[event.kind] ?? 0) + 1
  return counts
}

/** The two takes of the failing state: only the Recorded application tab closes beside two floating groups. */
const TWO_FLOATING_GROUP_TAKES = [
  {
    chat: 'not selected',
    name: 'vscode-close-application-tab-two-floating-groups-chat-closed-vscode-1.149.0.jsonl',
    // This take goes on to Reload saved recording, which the click's window ends at; the reload's own window runs to the take's end and holds no event.
    afterClick: 'reload-saved-recording',
    reloadEvents: {},
  },
  {
    chat: 'shown',
    name: 'vscode-close-application-tab-two-floating-groups-chat-open-vscode-1.149.0.jsonl',
    // This take ends after the click: it has no reload window.
    afterClick: undefined,
    reloadEvents: undefined,
  },
]

for (const take of TWO_FLOATING_GROUP_TAKES) {
  // Value: protects=the recorded order the N9 window tests' fake editor rests on: in VS Code 1.149.0 the close of only the main window's Recorded application tab beside a floating window of two groups is one tab event and no group event, column 1 stays, empty and active, a layout read answers one group, and the Learning Outline click that follows, and Reload saved recording after it in the take that goes on to it, produced no editor event with Codebook 0.2.156 (the failing state); fails_when=the committed take is replaced or edited so that it shows a removed group, another active group, a layout read of the floating window or any event after the click or after the reload, in which case the fake's kept empty group is no longer what the editor recorded; no_claim=the Study's own behavior (no Study runs here), other VS Code versions, and why the click produced no event (the panel's error text is in the private run notes, not in the take)
  test(`VS Code 1.149.0’s take of a closed Recorded application tab beside two floating groups keeps column 1 empty with one tab event and no event after the Learning Outline click, the Chat view ${take.chat}`, () => {
    // Arrange
    const trace = takeTrace(take.name)

    // Act
    const closeWindow = hostTraceWindow(
      trace,
      'close-main-tab',
      'outline-click',
    )
    const clickWindow = hostTraceWindow(trace, 'outline-click', take.afterClick)
    // The window from Reload saved recording to the take's end, in the take that has that mark.
    const reloadWindow = take.afterClick
      ? hostTraceWindow(trace, take.afterClick, undefined)
      : undefined

    // Assert
    assert.deepEqual(
      {
        host: `${trace.header.host} ${trace.header.hostVersion}`,
        start: groupsOf(closeWindow.start.snapshot),
        closeEvents: eventCounts(closeWindow),
        afterClose: groupsOf(closeWindow.trace.finalSnapshot),
        layoutAfterClose: closeWindow.trace.finalLayout,
        clickEvents: eventCounts(clickWindow),
        afterClick: groupsOf(clickWindow.trace.finalSnapshot),
        reloadEvents: reloadWindow && eventCounts(reloadWindow),
      },
      {
        host: 'Visual Studio Code 1.149.0',
        start: [
          {
            column: 1,
            active: true,
            tabs: ['codebook · Recorded application'],
          },
          { column: 2, active: false, tabs: ['Captured-source.mts'] },
          {
            column: 3,
            active: false,
            tabs: ['Captured-source.mts', 'package.json'],
          },
        ],
        closeEvents: { tabsChanged: 1 },
        afterClose: [
          { column: 1, active: true, tabs: [] },
          { column: 2, active: false, tabs: ['Captured-source.mts'] },
          {
            column: 3,
            active: false,
            tabs: ['Captured-source.mts', 'package.json'],
          },
        ],
        layoutAfterClose: { orientation: 1, groups: [{ size: 516 }] },
        clickEvents: {},
        afterClick: [
          { column: 1, active: true, tabs: [] },
          { column: 2, active: false, tabs: ['Captured-source.mts'] },
          {
            column: 3,
            active: false,
            tabs: ['Captured-source.mts', 'package.json'],
          },
        ],
        reloadEvents: take.reloadEvents,
      },
    )
  })

  // Value: protects=the fake editor's order against the take itself once the fake can build its start state: replayed from the close-main-tab mark, the window reaches the take's groups and tabs with the same counts (Cycle 0162 N9); fails_when=the fake's close of the Recorded application tab, or the Learning Outline click after it, changes groups or tabs in another order than VS Code 1.149.0 recorded; no_claim=while skipped, nothing: the start state cannot be built (named in the skip text), and the order is pinned only by the take-reading test above and the window tests of studyWorkspaceReplayReopenFloatingWindow.test.ts
  test(
    `the close of the Recorded application tab beside two floating groups replays in VS Code 1.149.0’s recorded order, the Chat view ${take.chat}`,
    {
      skip: 'the fake editor cannot hold the captured source in a floating window, nor one document in two floating groups (it has no View: Move Editor into New Window and no split of a floating window), so the state of the take at its close-main-tab mark cannot be built and the start-state equality fails (fixture drift, no product failure)',
    },
    async () => {
      // Arrange: the take's state at its close-main-tab mark, as near as the harness helpers build it while the replay is bypassed: a learner's draft of each name stands in the floating groups where the take holds the captured source and package.json.
      const window = hostTraceWindow(
        takeTrace(take.name),
        'close-main-tab',
        'outline-click',
      )
      const harness = await recordedReaderHarness(true, true, 1, undefined, {
        hostOrder: window.trace,
        hostOrderDelivery: 'with-operation',
        startBypassed: true,
      })
      try {
        const replay = harness.hostOrder!
        harness.useHostAppName(window.trace.header.host)
        await harness.reader.openRecording(harness.studyId)
        await harness.controller.settle()
        const tabs = harness.groups.flatMap((group) => group.tabs)
        const applicationTab = tabs.find(
            (tab) => tab.label === 'codebook · Recorded application',
          ),
          sourceTab = tabs.find((tab) => tab.label === 'Captured-source.mts')
        assert.ok(applicationTab)
        assert.ok(sourceTab)
        // The main window keeps the Application's group only, as after the source's move into the floating window: the source's tab closes and every other main group goes.
        harness.closeTabByHand(sourceTab)
        for (const group of harness.groups.filter(
          (candidate) => !candidate.tabs.includes(applicationTab),
        ))
          await harness.editor.window.tabGroups.close(group, true)
        harness.addFloatingEditorWindow(['Captured-source.mts', 'package.json'])
        replay.bypass(false)
        const options = { dropTabLabels: [] }
        assert.deepEqual(
          replay.roleNormalizedState(options),
          roleNormalize(startSnapshot(window), options),
          'the harness state at the window start must equal the take at its close-main-tab mark (fixture drift, not a product failure)',
        )

        // Act: the learner closes only the Recorded application tab.
        harness.closeTabByHand(applicationTab)
        await harness.controller.settle()
        await replay.settled()
        await replay.deliverTrailing()
        const result = replay.windowResult(options)

        // Assert: the fake ends in the take's state with every event of the window matched, and the Study shows no error.
        assert.deepEqual(result.fakeState, result.traceState)
        assert.equal(result.unmatchedModelBursts, 0)
        assert.equal(result.unreachedTraceBursts, 0)
        assert.deepEqual([...harness.reader.inspect().view!.errors], [])
      } finally {
        await harness.close()
      }
    },
  )
}

// Value: protects=the contrast the N9 fix rests on: beside one floating group VS Code 1.149.0 records the same close (one tab event, column 1 kept empty and active, a layout read of one group) and the Learning Outline click then places the Application again in column 1 with the captured source left in the floating window, so the only difference from the failing takes is the number of floating groups; fails_when=the committed take is replaced or edited so that the close differs from the two-group takes in more than the group count, or the click no longer ends with the Recorded application in column 1; no_claim=the Study's own behavior (no Study runs here), other VS Code versions and the 1,363 ms the presentation took (in the private run notes)
test('VS Code 1.149.0’s take of a closed Recorded application tab beside one floating group keeps column 1 empty and the Learning Outline click places the Application again', () => {
  // Arrange
  const trace = takeTrace(
    'vscode-close-application-tab-one-floating-group-chat-closed-vscode-1.149.0.jsonl',
  )

  // Act
  const closeWindow = hostTraceWindow(trace, 'close-main-tab', 'outline-click')
  const clickWindow = hostTraceWindow(trace, 'outline-click')

  // Assert
  assert.deepEqual(
    {
      closeEvents: eventCounts(closeWindow),
      afterClose: groupsOf(closeWindow.trace.finalSnapshot),
      layoutAfterClose: closeWindow.trace.finalLayout,
      clickEvents: eventCounts(clickWindow),
      afterClick: groupsOf(clickWindow.trace.finalSnapshot),
      layoutAfterClick: clickWindow.trace.finalLayout,
    },
    {
      closeEvents: { tabsChanged: 1 },
      afterClose: [
        { column: 1, active: true, tabs: [] },
        { column: 2, active: false, tabs: ['Captured-source.mts'] },
      ],
      layoutAfterClose: { orientation: 1, groups: [{ size: 516 }] },
      clickEvents: { groupsChanged: 5, tabsChanged: 3, selection: 1 },
      // The editor lists the new empty group first; the Application's group is the active one and the floating window's group moved to column 3.
      afterClick: [
        { column: 2, active: false, tabs: [] },
        {
          column: 1,
          active: true,
          tabs: ['codebook · Recorded application'],
        },
        { column: 3, active: false, tabs: ['Captured-source.mts'] },
      ],
      layoutAfterClick: {
        orientation: 1,
        groups: [{ size: 258 }, { size: 258 }],
      },
    },
  )
})

for (const take of [
  {
    shape: 'two floating groups, the Chat view not selected',
    name: 'vscode-close-all-editor-groups-two-floating-groups-chat-closed-vscode-1.149.0.jsonl',
    closeAllEvents: { tabsChanged: 4, visibleTextEditors: 2, groupsChanged: 3 },
  },
  {
    shape: 'two floating groups, the Chat view shown',
    name: 'vscode-close-all-editor-groups-two-floating-groups-chat-open-vscode-1.149.0.jsonl',
    closeAllEvents: { tabsChanged: 4, visibleTextEditors: 2, groupsChanged: 3 },
  },
  {
    shape: 'one floating group, the secondary side bar hidden',
    name: 'vscode-close-all-editor-groups-one-floating-group-chat-closed-vscode-1.149.0.jsonl',
    closeAllEvents: { tabsChanged: 2, visibleTextEditors: 1, groupsChanged: 1 },
  },
]) {
  // Value: protects=what View: Close All Editor Groups does beside a floating window in VS Code 1.149.0, which a fake editor must not contradict: the command closes the floating window's tabs and groups too and leaves the main editor's one group, empty and active, and the Learning Outline click then places the Recorded application in column 1 and the captured source in column 2 of a main editor of two groups (the route of N9's regression check, which never timed out natively); fails_when=the committed take is replaced or edited so that a floating group survives the command or the click ends without those two groups; no_claim=the Study's own behavior (no Study runs here), other VS Code versions, and the older window tests whose fake keeps the floating window's tab after the command (their cards say that the fake stands in for the command)
  test(`VS Code 1.149.0’s take of View: Close All Editor Groups beside a floating window closes the floating window too and the Learning Outline click places the replay again (${take.shape})`, () => {
    // Arrange
    const trace = takeTrace(take.name)

    // Act
    const closeAllWindow = hostTraceWindow(trace, 'close-all', 'outline-click')
    const clickWindow = hostTraceWindow(trace, 'outline-click')

    // Assert
    assert.deepEqual(
      {
        closeAllEvents: eventCounts(closeAllWindow),
        afterCloseAll: groupsOf(closeAllWindow.trace.finalSnapshot),
        afterClick: groupsOf(clickWindow.trace.finalSnapshot)?.map(
          ({ column, tabs }) => ({ column, tabs }),
        ),
        layoutAfterClick: clickWindow.trace.finalLayout,
      },
      {
        closeAllEvents: take.closeAllEvents,
        afterCloseAll: [{ column: 1, active: true, tabs: [] }],
        // The editor lists the group it opened for the source first.
        afterClick: [
          { column: 2, tabs: ['Captured-source.mts'] },
          { column: 1, tabs: ['codebook · Recorded application'] },
        ],
        layoutAfterClick: {
          orientation: 1,
          groups: [{ size: 258 }, { size: 258 }],
        },
      },
    )
  })
}
