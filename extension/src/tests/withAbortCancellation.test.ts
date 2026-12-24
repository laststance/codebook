import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type * as vscode from 'vscode'

import { requestEditorModelText } from '../utils/requestEditorModelText'
import { withAbortCancellation } from '../utils/withAbortCancellation'

/** A token source of the editor that notes what is done with it. */
function createNotedSource(): {
  source: Parameters<typeof withAbortCancellation>[0]
  notes: string[]
} {
  const notes: string[] = []
  return {
    source: {
      token: {} as vscode.CancellationToken,
      cancel: () => notes.push('cancelled'),
      dispose: () => notes.push('disposed'),
    },
    notes,
  }
}

/** A model that writes one word and falls silent. */
const silentModel = {
  sendRequest: async () => {
    const text = (async function* () {
      yield 'Five'
      await new Promise(() => {})
    })()
    return { text, stream: text }
  },
}

/** Lets what is ready run. */
const settle = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve))

// Bug: a model that was given up because it fell silent went on writing behind the page, beside the next question.
test('the request to a model that falls silent is cancelled when the question is given up', async (context: TestContext) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { source, notes } = createNotedSource()
  const answer = withAbortCancellation(
    source,
    new AbortController().signal,
    (token) =>
      requestEditorModelText(silentModel, {} as never, token, () => {}),
  ).catch((error: Error) => error.message)
  await settle()
  const notesWhileItWrote = [...notes]

  // Act
  context.mock.timers.tick(120_000)

  // Assert
  assert.match(await answer, /wrote nothing more for 120 seconds/)
  assert.deepEqual(notesWhileItWrote, [])
  assert.deepEqual(notes, ['cancelled', 'disposed'])
})

// Bug: Stop on the page has to reach the editor's model at once, not when the model ends.
test('Stop cancels the request while the model still writes', async () => {
  // Arrange
  const { source, notes } = createNotedSource()
  const stopped = new AbortController()
  void withAbortCancellation(
    source,
    stopped.signal,
    () => new Promise(() => {}),
  )

  // Act
  stopped.abort()

  // Assert
  assert.deepEqual(notes, ['cancelled'])
})
