import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { recordedReaderHarness } from './studyWorkspaceHarness'
import { holdKeyboardInUnlistedChat } from './utils/holdKeyboardInUnlistedChat'
import { sessionThatStoppedInDw } from './utils/sessionThatStoppedInDw'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** Reads the widths of the editor's columns from left to right. */
function widths(harness: Harness): number[] {
  return (harness.editorLayout() as { groups: { size: number }[] }).groups.map(
    ({ size }) => size,
  )
}

/** Reads the tabs of the editor's columns from left to right. */
function columns(harness: Harness): string[][] {
  return harness.groups.map((group) => group.tabs.map(({ label }) => label))
}

/**
 * Makes the window a learner comes back to after an editor restart: the earlier window's empty locked column on the left, the learner's `actions.ts` beside it, both saved replays in the storage, and Codebook started.
 * @param host - The editor.
 * @returns The window, its Study reader and the library's keys of its two replays.
 */
async function restartedWindow(host: 'VS Code' | 'Cursor') {
  const harness = await recordedReaderHarness(true, true)
  const testReplay = await saveTwoStopNodeHistory(
    harness.service.nodeHistoryStore!,
  )
  await harness.reader.close()
  await harness.reader.dispose()
  harness.acknowledgeContext()
  const layout = { orientation: 0, groups: [{ size: 684 }, { size: 616 }] }
  harness.useNativeLayout(layout)
  harness.applicationGroupMarkers.set('codebook.applicationGroup.v1', {
    writer: 'the window before the restart',
    version: 1,
    column: 1,
    groupCount: 2,
    layout,
  })
  harness.leaveEmptyLockedGroup(1)
  harness.focusMutableDraft('actions.ts', 2)
  if (host === 'Cursor') harness.useHostAppName('Cursor')
  harness.controls.closesLeftoversAtStart = true
  const reader = harness.createReader()
  await reader.attach(harness.service)
  await waitUntil(() => !reader['arranging'], 'the start of Codebook')
  harness.closeDisposedPanelTabsLater()
  return {
    harness,
    reader,
    keys: {
      'browser replay': `browser:${harness.studyId}`,
      'test replay': `node-test:${testReplay.studyId}`,
    },
  }
}

/**
 * Follows who asks the editor for the keyboard: the focus commands of groups and views, and the files shown with the focus.
 * @param harness - The window.
 * @returns The askers, in order.
 * @example followKeyboard(harness).at(-1) // => 'codebook.learningSummary.focus' after a learner's own replay open
 */
function followKeyboard(harness: Harness): string[] {
  const askers: string[] = []
  const { commands, window } = harness.editor
  const execute = commands.executeCommand.bind(commands),
    show = window.showTextDocument.bind(window)
  commands.executeCommand = (command, ...args) => {
    const keepsFocus = (args[0] as { preserveFocus?: boolean } | undefined)
      ?.preserveFocus
    if (/EditorGroup$|\.focus$/.test(command) && !keepsFocus)
      askers.push(command)
    return execute(command, ...args)
  }
  window.showTextDocument = (document, options) => {
    if (!options?.preserveFocus) askers.push('a file shown with the focus')
    return show(document, options)
  }
  return askers
}

for (const host of ['VS Code', 'Cursor'] as const)
  for (const [kind, application, source] of [
    [
      'browser replay',
      'codebook · Recorded application',
      'Captured-source.mts',
    ],
    ['test replay', 'codebook · Application', 'Captured-theme.ts'],
  ] as const)
    // protects=a learner who comes back and presses a row of the Learning Library finds an empty column, the run's file beside the recorded one, or a strip instead of the recording; fails_when=the library's open takes a route that leaves the leftover column, the run's column or the old widths, or a pane asks for the keyboard after the Learning summary.
    test(`in ${host} a ${kind} opened from the Learning Library after a restart and a run stands in two even columns, its source once, with the keyboard in the Learning summary`, async () => {
      // Arrange
      const { harness, reader, keys } = await restartedWindow(host)
      try {
        const columnsAfterStart = columns(harness)
        await sessionThatStoppedInDw(harness)
        // The first column is the narrow one, so half of it is all the editor alone would give the recording.
        harness.changeEditorLayout({
          orientation: 0,
          groups: [{ size: 455 }, { size: 845 }],
        })
        const columnsAfterRun = columns(harness)
        // Cursor lists no group for its Agent chat, in which the learner read the run's explanation.
        if (host === 'Cursor') holdKeyboardInUnlistedChat(harness)
        const keyboard = followKeyboard(harness)

        // Act
        const refusal = await reader.savedReplays.open(keys[kind])
        await waitUntil(
          () => columns(harness).flat().includes(source),
          'the recorded source',
        )

        // Assert
        assert.equal(refusal, undefined)
        assert.deepEqual(columnsAfterStart, [
          ['codebook · Repository Wiki', 'actions.ts'],
        ])
        assert.deepEqual(columnsAfterRun, [
          ['codebook · Repository Wiki', 'actions.ts'],
          ['dw'],
        ])
        assert.deepEqual(columns(harness), [
          [application],
          ['codebook · Repository Wiki', 'actions.ts', source],
        ])
        assert.deepEqual(widths(harness), [650, 650])
        // In Cursor the summary stands below the application, and its page takes the keyboard itself.
        assert.deepEqual(
          {
            lastAsker: keyboard.at(-1),
            inPane: harness.summaryPart.keyboardTaken,
          },
          host === 'Cursor'
            ? { lastAsker: 'codebook.observedMoments.focus', inPane: 1 }
            : { lastAsker: 'codebook.learningSummary.focus', inPane: 0 },
        )
        assert.equal(reader.presentationState().layoutConfirmed, true)
      } finally {
        await reader.dispose()
        await harness.close()
      }
    })
