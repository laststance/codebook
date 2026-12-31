import assert from 'node:assert/strict'
import { test } from 'node:test'

import { skillCommandOf } from '../utils/skillCommandOf'

// Value: protects=a request that Codebook places in a chat begins with the name under which that chat knows the skill: in Codex /codebook is no command, in Devin Local it is ambiguous; fails_when=a chat gets another chat's name for the skill, so its request runs without Codebook's procedure
test('each chat is asked for the skill by the name it knows', () => {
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
  const commands = chats.map((chat) => skillCommandOf(chat))
  // Assert
  assert.deepEqual(commands, [
    '/codebook',
    '/codebook',
    '/codebook',
    '/codebook',
    '/devin:codebook',
    '$codebook',
  ])
})
