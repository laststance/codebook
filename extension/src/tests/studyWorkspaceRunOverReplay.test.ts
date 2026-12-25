import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { readerSeams, recordedReaderHarness } from './studyWorkspaceHarness'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { lastView, saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** The tabs of the learner's own column in every window of this file. */
const LEARNERS_TABS = ['article-source.ts', 'dw']

/** Reads the tabs of the editor's columns from left to right. */
function columns(harness: Harness): string[][] {
  return harness.groups.map((group) => group.tabs.map(({ label }) => label))
}

/** Makes a window with the learner's `dw`, a closed reader, and a saved browser replay and test replay. */
async function windowWithReplays() {
  const harness = await recordedReaderHarness(true, true)
  const saved = await saveTwoStopNodeHistory(harness.service.nodeHistoryStore!)
  await harness.reader.close()
  harness.acknowledgeContext()
  readerSeams(harness).stopOwnTimer()
  harness.useNativeLayout({ orientation: 0, groups: [{ size: 1300 }] })
  harness.focusMutableDraft('dw', 1)
  harness.closeDisposedPanelTabsLater()
  return {
    harness,
    keys: {
      'browser replay': `browser:${harness.studyId}`,
      'test replay': `node-test:${saved.studyId}`,
    },
  }
}

/**
 * Holds the reader at the progress it reads first while it opens, before it counts as open.
 * @returns `entered` once the reader waits there, and what lets it go on.
 */
function holdNextProgressRead(harness: Harness): {
  entered: Promise<void>
  release(): void
} {
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>((resolve) => {
      enter = resolve
    }),
    held = new Promise<void>((resolve) => {
      release = resolve
    })
  const refreshProgress = harness.reader['refreshProgress'].bind(harness.reader)
  harness.reader['refreshProgress'] = async (...args): Promise<void> => {
    harness.reader['refreshProgress'] = refreshProgress
    enter()
    await held
    return refreshProgress(...args)
  }
  return { entered, release }
}

/** Opens a replay from the Learning Library and moves the test replay to its second stop. */
async function openReplay(harness: Harness, key: string): Promise<void> {
  await harness.reader.savedReplays.open(key)
  await harness.controller.settle()
  await waitUntil(
    () =>
      columns(harness)
        .flat()
        .some((tab) => tab.startsWith('Captured-')),
    'the recorded source',
  )
}

for (const kind of ['browser replay', 'test replay'] as const)
  // protects=an open replay costs the next question a refused run, and leaves its Application tab, its recorded source, a session "Not recorded at this moment" in Call Stack and its bottom panel beside the new run (seen natively); fails_when=a run that needs no Study pane leaves any of them
  test(`a run that needs no Study pane ends an open ${kind} with all it opened`, async () => {
    // Arrange
    const { harness, keys } = await windowWithReplays()
    try {
      await openReplay(harness, keys[kind])
      await waitUntil(
        () => harness.reader['replayPanel'].isStillReplays(),
        'the panel to be known as the replay’s',
      )
      harness.hideSummary()
      harness.focusChatInSecondarySideBar()
      const columnsBefore = columns(harness)
      const commandsBefore = harness.commands.length

      // Act
      await harness.reader.makeWayForRun(false)

      // Assert
      assert.equal(columnsBefore.length, 2)
      assert.deepEqual(columns(harness), [LEARNERS_TABS])
      assert.equal(harness.reader.presentationState().state, 'closed')
      assert.equal(harness.bottomPanelHeightPx(), 0)
      assert.deepEqual(
        harness.historicalDebuggers.map(({ available }) => available),
        [false],
      )
      // The keyboard went to the chat with the panel, and nothing took it afterwards.
      const commands = harness.commands.slice(commandsBefore)
      assert.equal(
        commands.filter((command) => /focus/i.test(command)).join(),
        'workbench.action.focusAuxiliaryBar',
      )
    } finally {
      await harness.close()
    }
  })

for (const kind of ['browser replay', 'test replay'] as const)
  for (const run of ['a run without a page', 'a browser run'] as const)
    // protects=a replay the learner opened a moment before the question goes on opening: its panes and its debug session then stand over the live run; fails_when=the start only looks at a reader that is open already
    test(`${run} that starts while a ${kind} is still opening ends that opening`, async () => {
      // Arrange
      const { harness, keys } = await windowWithReplays()
      try {
        harness.letStartsOpenStudy()
        const entry = holdNextProgressRead(harness)
        const opening = harness.reader.savedReplays.open(keys[kind])
        await entry.entered
        const stateAtStart = harness.reader.presentationState().state

        // Act
        const start = harness.reader.makeWayForRun(run === 'a browser run')
        entry.release()
        await Promise.all([opening, start])
        await harness.controller.settle()

        // Assert
        assert.equal(stateAtStart, 'closed')
        const { state, reader } = harness.reader.presentationState()
        assert.equal(harness.reader['showsReplay'](), false)
        assert.deepEqual(
          harness.historicalDebuggers.filter(({ available }) => available),
          [],
        )
        if (run === 'a browser run') {
          assert.equal(state, 'open')
          assert.equal(reader.contentTab, 'live')
        } else {
          assert.equal(state, 'closed')
          assert.deepEqual(columns(harness), [LEARNERS_TABS])
        }
      } finally {
        await harness.close()
      }
    })

// protects=a run starts over a replay that is only half closed, because the editor kept one of its tabs: the reader went on showing the replay beside the live output; fails_when=the refused tab ends the Close before the reader lets go of its panes, or nobody tells the learner of the tab
test('a run ends the replay also when the editor keeps the tab of its recorded source, and says so', async () => {
  // Arrange
  const { harness, keys } = await windowWithReplays()
  try {
    await openReplay(harness, keys['test replay'])
    const allowClose = harness.refuseCloseOfTabsShowing('Captured-')

    // Act
    await harness.reader.makeWayForRun(false)
    const columnsDuringRun = columns(harness)
    allowClose()

    // Assert
    assert.equal(harness.reader.presentationState().state, 'closed')
    assert.deepEqual(columnsDuringRun, [
      [...LEARNERS_TABS, 'Captured-theme.ts'],
    ])
    assert.deepEqual(
      harness.historicalDebuggers.map(({ available }) => available),
      [false],
    )
    assert.deepEqual(
      harness.warningDialogs.map(({ title }) => title),
      [
        'The editor kept a tab of the replay open: "Captured-theme.ts". It does not belong to the new run; close it yourself.',
      ],
    )
  } finally {
    await harness.close()
  }
})

// protects=a script the learner asked for is refused, because the editor kept a tab while they closed the Study: the refusal names a tab the script has nothing to do with.
test("a run that needs no Study pane goes on when the learner's own Close fails at that moment", async () => {
  // Arrange
  const { harness } = await windowWithReplays()
  try {
    await harness.reader.open()
    const closeOwnedEditorTabs = harness.reader['closeOwnedEditorTabs'].bind(
      harness.reader,
    )
    harness.reader['closeOwnedEditorTabs'] = async (): Promise<never> => {
      harness.reader['closeOwnedEditorTabs'] = closeOwnedEditorTabs
      throw new Error('The editor refused to close "Captured-theme.ts".')
    }
    const learnersClose = harness.reader.close().then(
      () => 'closed',
      (error: Error) => error.message,
    )

    // Act
    await harness.reader.makeWayForRun(false)

    // Assert
    assert.equal(
      await learnersClose,
      'The editor refused to close "Captured-theme.ts".',
    )
  } finally {
    await harness.close()
  }
})

// protects=the run that starts stops itself, because closing the Study stops the current run.
test('closing a replay for a run leaves the current run alone', async () => {
  // Arrange
  const { harness, keys } = await windowWithReplays()
  try {
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    const run = [...harness.service.records.values()].at(-1)!
    await run.preparation
    await openReplay(harness, keys['test replay'])

    // Act
    await harness.reader.makeWayForRun(false)

    // Assert
    assert.equal(harness.reader.presentationState().state, 'closed')
    assert.equal(run.stopped, false)
  } finally {
    await harness.close()
  }
})

// protects=the learner loses the place they were reading when a new question closes the replay.
test('a replay a run closed opens again where the learner left it', async () => {
  // Arrange
  const { harness, keys } = await windowWithReplays()
  try {
    await openReplay(harness, keys['test replay'])
    harness.receiveContext({
      type: 'node-history-step',
      revision: lastView(harness)!.revision,
      studyId: keys['test replay'].slice('node-test:'.length),
      direction: 'next',
      unit: 'stop',
    })
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the second stop',
      READER_RESULT_BOUND_MS,
    )

    // Act
    await harness.reader.makeWayForRun(false)
    await harness.reader.savedReplays.open(keys['test replay'])
    await waitUntil(
      () => lastView(harness)?.nodeHistoryPosition?.sequence !== undefined,
      'the replay',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 4)
  } finally {
    await harness.close()
  }
})

// protects=after codebook_return_current the empty Application, `Captured-overview.mts` and the replay's debug session stand behind the output of a script (seen natively).
test('the live panes a return prepared go when a run starts that needs none', async () => {
  // Arrange
  const { harness, keys } = await windowWithReplays()
  try {
    await openReplay(harness, keys['test replay'])
    const state = harness.reader.presentationState()
    await harness.reader.returnToCurrent(
      {
        presentationId: state.presentationId,
        expectedRevision: state.reader.contentRevision,
      },
      'agent',
    )
    const debuggersAfterReturn = harness.historicalDebuggers.map(
      ({ available }) => available,
    )
    const columnsAfterReturn = columns(harness)

    // Act
    await harness.reader.makeWayForRun(false)

    // Assert
    assert.deepEqual(debuggersAfterReturn, [false])
    assert.deepEqual(columnsAfterReturn[0], ['codebook · Application'])
    assert.deepEqual(columns(harness), [LEARNERS_TABS])
  } finally {
    await harness.close()
  }
})

// protects=the Study a learner reads in closes because the chat runs a script.
test('a run that needs no Study pane leaves an open Study as it is', async () => {
  // Arrange
  const { harness } = await windowWithReplays()
  try {
    await harness.reader.open()
    const columnsBefore = columns(harness)

    // Act
    await harness.reader.makeWayForRun(false)

    // Assert
    assert.equal(harness.reader.presentationState().state, 'open')
    assert.deepEqual(columns(harness), columnsBefore)
  } finally {
    await harness.close()
  }
})

for (const leave of ['returns to the current run', 'closes the Study'] as const)
  // protects=the panel with a replay's controls stays, with "No study is open" in it, after the learner left the replay.
  test(`the bottom panel a replay opened goes when the learner ${leave}`, async () => {
    // Arrange
    const { harness, keys } = await windowWithReplays()
    try {
      await openReplay(harness, keys['test replay'])
      await waitUntil(
        () => harness.reader['replayPanel'].isStillReplays(),
        'the panel to be known as the replay’s',
      )

      // Act
      if (leave === 'closes the Study') await harness.reader.close()
      else await harness.reader.action('return-current', true)

      // Assert
      assert.equal(harness.bottomPanelHeightPx(), 0)
      assert.deepEqual(
        harness.historicalDebuggers.map(({ available }) => available),
        [false],
      )
    } finally {
      await harness.close()
    }
  })

// protects=a run that is over and released still offers Return to current pause, Continue inspected pause and Stop in the bottom panel and the Study (seen natively).
test('a released run offers no control in any pane', async () => {
  // Arrange
  const { harness } = await windowWithReplays()
  try {
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    const run = [...harness.service.records.values()].at(-1)!
    await run.preparation
    // A script, a Bash, a Rust and a Swift run go on naming their own end after their release.
    const stateOf = harness.service.state.bind(harness.service)
    harness.service.state = (record) => ({ ...stateOf(record), state: 'ended' })
    const before = harness.reader.inspect().view?.liveState

    // Act
    await harness.service.stop({
      instanceId: harness.service.instanceId,
      runId: run.id,
    })

    // Assert
    assert.equal(before, 'ended')
    assert.equal(harness.reader.inspect().view?.liveState, 'stopped')
  } finally {
    await harness.close()
  }
})
