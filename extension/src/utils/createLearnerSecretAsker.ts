import { SECRET_FRAME_VALUE_COPY_MIN_CHARS } from '../constants'
import type { RunId } from '../domainTypes'

/** What the editor's input box needs to ask for a secret: masked, titled, and kept open when the focus moves. */
type LearnerSecretBoxOptions = {
  password: true
  title: string
  prompt: string
  ignoreFocusOut: true
  /** Refuses a value too short for the frame gate to verify, so the box stays open for a valid one. */
  validateInput: (value: string) => string | undefined
}

/** What a value is asked for: something typed into the page, or a value of the extension's storage in a Chrome extension run. */
type SecretPurpose = { storageKey: string }

/** Tells the learner where a typed value goes, and what Codebook cannot hide of it. */
function promptOf(purpose: SecretPurpose | undefined): string {
  return purpose === undefined
    ? 'Codebook types this into the page for the operation your AI chat sent. The chat never sees it.'
    : `Codebook stores this as chrome.storage.local "${purpose.storageKey}" in the test browser, and deletes it with that browser when the run ends. The chat never sees it. A recorded picture in which the extension itself shows it will show it.`
}

/** Says why a value is too short to be hidden. */
function shortValueText(purpose: SecretPurpose | undefined): string {
  return purpose === undefined
    ? `Codebook needs at least ${SECRET_FRAME_VALUE_COPY_MIN_CHARS} characters to keep a typed secret out of the recording. Use a test account password of ${SECRET_FRAME_VALUE_COPY_MIN_CHARS} or more characters.`
    : `Codebook needs at least ${SECRET_FRAME_VALUE_COPY_MIN_CHARS} characters to hide the value wherever it comes up again. Press Escape to start nothing.`
}

/** The editor's input box (`vscode.window.showInputBox`), with the cancellation token it closes on. */
type ShowSecretBox<Token> = (
  options: LearnerSecretBoxOptions,
  token: Token,
) => PromiseLike<string | undefined>

/** A cancellation the box closes on (`vscode.CancellationTokenSource`). */
type SecretBoxCancellation<Token> = {
  token: Token
  cancel(): void
  dispose(): void
}

/**
 * Makes the question the environment asks the learner for the secret of a `secret: "ask-learner"` operation: the editor's masked input box titled `<repository> · <operation title>`.
 * Why: the chat must never carry a password, so the learner types it in the editor; the service awaits the answer before it hands the secret to the run. The answer is returned to the caller only: it is never logged or kept here.
 * A question that `takesAnyLength` (the password of a sign-in) refuses only an empty answer; otherwise the frame gate's minimum applies.
 * Called once by the environment; the service calls the asker for each ask-learner operation (DX-3).
 * @param show - The editor's input box.
 * @param createCancellation - Makes the cancellation that closes the box when the signal aborts.
 * @returns The asker: `(question, signal)` resolves the typed secret, or `undefined` when the learner dismissed the box or the signal aborted first (also one that came first, which shows no box).
 * @example
 * const ask = createLearnerSecretAsker(showInputBox, () => new CancellationTokenSource())
 * await ask({ runId: 'r1', repository: 'shop', title: 'Password' }, signal) // => 'secret typed by the learner'
 */
export function createLearnerSecretAsker<Token>(
  show: ShowSecretBox<Token>,
  createCancellation: () => SecretBoxCancellation<Token>,
) {
  return async (
    question: {
      runId: RunId
      repository: string
      title: string
      takesAnyLength?: true
      /** Set for a value of an extension's storage; the box then says where it goes. */
      purpose?: SecretPurpose
    },
    signal: AbortSignal,
  ): Promise<string | undefined> => {
    if (signal.aborted) return undefined
    const cancellation = createCancellation()
    const onAbort = (): void => cancellation.cancel()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      return await show(
        {
          password: true,
          title: `${question.repository} · ${question.title}`,
          prompt: promptOf(question.purpose),
          ignoreFocusOut: true,
          // A secret shorter than the frame gate can verify would fail every later image of the recording.
          validateInput: (value) => {
            // The password of a sign-in may have any length: a node-server run records no picture.
            if (question.takesAnyLength)
              return value === ''
                ? 'Type the password of the account, or press Escape to send nothing.'
                : undefined
            // The space around a value of the storage hides nothing.
            const typed = question.purpose ? value.trim() : value
            return typed.length < SECRET_FRAME_VALUE_COPY_MIN_CHARS
              ? shortValueText(question.purpose)
              : undefined
          },
        },
        cancellation.token,
      )
    } finally {
      signal.removeEventListener('abort', onAbort)
      cancellation.dispose()
    }
  }
}
