import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import {
  LEARNING_LIBRARY_OPEN_COMMAND,
  OPEN_SAVED_REPLAY_COMMAND,
} from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { openReplayForChat } from '../utils/openReplayForChat'
import { registerLearningLibrary } from '../utils/registerLearningLibrary'

import {
  articleRecordingLayoutHarness,
  readerSeams,
  recordedReaderHarness,
  workspaceHarness,
} from './studyWorkspaceHarness'
import {
  openByChat,
  waitingNotice,
  windowWithTwoFiles,
} from './utils/chatOpensReplay'
import { createFakeLearningLibraryEditor } from './utils/fakeLearningLibraryEditor'
import { runScriptHistory } from './utils/nodeScriptHistoryFixture'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import {
  REPLAY_KINDS,
  type ReplayKind,
  windowWithSavedReplay,
} from './utils/savedReplayOfKind'
import { repositoryOf } from './utils/serverWorkspaceHarness'
import { lastView, saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

type Harness = Awaited<ReturnType<typeof workspaceHarness>>
type RecordedHarness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** What the learner presses to open a saved replay, as the window's own commands run it. */
const ENTRIES = {
  'a row of the Learning Library': (harness, { key }) =>
    learningLibraryOf(harness).run(LEARNING_LIBRARY_OPEN_COMMAND, key),
  'Open Saved Replay…': (harness, { key }) => {
    const library = learningLibraryOf(harness)
    library.answerQuickPicks((items) => items.find((item) => item.key === key))
    return library.run(OPEN_SAVED_REPLAY_COMMAND)
  },
  'the status bar': async (harness, { studyId }) => {
    // The item's command names the study alone.
    await harness.reader.openLearningReplay(studyId)
  },
} satisfies Record<
  string,
  (harness: Harness, replay: { key: string; studyId: string }) => Promise<void>
>

/** Registers the Learning Library over the window's own saved replays, with its commands to press. */
function learningLibraryOf(harness: Harness) {
  const library = createFakeLearningLibraryEditor()
  registerLearningLibrary({
    ...library.options,
    savedReplays: async () => harness.reader.savedReplays,
  })
  return library
}

/** Presses Next stop as the replay's strip does and waits until the next stop is shown. */
async function goToNextStop(harness: Harness, studyId: string): Promise<void> {
  const before = harness.historicalDebugPresentations.length
  harness.receiveContext({
    type: 'node-history-step',
    revision: lastView(harness)!.revision,
    studyId,
    direction: 'next',
    unit: 'stop',
  })
  await waitUntil(
    () =>
      harness.historicalDebugPresentations.length > before &&
      !lastView(harness)?.nodeHistoryPosition?.pending,
    'the next stop',
    READER_RESULT_BOUND_MS,
  )
}

/** Moves a page's replay to a time and waits until it stands there. */
async function seekTo(
  { controller, studyId }: RecordedHarness,
  positionMs: number,
): Promise<void> {
  controller.command({
    action: 'seek',
    studyId,
    expectedRevision: controller.state().revision,
    positionMs,
  })
  await controller.settle()
}

/** The learner works in one file, without a pane of Codebook. */
async function windowWithOneFile(harness: RecordedHarness): Promise<void> {
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.focusMutableDraft('actions.ts', 1)
}

/** The learner looks at the replay of a test, whose Application pane stands. */
async function windowWithAnotherReplay(
  harness: RecordedHarness,
): Promise<void> {
  const { studyId } = await saveTwoStopNodeHistory(
    harness.service.nodeHistoryStore!,
  )
  await harness.reader.action('retry')
  await harness.reader.openLearningReplay(studyId)
  harness.variablesViewReveals.length = 0
}

/** Narrows a window made for a page's replay. */
function asRecorded(harness: Harness): RecordedHarness {
  assert.ok('controller' in harness)
  return harness as RecordedHarness
}

/** What the learner sees of the opened moment in Run and Debug, and what became of their keyboard. */
const runAndDebugOf = (harness: Harness) => ({
  reveals: harness.variablesViewReveals,
  areValuesListed: harness.nativeVariablesView().valuesListed,
  recordedValue:
    harness.historicalDebugPresentations.at(-1)?.snapshot?.variables[0]?.value,
  listCommands: harness.commands.filter((name) => name.startsWith('list.')),
})

/** The value the first recorded stop of each kind's fixture holds. */
const FIRST_VALUES: Record<ReplayKind, string> = {
  'page run': 'dark',
  'test run': 'dark',
  'server run': '7',
  'script run': '7',
  'Rust test run': '"dta"',
  'Rust binary run': '21',
  'Swift test run': 'Price',
  'Bash script run': '"data"',
  'PHP test run': 'App\\Cart',
  'Chrome extension run': '"ping"',
}

for (const kind of Object.keys(REPLAY_KINDS) as ReplayKind[])
  for (const entry of Object.keys(ENTRIES) as (keyof typeof ENTRIES)[])
    // protects=a learner who opens a saved replay and sees the library in the side bar, with no recorded value and no call stack until they find Show Variables (seen natively in three editors); fails_when=Run and Debug does not come forward at the open, comes after the stop was given to the debugger (Variables then keeps its first scope closed), takes the keyboard, or comes back at the next stop; no_claim=that a real editor shows the view
    test(`a ${kind}'s replay opened from ${entry} shows its recorded values in Run and Debug at once, and a later stop leaves the side bar alone`, async (context) => {
      // Arrange: a new window, whose Variables were never drawn.
      const { harness, ...replay } = await windowWithSavedReplay(kind, context)
      try {
        harness.hideNativeVariables('never-opened')

        // Act
        await ENTRIES[entry](harness, replay)
        const opened = structuredClone(runAndDebugOf(harness))
        if (kind === 'page run') await seekTo(asRecorded(harness), 20)
        else await goToNextStop(harness, replay.studyId)

        // Assert
        assert.deepEqual(opened, {
          reveals: [{ preserveFocus: true, presentedMoments: 0 }],
          areValuesListed: true,
          recordedValue: FIRST_VALUES[kind],
          listCommands: [],
        })
        assert.equal(harness.variablesViewReveals.length, 1)
      } finally {
        await harness.close()
      }
    })

for (const kind of Object.keys(REPLAY_KINDS) as ReplayKind[])
  // protects=a learner who closed the Study workspace and comes back with Codebook: Open Study Workspace: the replay stands there again with its values, whatever kind of run it is of; fails_when=only a page's replay is opened again, the others come back as a summary beside an empty debugger and a strip whose controls do nothing; no_claim=that a real editor shows the view
  test(`a closed ${kind}'s replay that Open Study Workspace brings back shows its recorded values in Run and Debug, and a later stop leaves the side bar alone`, async (context) => {
    // Arrange
    const { harness, studyId, key } = await windowWithSavedReplay(kind, context)
    try {
      await harness.reader.savedReplays.open(key)
      await harness.reader.close()
      harness.hideNativeVariables('never-opened')
      const presentedBefore = harness.historicalDebugPresentations.length

      // Act
      await harness.reader.open()
      if (kind === 'page run') await asRecorded(harness).controller.settle()
      const opened = structuredClone(runAndDebugOf(harness))
      if (kind === 'page run') await seekTo(asRecorded(harness), 20)
      else await goToNextStop(harness, studyId)

      // Assert
      assert.deepEqual(opened, {
        reveals: [
          { preserveFocus: true, presentedMoments: 0 },
          { preserveFocus: true, presentedMoments: presentedBefore },
        ],
        areValuesListed: true,
        recordedValue: FIRST_VALUES[kind],
        listCommands: [],
      })
      assert.equal(harness.variablesViewReveals.length, 2)
    } finally {
      await harness.close()
    }
  })

// protects=the same learner's place: they left at the second stop, and the strip works there; fails_when=the replay starts again at its first stop, or its transport is gone until another open
test('a closed test run’s replay comes back at the stop the learner left, with its playback controls', async (context) => {
  // Arrange
  const { harness, studyId, key } = await windowWithSavedReplay(
    'test run',
    context,
  )
  try {
    await harness.reader.savedReplays.open(key)
    const firstStop = lastView(harness)?.nodeHistoryPosition?.sequence
    await goToNextStop(harness, studyId)
    const leftAt = lastView(harness)?.nodeHistoryPosition?.sequence
    await harness.reader.close()

    // Act
    await harness.reader.open()

    // Assert
    assert.notEqual(leftAt, firstStop)
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, leftAt)
    assert.equal(lastView(harness)?.nodeHistoryPlayback?.sequence, leftAt)
    assert.deepEqual(harness.errorMessages, [])
  } finally {
    await harness.close()
  }
})

// protects=a learner who chooses another study while the closed replay still comes back: the newer choice stays; fails_when=the replay that comes back is opened after it and takes its place
test('another replay chosen while Open Study Workspace still brings the closed one back stays on screen', async (context) => {
  // Arrange
  const { harness, key } = await windowWithSavedReplay('test run', context)
  try {
    const chosen = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.savedReplays.open(key)
    await harness.reader.close()
    const store = harness.service.nodeHistoryStore!
    const read = store.read.bind(store)
    let finishRead = (): void => {}
    const isReading = new Promise<void>((resolve) => {
      store.read = async (studyId) => {
        if (studyId === chosen.studyId) {
          resolve()
          await new Promise<void>((finish) => (finishRead = finish))
        }
        return read(studyId)
      }
    })
    const entry = harness.holdNextCommand('codebook.learningSummary.focus')
    const opening = harness.reader.open()
    await entry.started

    // Act: the chosen one is still being read when the entry ends.
    harness.receiveContext({
      type: 'node-history',
      revision: lastView(harness)!.revision,
      studyId: chosen.studyId,
    })
    await isReading
    entry.release()
    await opening
    finishRead()
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence !== undefined &&
        !lastView(harness)?.loading,
      'a replay to stand on the screen',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(harness.reader.shownReplayStudyId(), chosen.studyId)
  } finally {
    await harness.close()
  }
})

// protects=a learner whose chat arranges the reader: a replay they closed does not come up in front of what the chat shows; fails_when=every entry into a closed reader opens the kept replay
test('an entry for the chat brings no values of the closed replay forward', async (context) => {
  // Arrange
  const { harness, key } = await windowWithSavedReplay('test run', context)
  try {
    await harness.reader.savedReplays.open(key)
    await harness.reader.close()
    const presentedBefore = harness.historicalDebugPresentations.length

    // Act
    await harness.reader.open(undefined, 'study', false, true)

    // Assert
    assert.equal(harness.variablesViewReveals.length, 1)
    assert.equal(harness.historicalDebugPresentations.length, presentedBefore)
  } finally {
    await harness.close()
  }
})

// protects=the reader who closed the Study workspace and comes back with a click on a step in the Learning Outline: the replay opens again there, and so do its values; fails_when=only the library's entries count as an open, or the outline's click during the replay, a seek, brings the view back
test('a click in the Learning Outline that opens the closed replay again shows its values, and the next click leaves the side bar alone', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const [item] = harness.reader['message']().model.progressByItem
    assert.ok(item)
    await harness.reader.close()
    const revealsBefore = harness.variablesViewReveals.length

    // Act
    await harness.reader.select(item.id)
    await harness.controller.settle()
    const revealsAtOpen = harness.variablesViewReveals.length
    await seekTo(harness, 20)
    await harness.reader.select(item.id)
    await harness.controller.settle()

    // Assert
    assert.equal(revealsBefore, 0)
    assert.equal(revealsAtOpen, 1)
    assert.equal(harness.controller.state().presentedMs, 100)
    assert.equal(harness.variablesViewReveals.length, 1)
  } finally {
    await harness.close()
  }
})

// protects=a learner who opens the recording of the study they read, with the Study pane's Recording tab; fails_when=only the Learning Library's entries count as an open, or one the reader refused is made up for by a later seek
test("the Study pane's Recording tab shows the recorded values at the open, and a refused open leaves nothing for a later seek", async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    const pressRecording = (): Promise<void> =>
      readerSeams(harness).receive(
        {
          type: 'tab',
          tab: 'recording',
          revision: harness.reader.inspect().view!.revision,
        },
        'context',
      )

    // Act
    await pressRecording()
    await harness.controller.settle()
    const atOpen = structuredClone(runAndDebugOf(harness))
    harness.reader['assertPresentationIdle'] = (): void => {
      throw new Error('A layout change is under way.')
    }
    const refusal = await pressRecording().then(() => 'opened', String)
    Reflect.deleteProperty(harness.reader, 'assertPresentationIdle')
    await seekTo(harness, 20)

    // Assert
    assert.deepEqual(atOpen, {
      reveals: [{ preserveFocus: true, presentedMoments: 0 }],
      areValuesListed: true,
      recordedValue: 'dark',
      listCommands: [],
    })
    assert.match(refusal, /A layout change is under way/)
    assert.equal(harness.variablesViewReveals.length, 1)
  } finally {
    await harness.close()
  }
})

// protects=a learner whose recording did not open when they chose it, and who writes a commit message when their chat opens it later: the chat's open changes no side bar; fails_when=the learner's failed open waits on and brings Run and Debug forward for the chat's
test('a recording the learner chose that failed to open brings nothing forward when the chat opens it later', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.reader['ensureReplayViewport'] = async () => {
      throw new Error('The Application pane did not answer.')
    }
    await readerSeams(harness).receive(
      {
        type: 'tab',
        tab: 'recording',
        revision: harness.reader.inspect().view!.revision,
      },
      'context',
    )
    await harness.controller.settle()
    const atFailure = harness.controller.state().readiness
    Reflect.deleteProperty(harness.reader, 'ensureReplayViewport')

    // Act
    openByChat(harness)
    await harness.controller.settle()

    // Assert
    assert.equal(atFailure, 'failed')
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal(harness.variablesViewReveals.length, 0)
  } finally {
    await harness.close()
  }
})

// protects=a learner who opens the replay on screen from the Learning Library once more, because its values went behind another view; fails_when=the open is taken for one that has shown its values, because no moment is presented again
test('a replay on screen that the learner opens again from the Learning Library brings its values to the front again', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    const key = `browser:${harness.studyId}`
    await harness.reader.savedReplays.open(key)
    const shownBefore = harness.historicalDebugPresentations.length

    // Act
    await harness.reader.savedReplays.open(key)

    // Assert
    assert.equal(harness.historicalDebugPresentations.length, shownBefore)
    assert.deepEqual(harness.variablesViewReveals, [
      { preserveFocus: true, presentedMoments: 0 },
      { preserveFocus: true, presentedMoments: shownBefore },
    ])
  } finally {
    await harness.close()
  }
})

// protects=a learner whose Variables view is first drawn while the stop stands already, which VS Code leaves with a closed first scope: the values open all the same, and the keyboard is back in the Learning summary; fails_when=the first scope stays closed, or the keyboard stays in Variables
test('Variables that are first drawn after the stop was shown open their first scope for the learner and give the keyboard back to the Learning summary', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    const key = `browser:${harness.studyId}`
    await harness.reader.savedReplays.open(key)
    harness.hideNativeVariables('never-opened')
    harness.receiveContext({ type: 'pane-focus', focused: true })
    const commandsBefore = harness.commands.length

    // Act
    await harness.reader.savedReplays.open(key)
    await waitUntil(
      () => harness.commands.at(-1) === 'codebook.learningSummary.focus',
      'the keyboard to be back in the Learning summary',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(harness.nativeVariablesView().valuesListed, true)
    const commandsRun = harness.commands
      .slice(commandsBefore)
      // A read of the editor area's width changes nothing in the window.
      .filter((name) => name !== 'vscode.getEditorLayout')
    assert.deepEqual(commandsRun.slice(-5), [
      'workbench.debug.action.focusVariablesView',
      'workbench.debug.action.focusVariablesView',
      'list.focusFirst',
      'list.expand',
      'codebook.learningSummary.focus',
    ])
  } finally {
    await harness.close()
  }
})

// protects=the same learner in Cursor, whose summary stands in the Application pane: the values stay in view when the keyboard goes back; fails_when=the summary's side bar view is opened for the keyboard and covers the values, or the keyboard stays in Variables; no_claim=Cursor's own keyboard
test('in Cursor the keyboard goes back to the Learning summary below the application, and the values stay in view', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Cursor')
    const key = `browser:${harness.studyId}`
    await harness.reader.savedReplays.open(key)
    harness.hideNativeVariables('never-opened')
    harness.summaryPart.say({ type: 'pane-focus', focused: true })
    const takenBefore = harness.summaryPart.keyboardTaken

    // Act
    await harness.reader.savedReplays.open(key)
    await waitUntil(
      () =>
        harness.nativeVariablesView().valuesListed &&
        harness.summaryPart.keyboardTaken > takenBefore,
      'the keyboard to be back in the Learning summary',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(harness.commands.at(-1), 'list.expand')
    assert.equal(
      harness.commands.includes('codebook.learningSummary.focus'),
      false,
    )
  } finally {
    await harness.close()
  }
})

// protects=a learner who clicked into the Explorer or began to type in the chat while the replay opened: no list command moves in the list they went to; fails_when=the first scope is opened with a keyboard that Codebook's own views no longer have
test('a first scope that stays closed is left so once the keyboard is outside Codebook’s own views', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    const key = `browser:${harness.studyId}`
    await harness.reader.savedReplays.open(key)
    harness.hideNativeVariables('never-opened')
    harness.receiveContext({ type: 'pane-focus', focused: false })
    const waited: string[] = []
    const { current } = harness.reader['replayDebuggers']
    assert.ok(current)
    const awaitRetrieval = current.awaitRetrieval.bind(current)
    current.awaitRetrieval = async (stage, timeoutMs) => {
      const isRetrieved = await awaitRetrieval(stage, timeoutMs)
      waited.push(stage)
      return isRetrieved
    }

    // Act
    await harness.reader.savedReplays.open(key)
    harness.clickAnotherList()
    await waitUntil(
      () => waited.includes('values'),
      'the wait for the values to end',
      READER_RESULT_BOUND_MS,
    )
    await new Promise(setImmediate)

    // Assert
    assert.deepEqual(harness.anotherListView(), {
      firstRowFocused: false,
      firstRowExpanded: false,
    })
    assert.equal(
      harness.commands.some((name) => name.startsWith('list.')),
      false,
    )
  } finally {
    await harness.close()
  }
})

/** The windows in which a chat's open needs no key of the learner: the editor adds the replay's group beside the first one, which is the active one already, or the Application pane of the last run or replay stands. */
const WINDOWS_WITH_A_PLACE = [
  {
    name: 'VS Code with one editor group',
    appName: 'Visual Studio Code',
    isSummaryShown: false,
  },
  {
    name: 'Devin Desktop with one editor group',
    appName: 'Devin',
    isSummaryShown: false,
  },
  {
    name: 'Cursor with an Application pane',
    appName: 'Cursor',
    isSummaryShown: true,
  },
  {
    name: 'Cursor with an Application pane and the Learning summary in a view of its own',
    appName: 'Cursor',
    summaryPlace: 'view',
    isSummaryShown: false,
  },
] as const

for (const row of WINDOWS_WITH_A_PLACE)
  // protects=a learner who writes a commit message in Source Control when their chat opens a page's replay: every letter stands there, and Show Variables brings the values when they want them; fails_when=the chat's open puts Run and Debug or the Learning summary in front of the primary side bar, which takes the view away with the keyboard inside; no_claim=that a real editor keeps the keyboard, which the native check sees
  test(`in ${row.name} a commit message the learner is typing stays whole when the chat opens a page's replay`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      harness.useHostAppName(row.appName)
      if ('summaryPlace' in row)
        await harness.globalState.update(
          'codebook.learningSummary.place.v1',
          row.summaryPlace,
        )
      if (row.appName === 'Cursor') await windowWithAnotherReplay(harness)
      else await windowWithOneFile(harness)
      // Source Control stands in front of the side bar where that view is.
      if ('summaryPlace' in row) harness.hideSummary()
      harness.hideNativeVariables('never-opened')
      harness.typeInSourceControl('fix: ')

      // Act
      openByChat(harness)
      await harness.controller.settle()
      const commitMessage = harness.typeInSourceControl('login')
      const opened = {
        readiness: harness.controller.state().readiness,
        isSummaryShown: harness.isSummaryShown(),
        reveals: harness.variablesViewReveals.length,
        questions: harness.informationMessages.filter(({ items }) =>
          items.includes('Open Replay'),
        ),
      }
      await harness.reader.action('show-variables')

      // Assert: nobody was asked, because no key could be lost.
      assert.equal(commitMessage, 'fix: login')
      assert.deepEqual(opened, {
        readiness: 'ready',
        isSummaryShown: row.isSummaryShown,
        reveals: 0,
        questions: [],
      })
      assert.equal(harness.nativeVariablesView().valuesListed, true)
    } finally {
      await harness.close()
    }
  })

/** The windows without an Application pane in which the editor adds the replay's group only after a focus command. */
const WINDOWS_WITHOUT_A_PLACE = [
  {
    name: 'VS Code with the second editor group active',
    appName: 'Visual Studio Code',
    prepare: windowWithTwoFiles,
  },
  {
    name: 'Cursor without an Application pane',
    appName: 'Cursor',
    prepare: windowWithOneFile,
  },
] as const

for (const { name, appName, prepare } of WINDOWS_WITHOUT_A_PLACE)
  // protects=the same learner where the replay has no place yet: the chat's open waits for their press and takes no letter; once they press, it opens with its values; fails_when=an editor group gets the keyboard while they type, or the press opens nothing; no_claim=how long a real editor shows the notice
  test(`in ${name} a replay the chat opens waits for Open Replay while the learner types a commit message`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      harness.useHostAppName(appName)
      await prepare(harness)
      const notice = waitingNotice(harness)
      harness.typeInSourceControl('fix: ')

      // Act
      openByChat(harness)
      await notice.isAsked
      const whileAsked = {
        commitMessage: harness.typeInSourceControl('login'),
        readiness: harness.controller.state().readiness,
        reveals: harness.variablesViewReveals.length,
      }
      notice.press()
      await harness.controller.settle()

      // Assert
      assert.deepEqual(whileAsked, {
        commitMessage: 'fix: login',
        readiness: 'loading',
        reveals: 0,
      })
      assert.equal(
        harness.informationMessages[0]?.message,
        'Your chat opened a replay. Placing it in this window takes the keyboard for a moment, so Codebook waits until you are ready.',
      )
      assert.equal(harness.controller.state().readiness, 'ready')
      assert.equal(harness.variablesViewReveals.length, 1)
    } finally {
      await harness.close()
    }
  })

// protects=a learner who reads in another program while their chat opens a replay, and types a commit message once they are back: every letter stands there; fails_when=the window without the focus counts as one where nobody types, and the replay takes the keyboard when they return; no_claim=when an editor tells its focus
test('a replay the chat opened while the learner was in another program asks once they are back, and takes no letter', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Cursor')
    await windowWithOneFile(harness)
    const notice = waitingNotice(harness)
    harness.changeWindowFocus(false)

    // Act
    openByChat(harness)
    await waitUntil(
      () => harness.unfocusedWindowReads() > 0,
      'the open looks at the window',
      READER_RESULT_BOUND_MS,
    )
    const messagesWhileAway = harness.informationMessages.length
    harness.changeWindowFocus(true)
    harness.typeInSourceControl('fix: ')
    await notice.isAsked
    const commitMessage = harness.typeInSourceControl('login')
    notice.press()
    await harness.controller.settle()

    // Assert
    assert.equal(messagesWhileAway, 0)
    assert.equal(commitMessage, 'fix: login')
    assert.equal(harness.controller.state().readiness, 'ready')
  } finally {
    await harness.close()
  }
})

// protects=a learner who opens another replay from the library while the chat's notice stands: a late press of the notice leaves their choice alone; fails_when=the waiting open goes on and retires the test replay they look at; no_claim=how long the notice stays on the screen
test('a late press of Open Replay leaves the test replay the learner opened meanwhile', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await windowWithTwoFiles(harness)
    const { studyId } = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    const notice = waitingNotice(harness)
    openByChat(harness)
    await notice.isAsked

    // Act
    await harness.reader.savedReplays.open(`node-test:${studyId}`)
    const chosen = harness.reader.shownReplayStudyId()
    notice.press()
    await harness.controller.settle()

    // Assert
    assert.equal(chosen, studyId)
    assert.equal(harness.reader.shownReplayStudyId(), studyId)
    assert.equal(harness.controller.state().studyId, undefined)
  } finally {
    await harness.close()
  }
})

// protects=the chat of a learner who closes the workspace while its notice stands: it hears at once that its open was replaced, and asks for no press that does nothing; fails_when=the open waits to its time limit and answers with the button's sentence; no_claim=what the chat says
test('Close Study Workspace ends a chat’s open that waits for Open Replay, and the chat is told', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await windowWithTwoFiles(harness)
    const notice = waitingNotice(harness)
    const answer = openReplayForChat(harness.service, {
      instanceId: harness.service.instanceId,
      studyId: harness.studyId,
      action: 'open',
      expectedRevision: harness.controller.state().revision,
    }).then(
      () => 'opened',
      (error: unknown) => (error as { code?: string }).code,
    )
    await notice.isAsked

    // Act
    await harness.reader.close()

    // Assert
    assert.equal(await answer, 'STALE_PLAYBACK')
  } finally {
    await harness.close()
  }
})

// protects=a learner who closes that notice: nothing of their window changes, and the chat hears why; fails_when=the replay opens all the same, or the chat is told that it stands; no_claim=what the chat says to them
test('a learner who closes the notice keeps their window, and the chat is told that the replay was not opened', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await windowWithTwoFiles(harness)
    harness.keepChatsReplayWaiting()
    harness.answerInformationMessages(async () => undefined)
    harness.typeInSourceControl('fix: ')

    // Act
    openByChat(harness)
    await harness.controller.settle()

    // Assert
    assert.equal(harness.typeInSourceControl('login'), 'fix: login')
    assert.equal(harness.controller.state().readiness, 'failed')
    assert.match(
      harness.controller.state().reason ?? '',
      /The learner closed the notice that asks before the replay takes the keyboard, so it was not opened\. They can open it from the Learning Library\./,
    )
    assert.equal(
      harness.commands.includes('workbench.action.newGroupLeft'),
      false,
    )
  } finally {
    await harness.close()
  }
})

// protects=a learner whose chat has just run the code and opens its replay: Run and Debug stands in front since the live stop, and shows the recorded values while they type to the chat; fails_when=the values wait for a press there too, or the open moves the keyboard
test("a page's replay the chat opens shows its values in a Run and Debug that is in front already", async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()

    // Act
    openByChat(harness)
    await harness.controller.settle()

    // Assert
    assert.deepEqual(runAndDebugOf(harness), {
      reveals: [],
      areValuesListed: true,
      recordedValue: 'dark',
      listCommands: [],
    })
    assert.equal(harness.keyboardInView(), true)
  } finally {
    await harness.close()
  }
})

// protects=a learner in Cursor: the values stand in Run and Debug and the Learning summary below the application, both in view after one open; fails_when=the values cover the summary, the summary's side bar view opens over the values, or a notice asks for a place; no_claim=what Cursor draws
test('in Cursor the values and the Learning summary stand in view together after an open', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Cursor')
    harness.shareSummarySideBarWithRunAndDebug()

    // Act
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)

    // Assert
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        reveals: harness.variablesViewReveals.length,
        isSummaryShown: harness.isSummaryShown(),
        summaryViewCommands: harness.commands.filter(
          (command) => command === 'codebook.learningSummary.focus',
        ),
        notices: harness.informationMessages.map((notice) => notice.message),
      },
      {
        readiness: 'ready',
        reveals: 1,
        isSummaryShown: true,
        summaryViewCommands: [],
        notices: [],
      },
    )
  } finally {
    await harness.close()
  }
})

// protects=a chat that names the replay on screen again, as it does before each seek: the learner's own view stays; fails_when=an open the controller answers without a load brings Run and Debug back
test('a chat that opens the replay already on screen leaves the side bar as the learner has it', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)

    // Act
    openByChat(harness)
    await harness.controller.settle()

    // Assert
    assert.equal(harness.variablesViewReveals.length, 1)
  } finally {
    await harness.close()
  }
})

// protects=a learner who told the editor never to open its debug view; fails_when=an open brings it forward all the same, or a later step makes up for it
test('with debug.openDebug at neverOpen a replay the learner opens leaves the side bar alone', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.setOpenDebug('neverOpen')

    // Act
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)
    await harness.controller.settle()
    harness.setOpenDebug('openOnDebugBreak')
    await seekTo(harness, 20)

    // Assert
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal(
      harness.historicalDebugPresentations[0]?.snapshot?.variables[0]?.value,
      'dark',
    )
    assert.deepEqual(harness.variablesViewReveals, [])
  } finally {
    await harness.close()
  }
})

// protects=a learner whose own program is paused in the debugger: its values stay in front of them; fails_when=the open brings forward a view that shows the other program's values as if they were recorded
test('a replay opened while the learner’s own program is paused leaves Run and Debug as it is', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.focusMutableDraft('actions.ts', 2)
    harness.pauseDebugger()

    // Act
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)

    // Assert
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.deepEqual(harness.variablesViewReveals, [])
  } finally {
    await harness.close()
  }
})

for (const kind of ['page run', 'test run'] as const)
  // protects=a learner who opened a replay beside their own paused program, stopped that program, and opens the replay again: now its values come; fails_when=the recorded debugger made beside that program goes on refusing until the window reloads, or the replay on screen is taken for one that needs no new debugger
  test(`a ${kind}'s replay opened again after the learner’s own program ended shows its values in a new recorded session`, async (context) => {
    // Arrange
    const { harness, key } = await windowWithSavedReplay(kind, context)
    try {
      harness.focusMutableDraft('actions.ts', 2)
      harness.pauseDebugger()
      await harness.reader.savedReplays.open(key)
      const revealsBeside = harness.variablesViewReveals.length
      harness.endDebugSession()

      // Act
      await harness.reader.savedReplays.open(key)

      // Assert
      assert.equal(revealsBeside, 0)
      assert.equal(harness.variablesViewReveals.length, 1)
      assert.equal(harness.nativeVariablesView().valuesListed, true)
      assert.equal(
        harness.historicalDebugPresentations.at(-1)?.snapshot?.variables[0]
          ?.value,
        'dark',
      )
      assert.deepEqual(
        harness.historicalDebuggers.map(({ available }) => available),
        [false, true],
      )
    } finally {
      await harness.close()
    }
  })

// protects=a learner who chooses another replay while the first one still opens: one view change for the replay they get; fails_when=the overtaken open still brings the view forward, or takes the newer one's turn
test('of two replays opened one after the other only the last brings its values to the front', async () => {
  // Arrange: the first one's history is still being read when the learner chooses the second.
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const first = await saveTwoStopNodeHistory(store)
    const second = await saveTwoStopNodeHistory(store)
    await harness.reader.action('retry')
    const read = store.read.bind(store)
    let finishRead = (): void => {}
    const isReading = new Promise<void>((resolve) => {
      store.read = async (studyId) => {
        if (studyId === first.studyId) {
          resolve()
          await new Promise<void>((finish) => (finishRead = finish))
        }
        return read(studyId)
      }
    })

    // Act
    const overtaken = harness.reader.openLearningReplay(first.studyId)
    await isReading
    await harness.reader.openLearningReplay(second.studyId)
    finishRead()
    await overtaken

    // Assert
    assert.equal(harness.reader.shownReplayStudyId(), second.studyId)
    assert.deepEqual(harness.variablesViewReveals, [
      { preserveFocus: true, presentedMoments: 0 },
    ])
  } finally {
    await harness.close()
  }
})

// protects=a learner whose next question starts a run while the replay's view still comes forward: the run has the window; fails_when=the overtaken open goes on in Variables with its list commands, beside the live run
test('a run that starts while a replay brings its values forward ends that', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    harness.hideNativeVariables('never-opened')
    const view = harness.holdNextCommand(
      'workbench.debug.action.focusVariablesView',
    )
    const opening = harness.reader.openLearningReplay(studyId)
    await view.started

    // Act
    const starting = harness.reader.makeWayForRun(false)
    view.release()
    await Promise.all([opening, starting])

    // Assert
    assert.equal(harness.reader.presentationState().state, 'closed')
    assert.equal(harness.variablesViewReveals.length, 1)
    assert.deepEqual(
      harness.historicalDebuggers.map(({ available }) => available),
      [false],
    )
    assert.equal(
      harness.commands.some((name) => name.startsWith('list.')),
      false,
    )
  } finally {
    await harness.close()
  }
})

// protects=an editor that refuses the command or never answers it: the replay opens all the same; fails_when=the open fails, or waits longer than its bound
for (const { answer, prepare } of [
  {
    answer: 'refuses',
    prepare: (harness: Harness): void =>
      harness.removeHostCommands('workbench.debug.action.focusVariablesView'),
  },
  {
    answer: 'never answers',
    prepare: (harness: Harness): void => {
      harness.holdNextCommand('workbench.debug.action.focusVariablesView')
    },
  },
])
  test(`a replay opens at its first stop also when the editor ${answer} the command that shows Run and Debug`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      prepare(harness)

      // Act
      await harness.reader.savedReplays.open(`browser:${harness.studyId}`)

      // Assert
      assert.equal(harness.controller.state().readiness, 'ready')
      assert.equal(harness.controller.state().presentedMs, 100)
      assert.deepEqual(harness.errorMessages, [])
    } finally {
      await harness.close()
    }
  })

// protects=a learner who went on to another view during a replay and presses Reload, or whose window reloaded: neither is an open; fails_when=the recording's new load brings Run and Debug back
test('a Reload of the replay on screen leaves the side bar as the learner has it', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)
    const shownBefore = harness.historicalDebugPresentations.length

    // Act
    await harness.reader.action('reload-recording')
    await harness.controller.settle()

    // Assert
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.ok(harness.historicalDebugPresentations.length > shownBefore)
    assert.equal(harness.variablesViewReveals.length, 1)
  } finally {
    await harness.close()
  }
})

// protects=a window that reloads: nothing opens by itself, and the first replay the learner opens there brings its values; fails_when=an open is carried over the reload, or the new window's first open shows no value
test('after a window reload nothing comes forward until the learner opens a replay, which then shows its values', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  let reloaded: Harness['reader'] | undefined
  try {
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)
    await harness.reader.dispose()

    // Act
    reloaded = harness.createReader()
    await reloaded.attach(harness.service)
    harness.hideNativeVariables('never-opened')
    const revealsAfterReload = harness.variablesViewReveals.length
    await reloaded.savedReplays.open(`browser:${harness.studyId}`)

    // Assert
    assert.equal(revealsAfterReload, 1)
    assert.equal(harness.variablesViewReveals.length, 2)
    assert.equal(harness.nativeVariablesView().valuesListed, true)
  } finally {
    await reloaded?.dispose()
    await harness.close()
  }
})

for (const openedBy of ['learner', 'chat'] as const)
  // protects=a reader of the Repository Wiki who follows a link to a recorded moment while an open of the same replay still loads: their side bar stays as it is; fails_when=the evidence open counts as an open of the replay, or shows its moment on the open before it
  test(`a recorded moment opened from the Repository Wiki leaves the side bar alone, also over an open by the ${openedBy} that still loads`, async () => {
    // Arrange: the open before it waits for its debugger.
    const harness = await articleRecordingLayoutHarness(true, true)
    try {
      const seams = readerSeams(harness),
        replace = seams.debuggerReplacement
      let letGo = (): void => {}
      const isLoading = new Promise<void>((resolve) => {
        seams.debuggerReplacement = async (
          signal?: AbortSignal,
        ): Promise<void> => {
          seams.debuggerReplacement = replace
          resolve()
          await new Promise<void>((release) => (letGo = release))
          return replace(signal)
        }
      })
      const opening =
        openedBy === 'chat'
          ? openByChat(harness)
          : harness.reader.savedReplays.open(`browser:${harness.studyId}`)
      await isLoading

      // Act
      const visit = harness.reader.openRepositoryEvidence(
        harness.binding,
        true,
        undefined,
        harness.origin,
      )
      letGo()
      await Promise.all([visit, opening])

      // Assert
      assert.equal(harness.controller.state().readiness, 'ready')
      assert.equal(harness.controller.state().presentedMs, 100)
      assert.deepEqual(harness.variablesViewReveals, [])
    } finally {
      await harness.close()
    }
  })

// protects=a learner whose replay opens at a moment without a stop, over a debugger that another replay left empty: Run and Debug says so in front of them; fails_when=no moment is selected there, and the view stays behind the library
test('a replay without a stop opened over another one brings Run and Debug forward, which reads that nothing is recorded', async (context) => {
  // Arrange
  const { harness, studyId: first } = await windowWithSavedReplay(
    'test run',
    context,
  )
  try {
    const { studyId } = await runScriptHistory(
      context,
      {
        declaredStops: 1,
        hits: [],
        output: ['ready\n'],
        end: {
          kind: 'exited',
          exitCode: 0,
          stopsReached: [],
          stopsNeverReached: [0],
        },
      },
      repositoryOf(harness),
    )
    await harness.reader.savedReplays.open(`node-test:${first}`)

    // Act
    await harness.reader.savedReplays.open(`node-script:${studyId}`)

    // Assert
    assert.equal(lastView(harness)?.nodeHistory?.header.studyId, studyId)
    assert.equal(harness.variablesViewReveals.length, 2)
    assert.equal(
      harness.historicalDebugInvalidationLabels().at(-1),
      'Not recorded at this moment',
    )
  } finally {
    await harness.close()
  }
})
