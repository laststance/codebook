import type * as vscode from 'vscode'

import { SET_CONTEXT_COMMAND } from '../constants'

import type { EditorHost } from './editorHost'

/** The context key each editor with its own removal command turns on; VS Code and Cursor have none, and an unset key reads as false. */
const HOST_CONTEXT_KEYS: Partial<Record<EditorHost, string>> = {
  devin: 'codebook.isDevinDesktop',
  antigravity: 'codebook.isAntigravity',
}

/**
 * Turns on the context key the Command Palette reads to show the removal command of this editor (**Codebook: Remove Devin Desktop Setup**, **Codebook: Remove Antigravity Setup**), so no other editor lists a command that cannot run there.
 * Called once by {@link activate}. A failed `setContext` changes nothing the learner can use, so it is ignored.
 * @param editor - The editor API; tests pass a minimal one.
 * @param host - The editor this window runs in ({@link editorHost}).
 * @example setEditorHostContext(vscode, 'antigravity') // sets codebook.isAntigravity to true
 */
export function setEditorHostContext(
  editor: Pick<typeof vscode, 'commands'>,
  host: EditorHost,
): void {
  const key = HOST_CONTEXT_KEYS[host]
  if (key === undefined) return
  void Promise.resolve()
    .then(() => editor.commands.executeCommand(SET_CONTEXT_COMMAND, key, true))
    .catch(() => undefined)
}
