import type * as vscode from 'vscode'

import { setIdleMark } from './idleWindowMark'
import { realOrSame } from './realOrSame'

/** What {@link keepIdleMark} listens to and asks of its window. */
interface IdleMarkWindow {
  editor: {
    window: Pick<typeof vscode.window, 'onDidChangeWindowState'>
    workspace: Pick<typeof vscode.workspace, 'onDidGrantWorkspaceTrust'>
  }
  /** The `agent` folder of Codebook's private storage. */
  agentDir: string
  /** The folder the window serves now; none for a window without one, for one that is not trusted and for one that closes. */
  folder: () => string | undefined
  /** Whether the window runs no agent server and AI chat is not set up for its folder. */
  isWithoutSetup: () => boolean
  /** Runs a change of the agent folder after those asked for before it. */
  inTurn: (change: () => Promise<void>) => Promise<void>
}

/**
 * Keeps the mark this window leaves for the chat's bridge in line with its state ({@link setIdleMark}): it stands while the window runs no agent server because AI chat is not set up for its folder. A window with a setup never gets one, also while its server is still starting or was stopped, so its bridge waits as before.
 *
 * Why it listens itself: two facts change without the extension doing anything. The learner trusts a folder after the window opened, and the first setup of any project, made in another window, brings the folder the mark goes to; the learner comes to this window before its chat needs the mark. Such a window left none, and its chat waited 15 seconds for each of the editor's attempts and read nothing.
 * Called once by the extension's activation, which asks for an update after the reconnect, a stop, a write of the saved setup, a change of the workspace's folders and when the window closes.
 * @param idleWindow - The window.
 * @returns `update`, which settles once the mark is in line (a file failure is left alone: the bridge then waits as it does without a mark), and the listeners to dispose with the extension. Only the closing window waits for an update: a storage or a folder that does not answer holds no stop.
 * @example
 * const idleMark = keepIdleMark({ editor: vscode, agentDir, folder, isWithoutSetup, inTurn })
 * void idleMark.update()
 */
export function keepIdleMark({
  editor,
  agentDir,
  folder,
  isWithoutSetup,
  inTurn,
}: IdleMarkWindow): {
  update: () => Promise<void>
  disposables: vscode.Disposable[]
} {
  const update = async (): Promise<void> => {
    const asked = folder()
    // Before the turn, so a folder on a mount that does not answer holds no descriptor change.
    const realFolder = asked && (await realOrSame(asked))
    await inTurn(() =>
      setIdleMark(
        agentDir,
        // A change of the folders meanwhile asks for its own mark.
        isWithoutSetup() && folder() === asked ? realFolder : undefined,
      ),
    ).catch(() => undefined)
  }
  return {
    update,
    disposables: [
      editor.workspace.onDidGrantWorkspaceTrust(() => void update()),
      editor.window.onDidChangeWindowState(({ focused }) => {
        if (focused) void update()
      }),
    ],
  }
}
