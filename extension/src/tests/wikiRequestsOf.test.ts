import assert from 'node:assert/strict'
import { test } from 'node:test'

import { WIKI_REQUESTS, wikiRequestsOf } from '../utils/wikiRequestsOf'

// Value: protects=a learner who pastes a quoted request: their chat knows its first word, so Codebook's procedure runs; fails_when=a Codex learner is told /codebook (no command there) or sent to "the editor chat", a Devin learner is told the ambiguous /codebook, or the page's table and the editor's sentences name different requests
test('every quoted Wiki request begins with the name under which its chat knows the skill, and comes with the name of that chat', () => {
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
    chat: 'Codex',
    generate: {
      text: '$codebook Generate the LLM Wiki for this project',
      inChat: 'Codex "$codebook Generate the LLM Wiki for this project"',
    },
    update: {
      text: '$codebook Update LLM Wiki for this project',
      inChat: 'Codex "$codebook Update LLM Wiki for this project"',
    },
    recover: {
      text: '$codebook Recover the unfinished LLM Wiki publish for this project',
      inChat:
        'Codex "$codebook Recover the unfinished LLM Wiki publish for this project"',
    },
  })
  assert.deepEqual(
    requests.map(({ update }) => update.inChat),
    [
      'the editor chat "/codebook Update LLM Wiki for this project"',
      'the editor chat "/codebook Update LLM Wiki for this project"',
      'the editor chat "/codebook Update LLM Wiki for this project"',
      'the editor chat "/codebook Update LLM Wiki for this project"',
      'the editor chat "/devin:codebook Update LLM Wiki for this project"',
      'Codex "$codebook Update LLM Wiki for this project"',
    ],
  )
  assert.deepEqual(
    chats.map((chat) => WIKI_REQUESTS[chat]),
    requests,
  )
})
