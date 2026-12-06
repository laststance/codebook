import assert from 'node:assert/strict'
import { test } from 'node:test'

import { trackClaudeCodeExtension } from '../utils/trackClaudeCodeExtension'

/** An editor API whose extension list holds the Claude Code extension and which records every context key it was asked to set. */
function editorWithClaudeCode() {
  const contextKeys: Array<[string, unknown]> = []
  const claudeCode = { extensionPath: '/claude-code' }
  const editor = {
    commands: {
      executeCommand: async (
        _command: string,
        key: string,
        value: unknown,
      ): Promise<void> => {
        contextKeys.push([key, value])
      },
    },
    extensions: {
      getExtension: (id: string) =>
        id === 'anthropic.claude-code' ? claudeCode : undefined,
      onDidChange: () => ({ dispose(): void {} }),
    },
  }
  return { editor, claudeCode, contextKeys }
}

// Value: protects=the Claude Code setup keeps serving a VS Code window that has the Claude Code extension; fails_when=the tracker stops finding the extension in VS Code, so Set Up AI Chat never prepares Claude Code's chat; no_claim=the Claude Code setup itself
test('a VS Code window with the Claude Code extension tracks it and sets the context key', async () => {
  // Arrange
  const { editor, claudeCode, contextKeys } = editorWithClaudeCode()
  // Act
  const tracker = trackClaudeCodeExtension(editor as never, 'vscode')
  await Promise.resolve()
  await Promise.resolve()
  // Assert
  assert.equal(tracker.current(), claudeCode)
  assert.deepEqual(contextKeys, [['codebook.hasClaudeCode', true]])
})

// Value: protects=Antigravity starts no Claude Code setup (decision D5 of Issue 412: the Claude Code extension is not a standard chat there) even when the learner installed that extension in it, and shows no Claude Code removal command; fails_when=an Antigravity window with the Claude Code extension finds it, so Set Up AI Chat runs the Claude Code setup or the palette shows Remove Managed Claude Code Setup; no_claim=what the Claude Code extension does inside Antigravity
test('an Antigravity window never tracks the Claude Code extension', async () => {
  // Arrange
  const { editor, contextKeys } = editorWithClaudeCode()
  // Act
  const tracker = trackClaudeCodeExtension(editor as never, 'antigravity')
  await Promise.resolve()
  await Promise.resolve()
  // Assert
  assert.equal(tracker.current(), undefined)
  assert.deepEqual(contextKeys, [])
})

// Value: protects=Cursor's and Devin Desktop's windows still never track the Claude Code extension, as before the resolver; fails_when=either editor finds the extension; no_claim=that those editors' own chats work
test('Cursor and Devin Desktop windows never track the Claude Code extension', () => {
  // Arrange
  const { editor } = editorWithClaudeCode()
  // Act
  const found = (['cursor', 'devin'] as const).map((host) =>
    trackClaudeCodeExtension(editor as never, host).current(),
  )
  // Assert
  assert.deepEqual(found, [undefined, undefined])
})
