import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { readerSeams, recordedReaderHarness } from './studyWorkspaceHarness'
import { openByChat, waitingNotice } from './utils/chatOpensReplay'
import { watchKeyboardTakers } from './utils/keyboardTakers'
import { realProcessStart } from './utils/realProcessStart'
import { recordSecondStudy } from './utils/recordSecondStudy'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** The learner looks at the replay of a test, whose recorded source they clicked last. */
async function testReplay(harness: Harness): Promise<void> {
  const { studyId } = await saveTwoStopNodeHistory(
    harness.service.nodeHistoryStore!,
  )
  await harness.reader.action('retry')
  await harness.reader.openLearningReplay(studyId)
  click(harness, 'source')
}

/** The learner looks at the replay of another page, whose recorded source they clicked last. */
async function pageReplay(harness: Harness): Promise<void> {
  const other = await recordSecondStudy(harness)
  await harness.reader.savedReplays.open(`browser:${other}`)
  click(harness, 'source')
}

/** The learner looks at the panes of a page's run that the chat has started; they clicked its captured source last. */
async function liveRun(harness: Harness): Promise<void> {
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
  click(harness, 'source')
}

/** Clicks into the recorded application, or into the source beside it: that group is the main editor's last active one from then on. */
function click(harness: Harness, pane: 'application' | 'source'): void {
  if (pane === 'application')
    harness.activatePaneByHand('codebook.scopedBrowser')
  else harness.activateEditorGroup(2)
}

/** What stands in the window as the chat opens a page's replay, and in which editors its place takes the keyboard: in VS Code and Devin Desktop, in Cursor, and in Cursor beside its Agent chat. */
const WINDOWS: {
  stands: string
  groups: number
  prepare(harness: Harness): Promise<void>
  asks: ('VS Code' | 'Cursor' | 'Agent chat')[]
}[] = [
  {
    stands: 'one file',
    groups: 1,
    prepare: async (harness: Harness): Promise<void> => {
      harness.focusMutableDraft('actions.ts', 1)
    },
    asks: ['Cursor', 'Agent chat'],
  },
  {
    stands: 'the second of two files',
    groups: 2,
    prepare: async (harness: Harness): Promise<void> => {
      harness.focusMutableDraft('page.tsx', 1)
      harness.focusMutableDraft('actions.ts', 2)
    },
    asks: ['VS Code', 'Cursor', 'Agent chat'],
  },
  {
    stands: 'a test’s replay',
    groups: 1,
    prepare: testReplay,
    asks: [],
  },
  {
    stands: 'a test’s replay, its application clicked last',
    groups: 1,
    prepare: async (harness: Harness): Promise<void> => {
      await testReplay(harness)
      click(harness, 'application')
    },
    asks: ['Cursor', 'Agent chat'],
  },
  {
    stands: 'another page’s replay',
    groups: 1,
    prepare: pageReplay,
    asks: [],
  },
  {
    stands: 'another page’s replay, its application clicked last',
    groups: 1,
    prepare: async (harness: Harness): Promise<void> => {
      await pageReplay(harness)
      click(harness, 'application')
    },
    asks: ['Cursor', 'Agent chat'],
  },
  {
    stands: 'the panes of a live run',
    groups: 1,
    prepare: liveRun,
    // The groups are measured for the replay's composition, which this editor allows only with the keyboard.
    asks: ['Agent chat'],
  },
]

/** The learner types: into a commit message in Source Control, or to Cursor's Agent chat. @returns Whether every letter so far stands where they typed it. */
function typing(
  harness: Harness,
  chat: ReturnType<Harness['addSeparateEditorPart']> | undefined,
): () => boolean {
  if (chat) {
    chat.focusTab()
    return () => chat.focused() === true
  }
  harness.typeInSourceControl('fix: ')
  return () => harness.typeInSourceControl('login') === 'fix: login'
}

for (const { appName, form } of [
  { appName: 'Visual Studio Code', form: 'VS Code' },
  { appName: 'Devin', form: 'VS Code' },
  { appName: 'Cursor', form: 'Cursor' },
  { appName: 'Cursor', form: 'Agent chat' },
] as const)
  for (const { stands, groups, prepare, asks } of WINDOWS) {
    const isAsked = asks.includes(form),
      hasChatPart = form === 'Agent chat'
    // Value: protects=what a learner types while their chat opens a page's replay, whichever part of Codebook moves the keyboard on the way: every letter stays, and they are asked first where one could be lost; fails_when=any command, show or reveal that can move the keyboard reaches the editor before their press, or a press is asked for that nothing needs; no_claim=which commands a real editor takes the keyboard for, and that the recorded source covers no file they type in
    test(`in ${appName}${hasChatPart ? ' beside its Agent chat' : ''} with ${stands} a chat’s open ${isAsked ? 'asks before anything moves the keyboard' : 'moves no keyboard and asks nothing'}`, async () => {
      // Arrange
      const harness = await recordedReaderHarness(true, true)
      try {
        harness.useHostAppName(appName)
        await harness.reader.close()
        harness.useNativeLayout({
          orientation: 0,
          groups: Array.from({ length: groups }, () => ({})),
        })
        const chat = hasChatPart ? harness.addSeparateEditorPart() : undefined
        await prepare(harness)
        const isTypingWhole = typing(harness, chat),
          notice = waitingNotice(harness),
          takers = watchKeyboardTakers(harness),
          messagesBefore = harness.informationMessages.length

        // Act
        openByChat(harness)
        await Promise.race([notice.isAsked, harness.controller.settle()])
        const untilPress = { takers: takers(), isWhole: isTypingWhole() }
        notice.press()
        await harness.controller.settle()

        // Assert
        assert.deepEqual(untilPress, { takers: [], isWhole: true })
        assert.equal(
          harness.informationMessages
            .slice(messagesBefore)
            .filter(({ items }) => items.includes('Open Replay')).length,
          isAsked ? 1 : 0,
        )
        const { readiness, studyId } = harness.controller.state()
        assert.deepEqual(
          { readiness, studyId },
          { readiness: 'ready', studyId: harness.studyId },
        )
      } finally {
        await harness.close()
      }
    })
  }
