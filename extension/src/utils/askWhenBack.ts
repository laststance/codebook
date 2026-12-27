import {
  tellsWindowFocus,
  untilWindowFocus,
  type FocusTellingWindow,
} from './untilWindowFocus'

/** A question of a run: what it asks about, the signal that ends the wait for its answer, and what else its asker takes. */
export type RunQuestionAsker<Question, Rest extends unknown[]> = (
  question: Question,
  signal: AbortSignal,
  ...rest: Rest
) => Promise<boolean>

/**
 * Lets a question of a run wait until the learner is back in the editor's window.
 * Why: a run asks while the chat works, so the learner is often in another program. A native modal that VS Code raises then leaves `window.state.focused` at `false` after its answer, although the learner types in that window, until another program was in front once more (measured in VS Code 1.151.1 on macOS 26). Codebook would refuse to open a replay or arrange a run there. Raised with the window in front, the same modal leaves the focus as it is.
 * Called by the environment for every modal a run asks. Each caller waits for itself, so a retry still joins the modal of the caller before it.
 * @param ask - The question's asker.
 * @param window - The editor's window API; one that does not tell its focus asks at once.
 * @returns The asker that waits first. It answers `false`, with no modal shown, when the signal ends the wait.
 * @example
 * const confirmRun = askWhenBack(createBashScriptRunAsker(show, notify), vscode.window)
 * await confirmRun(question, AbortSignal.timeout(30_000)) // => false after 30 s in another program
 */
export function askWhenBack<Question, Rest extends unknown[]>(
  ask: RunQuestionAsker<Question, Rest>,
  window: Partial<FocusTellingWindow>,
): RunQuestionAsker<Question, Rest> {
  return async (question, signal, ...rest) => {
    if (tellsWindowFocus(window) && !(await untilWindowFocus(window, signal)))
      return false
    return ask(question, signal, ...rest)
  }
}
