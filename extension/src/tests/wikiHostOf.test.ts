import assert from 'node:assert/strict'
import { test } from 'node:test'

import { wikiHostOf } from '../utils/wikiHostOf'

// Value: protects=the Wiki welcome (`codebook.host`), update runs and reader plumbing keep VS Code's rows in every editor but Cursor, Antigravity included until its Wiki hand-over exists (Issue 412, I7); fails_when=Antigravity or Devin Desktop resolves to Cursor's Wiki host (Cursor's Agent hand-over runs there), or Cursor stops resolving to its own; no_claim=what each Wiki row shows (the Wiki view tests cover the rows)
test('the Wiki host is cursor for Cursor and vscode for VS Code, Devin Desktop and Antigravity', () => {
  // Arrange
  const editors = ['vscode', 'cursor', 'devin', 'antigravity'] as const
  // Act
  const hosts = editors.map((editor) => wikiHostOf(editor))
  // Assert
  assert.deepEqual(hosts, ['vscode', 'cursor', 'vscode', 'vscode'])
})
