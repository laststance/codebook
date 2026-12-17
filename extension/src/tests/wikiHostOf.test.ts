import assert from 'node:assert/strict'
import { test } from 'node:test'

import { wikiHostOf } from '../utils/wikiHostOf'

// Value: protects=each editor resolves to its own Wiki update host (`vscode`, `cursor`, `antigravity`), with Devin Desktop staying on `vscode` until its dedicated Wiki cycle; fails_when=Antigravity falls back to VS Code (naming Copilot Chat) or Cursor, or Cursor/VS Code/Devin Desktop change host; no_claim=what each Wiki row shows (the Wiki view tests cover the rows)
test('the Wiki host is cursor for Cursor, antigravity for Antigravity, and vscode for VS Code and Devin Desktop', () => {
  // Arrange
  const editors = ['vscode', 'cursor', 'devin', 'antigravity'] as const
  // Act
  const hosts = editors.map((editor) => wikiHostOf(editor))
  // Assert
  assert.deepEqual(hosts, ['vscode', 'cursor', 'vscode', 'antigravity'])
})
