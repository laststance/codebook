import { NODE_SERVER_CARRIED_TOKEN_MIN_CHARS } from '../constants'

/**
 * Says whether a value of an answer holds, or is a part of, a value that must not be shown.
 *
 * Why it exists: a server repeats a session or a token under another name, in capitals, cut or inside a longer text, and each of them would show it. Called by {@link isSecretLikeValue} for the values the run masks and by {@link fillCarriedValues} for the cookies of its answers.
 * @param value - The value.
 * @param hiddenForms - The hidden values, in every form they may be written in ({@link expandLearnerSecretForms}).
 * @returns `true` when the value must not go along. A part shorter than {@link NODE_SERVER_CARRIED_TOKEN_MIN_CHARS} characters counts as none, for the id `7` stands in many a token.
 * @example repeatsHiddenValue('42', new Set(['k3J9xQ2mV842'])) // => false
 * @example repeatsHiddenValue('k3J9xQ2m', new Set(['k3J9xQ2mV842'])) // => true
 */
export function repeatsHiddenValue(
  value: string,
  hiddenForms: ReadonlySet<string>,
): boolean {
  // A hexadecimal key is the same one in capitals.
  const written = value.toLowerCase()
  const canBePart = written.length >= NODE_SERVER_CARRIED_TOKEN_MIN_CHARS
  return [...hiddenForms].some((form) => {
    const hidden = form.toLowerCase()
    return written.includes(hidden) || (canBePart && hidden.includes(written))
  })
}
