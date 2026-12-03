import type * as vscode from 'vscode'

import { CLAUDE_CODE_EXTENSION_ID, SET_CONTEXT_COMMAND } from '../constants'

/** The part of the editor API the tracker reads: the extension list and the command that sets a context key. */
interface ClaudeCodeEditor {
  commands: Pick<typeof vscode.commands, 'executeCommand'>
  extensions?: Pick<typeof vscode.extensions, 'getExtension' | 'onDidChange'>
}

/**
 * Looks for the Claude Code extension in this window, the one place that does, and keeps the context key `codebook.hasClaudeCode` equal to the answer.
 * Called once by {@link activate}; the Command Palette shows **Codebook: Remove Managed Claude Code Setup** only while the key is true, and the Claude Code setup asks {@link current} for the extension's folder.
 * An unset key reads as false, so the command runs only when the answer changes (an install or an uninstall while the window stays open), never for a window that never had the extension.
 * @param editor - The editor API; tests pass a minimal one.
 * @param hosts - Which editor this window is: only a VS Code window (neither Cursor nor Devin Desktop, whose standard chats are their own) can serve the Claude Code chat.
 * @returns `current` is the extension of this window or `undefined`; `dispose` stops listening for installs and uninstalls.
 * @example
 * const claudeCode = trackClaudeCodeExtension(vscode, { isCursorHost: false, isDevinHost: false }) // sets codebook.hasClaudeCode when the extension is there
 * claudeCode.current()?.extensionPath // => '/home/me/.vscode/extensions/anthropic.claude-code-2.1.335'
 */
export function trackClaudeCodeExtension(
  editor: ClaudeCodeEditor,
  hosts: { isCursorHost: boolean; isDevinHost: boolean },
): {
  current: () => vscode.Extension<unknown> | undefined
  dispose: () => void
} {
  let isContextSet = false
  const isEligibleEditor = !hosts.isCursorHost && !hosts.isDevinHost
  const current = (): vscode.Extension<unknown> | undefined =>
    isEligibleEditor
      ? editor.extensions?.getExtension(CLAUDE_CODE_EXTENSION_ID)
      : undefined
  const update = (): void => {
    const hasClaudeCode = Boolean(current())
    if (hasClaudeCode === isContextSet) return
    isContextSet = hasClaudeCode
    void Promise.resolve()
      .then(() =>
        editor.commands.executeCommand(
          SET_CONTEXT_COMMAND,
          'codebook.hasClaudeCode',
          hasClaudeCode,
        ),
      )
      .catch(() => undefined)
  }
  update()
  const subscription = editor.extensions?.onDidChange?.(update)
  return { current, dispose: () => subscription?.dispose() }
}
