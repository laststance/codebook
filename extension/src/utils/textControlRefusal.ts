/** What the check after a text answers for a control that reads another text. */
export const TEXT_CHANGED_REASON = 'input-result-changed'
/** What the check answers for a control that reads another text and has lost the focus: the app changed it and went on, or the text went to whatever took the focus. */
export const TEXT_CHANGED_AND_LEFT_REASON = 'input-changed-and-left'
/** What the check answers for a control nobody can read: gone or replaced, covered, disabled, or on another page. */
export const UNREAD_REASONS: ReadonlySet<string> = new Set([
  'wrong-origin',
  'unique-text-control-required',
  'unsupported-input-type',
  'input-not-editable',
  'input-obscured',
  'input-outside-viewport',
])
/** What a step answers for a control that does not have the focus. */
export const FOCUS_CHANGED_REASON = 'input-focus-changed'

/**
 * The page's refusal of a text control at one step of a write, thrown by {@link writeTextInput} with the reason the page gave.
 * Why it exists: only some reasons say what the control holds; a covered or disabled one was never read. The check after a typed text tells them apart by the reason, never by the message ({@link typedFieldCheckOf}).
 * @example
 * throw new TextControlRefusal('Operation 1 (Search) verify failed: input-obscured', 'input-obscured')
 */
export class TextControlRefusal extends Error {
  /**
   * Builds the refusal.
   * @param message - The step's sentence.
   * @param reason - The page's reason; `undefined` when its answer could not be read, which nobody expects.
   * @example new TextControlRefusal('Input 1 focus failed: invalid response', undefined).reason // => undefined
   */
  constructor(
    message: string,
    readonly reason: string | undefined,
  ) {
    super(message)
  }
}
