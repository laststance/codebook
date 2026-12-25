import { codebookStopLedger } from '../../runtimeSupport/codebookStopLedger'
import type { workspaceHarness } from '../studyWorkspaceHarness'

/**
 * Makes a debug session stop once in `dw`, which the editor's debugger opens as a preview in column 2, and end; the editor adds that column when the window has one.
 * @param harness - The window.
 * @param run - Whether the learner had the file open there already, whose stop it was, and whether the session is paused still; left out, a run's stop in a file that was open nowhere, and over.
 * @returns The file's tab.
 * @example await sessionThatStoppedInDw(harness) // => `dw` alone in a new column on the right, its run over
 */
export async function sessionThatStoppedInDw(
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
  run: {
    openedBefore?: boolean
    isLearners?: boolean
    isPausedStill?: boolean
  } = {},
) {
  const open = async () => {
    // Every column has a lock: the editor opens the file in a new one to the side.
    if (harness.groups.length === 1)
      await harness.editor.commands.executeCommand(
        'workbench.action.newGroupRight',
      )
    return harness.openAnnouncedTextTab('dw', 2, {
      isPreview: true,
      isDirty: false,
    })
  }
  const learners = run.openedBefore ? await open() : undefined
  harness.pauseDebugger({
    session: 'bash-run',
    pausedFile: 'dw',
    staysInBackground: true,
  })
  const tab = learners ?? (await open())
  harness.reportStopFrame('bash-run')
  codebookStopLedger.recordStop('bash-run', !run.isLearners)
  // The next change of the tabs reads the ledger, as in a run whose stop is over.
  harness.announceTabChange()
  if (run.isPausedStill) return tab
  harness.continueDebugSession('bash-run')
  harness.endDebugSession('bash-run')
  return tab
}
