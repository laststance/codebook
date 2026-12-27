import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  asLearnersOwn,
  isKeyboardWithheld,
  movesKeyboard,
  refusalOfKeyboardMove,
  tryWithoutKeyboard,
} from '../studyWorkspace/chatOpenKeyboard'

for (const [command, argument, expected] of [
  ['workbench.action.focusSecondEditorGroup', undefined, true],
  ['codebook.learningSummary.focus', undefined, true],
  ['codebook.learningSummary.focus', { preserveFocus: true }, false],
  ['workbench.action.newGroupLeft', undefined, false],
  // The editor gives its active group the keyboard as the panel closes.
  ['workbench.action.closePanel', undefined, true],
  ['a.command.nobody.thought.of', undefined, true],
  ['runCommands', { commands: ['workbench.action.increaseViewHeight'] }, false],
  [
    'runCommands',
    {
      commands: [
        { command: 'vscode.setEditorLayout', args: {} },
        'workbench.action.focusFirstEditorGroup',
      ],
    },
    true,
  ],
  ['runCommands', undefined, true],
] as const)
  // Value: protects=the letters of a learner whose chat opens a replay, also from a command that Codebook gets later; fails_when=a command counts as harmless because nobody listed it, or a batch hides one; no_claim=what an editor does at a command
  test(`${command} with ${JSON.stringify(argument)} ${expected ? 'can take the keyboard' : 'leaves the keyboard where it is'}`, () => {
    // Arrange, Act, Assert
    assert.equal(movesKeyboard(command, argument), expected)
  })

// Value: protects=a chat's open that stops at the first step that would take the keyboard, also when that step reports its failure and goes on; fails_when=the later steps of the open still run, or it counts as done; no_claim=which step it is
test('a chat’s open ends for the keyboard also when the step that was refused goes on', async () => {
  // Arrange
  const steps: string[] = []

  // Act
  const tried = await tryWithoutKeyboard(
    {},
    new AbortController().signal,
    async (signal) => {
      await Promise.reject(refusalOfKeyboardMove()).catch(() =>
        steps.push('reported'),
      )
      signal.throwIfAborted()
      steps.push('went on')
    },
  )

  // Assert
  assert.equal(tried, 'needs-press')
  assert.deepEqual(steps, ['reported'])
})

// Value: protects=the learner's own work while the chat's open goes on, their press on a notice it showed, and the reader's timers that it started: all may move the keyboard; fails_when=everything in the window is held back during an open, or for good once a chat opened the reader; no_claim=what the learner does
test('a chat’s open holds back neither what the learner does meanwhile nor what a timer it started does later', async () => {
  // Arrange
  const isWithheld: Record<string, boolean> = {}
  let later: Promise<void> | undefined,
    finish = (): void => {}
  const isFinished = new Promise<void>((resolve) => (finish = resolve))

  // Act
  const opening = tryWithoutKeyboard(
    { isKeyboardAllowed: false },
    new AbortController().signal,
    async () => {
      isWithheld.inOpen = isKeyboardWithheld()
      isWithheld.atPressOnItsNotice = asLearnersOwn(isKeyboardWithheld)
      later = delay(20).then(() => {
        isWithheld.later = isKeyboardWithheld()
      })
      await isFinished
    },
  )
  isWithheld.learnersOwn = isKeyboardWithheld()
  finish()
  await opening
  await later

  // Assert
  assert.deepEqual(isWithheld, {
    inOpen: true,
    atPressOnItsNotice: false,
    learnersOwn: false,
    later: false,
  })
})
