import { NODE_SERVER_MODAL_RUN_ID_CHARS } from '../constants'
import type { SwiftTestRunAsker } from '../swiftTestRuntimeTypes'

import { askRunConfirmation } from './askRunConfirmation'
import type { ShowModalQuestion } from './askToSendStateChangingRequest'
import { RUN_SCRIPT_LABEL } from './createNodeScriptRunAsker'

/**
 * Makes the question a learner answers before a `swift-test` run starts the project's command.
 * Why it exists: the command is a script of the project and the program runs all its tests, so both can change files or data; the chat cannot answer the dialog.
 * Called by `createEnvironment` once per editor window.
 * @param show - The editor's modal dialog.
 * @param notifyEnded - Shows a notice when the answer comes after the run stopped waiting.
 * @returns The asker, `true` only for **Run once** while the run waits.
 * @example await createSwiftTestRunAsker(show, notifyEnded)({ runId: 'r1', command: 'scripts/unit-tests', testName: 'P2', testFile: 'Tests/main.swift' }, signal)
 */
export function createSwiftTestRunAsker(
  show: ShowModalQuestion,
  notifyEnded: (shortRunId: string) => void,
): SwiftTestRunAsker {
  return ({ runId, command, testName, testFile }, signal) => {
    const shortRunId = runId.slice(0, NODE_SERVER_MODAL_RUN_ID_CHARS)
    return askRunConfirmation(
      show,
      notifyEnded,
      {
        title: `Build and run Swift test ${testName} once?`,
        detail: `Codebook will start ${command} to read how it builds its tests, end it where it starts them, compile the same files once for the debugger and run the program for run ${shortRunId}. The program runs all its tests, and pauses in ${testName} (${testFile}). The command and the tests do whatever they do: they may change files, databases or remote services. Run them only if that is safe here. If this question stays after Codebook gave up waiting, Cancel it: an answer to it starts nothing.`,
        label: RUN_SCRIPT_LABEL,
        shortRunId,
      },
      signal,
    )
  }
}
