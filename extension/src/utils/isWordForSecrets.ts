import { isSecretName } from './isSecretName'
import { splitNameIntoWords } from './splitNameIntoWords'

/** A word of a language. */
const PLAIN_WORD = /^\p{L}+$/u

/**
 * Whether a text is only the common word for a secret (`password`, `token`), which names what is hidden and is no value; `myToken` is not.
 * Called by {@link isKnownWord} and {@link isPlainlyNoSecret}.
 * @param text - A word.
 * @returns Whether it is one.
 * @example isWordForSecrets('Password') // => true
 */
export const isWordForSecrets = (text: string): boolean =>
  PLAIN_WORD.test(text) &&
  splitNameIntoWords(text).length === 1 &&
  isSecretName(text)
