import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { recordedReaderHarness } from './studyWorkspaceHarness'
import { pastSummaryFocusRelease } from './utils/pastSummaryFocusRelease'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'

before(async () => {
  await realProcessStart(process.pid)
})

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

const COVERED_NOTICE =
  'Run and Debug shows the recorded values where the Learning summary stood. Move the Learning summary to keep both in view.'

/** The three editors, each with a Learning summary that the learner put beside Run and Debug, and what the notice's button does there. */
const EDITORS = [
  {
    editor: 'VS Code',
    appName: 'Visual Studio Code',
    button: 'Move to Own Tab',
    hasMoved: (harness: Harness): boolean =>
      harness.moveViewsCalls().length === 1,
  },
  {
    editor: 'Devin Desktop',
    appName: 'Devin',
    button: 'Move to Own Tab',
    hasMoved: (harness: Harness): boolean =>
      harness.moveViewsCalls().length === 1,
  },
  {
    editor: 'Cursor',
    appName: 'Cursor',
    button: 'Move Learning Summary…',
    hasMoved: (harness: Harness): boolean => harness.quickPicks.length === 1,
  },
] as const

/** A window whose learner keeps the Learning summary in the side bar that Run and Debug has too. */
async function windowWithSharedSideBar(appName: string): Promise<Harness> {
  const harness = await recordedReaderHarness(true, true)
  harness.useHostAppName(appName)
  // The learner chose that place before: Codebook asks and moves nothing by itself.
  harness.profileState.set('codebook.summaryOwnSideBarEntry.v1', 'answered')
  await harness.workspaceState.update(
    'codebook.summaryPlacementAnswered.v1',
    true,
  )
  harness.shareSummarySideBarWithRunAndDebug()
  return harness
}

for (const { editor, appName, button, hasMoved } of EDITORS)
  // protects=a learner whose Learning summary goes away at the open, because Run and Debug stands in the same side bar: they read why and have a button that ends it; fails_when=the summary disappears without a word, the notice comes at every open, or its button moves nothing; no_claim=where the editor puts the view
  test(`in ${editor} a Learning summary that the recorded values cover is told once in a session, with a button that moves it`, async () => {
    // Arrange
    const harness = await windowWithSharedSideBar(appName)
    try {
      harness.answerInformationMessages(async (items) =>
        items.find((item) => item === button),
      )
      const key = `browser:${harness.studyId}`

      // Act
      await harness.reader.savedReplays.open(key)
      const isShownAfterOpen = harness.isSummaryShown()
      await waitUntil(
        () => hasMoved(harness),
        'the button to move the summary',
        READER_RESULT_BOUND_MS,
      )
      await harness.showSummaryViewByEditor()
      await harness.reader.savedReplays.open(key)

      // Assert
      assert.equal(isShownAfterOpen, false)
      assert.equal(harness.variablesViewReveals.length, 2)
      assert.deepEqual(harness.informationMessages, [
        { message: COVERED_NOTICE, items: [button] },
      ])
    } finally {
      await harness.close()
    }
  })

// protects=a learner who reads in the Learning summary with the keyboard when an open puts Run and Debug in its place: the next key acts on the values they see; fails_when=the keyboard goes to the editor group, where a key could change their file, or stays in a view that is gone
test('the keyboard of a Learning summary that the recorded values cover goes to Variables and not into the editor', async () => {
  // Arrange
  const harness = await windowWithSharedSideBar('Visual Studio Code')
  try {
    const key = `browser:${harness.studyId}`
    await harness.reader.savedReplays.open(key)
    await harness.showSummaryViewByEditor()
    harness.receiveContext({ type: 'pane-focus', focused: true })
    const commandsBefore = harness.commands.length,
      revealsBefore = harness.variablesViewReveals.length

    // Act
    await harness.reader.savedReplays.open(key)
    await pastSummaryFocusRelease()

    // Assert
    assert.deepEqual(
      harness.variablesViewReveals
        .slice(revealsBefore)
        .map(({ preserveFocus }) => preserveFocus),
      [true, false],
    )
    assert.equal(
      harness.commands
        .slice(commandsBefore)
        .includes('workbench.action.focusActiveEditorGroup'),
      false,
    )
  } finally {
    await harness.close()
  }
})

// protects=a learner whose first open asks where the Learning summary may stand, while Run and Debug covers it: one question, not two about the same step; fails_when=the notice of the covered summary comes beside that question
test('a first open that asks about the Learning summary’s own tab says nothing more when the recorded values cover the summary', async () => {
  // Arrange
  const harness = await windowWithSharedSideBar('Visual Studio Code')
  try {
    // The editor showed the summary before the learner's first own open.
    harness.profileState.set('codebook.summaryOwnSideBarEntry.v1', 'shown')

    // Act
    await harness.reader.savedReplays.open(`browser:${harness.studyId}`)

    // Assert
    assert.equal(harness.isSummaryShown(), false)
    assert.deepEqual(harness.informationMessages, [
      {
        message:
          'Codebook can give the Learning summary a tab of its own in the secondary side bar, beside the chats, where all of it shows.',
        items: ['Move to Own Tab', 'Keep Current Place'],
      },
    ])
  } finally {
    await harness.close()
  }
})
