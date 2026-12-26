import assert from 'node:assert/strict'
import { test } from 'node:test'

import { REPLAY_PANEL_CLAIM_KEY } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { addNodeTestRun } from './utils/addNodeTestRun'
import { startRunOutput } from './utils/startRunOutput'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

const OUTPUT = 'Codebook · Script output 19500001'

/** Reads the tabs of the editor's columns from left to right. */
function columns(harness: Harness): string[][] {
  return harness.groups.map((group) => group.tabs.map(({ label }) => label))
}

/** Shows Codebook's view in the bottom panel, as the editor does when it restores the panel, or a learner with a click on its tab. */
async function showPanel(harness: Harness): Promise<void> {
  await harness.editor.commands.executeCommand('codebook.observedMoments.focus')
}

/**
 * Makes the window that a reload and **View: Close All Editors** leave: the earlier window's Application column is the only one, empty and locked, while its record still names two.
 * @returns The window with a saved test replay.
 */
async function windowAfterReload(): Promise<{ harness: Harness; key: string }> {
  const harness = await workspaceHarness()
  const saved = await saveTwoStopNodeHistory(harness.service.nodeHistoryStore!)
  harness.acknowledgeContext()
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  harness.applicationGroupMarkers.set('codebook.applicationGroup.v1', {
    writer: 'the window before the reload',
    version: 1,
    column: 1,
    groupCount: 2,
    layout: { orientation: 0, groups: [{ size: 650 }, { size: 650 }] },
  })
  harness.leaveEmptyLockedGroup(1)
  harness.closeDisposedPanelTabsLater()
  return { harness, key: `node-test:${saved.studyId}` }
}

/** Opens the replay from the Learning Library, and goes back to the chat for the next question. */
async function openReplayThenAsk(harness: Harness, key: string): Promise<void> {
  await harness.reader.savedReplays.open(key)
  await waitUntil(
    () => columns(harness).flat().includes('Captured-theme.ts'),
    'the replay’s source',
  )
  harness.hideSummary()
  harness.focusChatInSecondarySideBar()
}

// protects=an empty locked column stands on the right through and after the run, because the output stood beside it and VS Code opened the stopped source in a third one (seen natively).
test('a run after a replay in a reloaded window puts its output into the empty column that is left', async () => {
  // Arrange
  const { harness, key } = await windowAfterReload()
  try {
    await openReplayThenAsk(harness, key)
    const columnsDuringReplay = columns(harness)

    // Act
    await harness.reader.makeWayForRun(false)
    const { slot } = await startRunOutput(harness)
    slot.writeText('rules: 12\n')

    // Assert
    assert.deepEqual(columnsDuringReplay, [
      ['codebook · Application'],
      ['Captured-theme.ts'],
    ])
    assert.deepEqual(columns(harness), [[OUTPUT]])
  } finally {
    await harness.close()
  }
})

// protects=a replay's bottom panel that the reload brought back takes a third of the window from the run, although nobody opened it in this window (seen natively).
for (const isReplayOpenedAgain of [true, false])
  test(`a replay’s bottom panel that the reload brought back closes when a run starts, ${isReplayOpenedAgain ? 'after the learner opened the replay again' : 'also when no replay was opened since'}`, async () => {
    // Arrange
    const { harness, key } = await windowAfterReload()
    harness.applicationGroupMarkers.set(REPLAY_PANEL_CLAIM_KEY, true)
    try {
      await showPanel(harness)
      const heightAfterReload = harness.bottomPanelHeightPx()
      if (isReplayOpenedAgain) await openReplayThenAsk(harness, key)
      else harness.focusChatInSecondarySideBar()

      // Act
      await harness.reader.makeWayForRun(false)

      // Assert
      assert.equal(heightAfterReload, 260)
      assert.equal(harness.bottomPanelHeightPx(), 0)
      // The question came from the chat, which keeps the keyboard.
      assert.equal(
        harness.commands.at(
          harness.commands.lastIndexOf('workbench.action.closePanel') + 1,
        ),
        'workbench.action.focusAuxiliaryBar',
      )
    } finally {
      await harness.close()
    }
  })

for (const when of [
  'opened before the reload',
  'opened after a run found it closed',
] as const)
  // protects=a panel the learner opened closes with the run, or goes on showing the ended replay with its title and its exit code (seen natively).
  test(`a bottom panel the learner ${when} stays during a run and shows no ended replay`, async () => {
    // Arrange
    const { harness, key } = await windowAfterReload()
    try {
      if (when === 'opened after a run found it closed') {
        // The replay's panel was open before the reload, and the editor did not bring it back.
        harness.applicationGroupMarkers.set(REPLAY_PANEL_CLAIM_KEY, true)
        await harness.reader.makeWayForRun(false)
      }
      await showPanel(harness)
      await openReplayThenAsk(harness, key)
      const duringReplay = harness.playbackPanelMessages.at(-1)

      // Act
      await harness.reader.makeWayForRun(false)

      // Assert
      const duringRun = harness.playbackPanelMessages.at(-1)
      assert.equal(harness.bottomPanelHeightPx(), 260)
      assert.notEqual(duringReplay?.nodeHistory, undefined)
      assert.equal(duringRun?.nodeHistory, undefined)
      assert.equal(duringRun?.recording, undefined)
      assert.equal(duringRun?.model.noStudySelected, true)
    } finally {
      await harness.close()
    }
  })

// protects=the bottom panel says "Runtime — preparing" with Return to current pause, Continue inspected pause and Stop through the whole run and long after its end (seen natively in Devin Desktop); fails_when=only an open Study is told how the run goes on.
test('a bottom panel the learner has open follows a run without a page while no Study is open', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    readerSeams(harness).stopOwnTimer()
    await harness.reader.close()
    await showPanel(harness)
    const run = addNodeTestRun(harness.service, 'preparing')
    const shown: unknown[] = []
    const readPanel = async (): Promise<void> => {
      await readerSeams(harness).refresh()
      const panel = harness.playbackPanelMessages.at(-1)
      shown.push([panel?.liveState, panel?.liveRunHasNoPage])
    }

    // Act
    await readPanel()
    run.nodePhase = 'paused'
    await readPanel()
    run.nodePhase = 'completed'
    await readPanel()
    run.stopped = true
    await readPanel()

    // Assert
    assert.deepEqual(shown, [
      ['preparing', true],
      ['paused', true],
      ['completed', true],
      ['stopped', undefined],
    ])
    assert.equal(harness.reader.presentationState().state, 'closed')
  } finally {
    await harness.close()
  }
})

// protects=the refresh of a closed Study builds its whole message four times a second for a panel nobody sees.
test('a hidden bottom panel is told nothing of a run', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    readerSeams(harness).stopOwnTimer()
    await harness.reader.close()
    await showPanel(harness)
    await harness.editor.commands.executeCommand('workbench.action.closePanel')
    const messagesBefore = harness.playbackPanelMessages.length

    // Act
    addNodeTestRun(harness.service, 'paused')
    await readerSeams(harness).refresh()

    // Assert
    assert.equal(harness.playbackPanelMessages.length, messagesBefore)
  } finally {
    await harness.close()
  }
})

// protects=the bottom panel of a reloaded window shows the browser study the window before had selected, with Open article and "Recording not verified in this reader", although nothing is open (seen natively in VS Code); or Open Study Workspace has forgotten that study.
test('a bottom panel that a reload brought back shows no study of the window before, and Open Study Workspace still opens it', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    const { studyId } = harness
    const selectedBefore = harness.reader['selection'].studyId
    await harness.reader.close()
    await harness.reader.dispose()
    const reader = harness.createReader()

    // Act
    await showPanel(harness)
    await harness.resolveRestoredObservedMoments()
    const afterReload = harness.playbackPanelMessages.at(-1)!
    await reader.open()

    // Assert
    assert.equal(selectedBefore, studyId)
    assert.equal(afterReload.model.noStudySelected, true)
    assert.equal(afterReload.study, undefined)
    assert.equal(reader['selection'].studyId, studyId)
    assert.equal(harness.playbackPanelMessages.at(-1)!.study?.id, studyId)
  } finally {
    await harness.close()
  }
})
