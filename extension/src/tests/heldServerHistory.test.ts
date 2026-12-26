import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { NodeServerHistorySink } from '../nodeServerHistorySink'
import { HeldServerHistory } from '../utils/heldServerHistory'

// protects=a server that prints without end while the run waits for the answer that gives a token: the editor's memory stays bounded and the request, its failure and their order are still saved; fails_when=every line waits, or a report behind the bound is lost with the output; no_claim=how the saved history words its cut
test('a chatty server fills no memory while an answer is awaited, and what else the run recorded is still saved', () => {
  // Arrange
  const saved: string[] = []
  let savedOutputChars = 0
  const sink = new Proxy({} as NodeServerHistorySink, {
    get:
      (_target, name) =>
      (...input: unknown[]): void => {
        if (name === 'output') savedOutputChars += String(input[2]).length
        if (saved.at(-1) !== name) saved.push(String(name))
      },
  })
  const history = new HeldServerHistory(sink, {
    text: (text) => text,
    data: (value) => value,
  })
  const oneMebibyte = 'x'.repeat(1_048_576)

  // Act
  history.markRequestSent(1, 1)
  for (let line = 0; line < 64; line += 1)
    history.output(2 + line, 'stdout', oneMebibyte)
  history.failRequest(80, 'REQUEST_FAILED', 'The connection broke.')
  const savedBeforeTheAnswer = [...saved]
  history.release()
  history.output(90, 'stdout', 'after the answer')

  // Assert
  assert.deepEqual(savedBeforeTheAnswer, [])
  assert.deepEqual(saved, [
    'markRequestSent',
    'output',
    'failRequest',
    'output',
  ])
  // Five of the 64 lines: more than a history keeps, so it says that it was cut.
  assert.equal(savedOutputChars, 5 * 1_048_576 + 'after the answer'.length)
})
