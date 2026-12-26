import assert from 'node:assert/strict'
import { test } from 'node:test'

import { tokenOfAnswer } from '../utils/tokenOfAnswer'

/** Reads a declared property of a JSON answer. */
function read(answer: unknown, field: string) {
  return tokenOfAnswer(Buffer.from(JSON.stringify(answer)), field)
}

// protects=the token a later request carries is the one the declaration names, at any depth; fails_when=a nested one is missed; no_claim=an answer that is no JSON
test('a token is read from the property the declaration names, nested ones by their dots', () => {
  // Act
  const tokens = [
    read({ token: 'opaque-token-77' }, 'token'),
    read({ data: { session: { id: 'opaque-token-77' } } }, 'data.session.id'),
  ]
  // Assert
  assert.deepEqual(tokens, [
    { token: 'opaque-token-77' },
    { token: 'opaque-token-77' },
  ])
})

// protects=a learner reads why the later request was not sent, and nothing that cannot be masked or sent goes along; fails_when=one of these answers gives a token, or the reason quotes the answer; no_claim=what the server meant
test('an answer without a usable token says why, and never quotes what it holds', () => {
  // Act
  const problems = {
    html: tokenOfAnswer(Buffer.from('<h1>secret page</h1>'), 'token'),
    missing: read({ error: 'no' }, 'token'),
    inherited: read({}, 'constructor.name'),
    number: read({ token: 12_345_678 }, 'token'),
    short: read({ token: 'abc1234' }, 'token'),
    blank: read({ token: 'two words here' }, 'token'),
  }
  // Assert
  assert.deepEqual(problems, {
    html: { problem: 'its body is not JSON' },
    missing: { problem: 'its JSON has no property token' },
    inherited: { problem: 'its JSON has no property constructor.name' },
    number: { problem: 'its token is no text' },
    short: {
      problem: 'its token is shorter than 8 characters, too short to be masked',
    },
    blank: { problem: 'its token holds characters no header can carry' },
  })
})
