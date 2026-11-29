import assert from 'node:assert/strict'
import { test } from 'node:test'

import { requestContextAnswerOf } from '../utils/requestContextAnswerOf'

// Value: protects=the answer js-debug gives for the request-context read is understood: js-debug 1.140 renders a string result of a DAP evaluate in the repl context inside single quotes, escaping that quote and backslashes; fails_when=the quoted rendering is taken as no answer, so every editor run falls back to timing; why_new=Issue 388 task 1: the server run reads a paused frame for the first time; seam=the text as js-debug's string preview writes it; no_claim=js-debug's real answer (the native check reads it)
test('the request context read as js-debug quotes it gives the context and the values the process met', () => {
  // Arrange
  const rendered = `'{"context":"run-1/declared","seen":["run-1/sign-in","run-1/declared"]}'`
  // Act
  const answer = requestContextAnswerOf(rendered)
  // Assert
  assert.deepEqual(answer, {
    kind: 'read',
    context: 'run-1/declared',
    seen: ['run-1/sign-in', 'run-1/declared'],
  })
})

// Value: protects=the raw value a direct inspector read returns (CDP returnByValue, as the real-process tests' stand-in reads) is understood as well; fails_when=only a quoted rendering is accepted; why_new=Issue 388 task 1; seam=the raw CDP value; no_claim=none
test('the request context read as a raw inspector value gives a context of null and the values met', () => {
  // Arrange
  const raw = '{"context":null,"seen":["run-1/declared"]}'
  // Act
  const answer = requestContextAnswerOf(raw)
  // Assert
  assert.deepEqual(answer, {
    kind: 'read',
    context: null,
    seen: ['run-1/declared'],
  })
})

// Value: protects=a server process without Codebook's holder answers no-store, quoted or raw, which the run takes as "the window decides"; fails_when=no-store is read as a malformed answer or as a context; why_new=Issue 388 task 1, the no-store row of O1; seam=both renderings; no_claim=none
test('a process without the request context answers no-store in either rendering', () => {
  // Arrange
  const renderings = ["'no-store'", 'no-store']
  // Act
  const answers = renderings.map((rendering) =>
    requestContextAnswerOf(rendering),
  )
  // Assert
  assert.deepEqual(answers, [{ kind: 'no-store' }, { kind: 'no-store' }])
})

// Value: protects=an answer the run cannot trust (no string, no JSON, the wrong shape, a value longer than any request value Codebook sends) is no answer, so the request window decides as before; fails_when=a malformed or oversized answer decides a stop's attribution; why_new=Issue 388 task 1: the answer comes from the learner's server process; seam=the parser alone; no_claim=none
test('a malformed or oversized request context answer is no answer', () => {
  // Arrange
  const answers = [
    undefined,
    42,
    "'not json'",
    '{"context":7,"seen":[]}',
    '{"context":null}',
    JSON.stringify({ context: 'x'.repeat(513), seen: [] }),
  ]
  // Act
  const read = answers.map((answer) => requestContextAnswerOf(answer))
  // Assert
  assert.deepEqual(read, [
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ])
})
