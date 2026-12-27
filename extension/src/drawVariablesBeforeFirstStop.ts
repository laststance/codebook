import type * as vscode from 'vscode'

import { SHOW_NATIVE_VARIABLES_COMMANDS } from './constants'

/** How the live debug sessions of Codebook's runs are named (`codebook php test <run>`, `codebook node server <run>`); a replay's session and a learner's own never start like that. */
const LIVE_SESSION_NAME = /^codebook /

/**
 * Lets the editor draw Variables before the first stop of the window's first run, so that this stop shows its values like every later one.
 *
 * Why it exists: the editor opens the first scope of a stop by itself only in a Variables view that it has drawn before. With another view in the side bar it draws Variables at the first stop, and that stop keeps `Locals` closed until the learner opens it.
 * Registered once by {@link activate}. It acts at the first live session alone, and only where the editor would bring Run and Debug forward at the first stop anyway (`debug.openDebug` at its default); the keyboard stays where it is.
 *
 * @param editor - The editor's debug events, commands and settings.
 * @returns The subscription, which ends itself at the first live session.
 * @example context.subscriptions.push(drawVariablesBeforeFirstStop(vscode))
 */
export function drawVariablesBeforeFirstStop(
  editor: Pick<typeof vscode, 'commands' | 'debug' | 'workspace'>,
): vscode.Disposable {
  // A host without a debug API (a test's stand-in for the editor) has no stop to prepare.
  const subscription = editor.debug?.onDidStartDebugSession(({ name }) => {
    if (!LIVE_SESSION_NAME.test(name)) return
    subscription.dispose()
    // The other settings open Run and Debug at the start by themselves, or never.
    if (
      editor.workspace.getConfiguration('debug').get('openDebug') !==
      'openOnDebugBreak'
    )
      return
    // An editor that refuses costs the run nothing: the learner opens the scope of the first stop by hand.
    void editor.commands
      .executeCommand(SHOW_NATIVE_VARIABLES_COMMANDS[0], {
        preserveFocus: true,
      })
      .then(undefined, () => undefined)
  })
  return subscription ?? { dispose: (): void => undefined }
}
