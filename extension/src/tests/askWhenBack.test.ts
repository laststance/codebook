import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { test } from 'node:test'

import { askWhenBack } from '../utils/askWhenBack'
import type { FocusTellingWindow } from '../utils/untilWindowFocus'

import { createEnvironmentWith } from './utils/nodeServerEnvironment'

/** An editor window whose focus the test moves, with the number of those who listen to it. */
function createWindow(isFocused: boolean) {
  const listeners = new Set<(state: { focused: boolean }) => void>()
  const state = { focused: isFocused, active: isFocused }
  return {
    window: {
      state,
      onDidChangeWindowState: (listener: (state: never) => void) => {
        listeners.add(listener as never)
        return { dispose: () => void listeners.delete(listener as never) }
      },
    } as unknown as FocusTellingWindow,
    listeners,
    /** The learner leaves the window or comes back. */
    setFocused(focused: boolean): void {
      state.focused = focused
      for (const listener of listeners) listener({ focused })
    },
  }
}

/** Lets what is ready run, so a question that would come at once has come. */
const settle = (): Promise<void> => new Promise(setImmediate)

const REQUEST = { runId: 'run-1', method: 'POST', path: '/api/items' }

// Value: protects=the learner who works in another program while the chat prepares a run: VS Code reports a window as unfocused after a modal it raised in the background, and then no replay opens there; fails_when=the modal is raised before the learner is back, or never; why_new=native run of 0.2.199 (a replay refused twice with the window in front); seam=the editor's window and modal; no_claim=what the editor draws
test('a question of a run waits while another program is in front, and comes up once when the learner is back', async (context) => {
  // Arrange
  const { window, setFocused } = createWindow(false)
  const { environment, questions } = await createEnvironmentWith(context, {
    gaps: [],
    modalChoice: 'Send',
    focus: window,
  })
  const signal = new AbortController().signal
  // Act
  const first = environment.confirmStateChangingRequest!(REQUEST, signal)
  const retry = environment.confirmStateChangingRequest!(REQUEST, signal)
  await settle()
  const askedWhileAway = questions.length
  setFocused(true)
  // Assert
  assert.deepEqual(await Promise.all([first, retry]), [true, true])
  assert.equal(askedWhileAway, 0)
  assert.equal(questions.length, 1)
})

// Value: protects=the same learner before the first operation in the page; fails_when=this question alone is raised in the background; why_new=as above; seam=the editor's window and modal
test('the question about operations with a saved session waits for the learner as well', async (context) => {
  // Arrange
  const { window, setFocused } = createWindow(false)
  const { environment, questions } = await createEnvironmentWith(context, {
    gaps: [],
    focus: window,
  })
  // Act
  const answer = environment.confirmSavedSessionOperations!(
    { runId: 'run-1', repository: 'shop', entryPath: '/cart', operations: [] },
    new AbortController().signal,
  )
  await settle()
  const askedWhileAway = questions.length
  setFocused(true)
  // Assert
  assert.equal(await answer, false)
  assert.equal(askedWhileAway, 0)
  assert.equal(questions.length, 1)
})

// Value: protects=the learner who comes back after the run gave up: an old question that nobody waits for must not meet them; fails_when=the modal is raised after the time limit; why_new=as above; seam=an asker that counts
test('a question whose time ran out while the learner was away is never raised', async () => {
  // Arrange
  const { window, listeners, setFocused } = createWindow(false)
  let asked = 0
  const ask = askWhenBack(async () => {
    asked += 1
    return true
  }, window)
  const limit = new AbortController()
  // Act
  const answer = ask(REQUEST, limit.signal)
  limit.abort()
  const confirmed = await answer
  setFocused(true)
  await settle()
  // Assert
  assert.equal(confirmed, false)
  assert.equal(asked, 0)
  assert.equal(listeners.size, 0)
  assert.equal(getEventListeners(limit.signal, 'abort').length, 0)
})

// Value: protects=everybody who is in the window already; fails_when=the question waits for a change that never comes, or loses what its asker takes besides; why_new=as above; seam=an asker that returns what it got
test('with the window in front the question comes up at once, with everything its asker takes', async () => {
  // Arrange
  const { window, listeners } = createWindow(true)
  const seen: unknown[] = []
  const onLateAnswer = (): void => {}
  const { signal } = new AbortController()
  const ask = askWhenBack(async (...given: unknown[]) => {
    seen.push(...given)
    return true
  }, window)
  // Act
  const confirmed = await ask(REQUEST, signal, onLateAnswer)
  // Assert
  assert.equal(confirmed, true)
  assert.deepEqual(seen, [REQUEST, signal, onLateAnswer])
  assert.equal(listeners.size, 0)
})
