/**
 * Replays host takes of Codebook: Open Study Workspace in a window that an earlier window of Codebook left with empty groups, the Application's with its lock (Cycle 0158, Issue 398): after a reload with a replay open, and after a restart with the Study open.
 *
 * The one mark of each take, `open-study`, precedes the command. The entry closes the leftovers its record proves and keeps the Application's group. Where that group is the window's only one (VS Code and Devin Desktop, whose chat is a view), the entry takes its lock off while the Application registers in it and puts it back. The takes were recorded on the fix's build, so their order is the editor's own for those commands; the fake editor opens the Application beside a locked only group as VS Code does, so those windows fail without the fix. Beside Cursor's Agent part, which is a group of its own, the editor opens the Application in the locked group, and the windows guard that. In two of VS Code 1.149.0's takes the reload had also restored the learner's files in the recorded source's group: there the entry closes the Application's empty group instead and opens the Application in front of those files.
 *
 * As in the other host trace tests, the replay makes the fake follow each delivered event's recorded snapshot: only the groups, the tabs, the two alignment counts and the layout, lock, active group and front tabs read before the take's rest is delivered are evidence. The rest of every take is the editor naming the Study's group active, which the fake does not send for its own reveal, and in Cursor 3.32.25 and VS Code 1.149.0 a selection report of the captured source just before it, which Cursor 3.32.24 and VS Code 1.148.0 did not send; the active group read before them is the one the entry's own focus left.
 *
 * Each window runs in the editor its take names: the harness's `vscode.env.appName` is the header's `host`, which the recorder took from that name, so the Cursor windows go through the Study's Cursor branches.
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

/** The file name of the captured source tab the harness's retained study shows, the one the older takes' Study showed too. */
const HARNESS_CAPTURED_NAME = 'Captured-overview.mts'

/**
 * Reads the one window of a committed take from the source tree, because the compiled test runs from `dist`.
 * @param fileName - The fixture's file name.
 * @param takeCapturedName - The captured source tab of the take's Study when it is another file than the harness study's ({@link HARNESS_CAPTURED_NAME}): only that file name changes, in the tab's label and its document's name alike. `undefined` keeps the take's.
 * @returns The window from the take's `open-study` mark to its end.
 * @example openStudyWindow('vscode-replay-reload-chat-open-vscode-1.148.0.jsonl')
 * @example openStudyWindow('cursor-replay-reload-chat-closed-cursor-3.32.25.jsonl', 'Captured-actions.ts')
 */
function openStudyWindow(
  fileName: string,
  takeCapturedName?: string,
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
      takeCapturedName === undefined
        ? text
        : text.replaceAll(takeCapturedName, HARNESS_CAPTURED_NAME),
    ),
    'open-study',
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
  // The recorder wrote `vscode.env.appName` as the header's host, and the Study takes Cursor's own branches only under that name.
  harness.useHostAppName(window.trace.header.host)
  harness.hostOrder!.bypass(true)
  return harness
}

/**
 * Leaves the window as the earlier window of Codebook did: every group of its layout empty, the Application's locked, and a record that names the other groups' columns, and the Application's too when a replay had it.
 * @param harness - The harness, laid out with that layout.
 * @param layout - The layout the earlier window confirmed.
 * @param columns - The columns its record names.
 * @param groupCount - How many groups the layout has.
 */
function leaveEarlierWindowsGroups(
  harness: Harness,
  layout: unknown,
  columns: readonly number[],
  groupCount: number,
): void {
  harness.applicationGroupMarkers.set('codebook.applicationGroup.v1', {
    version: 2,
    writer: 'the window before the reload',
    columns,
    groupCount,
    layout,
  })
  harness.leaveEmptyLockedGroup(1)
  for (let column = 2; column <= groupCount; column++)
    harness.leaveEmptyGroup(column)
}

/** The takes of the editors whose chat is a view, so that the Application's group is the window's only one once the leftovers closed. */
const VIEW_CHAT_TAKES = [
  {
    left: 'a replay',
    host: 'VS Code 1.148.0 with the chat open',
    appName: 'Visual Studio Code',
    fileName: 'vscode-replay-reload-chat-open-vscode-1.148.0.jsonl',
    capturedName: undefined,
    layout: { orientation: 1, groups: [{ size: 342 }, { size: 343 }] },
    columns: [1, 2],
    groupCount: 2,
    activeColumn: 2,
    arranged: {
      orientation: 0,
      groups: [
        { size: 696, groups: [{ size: 343 }, { size: 343 }] },
        { size: 570 },
      ],
    },
    unmatched: 0,
    unreached: 1,
  },
  {
    left: 'the Study',
    host: 'VS Code 1.148.0 with the chat closed',
    appName: 'Visual Studio Code',
    fileName: 'vscode-study-restart-chat-closed-vscode-1.148.0.jsonl',
    capturedName: undefined,
    layout: {
      orientation: 0,
      groups: [
        { size: 859, groups: [{ size: 343 }, { size: 342 }] },
        { size: 703 },
      ],
    },
    columns: [2, 3],
    groupCount: 3,
    activeColumn: 3,
    arranged: {
      orientation: 0,
      groups: [
        { size: 859, groups: [{ size: 343 }, { size: 343 }] },
        { size: 703 },
      ],
    },
    unmatched: 1,
    unreached: 1,
  },
  {
    left: 'a replay',
    host: 'VS Code 1.149.0 with the chat open',
    appName: 'Visual Studio Code',
    fileName: 'vscode-replay-reload-empty-chat-open-vscode-1.149.0.jsonl',
    // The take's Study was a study of the learner's `app/ui/customers/table.tsx`, and its replay showed no learner file.
    capturedName: 'Captured-table.tsx',
    layout: { orientation: 1, groups: [{ size: 342 }, { size: 343 }] },
    columns: [1, 2],
    groupCount: 2,
    // VS Code 1.149.0 restored the upper group, the Application's, as the active one.
    activeColumn: 1,
    arranged: {
      orientation: 0,
      groups: [
        { size: 696, groups: [{ size: 343 }, { size: 343 }] },
        { size: 570 },
      ],
    },
    // The fake names both groups and the active text editor when the entry's focus moves to the leftover group; VS Code 1.149.0 named only that group and, with no text editor before or after, no text editor.
    unmatched: 1,
    unreached: 2,
  },
  {
    left: 'a replay',
    host: 'VS Code 1.149.0 with the chat closed',
    appName: 'Visual Studio Code',
    fileName: 'vscode-replay-reload-empty-chat-closed-vscode-1.149.0.jsonl',
    // The take's Study was a study of the learner's `app/ui/customers/table.tsx`, and its replay showed no learner file.
    capturedName: 'Captured-table.tsx',
    layout: { orientation: 1, groups: [{ size: 342 }, { size: 343 }] },
    columns: [1, 2],
    groupCount: 2,
    // VS Code 1.149.0 restored the upper group, the Application's, as the active one.
    activeColumn: 1,
    arranged: {
      orientation: 0,
      groups: [
        { size: 859, groups: [{ size: 343 }, { size: 343 }] },
        { size: 703 },
      ],
    },
    // The fake names both groups and the active text editor when the entry's focus moves to the leftover group; VS Code 1.149.0 named only that group and, with no text editor before or after, no text editor.
    unmatched: 1,
    unreached: 2,
  },
  {
    left: 'a replay',
    host: 'Devin Desktop 3.15.14 (API 1.141.2) with the Devin panel closed',
    appName: 'Devin',
    fileName: 'devin-replay-reload-chat-closed-devin-1.141.2.jsonl',
    capturedName: undefined,
    layout: { orientation: 1, groups: [{ size: 344 }, { size: 344 }] },
    columns: [1, 2],
    groupCount: 2,
    activeColumn: 2,
    arranged: {
      orientation: 0,
      groups: [
        { size: 697, groups: [{ size: 344 }, { size: 344 }] },
        { size: 571 },
      ],
    },
    unmatched: 0,
    unreached: 1,
  },
  {
    left: 'a replay',
    host: 'Devin Desktop 3.15.14 (API 1.141.2) with the Devin panel open',
    appName: 'Devin',
    fileName: 'devin-replay-reload-chat-open-devin-1.141.2.jsonl',
    capturedName: undefined,
    layout: { orientation: 1, groups: [{ size: 344 }, { size: 344 }] },
    columns: [1, 2],
    groupCount: 2,
    activeColumn: 2,
    arranged: {
      orientation: 0,
      groups: [
        { size: 697, groups: [{ size: 344 }, { size: 344 }] },
        { size: 571 },
      ],
    },
    unmatched: 0,
    unreached: 1,
  },
] as const

for (const take of VIEW_CHAT_TAKES)
  // Value: protects=the Study arranges itself, in the order the host reported and under the editor name the take recorded, in a window an earlier window left with empty groups and the Application's locked; fails_when=the start state differs from the take's, the entry is refused (as v0.2.153.0 refused it), the layout the entry applied, the Application's lock, the active group or a front tab it left is another, or the groups or tabs at the end differ from the take's; no_claim=the editor's own placement of a webview, which the native checks of Issue 398 cover, and Devin Desktop's own branches, which the Study does not have (it tells Cursor from the other editors only)
  test(`Open Study Workspace in a window that was left with ${take.left} open ends as the take of ${take.host} did`, async () => {
    // Arrange
    const window = openStudyWindow(take.fileName, take.capturedName)
    const harness = await harnessForWindow(window)
    const replay = harness.hostOrder!
    try {
      assert.equal(harness.editor.env.appName, take.appName)
      harness.useNativeLayout(take.layout)
      leaveEarlierWindowsGroups(
        harness,
        take.layout,
        take.columns,
        take.groupCount,
      )
      harness.activateEditorGroup(take.activeColumn)
      replay.bypass(false)
      assert.deepEqual(
        replay.roleNormalizedState(OPTIONS),
        roleNormalize(startSnapshot(window), OPTIONS),
        'the harness state at the window start must equal the take at its open-study mark',
      )

      // Act
      await harness.reader.open()
      await replay.settled()
      // Read before the rest of the take comes, which sets the fake to the take's own end, its active group and front tabs among them.
      const arrangedLayout = harness.editorLayout(),
        lockedColumns = harness.groups
          .filter((group) => group.locked)
          .map((group) => group.viewColumn),
        arrangedGroups = replay.roleNormalizedState(OPTIONS).groups
      await replay.deliverTrailing()
      const result = replay.windowResult(OPTIONS)

      // Assert
      assert.deepEqual(arrangedLayout, take.arranged)
      assert.deepEqual(lockedColumns, [1])
      assert.deepEqual(arrangedGroups, [
        { tabs: ['application'], frontTab: 'application', isActive: false },
        {
          tabs: ['captured-source'],
          frontTab: 'captured-source',
          isActive: false,
        },
        { tabs: ['study'], frontTab: 'study', isActive: true },
      ])
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, take.unmatched)
      assert.equal(result.unreachedTraceBursts, take.unreached)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })

/** The VS Code 1.149.0 takes in which the reload had restored the learner's files in the recorded source's group: the entry closes the Application's empty locked group, keeps the learner's group and opens the Application in front of the learner's files there. */
const LEARNER_FILES_TAKES = [
  {
    host: 'VS Code 1.149.0 with the chat open',
    fileName: 'vscode-replay-reload-chat-open-vscode-1.149.0.jsonl',
    // The learner's group held the keyboard when the command ran.
    activatedColumns: [2],
    arranged: {
      orientation: 0,
      groups: [
        { size: 696, groups: [{ size: 343 }, { size: 343 }] },
        { size: 570 },
      ],
    },
    unmatched: 0,
    unreached: 2,
  },
  {
    host: 'VS Code 1.149.0 with the chat closed',
    fileName: 'vscode-replay-reload-chat-closed-vscode-1.149.0.jsonl',
    // The Application's empty group held the keyboard when the command ran. Before the editor removed it, it activated the learner's group (`doRemoveEmptyGroup` activates the next group of its most recently active order), and the fake takes that order from the groups it named active, so the learner's group is named active first.
    activatedColumns: [2, 1],
    arranged: {
      orientation: 0,
      groups: [
        { size: 859, groups: [{ size: 343 }, { size: 343 }] },
        { size: 703 },
      ],
    },
    unmatched: 0,
    unreached: 2,
  },
] as const

for (const take of LEARNER_FILES_TAKES)
  // Value: protects=the Study arranges itself in VS Code 1.149.0 in a window reloaded while a replay was open, where the reload restored the learner's files in the recorded source's group: the entry closes the Application's empty locked group, opens the Application in front of the learner's files, and leaves no group locked; fails_when=the start state differs from the take's, the entry is refused, a learner's file leaves its group or its place, the Application is not the front tab of the top group, a group is locked at the end, the layout, the active group or a front tab the entry left differs from the take's, or the groups or tabs at the end differ from the take's; no_claim=the editor's own placement of a webview, which the native checks of Issue 398 cover, and the order in which VS Code restores the learner's files
  test(`Open Study Workspace in a window that was left with a replay open and the learner's files restored below it ends as the take of ${take.host} did`, async () => {
    // Arrange
    // The take's Study was a study of the learner's `app/ui/customers/table.tsx`.
    const window = openStudyWindow(take.fileName, 'Captured-table.tsx')
    const harness = await harnessForWindow(window)
    const replay = harness.hostOrder!
    const layout = { orientation: 1, groups: [{ size: 342 }, { size: 343 }] }
    try {
      assert.equal(harness.editor.env.appName, 'Visual Studio Code')
      harness.useNativeLayout(layout)
      leaveEarlierWindowsGroups(harness, layout, [1, 2], 2)
      // VS Code 1.149.0 restored the learner's five files in the recorded source's group, `table.tsx` in front and `utils.ts` as a preview.
      const saved = { isPreview: false, isDirty: false }
      harness.openAnnouncedTextTab('app/lib/data.ts', 2, saved)
      harness.openAnnouncedTextTab('app/lib/utils.ts', 2, {
        isPreview: true,
        isDirty: false,
      })
      harness.openAnnouncedTextTab('app/dashboard/customers/page.tsx', 2, saved)
      const tableTab = harness.openAnnouncedTextTab(
        'app/ui/customers/table.tsx',
        2,
        saved,
      )
      harness.openAnnouncedTextTab('app/dashboard/invoices/page.tsx', 2, saved)
      const learnersGroup = harness.groups.find(
        (group) => group.viewColumn === 2,
      )
      assert.ok(learnersGroup)
      learnersGroup.activeTab = tableTab
      for (const column of take.activatedColumns)
        harness.activateEditorGroup(column)
      replay.bypass(false)
      assert.deepEqual(
        replay.roleNormalizedState(OPTIONS),
        roleNormalize(startSnapshot(window), OPTIONS),
        'the harness state at the window start must equal the take at its open-study mark',
      )

      // Act
      await harness.reader.open()
      await replay.settled()
      // Read before the rest of the take comes, which sets the fake to the take's own end, its active group and front tabs among them.
      const arrangedLayout = harness.editorLayout(),
        lockedColumns = harness.groups
          .filter((group) => group.locked)
          .map((group) => group.viewColumn),
        arrangedGroups = replay.roleNormalizedState(OPTIONS).groups
      await replay.deliverTrailing()
      const result = replay.windowResult(OPTIONS)

      // Assert
      assert.deepEqual(arrangedLayout, take.arranged)
      assert.deepEqual(lockedColumns, [])
      // The Application comes after the learner's front file, which stays in its place with the others.
      assert.deepEqual(arrangedGroups, [
        {
          tabs: [
            'text:data.ts',
            'text:utils.ts',
            'text:page.tsx',
            'text:table.tsx',
            'application',
            'text:page.tsx',
          ],
          frontTab: 'application',
          isActive: false,
        },
        {
          tabs: ['captured-source'],
          frontTab: 'captured-source',
          isActive: false,
        },
        { tabs: ['study'], frontTab: 'study', isActive: true },
      ])
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, take.unmatched)
      assert.equal(result.unreachedTraceBursts, take.unreached)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })

// Value: protects=the Study arranges itself in Cursor, through its Cursor branches, with the Agent chat closed, whose Agent part stays as an empty group, in a window reloaded while a replay was open; fails_when=the start state differs from the take's, the harness does not name the editor Cursor, the entry is refused, the layout, the active group or a front tab the entry left differs from the take's, or the groups or tabs at the end differ from the take's; no_claim=the editor's own placement of a webview, which the native checks of Issue 398 cover
test('Open Study Workspace in a window that was left with a replay open ends as the take of Cursor 3.32.24 with the Agent chat closed did', async () => {
  // Arrange
  const window = openStudyWindow(
    'cursor-replay-reload-chat-closed-cursor-3.32.24.jsonl',
  )
  const harness = await harnessForWindow(window)
  const replay = harness.hostOrder!
  const layout = { orientation: 1, groups: [{ size: 339 }, { size: 339 }] }
  try {
    assert.equal(harness.editor.env.appName, 'Cursor')
    harness.useNativeLayout(layout)
    const agentPart = harness.addSeparateEditorPart()
    leaveEarlierWindowsGroups(harness, layout, [1, 2], 2)
    agentPart.closeChatTab()
    harness.activateEditorGroup(2)
    replay.bypass(false)
    assert.deepEqual(
      replay.roleNormalizedState(OPTIONS),
      roleNormalize(startSnapshot(window), OPTIONS),
      'the harness state at the window start must equal the take at its open-study mark',
    )

    // Act
    await harness.reader.open()
    await replay.settled()
    // Read before the rest of the take comes, which sets the fake to the take's own end, its active group and front tabs among them.
    const arrangedLayout = harness.editorLayout(),
      arrangedGroups = replay.roleNormalizedState(OPTIONS).groups
    await replay.deliverTrailing()
    const result = replay.windowResult(OPTIONS)

    // Assert
    assert.deepEqual(arrangedLayout, {
      orientation: 0,
      groups: [
        { size: 918, groups: [{ size: 339 }, { size: 339 }] },
        { size: 751 },
      ],
    })
    // The fourth group is the Agent part's, empty with the chat closed.
    assert.deepEqual(arrangedGroups, [
      { tabs: ['application'], frontTab: 'application', isActive: false },
      {
        tabs: ['captured-source'],
        frontTab: 'captured-source',
        isActive: false,
      },
      { tabs: ['study'], frontTab: 'study', isActive: true },
      { tabs: [], frontTab: undefined, isActive: false },
    ])
    assert.deepEqual(result.fakeState, result.traceState)
    assert.equal(result.unmatchedModelBursts, 2)
    assert.equal(result.unreachedTraceBursts, 1)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the Study arranges itself in Cursor, through its Cursor branches, beside an open Agent chat that has the keyboard, in a window reloaded while a replay was open; fails_when=the groups at the start differ from the take's, the harness does not name the editor Cursor, the entry is refused, the active group or a front tab the entry left in the main editor differs from the take's, or the main editor's groups at the end differ from the take's; no_claim=the layout, which the take read for the chat's own part while the chat had the keyboard, and the Agent part's own group, whose sanitized chat tab the fake names otherwise
test('Open Study Workspace in a window that was left with a replay open ends as the take of Cursor 3.32.24 with the Agent chat open did', async () => {
  // Arrange
  const window = openStudyWindow(
    'cursor-replay-reload-chat-open-cursor-3.32.24.jsonl',
  )
  const harness = await harnessForWindow(window)
  const replay = harness.hostOrder!
  const layout = { orientation: 1, groups: [{ size: 339 }, { size: 339 }] }
  try {
    assert.equal(harness.editor.env.appName, 'Cursor')
    harness.useNativeLayout(layout)
    const agentPart = harness.addSeparateEditorPart()
    leaveEarlierWindowsGroups(harness, layout, [1, 2], 2)
    agentPart.focusTab()
    replay.bypass(false)
    // The groups only: the take's last layout read before the mark answered for the chat's own part (one leaf), while the fake still holds the main grid.
    assert.deepEqual(
      replay.roleNormalizedState(OPTIONS).groups,
      roleNormalize(startSnapshot(window), OPTIONS).groups,
      'the harness groups at the window start must equal the take at its open-study mark',
    )

    // Act
    await harness.reader.open()
    // Read before the rest of the take comes: its last layout read answered for the chat's own part.
    const arrangedLayout = harness.editorLayout()
    await replay.settled()
    // Read before the rest of the take comes too, which sets the fake's active group and front tabs to the take's own end.
    const arrangedGroups = replay.roleNormalizedState(OPTIONS).groups
    await replay.deliverTrailing()
    const result = replay.windowResult(OPTIONS)

    // Assert: the main editor's three groups; the fourth is the Agent part's.
    assert.deepEqual(arrangedGroups.slice(0, 3), [
      { tabs: ['application'], frontTab: 'application', isActive: false },
      {
        tabs: ['captured-source'],
        frontTab: 'captured-source',
        isActive: false,
      },
      { tabs: ['study'], frontTab: 'study', isActive: true },
    ])
    assert.deepEqual(
      result.fakeState.groups.slice(0, 3),
      result.traceState?.groups.slice(0, 3),
    )
    assert.deepEqual(arrangedLayout, {
      orientation: 0,
      groups: [
        { size: 496, groups: [{ size: 339 }, { size: 339 }] },
        { size: 405 },
      ],
    })
    assert.equal(result.unmatchedModelBursts, 3)
    assert.equal(result.unreachedTraceBursts, 1)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the Study arranges itself in Cursor 3.32.25, through its Cursor branches, with the Agent chat closed, in a window reloaded while a replay was open, where the reload put the learner's file back in the source's group and the entry opens the Application in front of it; fails_when=the start state differs from the take's, the entry is refused, the learner's file leaves the Application's group, the layout, the active group or a front tab the entry left differs from the take's, or the groups or tabs at the end differ from the take's; no_claim=the editor's own placement of a webview, which the native checks of Issue 398 cover
test('Open Study Workspace in a window that was left with a replay open ends as the take of Cursor 3.32.25 with the Agent chat closed did', async () => {
  // Arrange
  // The take's Study was a study of the learner's `app/lib/actions.ts`.
  const window = openStudyWindow(
    'cursor-replay-reload-chat-closed-cursor-3.32.25.jsonl',
    'Captured-actions.ts',
  )
  const harness = await harnessForWindow(window)
  const replay = harness.hostOrder!
  const layout = { orientation: 1, groups: [{ size: 339 }, { size: 339 }] }
  try {
    assert.equal(harness.editor.env.appName, 'Cursor')
    harness.useNativeLayout(layout)
    const agentPart = harness.addSeparateEditorPart()
    leaveEarlierWindowsGroups(harness, layout, [1, 2], 2)
    agentPart.closeChatTab()
    // Cursor 3.32.25 restored the learner's saved file in the source's group, which Cursor 3.32.24 left empty.
    harness.openAnnouncedTextTab('actions.ts', 2, {
      isPreview: false,
      isDirty: false,
    })
    harness.activateEditorGroup(2)
    replay.bypass(false)
    assert.deepEqual(
      replay.roleNormalizedState(OPTIONS),
      roleNormalize(startSnapshot(window), OPTIONS),
      'the harness state at the window start must equal the take at its open-study mark',
    )

    // Act
    await harness.reader.open()
    await replay.settled()
    // Read before the rest of the take comes, which sets the fake to the take's own end, its active group and front tabs among them.
    const arrangedLayout = harness.editorLayout(),
      arrangedGroups = replay.roleNormalizedState(OPTIONS).groups
    await replay.deliverTrailing()
    const result = replay.windowResult(OPTIONS)

    // Assert
    assert.deepEqual(arrangedLayout, {
      orientation: 0,
      groups: [
        { size: 918, groups: [{ size: 339 }, { size: 339 }] },
        { size: 751 },
      ],
    })
    // The learner's file stays behind the Application in the group the entry kept; the fourth group is the Agent part's, empty with the chat closed.
    assert.deepEqual(arrangedGroups, [
      {
        tabs: ['text:actions.ts', 'application'],
        frontTab: 'application',
        isActive: false,
      },
      {
        tabs: ['captured-source'],
        frontTab: 'captured-source',
        isActive: false,
      },
      { tabs: ['study'], frontTab: 'study', isActive: true },
      { tabs: [], frontTab: undefined, isActive: false },
    ])
    assert.deepEqual(result.fakeState, result.traceState)
    // Every report of the fake editor matched one of the take's.
    assert.equal(result.unmatchedModelBursts, 0)
    // The take's last two reports, the captured source's selection and the Study's group named active, come after the fake's last.
    assert.equal(result.unreachedTraceBursts, 2)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the Study arranges itself in Cursor 3.32.25, through its Cursor branches, beside the open Agent chat, in a window reloaded while a replay was open, where the reload put the learner's file back in the source's group and the entry opens the Application in front of it; fails_when=the start state differs from the take's, the entry is refused, the learner's file leaves the Application's group, the layout, the active group or a front tab the entry left differs from the take's, or the main editor's groups at the end differ from the take's; no_claim=the Agent part's own tabs, which the role normalization folds into one chat tab, and the editor's own placement of a webview, which the native checks of Issue 398 cover
test('Open Study Workspace in a window that was left with a replay open ends as the take of Cursor 3.32.25 with the Agent chat open did', async () => {
  // Arrange
  // The take's Study was a study of the learner's `app/lib/actions.ts`.
  const window = openStudyWindow(
    'cursor-replay-reload-chat-open-cursor-3.32.25.jsonl',
    'Captured-actions.ts',
  )
  const harness = await harnessForWindow(window)
  const replay = harness.hostOrder!
  const layout = { orientation: 1, groups: [{ size: 339 }, { size: 339 }] }
  try {
    assert.equal(harness.editor.env.appName, 'Cursor')
    harness.useNativeLayout(layout)
    harness.addSeparateEditorPart()
    leaveEarlierWindowsGroups(harness, layout, [1, 2], 2)
    // Cursor 3.32.25 restored the learner's saved file in the source's group, which held the keyboard when the command ran; the Agent chat stayed open beside it.
    harness.openAnnouncedTextTab('actions.ts', 2, {
      isPreview: false,
      isDirty: false,
    })
    harness.activateEditorGroup(2)
    replay.bypass(false)
    assert.deepEqual(
      replay.roleNormalizedState(OPTIONS).groups,
      roleNormalize(startSnapshot(window), OPTIONS).groups,
      'the harness groups at the window start must equal the take at its open-study mark',
    )

    // Act
    await harness.reader.open()
    await replay.settled()
    // Read before the rest of the take comes, which sets the fake's active group and front tabs to the take's own end.
    const arrangedLayout = harness.editorLayout(),
      arrangedGroups = replay.roleNormalizedState(OPTIONS).groups
    await replay.deliverTrailing()
    const result = replay.windowResult(OPTIONS)

    // Assert: the main editor's three groups; the fourth is the Agent part's.
    assert.deepEqual(arrangedGroups.slice(0, 3), [
      {
        tabs: ['text:actions.ts', 'application'],
        frontTab: 'application',
        isActive: false,
      },
      {
        tabs: ['captured-source'],
        frontTab: 'captured-source',
        isActive: false,
      },
      { tabs: ['study'], frontTab: 'study', isActive: true },
    ])
    assert.deepEqual(
      result.fakeState.groups.slice(0, 3),
      result.traceState?.groups.slice(0, 3),
    )
    assert.deepEqual(arrangedLayout, {
      orientation: 0,
      groups: [
        { size: 496, groups: [{ size: 339 }, { size: 339 }] },
        { size: 405 },
      ],
    })
    // One report is the fake's own: an empty active text editor where the take reported a selection in the captured source.
    assert.equal(result.unmatchedModelBursts, 1)
    // The take's last two reports, the captured source's selection and the Study's group named active, come after the fake's last.
    assert.equal(result.unreachedTraceBursts, 2)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})
