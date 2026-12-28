import type { BashScriptRunAsker } from '../bashScriptRuntimeTypes'
import { NODE_SERVER_MODAL_RUN_ID_CHARS } from '../constants'

import { askRunConfirmation, runFolderWords } from './askRunConfirmation'
import type { ShowModalQuestion } from './askToSendStateChangingRequest'
import { RUN_SCRIPT_LABEL } from './createNodeScriptRunAsker'

/**
 * Makes the question a learner answers before a `bash-script` run starts the script.
 * Why it exists: a script can change files, databases or remote services, and Codebook cannot tell; the chat cannot answer the dialog.
 * Called by `createEnvironment` once per editor window.
 * @param show - The editor's modal dialog.
 * @param notifyEnded - Shows a notice when the answer comes after the run stopped waiting.
 * @returns The asker, `true` only for **Run once** while the run waits.
 * @example await createBashScriptRunAsker(show, notifyEnded)({ runId: 'r1', script: 'scripts/check', cwd: '.', argsPreview: '' }, signal)
 */
export function createBashScriptRunAsker(
  show: ShowModalQuestion,
  notifyEnded: (shortRunId: string) => void,
): BashScriptRunAsker {
  return ({ runId, script, cwd, argsPreview }, signal) => {
    const shortRunId = runId.slice(0, NODE_SERVER_MODAL_RUN_ID_CHARS)
    return askRunConfirmation(
      show,
      notifyEnded,
      {
        title: `Run ${script} once?`,
        detail: `Codebook will run the repository's Bash script ${script} once, in ${runFolderWords(cwd)}${argsPreview}, under its debugger, for run ${shortRunId}. The script does whatever it does: it may change files, databases or remote services. Run it only if that is safe here. If this question stays after Codebook gave up waiting, Cancel it: an answer to it starts nothing.`,
        label: RUN_SCRIPT_LABEL,
        shortRunId,
      },
      signal,
    )
  }
}
