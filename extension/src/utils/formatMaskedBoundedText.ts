import { cutToSavedTextLimit } from './cutToSavedTextLimit'
import { maskLearnerSecretText } from './maskLearnerSecretText'

/**
 * Masks learner secrets in a text and then cuts the masked result to the saved schema character bound.
 * Why it exists: replacing a short secret with `[masked]` can lengthen valid text past its saved schema limit, and cutting before masking can leave an unmasked secret fragment. Called whenever newly masked prose, failure reasons, URLs or debugger text enter a saved archive or recording context.
 * @param text - The original unmasked text.
 * @param secrets - The active learner secrets.
 * @param limitChars - The maximum number of UTF-16 code units allowed by the target schema field.
 * @returns The masked text cut cleanly to at most `limitChars` characters without splitting `[masked]` or a UTF-16 surrogate pair.
 * @example
 * formatMaskedBoundedText('secret word', new Set(['secret']), 64) // => '[masked] word'
 * formatMaskedBoundedText('a'.repeat(50), new Set(), 20).length // => 20
 */
export function formatMaskedBoundedText(
  text: string,
  secrets: ReadonlySet<string>,
  limitChars: number,
): string {
  const masked = secrets.size > 0 ? maskLearnerSecretText(text, secrets) : text
  return cutToSavedTextLimit(masked, limitChars)
}
