import { NODE_SERVER_MODAL_RUN_ID_CHARS } from '../constants'
import type { PhpTestRunAsker } from '../phpTestRuntimeTypes'

import { askRunConfirmation, runFolderWords } from './askRunConfirmation'
import type { ShowModalQuestion } from './askToSendStateChangingRequest'
import { RUN_SCRIPT_LABEL } from './createNodeScriptRunAsker'

/**
 * Makes the question a learner answers before a `php-test` run starts the test.
 * Why it exists: a test can write rows, files and logs, and Codebook cannot tell; the chat cannot answer the dialog. It names the PHP too, since a machine often has several.
 * Called by `createEnvironment` once per editor window.
 * @param show - The editor's modal dialog.
 * @param notifyEnded - Shows a notice when the answer comes after the run stopped waiting.
 * @returns The asker, `true` only for **Run once** while the run waits.
 * @example await createPhpTestRunAsker(show, notifyEnded)({ runId: 'r1', phpVersion: '8.5.13', phpPath: '/usr/bin/php', xdebugVersion: '3.5.3', testClass: 'Shop\\CartTest', testName: 'testTotal', testFile: 'tests/CartTest.php', packageRoot: '.' }, signal)
 */
export function createPhpTestRunAsker(
  show: ShowModalQuestion,
  notifyEnded: (shortRunId: string) => void,
): PhpTestRunAsker {
  return (question, signal) => {
    const { phpVersion, phpPath, xdebugVersion } = question
    const { testClass, testName, testFile, packageRoot } = question
    // A Pest title is a sentence, so quotes hold it together inside the question.
    const [title, test] =
      testClass === undefined
        ? [`"${testName}"`, `Pest test "${testName}" of ${testFile}`]
        : [testName, `PHPUnit test ${testClass}::${testName}`]
    const shortRunId = question.runId.slice(0, NODE_SERVER_MODAL_RUN_ID_CHARS)
    return askRunConfirmation(
      show,
      notifyEnded,
      {
        title: `Run the test ${title} once?`,
        detail: `Codebook will run the ${test} once, in ${runFolderWords(packageRoot)}, with PHP ${phpVersion} (${phpPath}) and Xdebug ${xdebugVersion}, under its debugger, for run ${shortRunId}. All its data sets run. Codebook writes nothing into the project; the test does what it does: it may write logs, cache files, and rows of the database it is set up for. If the editor is closed by force, the test may run on, and can end in the middle. Run it only if that is safe here. If this question stays after Codebook gave up waiting, Cancel it: an answer to it starts nothing.`,
        label: RUN_SCRIPT_LABEL,
        shortRunId,
      },
      signal,
    )
  }
}
