import type { OutputTerminalEditor } from '../../nodeTestOutputTerminal'
import { ProcessOutputTerminalSlot } from '../../utils/openRunOutputTerminal'
import type { workspaceHarness } from '../studyWorkspaceHarness'

/** What of the fake window a run's output needs. */
export type RunOutputWindow = Pick<
  Awaited<ReturnType<typeof workspaceHarness>>,
  'reader' | 'editor' | 'createdTerminals' | 'groups' | 'changeWindowFocus'
>

/**
 * Starts the output of a run with a process of its own as the run does, right before it launches its program: a `bash-script` run, or a `php-test` run with the word `Test`.
 * @param harness - The window.
 * @param preparePlace - How the run reserves its column; left out, as the window's Codebook does.
 * @param signal - The signal of the run's preparation.
 * @param runId - The run's id, whose first eight characters its terminal is named by.
 * @param kind - The word the terminal is named with.
 * @returns The run's output slot, and what the run wrote to its journal.
 * @example const { slot } = await startRunOutput(harness); slot.writeText('rules: 12\n'); await slot.close() // the run is over
 */
export async function startRunOutput(
  harness: RunOutputWindow,
  preparePlace = harness.reader.presentation.prepareOutputTerminalPlace,
  signal?: AbortSignal,
  runId = '19500001-bash-run',
  kind: 'Script' | 'Test' = 'Script',
) {
  const slot = new ProcessOutputTerminalSlot()
  const journal: string[] = []
  await slot.open({
    kind,
    runId,
    editor: harness.editor as unknown as OutputTerminalEditor,
    preparePlace,
    signal,
    record: (type) => journal.push(type),
  })
  return { slot, journal }
}
