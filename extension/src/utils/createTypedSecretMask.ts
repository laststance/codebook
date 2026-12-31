import { REDACTION_MASK, TYPED_SECRET_ANYWHERE_MIN_CHARS } from '../constants'

import { createKnownValueMask } from './createKnownValueMask'
import { expandLearnerSecretForms } from './expandLearnerSecretForms'

/** Takes every sign of a text as itself in a regular expression with the `u` flag, which refuses an escape of any other sign (`\-`). */
const literally = (text: string): string =>
  text.replace(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`)

/**
 * Makes the mask of the texts that a run's actions typed into fields that take a secret.
 *
 * Why it exists: the chat makes these texts up, and a short one such as `test` or `1234` also stands inside other words and numbers. Hidden there too, `latest` or `912345` would reach the learner as something that the application never held. So a text below {@link TYPED_SECRET_ANYWHERE_MIN_CHARS} characters is hidden where it stands as a word of its own, and a longer one everywhere.
 * Called by {@link OwnedChromeExtensionRun} for what a stop and the result show, and by {@link StudyService.explainNodeHistory}.
 * @param readTexts - Reads the texts as they stand; one that is typed later is hidden from then on.
 * @returns The mask, which leaves a text alone while nothing was typed.
 * @example createTypedSecretMask(() => ['test'])('latest: test') // => 'latest: [masked]'
 */
export function createTypedSecretMask(
  readTexts: () => readonly string[],
): (text: string) => string {
  const isLong = (text: string): boolean =>
    text.length >= TYPED_SECRET_ANYWHERE_MIN_CHARS
  const maskAnywhere = createKnownValueMask(
    () => new Set(readTexts().filter(isLong)),
  )
  let known: { key: string; words: RegExp } | undefined
  // A stop shows many texts, so the pattern is made anew only when another text was typed.
  const wordsOf = (short: readonly string[]): RegExp => {
    const key = short.join('\u0000')
    if (known?.key !== key) {
      // The longest form first, so that none leaves the rest of another one behind.
      const forms = [...expandLearnerSecretForms(new Set(short), true)]
        .sort((left, right) => right.length - left.length)
        .map(literally)
        .join('|')
      known = {
        key,
        words: new RegExp(
          String.raw`(?<![\p{L}\p{N}])(?:${forms})(?![\p{L}\p{N}])`,
          'gu',
        ),
      }
    }
    return known.words
  }
  return (text) => {
    const short = readTexts().filter((typed) => !isLong(typed))
    const shown = maskAnywhere(text)
    return short.length === 0
      ? shown
      : shown.replace(wordsOf(short), REDACTION_MASK)
  }
}
