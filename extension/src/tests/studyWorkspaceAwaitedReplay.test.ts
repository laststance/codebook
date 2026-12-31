import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { openReplayForChat } from '../utils/openReplayForChat'

import { readerSeams, recordedReaderHarness } from './studyWorkspaceHarness'
import {
  openByChat,
  waitingNotice,
  windowWithTwoFiles,
} from './utils/chatOpensReplay'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import { recordSecondStudy } from './utils/recordSecondStudy'
import { lastView, saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** What a learner reads on a page of the editor's. @example wordsOf('<p>One</p><script>two</script>') // => 'One' */
const wordsOf = (html: string): string =>
  html
    .replace(/<head>[\s\S]*?<\/head>/, '')
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** What the status bar and the playback resource say of a chat's replay that waits, and what the replay's panes ask. */
const asking = (harness: Harness) => {
  const { waitsForPress } = harness.controller.state(),
    asked = lastView(harness)?.awaitedReplay
  return {
    panes: asked && { sentence: asked.sentence, isLoading: asked.isLoading },
    statusBar: harness.awaitedReplayStatusText(),
    chat: waitsForPress && {
      studyId: waitsForPress.studyId,
      button: waitsForPress.button,
    },
  }
}

/** Waits for what the Learning summary shows: in Cursor its page is loaded again with each page of the Application pane around it. @example await summaryShows(harness, 'loading', true) // the replay waits for the learner */
async function summaryShows(
  harness: Harness,
  readiness: 'failed' | 'loading' | 'ready',
  isAsking: boolean,
): Promise<void> {
  await waitUntil(
    () => {
      const view = lastView(harness)
      return (
        view?.recording?.readiness === readiness &&
        (view.awaitedReplay !== undefined) === isAsking
      )
    },
    `the Learning summary of a replay that is ${readiness}`,
    READER_RESULT_BOUND_MS,
  )
}

/** Every surface once nothing waits for the learner. */
const ASKS_NOTHING = {
  panes: undefined,
  statusBar: undefined,
  chat: undefined,
} as const

/** The learner closes the notice; {@link waitingNotice} is the one they press. @returns When they are asked, and their close. */
function closableNotice(harness: Harness) {
  harness.keepChatsReplayWaiting()
  let close = (): void => {}
  const isAsked = new Promise<void>((resolve) =>
    harness.answerInformationMessages((items) => {
      if (!items.includes('Open Replay')) return Promise.resolve(undefined)
      resolve()
      return new Promise((answer) => {
        close = (): void => answer(undefined)
      })
    }),
  )
  return { isAsked, close: (): void => close() }
}

/** The learner types to Cursor's Agent chat beside the panes of a page's run. The replay's composition can be measured there only with the keyboard, so the wait comes in the middle of the load, before the summary stands. */
async function chatBesideLiveRun(harness: Harness): Promise<void> {
  harness.useHostAppName('Cursor')
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  const chat = harness.addSeparateEditorPart()
  // The reader's timer would refresh in the middle of an entry's measurement.
  readerSeams(harness).stopOwnTimer()
  harness.focusMutableDraft('actions.ts', 1)
  const record = harness.service.record(
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    }),
  )
  await record.preparation
  assert.ok(record.runtime)
  await harness.reader.presentation.createViewport(
    record.runtime.id,
    () => {},
    () => {},
    'normal',
  )
  await harness.reader.open()
  await harness.controller.settle()
  await readerSeams(harness).refresh()
  await harness.controller.settle()
  harness.activateEditorGroup(2)
  chat.focusTab()
}

/** The replay of another page stands in Cursor, with its summary. */
async function otherReplayInCursor(harness: Harness): Promise<string> {
  harness.useHostAppName('Cursor')
  const other = await recordSecondStudy(harness)
  await harness.reader.savedReplays.open(`browser:${other}`)
  return other
}

/** The learner clicks the recorded application of that replay while the chat's one takes its place: the wait comes in the middle of the load, with the summary beside it. */
async function learnerClicksWhileLoading(harness: Harness): Promise<void> {
  await otherReplayInCursor(harness)
  harness.activateEditorGroup(2)
  const recordings = harness.service.recordings!,
    readContext = recordings.readContext.bind(recordings)
  recordings.readContext = async (...study) => {
    harness.activatePaneByHand('codebook.scopedBrowser')
    return readContext(...study)
  }
}

/** The press of the button that a page of Codebook shows for a study. */
const pressOf = (studyId: string) => ({ type: 'open-replay', studyId })

// Value: protects=a learner without a pane of Codebook who did not see the notice of their chat's replay: the Learning summary's own view and the status bar say what it waits for, the view's button opens it once, and the notice's late press opens nothing more; fails_when=the view goes on telling them to open a replay from the library, the status bar says nothing, the press is not taken, or an entry stays after it; no_claim=what an editor draws, and that it cannot take the notice away
test('a replay that waits before its load asks in the Learning summary’s view and in the status bar, and the button there opens it', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await windowWithTwoFiles(harness)
    await harness.showSummaryViewByEditor()
    const viewBefore = wordsOf(harness.summary.webview.html),
      notice = waitingNotice(harness)

    // Act
    openByChat(harness)
    await notice.isAsked
    const asked = {
      view: wordsOf(harness.summary.webview.html),
      statusBar: harness.awaitedReplayStatusText(),
      chat: harness.controller.state().waitsForPress,
    }
    harness.summaryViewSays(pressOf(harness.studyId))
    await harness.controller.settle()
    const opened = harness.controller.state().revision
    notice.press()
    await harness.controller.settle()

    // Assert
    assert.equal(
      viewBefore,
      'Open a replay from the Learning Library to view its summary.',
    )
    assert.deepEqual(asked, {
      view: 'Your chat opened a replay. Press Open Replay to place it here. Open Replay',
      statusBar: '$(bell-dot) Your chat opened a replay · Open Replay',
      chat: {
        studyId: harness.studyId,
        button: 'Open Replay',
        note: 'This replay does not load now. It waits, without a limit, until the learner presses Open Replay, because placing it takes their keyboard for a moment. The button stands in a notice, in the panes of Codebook and in the status bar.',
      },
    })
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal(harness.controller.state().revision, opened)
    assert.deepEqual(asking(harness), ASKS_NOTHING)
  } finally {
    await harness.close()
  }
})

for (const { place, press } of [
  {
    place: 'the Application pane',
    press: (harness: Harness): void =>
      harness.receiveApplication(pressOf(harness.studyId)),
  },
  {
    place: 'the status bar',
    press: (harness: Harness): void => {
      harness.reader.openAwaitedReplay()
    },
  },
])
  // Value: protects=the learner in Cursor whose replay stopped in the middle of its load for their press, before its summary stood: the recorded application, the status bar and the playback resource say so, none of them that it loads, and one press opens it; fails_when=the pane keeps "Loading selected observation…", the resource says only that it loads, or a press there is not taken or counts twice; no_claim=what Cursor draws
  test(`a replay that waits in the middle of its load says so in place of loading, and a press in ${place} opens it`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      await chatBesideLiveRun(harness)
      const notice = waitingNotice(harness)

      // Act
      openByChat(harness)
      await notice.isAsked
      const { statusBar, chat } = asking(harness),
        application = wordsOf(harness.applicationPane().webview.html)
      press(harness)
      const isPressedTwice = harness.reader.openAwaitedReplay()
      await harness.controller.settle()

      // Assert
      assert.equal(
        application,
        'Your chat opened this replay. Press Open Replay to place it here. Open Replay Historical observation. Reading it does not resume execution. Learning summary',
      )
      assert.equal(
        statusBar,
        '$(bell-dot) Your chat opened a replay · Open Replay',
      )
      assert.deepEqual(chat, {
        studyId: harness.studyId,
        button: 'Open Replay',
      })
      assert.equal(isPressedTwice, false)
      assert.equal(harness.controller.state().readiness, 'ready')
      await summaryShows(harness, 'ready', false)
      assert.deepEqual(asking(harness), ASKS_NOTHING)
      assert.doesNotMatch(
        wordsOf(harness.applicationPane().webview.html),
        /Open Replay/,
      )
    } finally {
      await harness.close()
    }
  })

for (const { where, press } of [
  {
    where: 'its button there',
    press: (harness: Harness): void =>
      harness.receiveContext(pressOf(harness.studyId)),
  },
  {
    where: 'the notice',
    press: (_harness: Harness, pressNotice: () => void): void => pressNotice(),
  },
])
  // Value: protects=a learner who reads the Learning summary as their chat's replay stops for their press: the summary asks in place of its loading line, and a press on its button or on the notice opens the replay and takes the question off every surface; fails_when=the summary goes on saying that the replay loads, its button is not taken, or the question stays beside the open replay; no_claim=the words of the summary's page (study-bootstrap-qa.mjs)
  test(`the Learning summary asks for the press of a replay that waits in the middle of its load, and ${where} opens it`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      await learnerClicksWhileLoading(harness)
      const notice = waitingNotice(harness)
      openByChat(harness)
      await notice.isAsked

      // Act
      await summaryShows(harness, 'loading', true)
      const asked = asking(harness)
      press(harness, notice.press)
      await summaryShows(harness, 'ready', false)

      // Assert
      assert.deepEqual(asked, {
        panes: {
          sentence:
            'Your chat opened this replay. Press Open Replay to place it here.',
          isLoading: true,
        },
        statusBar: '$(bell-dot) Your chat opened a replay · Open Replay',
        chat: { studyId: harness.studyId, button: 'Open Replay' },
      })
      assert.deepEqual(asking(harness), ASKS_NOTHING)
    } finally {
      await harness.close()
    }
  })

// Value: protects=a learner who does not want the replay that their chat opened over another one: the one they read stays, with a question above it and nothing said to load, and closing the notice takes the question away everywhere; fails_when=the panes call the standing replay loading, or a button without a replay behind it stays
test('a learner who closes the notice keeps the replay they read, and nothing asks any more', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    const other = await otherReplayInCursor(harness)
    harness.activatePaneByHand('codebook.scopedBrowser')
    const notice = closableNotice(harness)

    // Act
    openByChat(harness)
    await notice.isAsked
    const asked = asking(harness),
      whileAsked = {
        studyId: lastView(harness)?.recording?.studyId,
        readiness: lastView(harness)?.recording?.readiness,
        isLoading: lastView(harness)?.loading,
      }
    notice.close()
    await harness.controller.settle()
    const isLatePressTaken = harness.reader.openAwaitedReplay(harness.studyId)
    await harness.controller.settle()

    // Assert
    assert.deepEqual(asked, {
      panes: {
        sentence:
          'Your chat opened a replay. Press Open Replay to place it here.',
        isLoading: false,
      },
      statusBar: '$(bell-dot) Your chat opened a replay · Open Replay',
      chat: { studyId: harness.studyId, button: 'Open Replay' },
    })
    assert.deepEqual(whileAsked, {
      studyId: other,
      readiness: 'ready',
      isLoading: false,
    })
    assert.deepEqual(asking(harness), ASKS_NOTHING)
    assert.equal(isLatePressTaken, false)
    assert.equal(harness.controller.state().studyId, other)
    assert.equal(harness.controller.state().readiness, 'ready')
  } finally {
    await harness.close()
  }
})

// Value: protects=a learner who closes the notice of a replay that had begun to load: the panes tell that it did not open, as they did before, and ask for no press; fails_when=the Application pane keeps the button of a replay that will not come
test('after a closed notice the panes of a replay that had begun to load say that it did not open', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await learnerClicksWhileLoading(harness)
    const notice = closableNotice(harness)
    openByChat(harness)
    await notice.isAsked
    await summaryShows(harness, 'loading', true)

    // Act
    notice.close()
    await summaryShows(harness, 'failed', false)

    // Assert
    assert.deepEqual(asking(harness), ASKS_NOTHING)
    const application = wordsOf(harness.applicationPane().webview.html)
    assert.match(application, /^Recorded playback unavailable/)
    assert.doesNotMatch(application, /Press Open Replay/)
  } finally {
    await harness.close()
  }
})

for (const { wait, prepare } of [
  { wait: 'before its load', prepare: windowWithTwoFiles },
  { wait: 'in the middle of its load', prepare: chatBesideLiveRun },
])
  // Value: protects=a learner who opens another replay while their chat's one waits for them: theirs comes, nothing asks for the other one any more, and a press on a button that a page still shows opens nothing; fails_when=the question stays over the learner's replay, or a late press takes their replay away
  test(`the question of a replay that waits ${wait} goes when the learner opens another replay`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      const { studyId: chosen } = await saveTwoStopNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      await harness.reader.action('retry')
      await prepare(harness)
      const notice = waitingNotice(harness)
      openByChat(harness)
      await notice.isAsked

      // Act
      await harness.reader.savedReplays.open(`node-test:${chosen}`)
      const isLatePressTaken = harness.reader.openAwaitedReplay(harness.studyId)
      await harness.controller.settle()

      // Assert
      assert.equal(isLatePressTaken, false)
      assert.deepEqual(asking(harness), ASKS_NOTHING)
      assert.equal(harness.reader.shownReplayStudyId(), chosen)
      assert.doesNotMatch(
        wordsOf(harness.applicationPane().webview.html),
        /Press Open Replay/,
      )
    } finally {
      await harness.close()
    }
  })

// Value: protects=the learner's own open, in the window where a chat's one would ask: it comes at once and no surface asks for a press; fails_when=the question belongs to the window and not to the chat's open
test('a replay the learner opens themselves asks nowhere for a press', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await windowWithTwoFiles(harness)
    const viewsBefore = harness.postedMessages().length

    // Act
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)
    await harness.controller.settle()

    // Assert
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal(
      harness.createdStatusItemIds.includes('codebook.awaitedReplay'),
      false,
    )
    const views = harness.postedMessages().slice(viewsBefore)
    assert.ok(views.length > 0)
    assert.deepEqual(
      views.filter(({ awaitedReplay }) => awaitedReplay !== undefined),
      [],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the chat's words to a learner whose replay waits for them: it asks for the press and does not call the replay loading; fails_when=the answer tells the learner to bring a window forward that they already look at; no_claim=what the chat makes of it
test('a chat whose replay waits for the learner is told to ask them for the press', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await windowWithTwoFiles(harness)
    const { service, studyId } = harness,
      notice = waitingNotice(harness)

    // Act
    const answer = await openReplayForChat(
      service,
      { instanceId: service.instanceId, studyId, action: 'open' },
      undefined,
      100,
    )
    notice.press()
    await harness.controller.settle()

    // Assert
    assert.equal(answer.waitsForPress?.studyId, studyId)
    assert.equal(
      answer.nextStep,
      `The replay does not load now: it waits for the learner. Placing it takes their keyboard for a moment, so Codebook asks them to press Open Replay, in a notice, in its panes and in the status bar. Ask them to press it when they are ready. The replay then opens by itself, so send no other open. Read codebook://${service.instanceId}/playback after that: only readiness ready with cleared false and no waitingOpen means that the replay is open.`,
    )
  } finally {
    await harness.close()
  }
})
