import type * as vscode from 'vscode'

import {
  AWAITED_REPLAY_STATUS,
  OPEN_AWAITED_REPLAY_COMMAND,
} from '../constants'

/** The members of the editor's status bar entry that {@link showAwaitedReplayStatus} sets and shows, and hands back for disposal. */
type AwaitedReplayEntry = Pick<
  vscode.StatusBarItem,
  | 'name'
  | 'text'
  | 'tooltip'
  | 'accessibilityInformation'
  | 'command'
  | 'show'
  | 'dispose'
>

/**
 * Says in the status bar that a replay of the learner's chat waits for their press, and takes the press.
 *
 * Why: the notice that asks goes out of sight after some seconds, and no pane of Codebook has to be on the screen then. {@link AwaitedReplay} shows the entry as the wait begins and disposes it as the wait ends.
 * @param window - The editor's `vscode.window`; a parameter because the tests load the reader with a fake one.
 * @param alignment - The side of the status bar: the one of Codebook's learning replay entry.
 * @returns The shown entry; disposing it removes it.
 * @example showAwaitedReplayStatus(vscode.window, vscode.StatusBarAlignment.Right).command // => 'codebook.openAwaitedReplay'
 */
export function showAwaitedReplayStatus(
  window: {
    createStatusBarItem(
      id: string,
      alignment: vscode.StatusBarAlignment,
    ): AwaitedReplayEntry
  },
  alignment: vscode.StatusBarAlignment,
): AwaitedReplayEntry {
  const { id, name, text, tooltip } = AWAITED_REPLAY_STATUS,
    entry = window.createStatusBarItem(id, alignment)
  entry.name = name
  entry.text = text
  entry.tooltip = tooltip
  // A screen reader reads the sentence instead of the icon's name, and announces the entry as the button it is.
  entry.accessibilityInformation = { label: tooltip, role: 'button' }
  entry.command = OPEN_AWAITED_REPLAY_COMMAND
  entry.show()
  return entry
}
