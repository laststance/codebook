import assert from 'node:assert/strict'
import { test } from 'node:test'

import { trackChatExtension } from '../utils/trackChatExtension'

const CLAUDE_CODE = {
  extensionId: 'anthropic.claude-code',
  contextKey: 'codebook.hasClaudeCode',
}
const CODEX = { extensionId: 'openai.chatgpt', contextKey: 'codebook.hasCodex' }

/** An editor API whose extension list holds the Claude Code and the Codex extension and which records every context key it was asked to set. */
function editorWithBothChats() {
  const contextKeys: Array<[string, unknown]> = []
  const installed = new Map([
    ['anthropic.claude-code', { extensionPath: '/claude-code' }],
    ['openai.chatgpt', { extensionPath: '/codex' }],
  ])
  const listeners: Array<() => void> = []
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
      getExtension: (id: string) => installed.get(id),
      onDidChange: (listener: () => void) => {
        listeners.push(listener)
        return { dispose(): void {} }
      },
    },
  }
  const uninstall = (id: string): void => {
    installed.delete(id)
    for (const listener of listeners) listener()
  }
  return { editor, installed, contextKeys, uninstall }
}

// Value: protects=the setups of Claude Code and Codex keep serving a VS Code window that has those extensions, each under its own key; fails_when=the tracker stops finding an extension in VS Code, so Set Up AI Chat never prepares that chat, or one extension answers for the other; no_claim=the setups themselves
test('a VS Code window tracks the Claude Code and the Codex extension, each with its own context key', async () => {
  // Arrange
  const { editor, installed, contextKeys } = editorWithBothChats()
  // Act
  const claudeCode = trackChatExtension(editor as never, 'vscode', CLAUDE_CODE)
  const codex = trackChatExtension(editor as never, 'vscode', CODEX)
  await Promise.resolve()
  await Promise.resolve()
  // Assert
  assert.equal(claudeCode.current(), installed.get('anthropic.claude-code'))
  assert.equal(codex.current(), installed.get('openai.chatgpt'))
  assert.deepEqual(contextKeys, [
    ['codebook.hasClaudeCode', true],
    ['codebook.hasCodex', true],
  ])
})

// Value: protects=a learner who uninstalls the Codex extension while the window stays open no longer sees its removal command, and Claude Code's stays; fails_when=the key keeps its value after the uninstall, or an uninstall of one chat clears the other's key
test('uninstalling the Codex extension clears its context key alone', async () => {
  // Arrange
  const { editor, contextKeys, uninstall } = editorWithBothChats()
  trackChatExtension(editor as never, 'vscode', CLAUDE_CODE)
  trackChatExtension(editor as never, 'vscode', CODEX)
  await Promise.resolve()
  await Promise.resolve()
  // Act
  uninstall('openai.chatgpt')
  await Promise.resolve()
  await Promise.resolve()
  // Assert
  assert.deepEqual(contextKeys, [
    ['codebook.hasClaudeCode', true],
    ['codebook.hasCodex', true],
    ['codebook.hasCodex', false],
  ])
})

// Value: protects=Cursor, Devin Desktop and Antigravity start no setup of these chats (decision D5 of Issue 412: their standard chats are their own) even when the learner installed the extensions there, and show no removal command; fails_when=such a window finds an extension, so Set Up AI Chat runs its setup or the palette shows its removal; no_claim=what the extensions do inside those editors
test('Cursor, Devin Desktop and Antigravity windows never track the Claude Code or the Codex extension', async () => {
  // Arrange
  const { editor, contextKeys } = editorWithBothChats()
  // Act
  const found = (['cursor', 'devin', 'antigravity'] as const).flatMap((host) =>
    [CLAUDE_CODE, CODEX].map((chat) =>
      trackChatExtension(editor as never, host, chat).current(),
    ),
  )
  await Promise.resolve()
  await Promise.resolve()
  // Assert
  assert.deepEqual(found, [
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ])
  assert.deepEqual(contextKeys, [])
})
