import assert from 'node:assert/strict'
import { test } from 'node:test'

import { wikiHostOf } from '../utils/wikiHostOf'

// Value: protects=each editor resolves to its own Wiki update host (`vscode`, `cursor`, `devin`, `antigravity`); fails_when=Devin Desktop or Antigravity falls back to VS Code (naming Copilot Chat) or Cursor, or any editor changes host; no_claim=what each Wiki row shows (the Wiki view tests cover the rows)
test('the Wiki host is cursor for Cursor, devin for Devin Desktop, antigravity for Antigravity, and vscode for VS Code', () => {
  // Arrange
  const editors = ['vscode', 'cursor', 'devin', 'antigravity'] as const
  // Act
  const hosts = editors.map((editor) => wikiHostOf(editor))
  // Assert
  assert.deepEqual(hosts, ['vscode', 'cursor', 'devin', 'antigravity'])
})
