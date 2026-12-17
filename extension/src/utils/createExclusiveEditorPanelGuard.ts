/** Executes one editor command and returns its thenable result (`vscode.commands.executeCommand`). */
type EditorCommandExecutor = (
  command: string,
  ...argument: unknown[]
) => PromiseLike<unknown>

/** A window-local exclusive guard over an editor AI panel (Antigravity's Agent panel or Devin Local) that serializes hand-overs and stays busy until every issued command promise settles. */
type ExclusiveEditorPanelGuard = {
  /** True while a hand-over sequence or any previously issued panel command is still unsettled in this window. */
  isBusy: () => boolean
  /** Learner-facing busy sentence while a hand-over is active or an earlier issued panel command remains unsettled after timeout/stop; `undefined` when free. */
  busyReason: () => string | undefined
  /** Runs one panel command sequence exclusively, rejecting concurrent callers immediately before any await and holding the guard until all issued commands settle. */
  runExclusive: <Result>(
    step: (runCommand: EditorCommandExecutor) => Promise<Result>,
  ) => Promise<Result>
}

/**
 * Creates a synchronous window-local guard shared across Wiki Generate/Update hand-over and Browser Q&A prefill for one editor panel.
 *
 * Why: opening a new conversation and inserting text into Antigravity's Agent panel or Devin Local are multi-step workbench commands; concurrent callers would interleave commands onto the wrong conversation, and an early abort/timeout must keep the guard held until the unsettled `executeCommand` promise finishes (directing the learner to inspect the panel and reload when an earlier command remains unsettled after timeout or stop).
 * Trigger: called during extension activation in `extension.ts` for Antigravity and Devin Desktop.
 *
 * @param executeCommand - Underlying command executor (`vscode.commands.executeCommand`).
 * @param busySentence - Error sentence shown when a concurrent caller arrives while a hand-over is actively running.
 * @param stalledBusySentence - Error sentence shown when the prior caller already timed out or stopped yet an issued command still has not settled; defaults to `busySentence`.
 * @returns `{ isBusy, busyReason, runExclusive }` guard controlling access to that editor's panel.
 *
 * @example
 * ```ts
 * const guard = createExclusiveEditorPanelGuard(vscode.commands.executeCommand, 'Devin Local is busy.', 'Check Devin Local and reload this window.')
 * await guard.runExclusive((runCommand) => runCommand('devin.sendTextToChat', '/devin:codebook Update'))
 * ```
 */
export function createExclusiveEditorPanelGuard(
  executeCommand: EditorCommandExecutor,
  busySentence: string,
  stalledBusySentence: string = busySentence,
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

  const busyReason = (): string | undefined => {
    if (isHandOffActive) return busySentence
    if (commandsInFlight > 0) return stalledBusySentence
    return undefined
  }

  const isBusy = (): boolean => busyReason() !== undefined

  const runExclusive = async <Result>(
    step: (runCommand: EditorCommandExecutor) => Promise<Result>,
  ): Promise<Result> => {
    const reason = busyReason()
    if (reason !== undefined) throw new Error(reason)
    isHandOffActive = true
    try {
      return await step(runTrackedCommand)
    } finally {
      isHandOffActive = false
    }
  }

  return { isBusy, busyReason, runExclusive }
}
