import { SHOW_KEYBOARD_SHORTCUTS_COMMAND } from '../keyboardShortcutsCommand'

/** Says whether a pane's message asks for the Keyboard shortcuts list. @example isShortcutListRequest({ type: 'ready' }) // => false */
function isShortcutListRequest(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'keyboard-shortcuts'
  )
}

/**
 * Opens the editor's Keyboard shortcuts list for a pane that asked for it: the strip, the Application pane, the Repository Wiki pane and the Learning summary's own view while it shows no summary, whose documents have no list of their own.
 * Each pane's message listener calls it once it knows that the message comes from the pane it still answers, and before it checks what the pane shows: the list changes nothing, so an older revision or a busy reader is no reason to refuse it.
 * @param commands - The editor's commands.
 * @param message - The raw message of the pane's document.
 * @param openedBy - The view the pane is, one of `SHORTCUT_LIST_VIEWS`, which gets the keyboard back; left out for a pane in the editor area, where the editor does that itself.
 * @returns `true` when the message asked for the list and needs no other answer.
 * @example if (answerShortcutListRequest(vscode.commands, message)) return
 */
export function answerShortcutListRequest(
  commands: {
    executeCommand(command: string, openedBy?: string): PromiseLike<unknown>
  },
  message: unknown,
  openedBy?: string,
): boolean {
  if (!isShortcutListRequest(message)) return false
  void commands.executeCommand(SHOW_KEYBOARD_SHORTCUTS_COMMAND, openedBy)
  return true
}
