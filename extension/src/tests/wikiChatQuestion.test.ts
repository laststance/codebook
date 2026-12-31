import assert from 'node:assert/strict'
import { test } from 'node:test'

import { wikiChatQuestion } from '../utils/wikiChatQuestion'

const MANIFEST = '/repo/.codebook/wiki/codebook-wiki.json'

// Value: protects=a long question of the Wiki page that goes to Codex: Codex turns a pasted text of 5,000 characters or more into a file, in which $codebook calls no skill; fails_when=four long earlier questions stay in the text, the newest one goes before the oldest, or the question itself is cut
test('a question handed to a chat with a limit leaves out its oldest earlier questions until it is shorter', () => {
  // Arrange
  const earlier = ['first ', 'second ', 'third ', 'fourth '].map((name) =>
    name.repeat(200),
  )
  const question = 'And why? '.repeat(200)
  // Act
  const whole = wikiChatQuestion('/codebook', MANIFEST, question, earlier)
  const limited = wikiChatQuestion(
    '$codebook',
    MANIFEST,
    question,
    earlier,
    5_000,
  )
  // Assert
  assert.deepEqual([whole.length > 5_000, limited.length < 5_000], [true, true])
  assert.match(whole, /"first first /)
  assert.doesNotMatch(limited, /first |second /)
  assert.match(limited, /^\$codebook Answer this repository question /)
  assert.match(
    limited,
    /oldest first: \["third third .*","fourth fourth .*"\]\. Question: "And why\? /,
  )
  assert.equal(limited.endsWith(`Question: ${JSON.stringify(question)}`), true)
})

// Value: protects=a question that is longer than the limit by itself: it is handed over whole, without the earlier ones; fails_when=the look for a shorter text never ends, or the learner's question is cut
test('a question that is longer than the limit alone is handed over whole', () => {
  // Arrange
  const question = 'a'.repeat(6_000)
  // Act
  const request = wikiChatQuestion(
    '$codebook',
    MANIFEST,
    question,
    ['Where is it saved?'],
    5_000,
  )
  // Assert
  assert.doesNotMatch(request, /Earlier questions/)
  assert.equal(request.endsWith(`Question: "${question}"`), true)
})
