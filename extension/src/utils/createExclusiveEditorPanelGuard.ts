/** Executes one editor command and returns its thenable result (`vscode.commands.executeCommand`). */
type EditorCommandExecutor = (
  command: string,
  ...argument: unknown[]
) => PromiseLike<unknown>

/** A window-local exclusive guard over an editor AI panel (Antigravity's Agent panel or Devin Local) that serializes hand-overs and stays busy until every issued command promise settles. */
type ExclusiveEditorPanelGuard = {
  /** True while a hand-over sequence or any previously issued panel command is still unsettled in this window. */
  isBusy: () => boolean
  /** Runs one panel command sequence exclusively, rejecting concurrent callers immediately before any await and holding the guard until all issued commands settle. */
  runExclusive: <Result>(
    step: (runCommand: EditorCommandExecutor) => Promise<Result>,
  ) => Promise<Result>
}

/**
 * Creates a synchronous window-local guard shared across Wiki Generate/Update hand-over and Browser Q&A prefill for one editor panel.
 *
 * Why: opening a new conversation and inserting text into Antigravity's Agent panel or Devin Local are multi-step workbench commands; concurrent callers would interleave commands onto the wrong conversation, and an early abort/timeout must keep the guard held until the unsettled `executeCommand` promise finishes.
 * Trigger: called during extension activation in `extension.ts` for Antigravity and Devin Desktop.
 *
 * @param executeCommand - Underlying command executor (`vscode.commands.executeCommand`).
 * @param busySentence - Error sentence thrown when a concurrent caller arrives while the panel is busy.
 * @returns `{ isBusy, runExclusive }` guard controlling access to that editor's panel.
 *
 * @example
 * ```ts
 * const guard = createExclusiveEditorPanelGuard(vscode.commands.executeCommand, 'Devin Local is busy.')
 * await guard.runExclusive((runCommand) => runCommand('devin.sendTextToChat', '/devin:codebook Update'))
 * ```
 */
export function createExclusiveEditorPanelGuard(
  executeCommand: EditorCommandExecutor,
  busySentence: string,
): ExclusiveEditorPanelGuard {
  let isHandOffActive = false
  let commandsInFlight = 0

  const runTrackedCommand: EditorCommandExecutor = (command, ...argument) => {
    commandsInFlight += 1
    let settled: Promise<unknown>
    try {
      settled = Promise.resolve(executeCommand(command, ...argument))
    } catch (error) {
      commandsInFlight -= 1
      throw error
    }
    // Keep the guard held even if the caller returns early on Stop or timeout.
    void settled.then(
      () => {
        commandsInFlight -= 1
      },
      () => {
        commandsInFlight -= 1
      },
    )
    return settled
  }

  const isBusy = (): boolean => isHandOffActive || commandsInFlight > 0

  const runExclusive = async <Result>(
    step: (runCommand: EditorCommandExecutor) => Promise<Result>,
  ): Promise<Result> => {
    if (isBusy()) throw new Error(busySentence)
    isHandOffActive = true
    try {
      return await step(runTrackedCommand)
    } finally {
      isHandOffActive = false
    }
  }

  return { isBusy, runExclusive }
}
