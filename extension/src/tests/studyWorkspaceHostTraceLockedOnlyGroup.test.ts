/**
 * Replays host takes of Codebook: Open Study Workspace in a window reloaded while a replay was open (Cycle 0158, Issue 398). The editor restored the replay's two groups empty, the upper one (the Application's) with its lock, and the take's one mark, `open-study`, precedes the command.
 *
 * The entry closes the lower leftover as its record proves, takes the upper group's lock off while the Application registers in it, and puts the lock back. The takes were recorded on the fix's build, so their order is the editor's own for those commands; the fake editor opens the Application beside a locked only group as VS Code does, so the windows fail without the fix.
 *
 * As in the other host trace tests, the replay makes the fake follow each delivered event's recorded snapshot: only the groups, tabs, layout and the two alignment counts are evidence.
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
const FIXTURE_ONLY_TABS = ['article-source.ts', 'codebook · Repository Wiki']

/**
 * Reads the one window of a committed take from the source tree, because the compiled test runs from `dist`.
 * @param fileName - The fixture's file name.
 * @returns The window from the take's `open-study` mark to its end.
 * @example openStudyWindow('vscode-replay-reload-chat-open-vscode-1.148.0.jsonl')
 */
function openStudyWindow(fileName: string): HostTraceWindow {
  return hostTraceWindow(
    parseHostTrace(
      readFileSync(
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
      ),
    ),
    'open-study',
  )
}

/** The takes of the editors whose chat is a view, so that the window's only editor group is the replay's upper one once the lower closed. */
const VIEW_CHAT_TAKES = [
  {
    host: 'VS Code 1.148.0 with the chat open',
    fileName: 'vscode-replay-reload-chat-open-vscode-1.148.0.jsonl',
    rows: [342, 343],
  },
  {
    host: 'Devin Desktop 3.15.14 (API 1.141.2) with the Devin panel closed',
    fileName: 'devin-replay-reload-chat-closed-devin-1.141.2.jsonl',
    rows: [344, 344],
  },
  {
    host: 'Devin Desktop 3.15.14 (API 1.141.2) with the Devin panel open',
    fileName: 'devin-replay-reload-chat-open-devin-1.141.2.jsonl',
    rows: [344, 344],
  },
] as const

for (const { host, fileName, rows } of VIEW_CHAT_TAKES)
  // Value: protects=the Study arranges itself, in the order the host reported, in a window reloaded while a replay was open; fails_when=the start state differs from the take's, the entry is refused (as v0.2.153.0 refused it), or the groups, tabs or layout at the end differ from the take's; no_claim=the editor's own placement of a webview, which the native checks of Issue 398 cover
  test(`Open Study Workspace after a reload with a replay open ends as the take of ${host} did`, async () => {
    // Arrange
    const window = openStudyWindow(fileName)
    const harness = await workspaceHarness(false, false, undefined, {
      hostOrder: window.trace,
      hostOrderDelivery: 'with-operation',
    })
    const replay = harness.hostOrder!
    const options = { dropTabLabels: FIXTURE_ONLY_TABS }
    try {
      replay.bypass(true)
      const layout = { orientation: 1, groups: rows.map((size) => ({ size })) }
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
      assert.deepEqual(
        replay.roleNormalizedState(options),
        roleNormalize(startSnapshot(window), options),
        'the harness state at the window start must equal the take at its open-study mark',
      )

      // Act
      await harness.reader.open()
      await replay.settled()
      await replay.deliverTrailing()
      const result = replay.windowResult(options)

      // Assert
      assert.deepEqual(result.fakeState, result.traceState)
      assert.equal(result.unmatchedModelBursts, 0)
      assert.equal(result.unreachedTraceBursts, 1)
      assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    } finally {
      await harness.close()
    }
  })
