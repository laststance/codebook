import { redactSecretText } from './redactSecretText'
import { repeatsHiddenValue } from './repeatsHiddenValue'
import { maskBareShape } from './secretShapes'

/**
 * Says whether a value may stand nowhere in plain text: it has the shape of a credential, or it repeats a value the run hides ({@link repeatsHiddenValue}).
 *
 * Why it exists: a property called `id` can hold the session itself, or repeat a token under another name, and a value that goes into a path is read by the learner, the chat and the replay. Called by {@link fillCarriedValues} for each value of an earlier answer. A random id has no shape of its own and is not told from a random key that nothing names.
 * @param value - The value.
 * @param hiddenForms - The values the run hides, in every form they may be written in ({@link expandLearnerSecretForms}).
 * @returns `true` when the value must not go along.
 * @example isSecretLikeValue('42', new Set(['k3J9xQ2mV842'])) // => false
 * @example isSecretLikeValue('sid=abc; theme=dark', new Set()) // => true
 */
export function isSecretLikeValue(
  value: string,
  hiddenForms: ReadonlySet<string>,
): boolean {
  return (
    redactSecretText(value) !== value ||
    maskBareShape(value) !== value ||
    repeatsHiddenValue(value, hiddenForms)
  )
}
