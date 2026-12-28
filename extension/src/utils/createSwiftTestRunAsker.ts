import { NODE_SERVER_MODAL_RUN_ID_CHARS } from '../constants'
import type {
  SwiftTestRunAsker,
  SwiftTestRunQuestion,
} from '../swiftTestRuntimeTypes'

import { askRunConfirmation, runFolderWords } from './askRunConfirmation'
import type { ShowModalQuestion } from './askToSendStateChangingRequest'
import { RUN_SCRIPT_LABEL } from './createNodeScriptRunAsker'

/** Says what a confirmed run will do, up to the test's own effects. */
function runDescription(
  question: SwiftTestRunQuestion,
  shortRunId: string,
): string {
  if (question.adapter === 'swift-package') {
    const place = runFolderWords(question.packageRoot)
    return `Codebook will run \`swift build --build-tests\` in ${place} and then this one test under the debugger, for run ${shortRunId}. The build runs the package's manifest, macros and plugins, writes to its \`.build\` folder and downloads dependencies that are missing, as \`swift test\` does. For a package with dependencies it may also write or change \`Package.resolved\`, the list of their versions. The build and the test`
  }
  const { command, testName, testFile } = question
  return `Codebook will start ${command} to read how it builds its tests, end it where it starts them, compile the same files once for the debugger and run the program for run ${shortRunId}. The program runs all its tests, and pauses in ${testName} (${testFile}). The command and the tests`
}

/**
 * Makes the question a learner answers before a `swift-test` run builds anything of the project.
 * Why it exists: a package's manifest, a script of the project and the tests themselves are programs that can change files or data; the chat cannot answer the dialog.
 * Called by `createEnvironment` once per editor window.
 * @param show - The editor's modal dialog.
 * @param notifyEnded - Shows a notice when the answer comes after the run stopped waiting.
 * @returns The asker, `true` only for **Run once** while the run waits.
 * @example await createSwiftTestRunAsker(show, notifyEnded)({ runId: 'r1', adapter: 'swift-package', packageRoot: '.', testName: 'PriceTests.DiscountTests/testCutsPrice' }, signal)
 */
export function createSwiftTestRunAsker(
  show: ShowModalQuestion,
  notifyEnded: (shortRunId: string) => void,
): SwiftTestRunAsker {
  return (question, signal) => {
    const shortRunId = question.runId.slice(0, NODE_SERVER_MODAL_RUN_ID_CHARS)
    return askRunConfirmation(
      show,
      notifyEnded,
      {
        title: `Build and run Swift test ${question.testName} once?`,
        detail: `${runDescription(question, shortRunId)} do whatever they do: they may change files, databases or remote services. Run them only if that is safe here. If this question stays after Codebook gave up waiting, Cancel it: an answer to it starts nothing.`,
        label: RUN_SCRIPT_LABEL,
        shortRunId,
      },
      signal,
    )
  }
}
