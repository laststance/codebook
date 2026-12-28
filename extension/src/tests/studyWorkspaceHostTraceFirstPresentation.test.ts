/**
 * Replays host takes of a chat's first `codebook_presentation` in a window reloaded while a replay was open (Cycle 0159, Issue 400, Task 2): VS Code 1.149.0, Cursor 3.32.25 and Devin Desktop 3.16.11 (API 1.141.2), each with its chat open and with it closed.
 *
 * The takes were recorded on v0.2.154.0, whose presentation opened the Study and then placed its panes a second time: the source took the keyboard again and the Application's and the Study's panes were created again. No take refused. Since Cycle 0159 the placement keeps the panes its own open created and still gives the source the keyboard. The windows check the host order of the open and the source's show and the state they leave; the take's bursts of the panes' second creation stay unreached and come as the take's rest, which sets the fake to the take's end state, with the same counts on v0.2.154.0, so the red window test of Task 1 (`studyWorkspaceFirstPresentation.test.ts`), not these windows, tells the fix apart. The arranged state is read before that rest.
 *
 * Each take runs on into the chat's live run. A window ends where the first presentation's events end: {@link firstPresentationWindow} keeps the take's lines up to that event's snapshot. The VS Code and Devin Desktop takes start at their one mark, `question`, which precedes the question's submission. In Cursor the Agent chat opened between that mark and the presentation, in the chat-closed take, and renamed its tab in the chat-open take; their windows start at a mark the test places right before the presentation's first event, over the snapshot recorded before it.
 *
 * As in the other host trace tests, the replay makes the fake follow each delivered event's recorded snapshot. Each window runs in the editor its take names: the harness's `vscode.env.appName` is the header's `host`.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { workspaceHarness } from './studyWorkspaceHarness'
import {
  hostTraceWindow,
  parseHostTrace,
  roleNormalize,
  startSnapshot,
  type HostTraceWindow,
} from './utils/hostTraceReplay'

/** What the harness's fixture adds that the native takes did not have. */
const OPTIONS = {
  dropTabLabels: ['article-source.ts', 'codebook · Repository Wiki'],
}

/** The harness a window test drives. */
type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** The file name of the captured source tab the harness's retained study shows. */
const HARNESS_CAPTURED_NAME = 'Captured-overview.mts'

/** The label of the mark the Cursor windows place right before the presentation's first event. */
const PRESENTATION_MARK = 'presentation'

/**
 * Reads one window of a committed take from the source tree, because the compiled test runs from `dist`: from a mark to the snapshot after the first presentation's last event.
 * @param fileName - The fixture's file name.
 * @param window - Where the window starts and ends:
 * - `lastSeq`: the `seq` of the first presentation's last event; the lines after its snapshot are left out.
 * - `markBeforeSeq`: the `seq` of the presentation's first event, to place a mark before it over the snapshot recorded before it; `undefined` starts at the take's `question` mark.
 * - `capturedName`: the captured source tab of the take's Study, renamed to {@link HARNESS_CAPTURED_NAME} in labels and document names alike.
 * @returns The window.
 * @example firstPresentationWindow('devin-first-presentation-chat-open-devin-1.141.2.jsonl', { lastSeq: 70, capturedName: 'Captured-product-form.tsx' })
 */
function firstPresentationWindow(
  fileName: string,
  window: { lastSeq: number; markBeforeSeq?: number; capturedName: string },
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
  ).replaceAll(window.capturedName, HARNESS_CAPTURED_NAME)
  const lines: string[] = []
  let snapshotBefore: { data?: unknown } | undefined
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const record = JSON.parse(line) as {
      type?: string
      seq?: number
      tMs?: number
      kind?: string
      data?: unknown
    }
    // The header stays; every record after the last event's snapshot (its seq plus one) is left out.
    if (record.type !== 'header' && (record.seq ?? 0) > window.lastSeq + 1)
      continue
    // The placed mark stands right before the presentation's first event, followed by the snapshot recorded before that event, as the recorder writes a mark; both take seq values between the two recorded ones, which the parser needs to grow.
    if (
      record.seq !== undefined &&
      record.seq === window.markBeforeSeq &&
      snapshotBefore
    )
      lines.push(
        JSON.stringify({
          seq: record.seq - 0.5,
          tMs: record.tMs,
          kind: 'mark',
          data: { label: PRESENTATION_MARK },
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
  return hostTraceWindow(
    parseHostTrace(`${lines.join('\n')}\n`),
    window.markBeforeSeq === undefined ? 'question' : PRESENTATION_MARK,
  )
}

/**
 * Makes the harness over one window of a take, with the replay in the `with-operation` delivery and bypassed, in the editor the take was recorded in.
 * @param window - The window to replay.
 * @returns The harness, ready for its start state to be built; its `vscode.env.appName` reads the take header's `host`.
 */
async function harnessForWindow(window: HostTraceWindow): Promise<Harness> {
  const harness = await workspaceHarness(false, false, undefined, {
    hostOrder: window.trace,
    hostOrderDelivery: 'with-operation',
  })
  harness.useHostAppName(window.trace.header.host)
  harness.hostOrder!.bypass(true)
  return harness
}

/**
 * Leaves the window as Developer: Reload Window with a replay open did: the replay's two groups restored empty, the Application's upper group locked, and the earlier window's record naming both.
 * @param harness - The harness.
 * @param layout - The two-group layout the reload restored.
 */
function leaveReplaysGroups(harness: Harness, layout: unknown): void {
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
}

/**
 * Asks for the Study presentation as the chat's first `codebook_presentation` does.
 * @param harness - The workspace harness, its reader closed.
 * @returns The presentation's answer.
 */
function selectStudyAsTheChat(harness: Harness) {
  const state = harness.reader.presentationState()
  return harness.reader.changePresentation(
    {
      presentationId: state.presentationId,
      expectedRevision: state.presentationControlRevision,
      mode: 'study-workspace',
      action: 'select',
    },
    'agent',
  )
}

/** The takes of the editors whose chat is a view: the reload left the replay's two groups and nothing else. */
const VIEW_CHAT_TAKES = [
  {
    host: 'VS Code 1.149.0 with the chat open',
    appName: 'Visual Studio Code',
    fileName: 'vscode-first-presentation-chat-open-vscode-1.149.0.jsonl',
    capturedName: 'Captured-menu-bar.tsx',
    lastSeq: 70,
    layout: { orientation: 1, groups: [{ size: 342 }, { size: 343 }] },
    arranged: {
      orientation: 0,
      groups: [{ size: 443 }, { size: 443 }, { size: 380 }],
    },
    unmatched: 2,
    unreached: 8,
  },
  {
    host: 'VS Code 1.149.0 with the chat closed',
    appName: 'Visual Studio Code',
    fileName: 'vscode-first-presentation-chat-closed-vscode-1.149.0.jsonl',
    capturedName: 'Captured-menu-bar.tsx',
    lastSeq: 76,
    layout: { orientation: 1, groups: [{ size: 342 }, { size: 343 }] },
    arranged: {
      orientation: 0,
      groups: [{ size: 443 }, { size: 443 }, { size: 380 }],
    },
    unmatched: 2,
    unreached: 8,
  },
  {
    host: 'Devin Desktop 3.16.11 (API 1.141.2) with the Devin panel open',
    appName: 'Devin',
    fileName: 'devin-first-presentation-chat-open-devin-1.141.2.jsonl',
    capturedName: 'Captured-product-form.tsx',
    lastSeq: 70,
    layout: { orientation: 1, groups: [{ size: 344 }, { size: 344 }] },
    arranged: {
      orientation: 0,
      groups: [{ size: 444 }, { size: 444 }, { size: 380 }],
    },
    unmatched: 2,
    unreached: 8,
  },
  {
    host: 'Devin Desktop 3.16.11 (API 1.141.2) with the Devin panel closed',
    appName: 'Devin',
    fileName: 'devin-first-presentation-chat-closed-devin-1.141.2.jsonl',
    capturedName: 'Captured-product-form.tsx',
    lastSeq: 68,
    layout: { orientation: 1, groups: [{ size: 344 }, { size: 344 }] },
    arranged: {
      orientation: 0,
      groups: [{ size: 444 }, { size: 444 }, { size: 380 }],
    },
    unmatched: 2,
    unreached: 8,
  },
] as const

for (const take of VIEW_CHAT_TAKES)
  // Value: protects=a chat's first presentation after a reload with a replay open arranges the Study once, in the order the host reported and under the editor name the take recorded, and is confirmed; fails_when=the start state differs from the take's, the presentation is refused, the layout, the Application's lock or the groups the open left differ from the take's, or the host order the fake reports for the open and the source's show leaves the take's; no_claim=that the placement keeps the panes the open created (on v0.2.154.0, which creates them again, the window gives the same counts and state; the red window test of Task 1 tells the two apart), the editor's own placement of a webview and the native timing of a later group activation, which the native checks of Task 3 cover
  test(`the chat's first presentation after a reload with a replay open arranges the Study once, as the take of ${take.host} began`, async () => {
    // Arrange
    const window = firstPresentationWindow(take.fileName, take)
    const harness = await harnessForWindow(window)
    const replay = harness.hostOrder!
    try {
      assert.equal(harness.editor.env.appName, take.appName)
      leaveReplaysGroups(harness, take.layout)
      harness.activateEditorGroup(2)
      replay.bypass(false)
      assert.deepEqual(
        replay.roleNormalizedState(OPTIONS),
        roleNormalize(startSnapshot(window), OPTIONS),
        'the harness state at the window start must equal the take at its question mark',
      )

      // Act
      const selected = await selectStudyAsTheChat(harness)
      await replay.settled()
      // Read before the rest of the take comes, which sets the fake to the take's own end.
      const arrangedLayout = harness.editorLayout(),
        lockedColumns = harness.groups
          .filter((group) => group.locked)
          .map((group) => group.viewColumn),
        arrangedGroups = replay.roleNormalizedState(OPTIONS).groups
      await replay.deliverTrailing()
      const result = replay.windowResult(OPTIONS)

      // Assert
      assert.equal(selected.layoutConfirmed, true)
      assert.deepEqual(arrangedLayout, take.arranged)
      assert.deepEqual(lockedColumns, [1])
      // The open's arrangement, the source's group active once the placement gave the source the keyboard, as in each take.
      assert.deepEqual(arrangedGroups, [
        { tabs: ['application'], frontTab: 'application', isActive: false },
        {
          tabs: ['captured-source'],
          frontTab: 'captured-source',
          isActive: true,
        },
        { tabs: ['study'], frontTab: 'study', isActive: false },
      ])
      // Groups, tabs, and active focus match the recorded take; Cycle 0173 arranges the flat 3-column layout verified by `arranged` above rather than the 0.2.154 take's nested layout.
      assert.deepEqual(result.fakeState.groups, result.traceState?.groups)
      // Two of the fake's reports, the captured source's selection set back after the source took the keyboard, find no take burst in order.
      assert.equal(result.unmatchedModelBursts, take.unmatched)
      // The take's bursts of the panes' second creation.
      assert.equal(result.unreachedTraceBursts, take.unreached)
    } finally {
      await harness.close()
    }
  })

/** The Cursor 3.32.25 takes: the Agent chat is a part of its own beside the main editor, and the window starts where the presentation's events begin. */
const CURSOR_TAKES = [
  {
    chat: 'open',
    fileName: 'cursor-first-presentation-chat-open-cursor-3.32.25.jsonl',
    // The Agent chat renamed its tab between the question mark and the presentation.
    markBeforeSeq: 10,
    lastSeq: 76,
  },
  {
    chat: 'closed',
    fileName: 'cursor-first-presentation-chat-closed-cursor-3.32.25.jsonl',
    // The learner opened the Agent chat after the question mark, and the chat opened a second tab, before the presentation.
    markBeforeSeq: 30,
    lastSeq: 100,
  },
] as const

for (const take of CURSOR_TAKES)
  // Value: protects=a chat's first presentation in Cursor 3.32.25, through its Cursor branches, beside the open Agent chat, after a reload with a replay open, arranges the Study once and is confirmed; fails_when=the main editor's groups at the start differ from the take's, the presentation is refused, the layout or the main editor's groups the open left differ from the take's, or the host order the fake reports for the open and the source's show leaves the take's; no_claim=that the placement keeps the panes the open created (the red window test of Task 1 tells that), the Agent part's own tabs, which the role normalization folds into one chat tab, the layout reads the take answered for the chat's own part, and the native timing of a later group activation
  test(
    `the chat's first presentation in Cursor 3.32.25 after a reload with a replay open arranges the Study once, as the take with the Agent chat ${take.chat} began`,
    {
      todo: "first divergence: the open's grid read after the Application registered (readMainEditorGrid/assertInitial) refuses on its groups check, 0 ms after arming, with no event in between: Cursor 3.32.25 renumbered the Agent part's group as the main editor's groups closed and opened (column 3 at the start, 2 once the leftover group closed, 4 once the Study's two groups opened, seq 36 to 50), while the fake keeps the Agent part's group at its own column, so the replay's following of the take's snapshots gives the groups other objects than the Study holds. The same window refuses with Codebook: Open Study Workspace as the act, so it is the harness's model of the Agent part, not the presentation; without the replay the same start state confirms the presentation. The counts are hard-coded once the window replays",
    },
    async () => {
      // Arrange
      const window = firstPresentationWindow(take.fileName, {
        ...take,
        capturedName: 'Captured-recent-orders.tsx',
      })
      const harness = await harnessForWindow(window)
      const replay = harness.hostOrder!
      const layout = { orientation: 1, groups: [{ size: 339 }, { size: 339 }] }
      try {
        assert.equal(harness.editor.env.appName, 'Cursor')
        harness.useNativeLayout(layout)
        const agentPart = harness.addSeparateEditorPart()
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
        // In the chat-open take the Agent chat's group is the active one when the presentation begins; in the chat-closed take the main editor's second group still is.
        if (take.chat === 'open') agentPart.focusTab()
        replay.bypass(false)
        assert.deepEqual(
          replay.roleNormalizedState(OPTIONS).groups,
          roleNormalize(startSnapshot(window), OPTIONS).groups,
          'the harness groups at the window start must equal the take at its presentation mark',
        )

        // Act
        const selected = await selectStudyAsTheChat(harness)
        await replay.settled()
        // Read before the rest of the take comes, which sets the fake to the take's own end.
        const arrangedLayout = harness.editorLayout(),
          arrangedGroups = replay.roleNormalizedState(OPTIONS).groups
        await replay.deliverTrailing()
        const result = replay.windowResult(OPTIONS)

        // Assert: the main editor's three groups as the take's open left them; the fourth is the Agent part's.
        assert.equal(selected.layoutConfirmed, true)
        assert.deepEqual(arrangedLayout, {
          orientation: 0,
          groups: [
            { size: 496, groups: [{ size: 339 }, { size: 339 }] },
            { size: 405 },
          ],
        })
        // The placement gives the captured source the keyboard, as both takes end.
        assert.deepEqual(arrangedGroups.slice(0, 3), [
          { tabs: ['application'], frontTab: 'application', isActive: false },
          {
            tabs: ['captured-source'],
            frontTab: 'captured-source',
            isActive: true,
          },
          { tabs: ['study'], frontTab: 'study', isActive: false },
        ])
        assert.deepEqual(
          result.fakeState.groups.slice(0, 3),
          result.traceState?.groups.slice(0, 3),
        )
      } finally {
        await harness.close()
      }
    },
  )
