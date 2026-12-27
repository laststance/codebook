/**
 * Gives the answer of one of Codebook's own native effects once the editor settled what its API returned for it, fulfilled or rejected, without changing what the caller awaits; called by {@link PlacementReport.executeEditorCommand} and {@link PlacementReport.showTextDocumentNoted} (Issue 398 Task 21).
 * @param settling - What the editor's API returned for the effect.
 * @param answer - The effect's answer ({@link OwnEffectAnswers.issue}), called with the time it settled.
 * @example answerWhenSettled(vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup'), answer) // answer(performance.now()) once the command answered
 */
export function answerWhenSettled(
  settling: PromiseLike<unknown>,
  answer: (answeredAtMs: number) => void,
): void {
  const answerNow = (): void => answer(performance.now())
  // A rejection stays the caller's to handle; this branch only notes when it came.
  void Promise.resolve(settling).then(answerNow, answerNow)
}
