import assert from 'node:assert/strict'
import { test } from 'node:test'

import { WIKI_REQUESTS, wikiRequestsOf } from '../utils/wikiRequestsOf'

// Value: protects=a learner who pastes a quoted request: their chat knows its first word, so Codebook's procedure runs; fails_when=a Codex learner is told /codebook (no command there), a Devin learner the ambiguous /codebook, or the page's table and the editor's sentences name different requests
test('every quoted Wiki request begins with the name under which its chat knows the skill', () => {
  // Arrange
  const chats = [
    'vscode',
    'cursor',
    'antigravity',
    'claude',
    'devin',
    'codex',
  ] as const
  // Act
  const requests = chats.map((chat) => wikiRequestsOf(chat))
  // Assert
  assert.deepEqual(requests[5], {
    generate: '$codebook Generate the LLM Wiki for this project',
    update: '$codebook Update LLM Wiki for this project',
    recover:
      '$codebook Recover the unfinished LLM Wiki publish for this project',
  })
  assert.deepEqual(
    requests.map(({ generate }) => generate.split(' ')[0]),
    [
      '/codebook',
      '/codebook',
      '/codebook',
      '/codebook',
      '/devin:codebook',
      '$codebook',
    ],
  )
  assert.deepEqual(
    chats.map((chat) => WIKI_REQUESTS[chat]),
    requests,
  )
})
