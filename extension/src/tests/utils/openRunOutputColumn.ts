import { RunOutputTerminal } from '../../nodeTestOutputTerminal'
import type { workspaceHarness } from '../studyWorkspaceHarness'

/**
 * Opens a run's output terminal the way a run does: it reserves the column, opens the terminal there and completes the place.
 * @param harness - The window the run starts in.
 * @param name - The terminal's name.
 * @returns `end`, which closes the terminal and releases its column as an ended run does.
 * @example
 * const output = await openRunOutputColumn(harness)
 * await output.end()
 */
export async function openRunOutputColumn(
  harness: Pick<
    Awaited<ReturnType<typeof workspaceHarness>>,
    'reader' | 'editor'
  >,
  name = 'Codebook · Script output 19600001',
): Promise<{ end(): Promise<void> }> {
  const placement =
    await harness.reader.presentation.prepareOutputTerminalPlace!()
  const terminal = new RunOutputTerminal({
    name,
    editor: harness.editor as unknown as ConstructorParameters<
      typeof RunOutputTerminal
    >[0]['editor'],
    location: { viewColumn: placement.viewColumn, preserveFocus: true },
    strictSequence: false,
  })
  await terminal.ready(new AbortController().signal)
  await placement.finalizeAfterOpen(undefined, name)
  return {
    end: async (): Promise<void> => {
      terminal.dispose()
      await placement.release()
    },
  }
}
