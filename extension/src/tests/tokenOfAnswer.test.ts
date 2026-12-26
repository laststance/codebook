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
  const answers = {
    html: tokenOfAnswer(Buffer.from('<h1>secret page</h1>'), 'token'),
    missing: read({ error: 'no' }, 'token'),
    inherited: read({}, 'constructor.name'),
    number: read({ token: 12_345_678 }, 'token'),
    short: read({ token: 'abc1234' }, 'token'),
    blank: read({ token: 'two words here' }, 'token'),
  }
  // Assert
  const problems = Object.entries(answers).map(([name, answer]) => [
    name,
    'problem' in answer ? answer.problem : 'a token',
  ])
  assert.deepEqual(problems, [
    ['html', 'its body is not JSON'],
    ['missing', 'its JSON has no property token'],
    ['inherited', 'its JSON has no property constructor.name'],
    ['number', 'its token is no text'],
    ['short', 'its token is shorter than 8 characters, too short to be masked'],
    ['blank', 'its token holds characters no header can carry'],
  ])
})

// protects=a token that no request can carry still stands in the answer the chat reads, also at the beginning of one that is longer than Codebook reads; fails_when=its text is not given for the mask, or a text under another name is; no_claim=a body that is no JSON at all
test('the text of a named property that cannot be sent is given for the mask', () => {
  // Arrange
  const cut =
    '{"other":"visible-text-1","data":{"token":"opaque-token-77"},"items":["a'
  // Act
  const answers = [
    tokenOfAnswer(Buffer.from(cut), 'data.token'),
    read({ token: 'two words here' }, 'token'),
  ]
  // Assert
  assert.deepEqual(answers, [
    { problem: 'its body is not JSON', unsendable: ['opaque-token-77'] },
    {
      problem: 'its token holds characters no header can carry',
      unsendable: ['two words here'],
    },
  ])
})
