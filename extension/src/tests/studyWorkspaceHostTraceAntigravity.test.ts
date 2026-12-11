/**
 * Replays the four host takes of Antigravity IDE 2.10.0 (VS Code base 1.107.0, `vscode.env.appName` `Antigravity IDE`, URI scheme `antigravity-ide`), recorded in the macOS Space on `nextjs-dashboard` with Codebook 0.2.160 (Cycle 0165, Issue 417, experiments E2-1 and E2-2).
 *
 * The product is Antigravity IDE 2.10.0; 1.107.0 is the VS Code base it is built on, which the recorder writes into each take's header as `hostVersion` and which the fixture file names keep. The takes cannot tell 2.10.0 from a later Antigravity release on the same base, so this header and the test names carry the product version, and an Antigravity update means recording the takes again.
 *
 * The takes:
 * - `live-first-presentation-chat-open`: a live run's Application opens beside the captured source while the Agent panel is open (marks `send-follow-up-live-run`, `open-study-workspace-as-agent-asked`).
 * - `live-first-presentation-chat-closed`: a full live run with its stops, the Agent panel closed right after the question (mark `send-question-then-close-agent`).
 * - `replay-library-reload-chat-closed`: a replay opened from the Codebook library, the Study's Recording tab, and a window reload, the Agent panel closed (marks `open-replay-from-library`, `press-study-recording-tab`; the third mark was lost, the recorder's `reload` event stands).
 * - `replay-library-reload-chat-open`: the same with the Agent panel open (marks `open-replay-from-library`, `reload-with-replay-open`).
 *
 * Antigravity's Agent panel is a view of the secondary side bar, not an editor group: no group of any take holds a tab of unknown input kind, which is how {@link roleNormalize} names Cursor's Agent chat group. The Study's layout code reads the editor through `editorHost` (`antigravity` for this scheme) and takes the VS Code path.
 *
 * Each window test builds the window's start state with harness helpers while the replay is bypassed, asserts it equals the take at the start mark, then replays the window with the `with-operation` delivery. A window the fake cannot follow is a `todo` that keeps its full intended body and names the first divergence the replay reports. As in the other host trace tests, the replay makes the fake follow each delivered event's recorded snapshot, so only the groups, the tabs, the layout and the two alignment counts are evidence.
 *
 * What the takes showed against the harness (asserted or named below; no product behavior is changed here):
 * - Open replay with two empty groups left by a reload: after the leftover group closed, the fake reports one more change of the sole remaining group, and the take has no `onDidChangeTabGroups` event there until the Application's tab had opened; VS Code 1.148.0's take of the same step has one (its seq 17). The `todo` of the first replay window.
 * - The Study pane's Recording: the host inserts a new first group for the Application and closes the old tab and group, as VS Code 1.145.2 did; the fake does not (the `todo` windows of the Recording).
 * - A live run's `Codebook: Open Study Workspace` has no Study pane in the take (the `todo` window of the live take).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { ANTIGRAVITY_URI_SCHEME } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { editorHost } from '../utils/editorHost'

import {
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import {
  hostTraceWindow,
  parseHostTrace,
  roleNormalize,
  startSnapshot,
  type HostStateRecord,
  type HostTraceWindow,
  type ParsedHostTrace,
} from './utils/hostTraceReplay'

/** The committed takes, in the folder of the host takes (the file names carry editor, scenario, Agent panel state and editor version). */
const LIVE_PANEL_OPEN =
  'antigravity-live-first-presentation-chat-open-antigravity-1.107.0.jsonl'
const LIVE_PANEL_CLOSED =
  'antigravity-live-first-presentation-chat-closed-antigravity-1.107.0.jsonl'
const REPLAY_PANEL_CLOSED =
  'antigravity-replay-library-reload-chat-closed-antigravity-1.107.0.jsonl'
const REPLAY_PANEL_OPEN =
  'antigravity-replay-library-reload-chat-open-antigravity-1.107.0.jsonl'

/** What the harness's fixture adds that the native takes did not have: the article source (the take's learner tab the recorder names `text`) and the Repository Wiki tab. Dropped from both sides. */
const OPTIONS = {
  dropTabLabels: ['article-source.ts', 'codebook · Repository Wiki', 'text'],
}

/** The captured source of the take's study, the file name the harness's study and recorded study do not have. */
const TAKE_CAPTURED_NAME = 'Captured-login-form.tsx'
/** The captured source tab of the harness's retained study. */
const HARNESS_CAPTURED_NAME = 'Captured-overview.mts'
/** The captured source tab of the harness's recorded study. */
const RECORDED_CAPTURED_NAME = 'Captured-theme.ts'

/** The harness a window test drives. */
type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** A mark the test places right before the event with this `seq`, over the snapshot recorded before it, as the recorder writes a mark: a step boundary the take's author did not type. */
interface PlacedMark {
  label: string
  beforeSeq: number
}

/**
 * Parses one committed take, read from the source tree because the compiled test runs from `dist`.
 *
 * Only the captured source's file name changes (in tab labels and document names alike) and marks the take lacks are added; the groups, tabs, orders and timing are the take's.
 * @param fileName - The fixture's file name.
 * @param options - `capturedName`: the file name the harness's study shows instead of the take's {@link TAKE_CAPTURED_NAME}; `marks`: the marks to place, each between the snapshot recorded before the event and the event.
 * @returns The parsed take.
 * @example takeTrace(REPLAY_PANEL_OPEN, { capturedName: HARNESS_CAPTURED_NAME, marks: [{ label: 'recording', beforeSeq: 48 }] })
 */
function takeTrace(
  fileName: string,
  options: {
    capturedName?: string
    marks?: readonly PlacedMark[]
  } = {},
): ParsedHostTrace {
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
  ).replaceAll(TAKE_CAPTURED_NAME, options.capturedName ?? TAKE_CAPTURED_NAME)
  const lines: string[] = []
  let snapshotBefore: { data?: unknown } | undefined
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const record = JSON.parse(line) as {
      seq?: number
      tMs?: number
      kind?: string
      data?: unknown
    }
    const placed = options.marks?.find((mark) => mark.beforeSeq === record.seq)
    // The placed mark stands right before the event, followed by the snapshot recorded before it; both take seq values between the two recorded ones, which the parser needs to keep growing.
    if (placed && record.seq !== undefined && snapshotBefore)
      lines.push(
        JSON.stringify({
          seq: record.seq - 0.5,
          tMs: record.tMs,
          kind: 'mark',
          data: { label: placed.label },
        }),
        JSON.stringify({
          seq: record.seq - 0.25,
          tMs: record.tMs,
          kind: 'tabGroups',
          data: snapshotBefore.data,
        }),
      )
    if (record.kind === 'tabGroups') snapshotBefore = record
    lines.push(line)
  }
  return parseHostTrace(`${lines.join('\n')}\n`)
}

/**
 * Makes the harness over one window of a take, with the replay in the `with-operation` delivery and bypassed, standing in as Antigravity IDE: the application name and the URI scheme the take's editor reports.
 * @param window - The window to replay.
 * @returns The harness, ready for its start state to be built; its `vscode.env.appName` reads the take header's `host`.
 */
async function harnessForWindow(window: HostTraceWindow): Promise<Harness> {
  const harness = await workspaceHarness(false, false, undefined, {
    hostOrder: window.trace,
    hostOrderDelivery: 'with-operation',
  })
  harness.useHostAppName(window.trace.header.host)
  // Antigravity IDE is told from VS Code by its URI scheme alone.
  harness.useHostUriScheme(ANTIGRAVITY_URI_SCHEME)
  harness.hostOrder!.bypass(true)
  return harness
}

/**
 * Makes the harness over one window of a take with a saved recording, with the replay in the `with-operation` delivery and bypassed from the start so the recording's own setup consumes no trace event; the Study is closed and the window has one empty group.
 * @param window - The window to replay.
 * @returns The recorded harness, standing in as Antigravity IDE, its replay bypassed and its Study not yet open.
 */
async function recordedHarnessForWindow(window: HostTraceWindow) {
  const harness = await recordedReaderHarness(false, false, 1, undefined, {
    hostOrder: window.trace,
    hostOrderDelivery: 'with-operation',
    startBypassed: true,
  })
  harness.useHostAppName(window.trace.header.host)
  harness.useHostUriScheme(ANTIGRAVITY_URI_SCHEME)
  // The recording's own setup closed the reader; the take starts with the window's one group.
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 1, groups: [{ size: 583 }] })
  return harness
}

/**
 * Opens the Study Workspace over the recorded harness's saved study, as the take's Open replay did, and waits for the reader to select it.
 * @param harness - The recorded harness, its replay bypassed.
 */
async function openRecordedStudy(
  harness: Awaited<ReturnType<typeof recordedHarnessForWindow>>,
): Promise<void> {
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
}

/**
 * Asserts the harness's state equals the take's at the window's start, in the editor the take was recorded in.
 * @param harness - The harness with its replay switched on.
 * @param start - The recorded state at the start mark.
 * @param markLabel - The mark's name, for the failure message.
 */
function assertStartState(
  harness: Harness,
  start: HostStateRecord,
  markLabel: string,
): void {
  assert.equal(harness.editor.env.appName, 'Antigravity IDE')
  assert.equal(editorHost(harness.editor.env), 'antigravity')
  assert.deepEqual(
    harness.hostOrder!.roleNormalizedState(OPTIONS),
    roleNormalize(start, OPTIONS),
    `the harness state at the window start must equal the take at its ${markLabel} mark (fixture drift, not a product failure)`,
  )
}

/** Reads the refusal lines the Study pane shows: its error rows and its status reason. */
function shownRefusals(harness: Harness): string {
  return [
    ...harness.reader.inspect().view!.errors,
    harness.reader.presentationState().reason ?? '',
  ]
    .join('\n')
    .trim()
}

// Value: protects=a learner who opens a replay from the Codebook library in Antigravity IDE 2.10.0 (VS Code 1.107.0), with the Agent panel closed, while the window holds one group with a Wiki article's tabs: the Application opens in that group, two groups open beside it, and the Study opens in the third with the captured source in the second, in the order the host reported them and with the Study group active, as the take ended, and the Repository Wiki and the learner's source tab stay in the Application's group, as the take shows them after the open; fails_when=the harness state at the open's start differs from the take's, the open is refused or times out, the role-normalized end state differs from the take's (another group count, another tab in a group, another layout share, another active group), the open closes or moves the Repository Wiki's tab or the learner's source tab (the role-normalized comparison drops both, so only the fake editor's own tabs read after the open hold them; Cycle 0165 ship review pass 1, Codex outside voice 4), a burst or trace event the counts name stays unaligned, or the Study pane shows a refusal; seam=workspaceHarness hostOrder (with-operation), the reader's open (the Open Study Workspace the library's Open replay ends in), one native group, addForeignWebviewTab for the Repository Wiki's tab in front of it; no_claim=the Wiki article's own steps before it (the take's first 15 s and its source tab, seq 6 to 38, are outside this window), the Repository Wiki reader's own panel (the tab stands in for it, owned by no reader of the harness), the recorded replay's playback, the editor's own placement of a webview, Antigravity's Agent panel (closed in this take, not an editor group), which editor identity the layout code reads (a mutant that reads Antigravity as Cursor stays green here; studyWorkspaceEntrySummaryMove.test.ts pins that), later Antigravity versions, other editors
test('Open replay from the library in Antigravity IDE 2.10.0 (VS Code 1.107.0) with the Agent panel closed opens the Application, the captured source and the Study in three groups, with the Study group active, as the take did', async () => {
  // Arrange
  const window = hostTraceWindow(
    takeTrace(REPLAY_PANEL_CLOSED, {
      capturedName: HARNESS_CAPTURED_NAME,
      // The take's mark `open-replay-from-library` stands 15 s before the Wiki article's source opened (seq 6 to 38) and 50 s before the replay's open: this window starts right before the Application's tab opens (seq 40).
      marks: [{ label: 'replay-opens', beforeSeq: 40 }],
    }),
    'replay-opens',
    'press-study-recording-tab',
  )
  const harness = await harnessForWindow(window)
  const replay = harness.hostOrder!
  try {
    // The window has one group, 583 px wide, holding the Wiki article and its source tab. The fake's one-group layout holds the source tab alone (it places its Repository Wiki tab in a second group only), so the Wiki's tab is added in front of that group, as the take shows it (seq 39): a webview tab under the main-thread view type whose panel the Study reader does not own, as the Wiki reader's panel is not the Study reader's.
    harness.useNativeLayout({ orientation: 1, groups: [{ size: 583 }] })
    harness.addForeignWebviewTab(
      'codebook.repositoryWiki',
      'codebook · Repository Wiki',
      1,
    )
    replay.bypass(false)
    assertStartState(harness, startSnapshot(window), 'replay-opens')

    // Act
    await harness.reader.open()
    await replay.settled()
    // Read before the rest of the take comes, which sets the fake to the take's own end.
    const arrangedGroups = replay.roleNormalizedState(OPTIONS).groups
    // The two tabs the role-normalized comparison drops, read by their labels in each group of the fake editor.
    const learnerTabsByGroup = harness.groups.map((group) =>
      group.tabs
        .map((tab) => tab.label)
        .filter((label) =>
          ['article-source.ts', 'codebook · Repository Wiki'].includes(label),
        ),
    )
    await replay.deliverTrailing()
    const result = replay.windowResult(OPTIONS)

    // Assert
    // The window holds the 14 host events the take recorded between the Application's tab and the Study's activation: one event gone from the take changes what is replayed (a replay of the others can still end in the same state).
    assert.equal(window.trace.segments[0]!.events.length, 14)
    assert.deepEqual(arrangedGroups, [
      { tabs: ['application'], frontTab: 'application', isActive: false },
      {
        tabs: ['captured-source'],
        frontTab: 'captured-source',
        isActive: false,
      },
      { tabs: ['study'], frontTab: 'study', isActive: true },
    ])
    // The open closed neither the learner's source tab (the take's `text`) nor the Repository Wiki's: both stay in the Application's group, the first, where the take shows them beside the Application after the open (seq 71); their order is the fake's, the order they were opened in.
    assert.deepEqual(learnerTabsByGroup, [
      ['article-source.ts', 'codebook · Repository Wiki'],
      [],
      [],
    ])
    assert.deepEqual(result.fakeState, result.traceState)
    // Every report of the fake editor matched one of the take's.
    assert.equal(result.unmatchedModelBursts, 0)
    // The take's last two reports, the captured source's selection (seq 68) and the Study's group named changed, the active one (seq 70), come after the fake's last.
    assert.equal(result.unreachedTraceBursts, 2)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(shownRefusals(harness), '')
  } finally {
    await harness.close()
  }
})

// Value: protects=a learner who opens a replay from the Codebook library in Antigravity IDE 2.10.0 (VS Code 1.107.0), with the Agent panel open, in a window a reload left with two empty groups: the entry takes the first group, closes the leftover, opens the Application and arranges the Study as the take did; fails_when=the harness state at the open's start differs from the take's, the open is refused or times out, or the end state or a count differs from the take's; seam=workspaceHarness hostOrder (with-operation), the reader's open, leaveEmptyLockedGroup and leaveEmptyGroup for the groups the reload restored; no_claim=the Agent panel (a side bar view, not an editor group), the editor's placement of a webview, later Antigravity versions
test(
  'Open replay from the library in Antigravity IDE 2.10.0 (VS Code 1.107.0) with the Agent panel open, in a window a reload left with two empty groups, arranges the Study as the take did',
  {
    todo: "first divergence: the fake's second burst of the entry, a groupsChanged naming column 1 after the leftover group closed (most likely the entry's focus of the group that is already the only one active), finds no event in the take until seq 16, which comes after the Application's tab opened (seq 12), so the replay delivers seq 12 to 16 at once, the fake shows the Application's tab before the entry's own open, and the open's grid read refuses with \"Native pane, group or focus changed while presentation waited\" (failed placement check: groups). Antigravity IDE 2.10.0 (VS Code 1.107.0) sent no onDidChangeTabGroups there; VS Code 1.148.0's take of the same step has one (its seq 17), and the fake follows that order",
  },
  async () => {
    // Arrange
    const window = hostTraceWindow(
      takeTrace(REPLAY_PANEL_OPEN, {
        capturedName: HARNESS_CAPTURED_NAME,
        // The Study's Recording press (seq 48 on) is the next window's.
        marks: [{ label: 'recording', beforeSeq: 48 }],
      }),
      'open-replay-from-library',
      'recording',
    )
    const harness = await harnessForWindow(window)
    const replay = harness.hostOrder!
    try {
      // A reload with a replay open left both groups empty, the Application's locked, and a record that names both.
      const layout = { orientation: 1, groups: [{ size: 292 }, { size: 291 }] }
      harness.useNativeLayout(layout)
      harness.applicationGroupMarkers.set('codebook.applicationGroup.v1', {
        version: 2,
        writer: 'the window before the reload',
        columns: [1, 2],
        groupCount: 2,
        layout,
      })
      harness.leaveEmptyLockedGroup(1)
      harness.leaveEmptyGroup(2)
      harness.activateEditorGroup(2)
      replay.bypass(false)
      assertStartState(
        harness,
        startSnapshot(window),
        'open-replay-from-library',
      )

      // Act
      await harness.reader.open()
      await replay.settled()
      await replay.deliverTrailing()
      const result = replay.windowResult(OPTIONS)

      // Assert
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, 0)
      assert.equal(result.unreachedTraceBursts, 0)
      assert.equal(shownRefusals(harness), '')
    } finally {
      await harness.close()
    }
  },
)

// Value: protects=the Study pane's Recording tab in Antigravity IDE 2.10.0 (VS Code 1.107.0) with the Agent panel closed: the Study's group closes, and the recording's source opens in the group of the study's captured source, so that group holds both captured files, while the Application becomes the Recorded application; fails_when=the harness state at the press differs from the take's, the open of the recording is refused or times out, the end state differs from the take's (a third empty group left standing, one captured tab where the take has two, another layout share), or a burst or trace event stays unaligned; seam=recordedReaderHarness with hostOrder (with-operation, started bypassed), the reader's openRecording; no_claim=the replay's playback, the learner's seeks after it (seq 108 on), the editor's own placement of a webview
test(
  'the Study pane Recording in Antigravity IDE 2.10.0 (VS Code 1.107.0) with the Agent panel closed closes the Study group and opens the recorded source beside the study captured source, as the take did',
  {
    todo: "first divergence at the window's end: the fake keeps the Study's emptied third group (the take's host closed it, seq 86 groupsChanged closed -1) and holds one captured-source tab in the second group where the take holds two (the study's Captured file and the recording's Captured-source.mts, seq 92 to 96), and its layout stays three columns of 0.25, 0.25 and 0.5 where the take has two of 0.5; the replay itself runs through the window (1 unmatched burst, no unreached event), where the VS Code 1.145.2 Recording window stops earlier with trace-mapping-failed",
  },
  async () => {
    // Arrange
    const window = hostTraceWindow(
      takeTrace(REPLAY_PANEL_CLOSED, {
        capturedName: RECORDED_CAPTURED_NAME,
        // The learner's seeks of the replay (seq 108 on) are not the press.
        marks: [{ label: 'recording-opened', beforeSeq: 108 }],
      }),
      'press-study-recording-tab',
      'recording-opened',
    )
    const harness = await recordedHarnessForWindow(window)
    const replay = harness.hostOrder!
    try {
      await openRecordedStudy(harness)
      replay.bypass(false)
      assertStartState(
        harness,
        startSnapshot(window),
        'press-study-recording-tab',
      )

      // Act
      await harness.reader.openRecording(harness.studyId)
      // The recording opens its panes on the playback controller's own turns.
      await harness.controller.settle()
      await replay.settled()
      await replay.deliverTrailing()
      const result = replay.windowResult(OPTIONS)

      // Assert
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, 0)
      assert.equal(result.unreachedTraceBursts, 0)
      assert.equal(shownRefusals(harness), '')
    } finally {
      await harness.close()
    }
  },
)

// Value: protects=the Study pane's Recording tab in Antigravity IDE 2.10.0 (VS Code 1.107.0) with the Agent panel open, right after the replay opened from the library: the Application moves into a new first group and becomes the Recorded application, the old tab and group close and the recording's source opens beside the captured source; fails_when=the harness state at the press differs from the take's, the open of the recording is refused, or the replay cannot follow the host's order (the fake never inserts the new first group); seam=recordedReaderHarness with hostOrder (with-operation, started bypassed), the reader's openRecording; no_claim=the replay's playback, the editor's own placement of a webview
test(
  'the Study pane Recording in Antigravity IDE 2.10.0 (VS Code 1.107.0) with the Agent panel open moves the Application into a new first group and opens the recorded source, as the take did',
  {
    todo: "first divergence: the replay fails with trace-mapping-failed at seq 84 (tabsChanged closed the Application's tab in its old group), because the fake's matched burst for the captured source's reveal covers seq 100 and so delivers seq 54 to 100 at once while the fake never inserted the new first group the host did (seq 62, groupsChanged opened with viewColumn 1) and never opened the Application there (seq 76); the same divergence as the Recording window of the VS Code 1.145.2 take",
  },
  async () => {
    // Arrange
    const window = hostTraceWindow(
      takeTrace(REPLAY_PANEL_OPEN, {
        capturedName: RECORDED_CAPTURED_NAME,
        // The Study's Recording press has no mark of its own: it stands right before the host's first event of it, 12 s after the open's last (seq 48).
        marks: [{ label: 'recording', beforeSeq: 48 }],
      }),
      'recording',
      'reload-with-replay-open',
    )
    const harness = await recordedHarnessForWindow(window)
    const replay = harness.hostOrder!
    try {
      await openRecordedStudy(harness)
      replay.bypass(false)
      assertStartState(harness, startSnapshot(window), 'recording')

      // Act
      await harness.reader.openRecording(harness.studyId)
      // The recording opens its panes on the playback controller's own turns.
      await harness.controller.settle()
      await replay.settled()
      await replay.deliverTrailing()
      const result = replay.windowResult(OPTIONS)

      // Assert
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, 0)
      assert.equal(result.unreachedTraceBursts, 0)
      assert.equal(shownRefusals(harness), '')
    } finally {
      await harness.close()
    }
  },
)

/**
 * Cuts the Reload Window step of a take as a window of its own: the events after the mark in its segment (none, the recorder wrote the `reload` event right after the last), then every event of the segments after the reload.
 * @param trace - The parsed take.
 * @param label - The mark the reload follows.
 * @returns The window.
 * @example reloadWindow(takeTrace(REPLAY_PANEL_OPEN), 'reload-with-replay-open')
 */
function reloadWindow(trace: ParsedHostTrace, label: string): HostTraceWindow {
  return hostTraceWindow(trace, label)
}

/**
 * Replays a Reload Window over a harness that holds the take's recorded replay: the reload empties both groups and keeps no pane, and the captured sources, virtual documents no serializer restores, are not reopened.
 * @param harness - The recorded harness whose replay is switched on.
 * @param window - The reload window of the take.
 * @returns The replay's alignment counts and role-normalized states, after the host's own reports have come.
 */
async function replayReload(
  harness: Awaited<ReturnType<typeof recordedHarnessForWindow>>,
  window: HostTraceWindow,
) {
  const replay = harness.hostOrder!
  await replay.runSegments(
    [async (): Promise<void> => {}, async (): Promise<void> => {}],
    async (): Promise<void> => {
      // Both groups come back empty and unnamed by a pane; the captured sources are not reopened.
      harness.leaveEmptyGroup(1)
      harness.leaveEmptyGroup(2)
      const capturedTabs = harness.groups
        .flatMap((group) => group.tabs)
        .filter((tab) => tab.label.startsWith('Captured-'))
      await harness.editor.window.tabGroups.close(capturedTabs, true)
    },
  )
  // The host's own reports after the reload are unsolicited: the fake delivers those no burst reached.
  await replay.deliverTrailing()
  assert.equal(window.trace.segments.length, 2)
  return replay.windowResult(OPTIONS)
}

// Value: protects=Developer: Reload Window in Antigravity IDE 2.10.0 (VS Code 1.107.0) with a replay open and the Agent panel open: both groups come back empty, no Codebook pane is restored, and the take's end state is the window the reload leaves for the next Open replay; fails_when=the harness state at the reload's start differs from the take's (the Recorded application in column 1, the study's and the recording's captured files in column 2), the segment after the reload is matched against the one before, the end state differs from the take's, or an event stays unaligned; seam=recordedReaderHarness hostOrder (started bypassed), openRecording, restoreLeftoverCapturedSource for the study's captured tab the recording leaves beside the recording's, HostOrderInterposer.runSegments, leaveEmptyGroup and the close of the captured sources for what the reload leaves; no_claim=the product's reload path (the state after the reload is built by this test's own harness operations), the unrecorded 33 s of the reload itself, what the Study offers after the reload (the take stops there; the host reported no listener event of its own after the reload)
test("the window state the harness builds for Reload Window with a replay open in Antigravity IDE 2.10.0 (VS Code 1.107.0) with the Agent panel open equals the take's: two empty groups, no Codebook pane", async () => {
  // Arrange
  const window = reloadWindow(
    takeTrace(REPLAY_PANEL_OPEN, { capturedName: RECORDED_CAPTURED_NAME }),
    'reload-with-replay-open',
  )
  const harness = await recordedHarnessForWindow(window)
  const replay = harness.hostOrder!
  try {
    await openRecordedStudy(harness)
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    // The recording's source opened beside the study's captured source, which stays in the group.
    harness.restoreLeftoverCapturedSource({
      column: 2,
      active: false,
      file: RECORDED_CAPTURED_NAME,
    })
    // The 0.2.160 take recorded the replay in the earlier vertical split; align the bypassed start state with the reload mark without touching the committed fixture.
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 1,
      groups: [{ size: 0.5 }, { size: 0.5 }],
    })
    // The take left the captured source's group active.
    harness.activateEditorGroup(2)
    replay.bypass(false)
    assertStartState(harness, startSnapshot(window), 'reload-with-replay-open')

    // Act
    const result = await replayReload(harness, window)

    // Assert
    assert.deepEqual(result.fakeState, result.traceState)
    // The reload step runs before the second segment begins, so the one burst of the fake's own emptied groups matches no event of the first segment (which holds none after the mark).
    assert.equal(result.unmatchedModelBursts, 1)
    assert.equal(result.unreachedTraceBursts, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=Developer: Reload Window in Antigravity IDE 2.10.0 (VS Code 1.107.0) with a replay open and the Agent panel closed: the window the reload leaves is two empty groups and no Codebook pane, whatever the Wiki article's tabs and the replay's panes held before; fails_when=the harness state at the reload's start differs from the take's (the Recorded application in column 1, the recording's source in column 2), the segment after the reload is matched against the one before, the end state differs from the take's, or an event stays unaligned; seam=recordedReaderHarness hostOrder (started bypassed), openRecording, HostOrderInterposer.runSegments, leaveEmptyGroup and the close of the captured sources for what the reload leaves; no_claim=the product's reload path (the state after the reload is built by this test's own harness operations), the unrecorded 50 s of the reload itself, the learner's seeks before it (seq 108 to 180), what the Study offers after the reload (the take stops there; the host reported no listener event of its own after the reload)
test("the window state the harness builds for Reload Window with a replay open in Antigravity IDE 2.10.0 (VS Code 1.107.0) with the Agent panel closed equals the take's: two empty groups, no Codebook pane", async () => {
  // Arrange
  const window = reloadWindow(
    takeTrace(REPLAY_PANEL_CLOSED, {
      capturedName: RECORDED_CAPTURED_NAME,
      // The take lost the mark of this step: it stands right before the recorder's `reload` event.
      marks: [{ label: 'reload-with-replay-open', beforeSeq: 182 }],
    }),
    'reload-with-replay-open',
  )
  const harness = await recordedHarnessForWindow(window)
  const replay = harness.hostOrder!
  try {
    await openRecordedStudy(harness)
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    // The 0.2.160 take recorded the replay in the earlier vertical split; align the bypassed start state with the reload mark without touching the committed fixture.
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 1,
      groups: [{ size: 0.5 }, { size: 0.5 }],
    })
    // The study's captured source tab closed before the reload (seq 142; the take does not say what closed it): one captured tab, the recording's, stays in column 2, which is what the recording alone leaves in the fake.
    harness.activateEditorGroup(2)
    replay.bypass(false)
    assertStartState(harness, startSnapshot(window), 'reload-with-replay-open')

    // Act
    const result = await replayReload(harness, window)

    // Assert
    assert.deepEqual(result.fakeState, result.traceState)
    assert.equal(result.unmatchedModelBursts, 1)
    assert.equal(result.unreachedTraceBursts, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a live run's first presentation in Antigravity IDE 2.10.0 (VS Code 1.107.0) with the Agent panel open: Codebook: Open Study Workspace, run while the first group is empty and a live run's captured source stands in the second, puts the Application in a new first group, beside the learner's empty group and the captured source, in three equal columns, with no Study pane; fails_when=the harness state at the open's start differs from the take's, the open is refused, or the end state or a count differs from the take's (the fake opens the retained study's Study pane in a third group instead); seam=workspaceHarness hostOrder (with-operation), restoreLeftoverCapturedSource for the captured source of the live run, the reader's open; no_claim=a live run's own stops (the take's seq 64 on, which the fake run does not reveal), the agent's MCP calls (the reader's open stands for the entry the learner ran when the agent asked), the Agent panel (a side bar view, not an editor group), later Antigravity versions
test(
  "Codebook: Open Study Workspace beside a live run's captured source in Antigravity IDE 2.10.0 (VS Code 1.107.0) with the Agent panel open puts the Application in a new first group with no Study pane, as the take did",
  {
    todo: "first divergence: the fake's open closes the leftover Captured-login-form.tsx, shows the retained study's own captured source (Captured-overview.mts) in the second group and opens a Study pane in a third, where the take (no Study pane at any point) opened the Application in a new first group (seq 26, groupsChanged opened with viewColumn 1) and kept the run's Captured-login-form.tsx in the third column; the replay therefore fails with trace-mapping-failed at seq 50 (tabsChanged names Captured-login-form.tsx, a tab the fake no longer has). Whether the take's open ran with no study to show, or in the live Study layout the agent's refused restore had named (the run log's PRESENTATION_UNAVAILABLE), is not recorded in the take",
  },
  async () => {
    // Arrange
    const window = hostTraceWindow(
      takeTrace(LIVE_PANEL_OPEN, {
        // The run the agent started after the learner's open (seq 64 on) is not part of this window.
        marks: [{ label: 'run-starts', beforeSeq: 64 }],
      }),
      'open-study-workspace-as-agent-asked',
      'run-starts',
    )
    const harness = await harnessForWindow(window)
    const replay = harness.hostOrder!
    try {
      // After View: Close All Editors and the agent's Return to current pause: the first group is empty and active, the live run's captured source stands in the second.
      harness.useNativeLayout({
        orientation: 1,
        groups: [{ size: 291 }, { size: 292 }],
      })
      harness.restoreLeftoverCapturedSource({ column: 2 })
      harness.activateEditorGroup(1)
      replay.bypass(false)
      assertStartState(
        harness,
        startSnapshot(window),
        'open-study-workspace-as-agent-asked',
      )

      // Act
      await harness.reader.open()
      await replay.settled()
      await replay.deliverTrailing()
      const result = replay.windowResult(OPTIONS)

      // Assert
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, 0)
      assert.equal(result.unreachedTraceBursts, 0)
      assert.equal(shownRefusals(harness), '')
    } finally {
      await harness.close()
    }
  },
)

/** The four takes with what their parse holds: the header's editor, how many listener events each of its segments carries, and the marks in order. */
const TAKES = [
  {
    fileName: LIVE_PANEL_OPEN,
    eventsPerSegment: [66],
    marks: ['send-follow-up-live-run', 'open-study-workspace-as-agent-asked'],
  },
  {
    fileName: LIVE_PANEL_CLOSED,
    eventsPerSegment: [74],
    marks: ['send-question-then-close-agent'],
  },
  // The segment after the recorder's `reload` event holds snapshots and layouts only: the host reported no listener event of its own after the reload.
  {
    fileName: REPLAY_PANEL_CLOSED,
    eventsPerSegment: [58, 0],
    marks: ['open-replay-from-library', 'press-study-recording-tab'],
  },
  {
    fileName: REPLAY_PANEL_OPEN,
    eventsPerSegment: [45, 0],
    marks: ['open-replay-from-library', 'reload-with-replay-open'],
  },
] as const

for (const take of TAKES)
  // Value: protects=the native facts the Antigravity window tests rest on: each committed take names Antigravity IDE on the VS Code 1.107.0 base (the take's header holds the host name and that base as its version; the product version of the recording, 2.10.0, is the file header's word, because the recorder keeps none), Codebook's editor identity answers `antigravity` for that name and the scheme `antigravity-ide`, the take's events and marks are the ones recorded, and no group of any recorded state is the Agent panel's (a tab of unknown input kind, which {@link roleNormalize} reads as Cursor's Agent chat group); fails_when=a committed take changes (an event dropped or added, a mark lost), or a state holds a chat group, so the Study's layout code would count a chat group in Antigravity; seam=parseHostTrace, hostTraceWindow and roleNormalize over the committed file; no_claim=what Codebook does with the take (the window tests), later Antigravity versions, other editors
  test(`the committed take ${take.fileName} holds the recorded events and marks, names Antigravity IDE on the VS Code 1.107.0 base, and shows no Agent panel group`, () => {
    // Arrange
    const trace = takeTrace(take.fileName)

    // Act: every recorded state, at the marks and after each listener event.
    const states = [
      ...trace.marks.flatMap((mark) => (mark.snapshot ? [mark.snapshot] : [])),
      ...trace.segments.flatMap((segment) =>
        segment.events.flatMap((event) =>
          event.snapshot ? [event.snapshot] : [],
        ),
      ),
    ]
    const chatTabsSeen = states
      .flatMap((snapshot) => snapshot.groups)
      .flatMap((group) => group.tabs)
      .filter((tab) => tab.input.kind === 'unknown').length

    // Assert
    assert.deepEqual(
      {
        host: `${trace.header.host} ${trace.header.hostVersion}`,
        editor: editorHost({
          appName: trace.header.host,
          uriScheme: ANTIGRAVITY_URI_SCHEME,
        }),
        eventsPerSegment: trace.segments.map(
          (segment) => segment.events.length,
        ),
        marks: trace.marks.map((mark) => mark.label),
        chatTabsSeen,
      },
      {
        // The take's header names the host and the VS Code base as its version; it holds no product version (the recording was made in Antigravity IDE 2.10.0).
        host: 'Antigravity IDE 1.107.0',
        editor: 'antigravity',
        eventsPerSegment: [...take.eventsPerSegment],
        marks: [...take.marks],
        chatTabsSeen: 0,
      },
    )
  })
