import type * as vscode from 'vscode'

import { SET_CONTEXT_COMMAND } from '../constants'

import type { EditorHost } from './editorHost'

/** The part of the editor API the tracker reads: the extension list and the command that sets a context key. */
interface ChatExtensionEditor {
  commands: Pick<typeof vscode.commands, 'executeCommand'>
  extensions?: Pick<typeof vscode.extensions, 'getExtension' | 'onDidChange'>
}

/**
 * Looks for one chat extension in this window, the one place that does, and keeps its context key equal to the answer.
 * Called once by {@link activate} for each chat that VS Code gets from an extension (Claude Code, Codex); the Command Palette shows the removal of that chat's setup only while the key is true, and the setup asks {@link current} for the extension's folder.
 * An unset key reads as false, so the command runs only when the answer changes (an install or an uninstall while the window stays open), never for a window that never had the extension.
 * @param editor - The editor API; tests pass a minimal one.
 * @param host - Which editor this window is: only a VS Code window (not Cursor, Devin Desktop or Antigravity, whose standard chats are their own) can serve such a chat.
 * @param chat - The Marketplace id of the extension and the context key that says whether it is there.
 * @returns `current` is the extension of this window or `undefined`; `dispose` stops listening for installs and uninstalls.
 * @example
 * const claudeCode = trackChatExtension(vscode, 'vscode', { extensionId: CLAUDE_CODE_EXTENSION_ID, contextKey: 'codebook.hasClaudeCode' }) // sets the key when the extension is there
 * claudeCode.current()?.extensionPath // => '/home/me/.vscode/extensions/anthropic.claude-code-2.1.335'
 */
export function trackChatExtension(
  editor: ChatExtensionEditor,
  host: EditorHost,
  chat: { extensionId: string; contextKey: string },
): {
  current: () => vscode.Extension<unknown> | undefined
  dispose: () => void
} {
  let isContextSet = false
  const isEligibleEditor = host === 'vscode'
  const current = (): vscode.Extension<unknown> | undefined =>
    isEligibleEditor
      ? editor.extensions?.getExtension(chat.extensionId)
      : undefined
  const update = (): void => {
    const isInstalled = Boolean(current())
    if (isInstalled === isContextSet) return
    isContextSet = isInstalled
    void Promise.resolve()
      .then(() =>
        editor.commands.executeCommand(
          SET_CONTEXT_COMMAND,
          chat.contextKey,
          isInstalled,
        ),
      )
      .catch(() => undefined)
  }
  update()
  const subscription = editor.extensions?.onDidChange?.(update)
  return { current, dispose: () => subscription?.dispose() }
}
