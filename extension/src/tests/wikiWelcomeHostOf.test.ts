import assert from 'node:assert/strict'
import { test } from 'node:test'

import { wikiWelcomeHostOf } from '../utils/wikiWelcomeHostOf'

// Value: protects=the LLM Wiki welcome row is chosen by the editor the learner is in: Antigravity gets its own value, VS Code and Devin Desktop keep `vscode` and Cursor keeps `cursor`; fails_when=Antigravity resolves to the VS Code value (its welcome then names Copilot Chat, which that editor lacks) or any other editor's value changes; no_claim=what each welcome row says (the manifest test reads it)
test('the Wiki welcome host is antigravity for Antigravity and unchanged for VS Code, Cursor and Devin Desktop', () => {
  // Arrange
  const editors = ['vscode', 'cursor', 'devin', 'antigravity'] as const
  // Act
  const hosts = editors.map((editor) => wikiWelcomeHostOf(editor))
  // Assert
  assert.deepEqual(hosts, ['vscode', 'cursor', 'vscode', 'antigravity'])
})
