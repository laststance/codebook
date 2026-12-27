import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import type * as ReplayOpenIntentsModule from '../studyWorkspace/replayOpenIntents'
import type { ReplayOpenIntentsHost } from '../studyWorkspace/replayOpenIntentsHost'

import { loadModule } from './utils/loadModule'

/** The commands of an open whose first scope stays closed, with the keyboard borrowed from the Learning summary. */
const FIRST_SCOPE_OPENED = [
  'workbench.debug.action.focusVariablesView, keyboard kept',
  'workbench.debug.action.focusVariablesView',
  'list.focusFirst',
  'list.expand',
  'codebook.learningSummary.focus',
]

/**
 * Makes the open intents over a window that shows the test replay `replay`: its keyboard is in the Learning summary, and its Variables list the stop's scopes but never open the first one.
 * @param waitForValues - What the wait for the values does before it ends without them.
 * @param afterCommand - What happens in the window right after each command.
 * @returns The intents, the commands the editor was given, in order, and what waits until every scope that an open began to open is done with.
 * @example const { intents, commands, scopeOpened } = await windowWithClosedScope()
 */
async function windowWithClosedScope(
  waitForValues: () => Promise<void> = async () => {},
  afterCommand: (command: string) => void = () => {},
) {
  const commands: string[] = []
  const { ReplayOpenIntents } = await loadModule<
    typeof ReplayOpenIntentsModule
  >(join(__dirname, '../studyWorkspace/replayOpenIntents.js'), {
    vscode: {
      window: { state: { focused: true } },
      workspace: { getConfiguration: () => ({ get: () => undefined }) },
    },
  })
  const host = {
    isSelectedNodeHistory: (_profile: string, studyId: string) =>
      studyId === 'replay',
    replayDebuggers: {
      current: {
        canShowItsMoment: true,
        awaitRetrieval: async (stage: string) => {
          if (stage === 'values') await waitForValues()
          return stage === 'scopes'
        },
      },
    },
    summaryView: { visible: true },
    summaryHeldFocus: true,
    momentsReportsKeyboard: false,
    learnerWorkedInEditorAtMs: undefined as number | undefined,
    /** Whether the learner brought another tab to the front of the active group. */
    isOtherTabInFront: false,
    watchFrontTabSwitchOfActiveGroup: () => ({
      didSwitch: (): boolean => host.isOtherTabInFront,
      dispose: (): void => {},
    }),
    returnKeyboardToSummary: async (): Promise<void> => {
      commands.push('codebook.learningSummary.focus')
    },
    executeEditorCommand: async (
      command: string,
      options?: { preserveFocus: boolean },
    ): Promise<void> => {
      commands.push(
        options?.preserveFocus ? `${command}, keyboard kept` : command,
      )
      afterCommand(command)
    },
    isShowingNativeVariables: false,
    tellSummaryCovered: (): void => {
      commands.push('the learner is told that the summary is covered')
    },
    renewWidthBesideSummary: (): void => {},
  }
  // The stand-in has the members an open of a test replay asks for; the workspace's are far larger.
  const intents = new ReplayOpenIntents(
    host as unknown as ReplayOpenIntentsHost,
  )
  // An open waits for no scope, so its own promise says nothing of the commands that follow it.
  const openings: Promise<void>[] = [],
    openFirstScope = intents['openFirstScope'].bind(intents)
  intents['openFirstScope'] = (isWanted): Promise<void> => {
    const opening = openFirstScope(isWanted)
    openings.push(opening)
    return opening
  }
  return {
    host,
    intents,
    commands,
    scopeOpened: async (): Promise<void> => {
      await Promise.all(openings)
    },
  }
}

// protects=a learner whose opened replay finds Variables with its first scope closed: it is opened, and the Learning summary has their keyboard again; fails_when=the scope stays closed, or the keyboard stays in Variables; no_claim=what a real editor draws
test('a first scope that stays closed at an open is opened with a keyboard that comes back', async () => {
  // Arrange
  const { intents, commands, scopeOpened } = await windowWithClosedScope()
  intents.begin({ studyId: 'replay', profile: 'node-test' })

  // Act
  await intents.spend(() => true)
  await scopeOpened()

  // Assert
  assert.deepEqual(commands, FIRST_SCOPE_OPENED)
})

// protects=a learner whose next question starts a run while the values are still waited for; fails_when=the open goes on in Variables beside the live run
test('a run that starts while an open still waits for its values ends that open', async () => {
  // Arrange
  const { intents, commands, scopeOpened } = await windowWithClosedScope(
    async () => intents.end(),
  )
  intents.begin({
    studyId: 'replay',
    profile: 'node-test',
  })

  // Act
  await intents.spend(() => true)
  await scopeOpened()

  // Assert
  assert.deepEqual(commands, FIRST_SCOPE_OPENED.slice(0, 1))
})

// protects=a learner whose replay did not open, and who goes on in the one that stands: their next step is no open; fails_when=the failed open waits for the next moment
test('an open that failed brings nothing forward at the next moment', async () => {
  // Arrange
  const { intents, commands, scopeOpened } = await windowWithClosedScope()
  const failed = intents.begin({
    studyId: 'replay',
    profile: 'node-test',
  })
  intents.drop(failed)

  // Act
  await intents.spend(() => true)
  await scopeOpened()

  // Assert
  assert.deepEqual(commands, [])
})

// protects=a learner who presses Next before the opened replay shows its first moment: the moment they get still brings its values, once; fails_when=an overtaken moment uses up the open, or two moments share it
test('an open whose first moment is overtaken is spent by the next one, and by no other', async () => {
  // Arrange
  const { intents, commands, scopeOpened } = await windowWithClosedScope()
  intents.begin({ studyId: 'replay', profile: 'node-test' })

  // Act
  await intents.spend(() => false)
  await scopeOpened()
  const afterOvertaken = commands.length
  await intents.spend(() => true)
  await intents.spend(() => true)
  await scopeOpened()

  // Assert
  assert.equal(afterOvertaken, 0)
  assert.deepEqual(commands, FIRST_SCOPE_OPENED)
})

// protects=two saved replays that share a study id, or another one that still stands: only the opened one brings its values; fails_when=the moment of any replay spends the open
test('a moment of another replay leaves the open to the one that was opened', async () => {
  // Arrange
  const { intents, commands, scopeOpened } = await windowWithClosedScope()
  intents.begin({ studyId: 'other', profile: 'node-test' })

  // Act
  await intents.spend(() => true)
  await scopeOpened()

  // Assert
  assert.deepEqual(commands, [])
})

// protects=a learner whose next question starts a run, or who opens another replay, while the first scope is being opened: the commands act on whatever list has the keyboard by then; fails_when=they go on in the run's view, or the keyboard is taken back to a summary that is gone
test('a run that starts between the list commands stops them and keeps the keyboard it has', async () => {
  // Arrange
  const { intents, commands, scopeOpened } = await windowWithClosedScope(
    undefined,
    (command) => {
      if (command === 'list.focusFirst') intents.end()
    },
  )
  intents.begin({
    studyId: 'replay',
    profile: 'node-test',
  })

  // Act
  await intents.spend(() => true)
  await scopeOpened()

  // Assert
  assert.deepEqual(commands, FIRST_SCOPE_OPENED.slice(0, 3))
})

// protects=a learner whose next question starts a run while Run and Debug still comes to the front over the Learning summary: that run closes the replay, so there is no summary to move; fails_when=the overtaken open tells of a covered summary, or takes the keyboard into Variables beside the run
test('a run that starts while the values cover the Learning summary leaves no notice and takes no keyboard', async () => {
  // Arrange
  const { intents, commands, host, scopeOpened } = await windowWithClosedScope(
    undefined,
    () => {
      host.summaryView.visible = false
      intents.end()
    },
  )
  intents.begin({
    studyId: 'replay',
    profile: 'node-test',
  })

  // Act
  await intents.spend(() => true)
  await scopeOpened()

  // Assert
  assert.deepEqual(commands, FIRST_SCOPE_OPENED.slice(0, 1))
})

for (const { place, go } of [
  {
    place: 'types in a file',
    go: (host): void => {
      host.learnerWorkedInEditorAtMs = 1
    },
  },
  {
    place: 'brings another editor tab to the front',
    go: (host): void => {
      host.isOtherTabInFront = true
    },
  },
  {
    place: 'clicks into the replay’s controls',
    go: (host): void => {
      host.momentsReportsKeyboard = true
    },
  },
] satisfies {
  place: string
  go(host: Awaited<ReturnType<typeof windowWithClosedScope>>['host']): void
}[])
  // protects=a learner who goes on elsewhere in the moment in which the opened replay has their keyboard for its first scope; fails_when=the Learning summary gets the keyboard back over them, or a list command moves in the list they went to; no_claim=a click into a terminal, which no API tells
  test(`the keyboard stays with a learner who ${place} while the first scope is opened`, async () => {
    // Arrange
    const { intents, commands, host, scopeOpened } =
      await windowWithClosedScope(undefined, (command) => {
        if (command === 'list.focusFirst') go(host)
      })
    intents.begin({ studyId: 'replay', profile: 'node-test' })

    // Act
    await intents.spend(() => true)
    await scopeOpened()

    // Assert
    assert.deepEqual(commands, FIRST_SCOPE_OPENED.slice(0, 3))
  })
