import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import type * as AwaitedReplayModule from '../studyWorkspace/awaitedReplay'
import type { AwaitedReplayHost } from '../studyWorkspace/awaitedReplayHost'

import { loadModule } from './utils/loadModule'

/** The answer to a notice that the learner has not looked at. */
const UNANSWERED = new Promise<boolean>(() => {})
const LIVE = new AbortController().signal

/**
 * Builds the part in a window without a pane of Codebook, and lists what the status bar says.
 * @param publish - What the panes do as they are drawn.
 * @example const { awaited, statusBar } = await awaitedReplayInWindow()
 */
async function awaitedReplayInWindow(publish = (): void => {}) {
  const statusBar = new Set<string>()
  const vscode = {
    StatusBarAlignment: { Right: 2 },
    window: {
      createStatusBarItem: (id: string) => ({
        show: (): void => void statusBar.add(id),
        dispose: (): void => void statusBar.delete(id),
      }),
    },
  }
  const { AwaitedReplay } = await loadModule<typeof AwaitedReplayModule>(
    join(__dirname, '../studyWorkspace/awaitedReplay.js'),
    { vscode },
  )
  const host = {
    app: undefined,
    playback: undefined,
    browserReplayShown: () => false,
    summarySurfaces: { followAwaitedReplay: (): void => {} },
    publish,
  } as unknown as AwaitedReplayHost
  return { awaited: new AwaitedReplay(host), statusBar }
}

/** What an open ended with, as the chat reads it. @example await reasonOf(open) // => 'The learner closed …' */
const reasonOf = (open: Promise<boolean>): Promise<string> =>
  open.then(String, (error: Error) => error.message)

// Protects from: a chat that is told that the learner closed the notice of its first replay, which they did not do, because its second replay asked while the first one waited; or a first replay that waits for ever with no question on the screen.
test('a replay that waits ends as replaced when the chat opens another one that has to ask', async () => {
  // Arrange: the editor closes a notice when one with the same words comes, which reads as an answer.
  const { awaited, statusBar } = await awaitedReplayInWindow()
  let closeFirstNotice = (_isPressed: boolean): void => {}
  const first = reasonOf(
    awaited.isPressed(
      'study-one',
      new Promise<boolean>((resolve) => {
        closeFirstNotice = resolve
      }),
      LIVE,
    ),
  )

  // Act
  const second = awaited.isPressed('study-two', UNANSWERED, LIVE)
  closeFirstNotice(false)
  const reason = await first
  const asksFor = awaited.studyId()
  const isPressTaken = awaited.press('study-two')

  // Assert
  assert.equal(
    reason,
    'The chat opened another replay while this one waited for Open Replay, so this one was not opened. The learner can open it from the Learning Library.',
  )
  assert.equal(asksFor, 'study-two')
  assert.equal(isPressTaken, true)
  assert.equal(await second, true)
  assert.equal(statusBar.size, 0)
})

for (const { where, press } of [
  {
    where: 'a button of Codebook',
    press: ({
      awaited,
    }: {
      awaited: AwaitedReplayModule.AwaitedReplay
    }): void => {
      awaited.press('study-one')
    },
  },
  {
    where: 'the notice',
    press: ({ pressNotice }: { pressNotice(): void }): void => pressNotice(),
  },
])
  // Protects from: a learner who pressed Open Replay and gets nothing, now or at a later press, because a pane could not be drawn in that moment.
  test(`a press on ${where} opens the replay also while a pane cannot be drawn`, async () => {
    // Arrange
    const { awaited } = await awaitedReplayInWindow(() => {
      throw new Error('Webview is disposed')
    })
    let pressNotice = (): void => {}
    const opened = awaited.isPressed(
      'study-one',
      new Promise<boolean>((resolve) => {
        pressNotice = (): void => resolve(true)
      }),
      LIVE,
    )

    // Act
    press({ awaited, pressNotice })

    // Assert
    assert.equal(await opened, true)
    assert.equal(awaited.studyId(), undefined)
  })
