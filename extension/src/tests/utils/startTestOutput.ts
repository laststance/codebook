import {
  NodeTestOutputTerminal,
  type OutputTerminalEditor,
} from '../../nodeTestOutputTerminal'
import { openNodeTestOutputTerminal } from '../../utils/openRunOutputTerminal'

import type { RunOutputWindow } from './startRunOutput'

/**
 * Starts the output of a `node-test` run as {@link OwnedNodeTestRun} does, right before it launches the test.
 * @param harness - The window.
 * @param runId - The run's id, whose first eight characters its terminal is named by.
 * @param preparePlace - How the run reserves its column; left out, as the window's Codebook does.
 * @returns `print` for the test's next line, `end` for the run's end, the refusals the run heard, and how often the learner closed its output.
 * @example const output = await startTestOutput(harness); output.print('RUN\n'); await output.end() // the test is over
 */
export async function startTestOutput(
  harness: RunOutputWindow,
  runId = '19700001-test',
  preparePlace = harness.reader.presentation.prepareOutputTerminalPlace,
) {
  const editor = harness.editor as unknown as OutputTerminalEditor
  const refusals: string[] = []
  let closesByLearner = 0,
    sequence = 0
  const onClosedByLearner = (): void => {
    closesByLearner += 1
  }
  const opened = await openNodeTestOutputTerminal({
    runId,
    editor,
    signal: new AbortController().signal,
    createTerminal: (location, onPlacementTerminalClosed) =>
      new NodeTestOutputTerminal(
        runId,
        editor,
        () => {
          onPlacementTerminalClosed?.()
          onClosedByLearner()
        },
        location,
      ),
    preparePlace,
    onPlacementFallback: (error) => {
      refusals.push((error as Error).message)
    },
    onClosedByLearner,
  })
  return {
    print(text: string): void {
      sequence += 1
      opened.terminal.write({
        sequence,
        elapsedMs: sequence,
        channel: 'stdout',
        text,
      })
    },
    async end(): Promise<void> {
      if (opened.leaveToWindow()) return
      opened.terminal.dispose()
      await opened.release()
    },
    refusals,
    closesByLearner: (): number => closesByLearner,
  }
}
