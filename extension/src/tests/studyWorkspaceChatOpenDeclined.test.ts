import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { recordedReaderHarness } from './studyWorkspaceHarness'
import { openByChat } from './utils/chatOpensReplay'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import { recordSecondStudy } from './utils/recordSecondStudy'
import { saveReplayOfKind, type ReplayKind } from './utils/savedReplayOfKind'
import { lastView } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** What the learner sees of the replay that stands. */
const standingReplay = (harness: Harness) => ({
  studyId: harness.reader.shownReplayStudyId(),
  value:
    harness.historicalDebugPresentations.at(-1)?.snapshot?.variables[0]?.value,
  timesPresented: harness.historicalDebugPresentations.length,
  timesEmptied: harness.historicalDebugInvalidationLabels().length,
  areValuesListed: harness.nativeVariablesView().valuesListed,
  stop: lastView(harness)?.nodeHistoryPosition?.sequence,
  pagePosition: harness.controller.state().presentedMs,
  tabs: harness.groups.map(({ tabs }) => tabs.map(({ label }) => label)),
})

/** Lets the learner answer the chat's notice later, with their press of its close button. */
function noticeToClose(harness: Harness) {
  harness.keepChatsReplayWaiting()
  let close = (): void => {}
  const isAsked = new Promise<void>((resolve) =>
    harness.answerInformationMessages((items) => {
      if (!items.includes('Open Replay')) return Promise.resolve(undefined)
      return new Promise((answer) => {
        close = (): void => answer(undefined)
        resolve()
      })
    }),
  )
  return { isAsked, close: (): void => close() }
}

/** Opens the replay the learner has, and gives the study their chat opens then. */
async function openStanding(
  kind: ReplayKind,
  harness: Harness,
  context: Parameters<typeof saveReplayOfKind>[2],
): Promise<string> {
  const other = await recordSecondStudy(harness)
  await harness.reader.savedReplays.open(
    kind === 'page run'
      ? `browser:${harness.studyId}`
      : await saveReplayOfKind(kind, harness, context),
  )
  return other
}

/** The learner closes the replay's application and works in another file. */
async function closeApplication(harness: Harness): Promise<void> {
  const applicationTab = harness.groups
    .flatMap((group) => group.tabs)
    .find((tab) => /^codebook · /i.test(tab.label))
  assert.ok(applicationTab)
  await harness.editor.window.tabGroups.close([applicationTab])
  const columns = harness.groups.length
  harness.useNativeLayout({
    orientation: 0,
    groups: Array.from({ length: columns + 1 }, () => ({})),
  })
  harness.focusMutableDraft('actions.ts', columns + 1)
}

/** Goes one stop, or 20 ms of a page, on in the replay that stands. */
async function moveOn(kind: ReplayKind, harness: Harness): Promise<void> {
  if (kind === 'page run') {
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 20,
    })
    await harness.controller.presentationsEnded()
    return
  }
  const studyId = harness.reader.shownReplayStudyId()
  assert.ok(studyId)
  const before = lastView(harness)?.nodeHistoryPosition?.sequence
  harness.receiveContext({
    type: 'node-history-step',
    revision: lastView(harness)!.revision,
    studyId,
    direction: 'next',
    unit: 'stop',
  })
  await waitUntil(
    () => {
      const position = lastView(harness)?.nodeHistoryPosition
      return position?.sequence !== before && !position?.pending
    },
    'the next stop',
    READER_RESULT_BOUND_MS,
  )
}

for (const kind of [
  'page run',
  'test run',
  'server run',
  'PHP test run',
  'Chrome extension run',
] as const) {
  // Value: protects=the replay a learner reads when their chat asks for another one that they do not want: its values, its stack and its moment stay as they are, while they are asked and after they closed the notice; fails_when=the player or the shared recorded debugger lets go of what stands before the learner agreed; no_claim=what a real editor shows in Run and Debug
  test(`a ${kind}’s replay keeps its recorded values and its moment when the learner closes the notice of a replay their chat opened`, async (context) => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      const other = await openStanding(kind, harness, context)
      await closeApplication(harness)
      const notice = noticeToClose(harness),
        before = standingReplay(harness)

      // Act
      openByChat(harness, other)
      await notice.isAsked
      const whileAsked = standingReplay(harness)
      notice.close()
      await harness.controller.settle()
      const afterwards = standingReplay(harness)

      // Assert
      assert.equal(before.areValuesListed, true)
      assert.deepEqual(whileAsked, before)
      assert.deepEqual(afterwards, before)
      assert.deepEqual(harness.controller.state().withdrawnOpen, {
        studyId: other,
        reason:
          'Error: The learner closed the notice that asks before the replay takes the keyboard, so it was not opened. They can open it from the Learning Library.',
      })
    } finally {
      await harness.close()
    }
  })

  // Value: protects=a learner in Cursor who goes on in their replay while the notice of the chat's stands: it moves as ever, and closing the notice afterwards leaves it where they went; fails_when=the waiting open holds the player, so a move is refused as one of another study; no_claim=what Cursor draws
  test(`in Cursor the learner moves on in a ${kind}’s replay while the notice of their chat’s replay stands`, async (context) => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      harness.useHostAppName('Cursor')
      const other = await openStanding(kind, harness, context)
      await harness.editor.commands.executeCommand(
        'workbench.action.focusFirstEditorGroup',
      )
      const notice = noticeToClose(harness),
        before = standingReplay(harness)
      openByChat(harness, other)
      await notice.isAsked

      // Act
      await moveOn(kind, harness)
      const moved = standingReplay(harness)
      notice.close()
      await harness.controller.settle()

      // Assert
      assert.notDeepEqual(
        [moved.stop, moved.pagePosition],
        [before.stop, before.pagePosition],
      )
      assert.equal(moved.studyId, before.studyId)
      assert.deepEqual(standingReplay(harness), moved)
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=the replay a learner reads when they go to another editor group while the chat's one is still being read, and then say no: it stands as before; fails_when=the recording is read only after the earlier replay was given up, so the later notice comes too late for it; no_claim=a move in the last moments, as the replays change places
test('a test’s replay stands as before when the learner goes elsewhere while the chat’s replay is read, and closes the notice that comes then', async (context) => {
  // Arrange: in Cursor the source's group is the active one, so the open asks nothing at first.
  const harness = await recordedReaderHarness(true, true)
  try {
    harness.useHostAppName('Cursor')
    const other = await openStanding('test run', harness, context)
    await harness.editor.commands.executeCommand(
      'workbench.action.focusSecondEditorGroup',
    )
    const recordings = harness.service.recordings!,
      read = recordings.read.bind(recordings)
    let finishRead = (): void => {}
    const isReading = new Promise<void>((resolve) => {
      recordings.read = async (studyId) => {
        resolve()
        await new Promise<void>((finish) => (finishRead = finish))
        return read(studyId)
      }
    })
    const notice = noticeToClose(harness),
      before = standingReplay(harness)
    openByChat(harness, other)
    await isReading

    // Act: the learner clicks the recorded application, and closes the notice.
    await harness.editor.commands.executeCommand(
      'workbench.action.focusFirstEditorGroup',
    )
    finishRead()
    await notice.isAsked
    notice.close()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(standingReplay(harness), before)
  } finally {
    await harness.close()
  }
})
