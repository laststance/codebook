import assert from 'node:assert/strict'
import { test } from 'node:test'

import { wikiWelcomeHostOf } from '../utils/wikiWelcomeHostOf'

// Value: protects=the LLM Wiki welcome row is chosen by the editor the learner is in: VS Code, Cursor, Devin Desktop and Antigravity each get their own value; fails_when=Devin Desktop or Antigravity resolves to the VS Code value (its welcome then names Copilot Chat) or any other editor's value changes; no_claim=what each welcome row says (the manifest test reads it)
test('the Wiki welcome host is unique per supported editor (vscode, cursor, devin, antigravity)', () => {
  // Arrange
  const editors = ['vscode', 'cursor', 'devin', 'antigravity'] as const
  // Act
  const hosts = editors.map((editor) => wikiWelcomeHostOf(editor))
  // Assert
  assert.deepEqual(hosts, ['vscode', 'cursor', 'devin', 'antigravity'])
})
