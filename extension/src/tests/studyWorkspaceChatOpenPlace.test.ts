import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { openReplayForChat } from '../utils/openReplayForChat'

import { recordedReaderHarness } from './studyWorkspaceHarness'
import {
  openByChat,
  waitingNotice,
  windowWithTwoFiles,
} from './utils/chatOpensReplay'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import { recordSecondStudy } from './utils/recordSecondStudy'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

const FOCUS_FIRST_GROUP = 'workbench.action.focusFirstEditorGroup'

/** How often the learner was asked to press Open Replay. @example questionsOf(harness) // => 1 */
const questionsOf = (harness: Harness): number =>
  harness.informationMessages.filter(({ items }) =>
    items.includes('Open Replay'),
  ).length

/** Holds the read of the recording that an open starts. @returns When the read began, and its release. @example const read = holdRecordingRead(harness) */
function holdRecordingRead(harness: Harness) {
  const recordings = harness.service.recordings!,
    readRecording = recordings.read.bind(recordings)
  let release = (): void => {},
    begin = (): void => {}
  const started = new Promise<void>((resolve) => (begin = resolve))
  const held = new Promise<void>((resolve) => (release = resolve))
  recordings.read = async (studyId) => {
    begin()
    await held
    return readRecording(studyId)
  }
  return { started, release: (): void => release() }
}

/** Counts the focus commands that take the keyboard into the first editor group. @example firstGroupFocuses(harness) // => 0 */
const firstGroupFocuses = (harness: Harness): number =>
  harness.commands.filter((command) => command === FOCUS_FIRST_GROUP).length

/** The learner clicks into the file of the second editor group. @returns Whether that file still has the keyboard. */
const goToOtherGroup = (harness: Harness): (() => boolean) => {
  harness.focusMutableDraft('actions.ts', 2)
  return () => harness.textEditorWithKeyboard() === 'actions.ts'
}

/**
 * Lets the chat open a replay in VS Code where no press is needed, because the first editor group is the active one, and the learner go elsewhere while the recording loads.
 * @param harness - The window, with its first group active.
 * @param go - Where the learner goes.
 * @returns The notice they get then, once it stands or the open ended without one, and whether they still have the keyboard where they went.
 * @example const notice = await learnerGoesElsewhereMeanwhile(harness, goToOtherGroup)
 */
async function learnerGoesElsewhereMeanwhile(
  harness: Harness,
  go: (harness: Harness) => () => boolean,
) {
  const notice = waitingNotice(harness),
    read = holdRecordingRead(harness)
  openByChat(harness)
  await read.started
  const hasKeyboard = go(harness)
  read.release()
  await Promise.race([notice.isAsked, harness.controller.settle()])
  return { ...notice, hasKeyboard }
}

/** The learner reads the first of two files, whose group is the active one. */
async function windowInFirstGroup(harness: Harness): Promise<void> {
  await windowWithTwoFiles(harness)
  harness.focusMutableDraft('page.tsx', 1)
}

/** After a window reload the learner stands in the empty locked column an earlier window left, beside their file. */
async function windowWithLeftoverColumn(harness: Harness): Promise<void> {
  const layout = { orientation: 0, groups: [{ size: 684 }, { size: 616 }] }
  await harness.reader.close()
  harness.useNativeLayout(layout)
  harness.applicationGroupMarkers.set('codebook.applicationGroup.v1', {
    writer: 'the window before the reload',
    version: 1,
    column: 1,
    groupCount: 2,
    layout,
  })
  harness.leaveEmptyLockedGroup(1)
  harness.focusMutableDraft('actions.ts', 2)
  await harness.editor.commands.executeCommand(FOCUS_FIRST_GROUP)
}

for (const { place, prepare, go } of [
  {
    place: 'to another editor group',
    prepare: windowInFirstGroup,
    go: goToOtherGroup,
  },
  {
    place: 'to a chat in a window of its own',
    prepare: windowInFirstGroup,
    go: (harness: Harness): (() => boolean) => {
      const chat = harness.addSeparateEditorPart('vscode-floating-chat')
      chat.focus()
      return () => chat.focused() === true
    },
  },
  {
    place: 'from a column an earlier window left to another editor group',
    prepare: windowWithLeftoverColumn,
    go: goToOtherGroup,
  },
])
  // protects=a learner who types elsewhere while the replay their chat opened still loads: their letters stay there until they press Open Replay; fails_when=the place is judged only before the load, and a measurement, the proof of an old column or the new column takes the keyboard without a press, or the press opens nothing, or a second notice asks again; no_claim=when a real editor reports the click
  test(`a learner who goes ${place} while the chat’s replay loads keeps the keyboard until they press Open Replay`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      await prepare(harness)
      const groupsBefore = harness.groups.length,
        focusesBefore = firstGroupFocuses(harness)

      // Act
      const notice = await learnerGoesElsewhereMeanwhile(harness, go)
      const whileAsked = {
        hasKeyboard: notice.hasKeyboard(),
        focuses: firstGroupFocuses(harness) - focusesBefore,
        readiness: harness.controller.state().readiness,
      }
      const isColumnMade = harness.commands.includes(
        'workbench.action.newGroupLeft',
      )
      notice.press()
      await harness.controller.settle()

      // Assert
      assert.deepEqual(whileAsked, {
        hasKeyboard: true,
        focuses: 0,
        readiness: 'loading',
      })
      assert.equal(groupsBefore, 2)
      assert.equal(isColumnMade, false)
      assert.equal(harness.controller.state().readiness, 'ready')
      assert.equal(questionsOf(harness), 1)
      // They look at the replay now, so its values come forward too.
      assert.equal(harness.variablesViewReveals.length, 1)
    } finally {
      await harness.close()
    }
  })

// protects=the same learner who does not want the replay now; fails_when=the replay opens all the same, their two files get a third column, or the chat hears that it stands; no_claim=what the chat says to them
test('a learner who closes that notice keeps their editor groups, and the chat is told why nothing opened', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await windowInFirstGroup(harness)
    harness.keepChatsReplayWaiting()
    harness.answerInformationMessages(async () => undefined)
    const read = holdRecordingRead(harness)

    // Act
    openByChat(harness)
    await read.started
    harness.focusMutableDraft('actions.ts', 2)
    read.release()
    await harness.controller.settle()

    // Assert
    assert.equal(harness.textEditorWithKeyboard(), 'actions.ts')
    assert.equal(harness.groups.length, 2)
    assert.equal(harness.commands.includes(FOCUS_FIRST_GROUP), false)
    assert.match(
      harness.controller.state().reason ?? '',
      /The learner closed the notice that asks before the replay takes the keyboard/,
    )
  } finally {
    await harness.close()
  }
})

// protects=a learner who opens another replay from the library while that later notice stands: a late press leaves their choice alone; fails_when=the waiting open, which the reader shows as loading by then, goes on after the press, or their replay is refused because a browser replay is open
test('a late press of the notice that came while the replay loaded leaves the test replay the learner opened meanwhile', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    const { studyId } = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    await windowInFirstGroup(harness)
    const notice = await learnerGoesElsewhereMeanwhile(harness, goToOtherGroup)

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

// protects=a learner who pressed Open Replay and whose replay is read again before it stood, because a tab covered its pane: one question for one open; fails_when=the press is forgotten with the load that got it, and the notice comes back
test('a replay that loads again after the press asks no second time', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await windowWithTwoFiles(harness)
    const notice = waitingNotice(harness),
      read = holdRecordingRead(harness)
    openByChat(harness)
    await notice.isAsked
    notice.press()
    await read.started

    // Act
    harness.controller.hide()
    harness.controller.reveal()
    read.release()
    await Promise.race([
      harness.controller.settle(),
      waitUntil(
        () => questionsOf(harness) > 1,
        'a second question',
        READER_RESULT_BOUND_MS,
      ),
    ])

    // Assert
    assert.equal(questionsOf(harness), 1)
    assert.equal(harness.controller.state().readiness, 'ready')
  } finally {
    await harness.close()
  }
})

/** Leaves one replay at 20 ms in a closed reader, beside a second recording for the chat to open. @returns The second recording's study. */
async function windowWithClosedReplay(harness: Harness): Promise<string> {
  const otherStudyId = await recordSecondStudy(harness)
  await harness.reader.savedReplays.open(`browser:${harness.studyId}`)
  harness.controller.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: harness.controller.state().revision,
    positionMs: 20,
  })
  await harness.controller.settle()
  await windowWithTwoFiles(harness)
  return otherStudyId
}

/** Opens the replay the closed reader kept, and tells which one comes. */
async function replayOfOpenStudyWorkspace(harness: Harness) {
  await harness.reader.open()
  await harness.controller.settle()
  const { studyId, presentedMs, readiness } = harness.controller.state()
  return { studyId, presentedMs, readiness }
}

for (const { ends, end, told } of [
  {
    ends: 'who closes the chat’s notice',
    end: async (): Promise<void> => {},
    told: {
      code: 'PLAYBACK_UNAVAILABLE',
      message: /The learner closed the notice/,
    },
  },
  {
    ends: 'who closes Study Workspace while the chat’s notice stands',
    end: (harness: Harness): Promise<void> => harness.reader.close(),
    told: {
      code: 'STALE_PLAYBACK',
      message: /Another replay was opened, or this one was closed/,
    },
  },
])
  // protects=the replay a learner looked at before: the chat's open gives it up only once it may take its place; fails_when=Open Study Workspace brings the replay they refused, or none, or the chat waits for an open that has ended; no_claim=a replay on screen, beside which a chat's open asks nothing
  test(`a learner ${ends} finds the replay they had, at the moment they left`, async () => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    try {
      const otherStudyId = await windowWithClosedReplay(harness)
      harness.keepChatsReplayWaiting()
      let answerNotice = (): void => {}
      const isAsked = new Promise<void>((resolve) =>
        harness.answerInformationMessages(
          () =>
            new Promise((answer) => {
              answerNotice = (): void => answer(undefined)
              resolve()
            }),
        ),
      )
      const refused = openReplayForChat(harness.service, {
        instanceId: harness.service.instanceId,
        studyId: otherStudyId,
        action: 'open',
      }).then(
        () => ({ code: 'opened', message: '' }),
        ({ code, message }: { code: string; message: string }) => ({
          code,
          message,
        }),
      )
      await isAsked

      // Act
      await end(harness)
      answerNotice()
      const answer = await refused
      const again = await replayOfOpenStudyWorkspace(harness)

      // Assert
      assert.equal(answer.code, told.code)
      assert.match(answer.message, told.message)
      assert.deepEqual(again, {
        studyId: harness.studyId,
        presentedMs: 20,
        readiness: 'ready',
      })
    } finally {
      await harness.close()
    }
  })

// protects=a learner who closed the Application pane of their replay, reads on in its summary and types in another file when the chat opens the next one: its group has to be made anew, so they are asked, and their replay is still the one they had when they say no; fails_when=the record of the closed pane's group counts as a place, so the question comes only once the other replay has taken over the reader
test('after the learner closed the Application pane, a replay the chat opens asks first, and a closed notice leaves them their replay', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    const otherStudyId = await recordSecondStudy(harness)
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)
    const applicationTab = harness.groups
      .flatMap((group) => group.tabs)
      .find((tab) => /application$/i.test(tab.label))
    assert.ok(applicationTab)
    await harness.editor.window.tabGroups.close([applicationTab])
    const columns = harness.groups.length
    harness.useNativeLayout({
      orientation: 0,
      groups: Array.from({ length: columns + 1 }, () => ({})),
    })
    harness.focusMutableDraft('actions.ts', columns + 1)
    harness.keepChatsReplayWaiting()
    harness.answerInformationMessages(async () => undefined)
    const focusesBefore = firstGroupFocuses(harness),
      { presentedMs } = harness.controller.state()

    // Act
    openByChat(harness, otherStudyId)
    await harness.controller.settle()

    // Assert
    assert.equal(questionsOf(harness), 1)
    assert.equal(harness.textEditorWithKeyboard(), 'actions.ts')
    assert.equal(firstGroupFocuses(harness), focusesBefore)
    const state = harness.controller.state()
    assert.equal(state.studyId, harness.studyId)
    assert.equal(state.readiness, 'ready')
    assert.equal(state.presentedMs, presentedMs)
  } finally {
    await harness.close()
  }
})
