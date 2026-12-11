import { REDACTION_MASK, REPLAY_DEBUG_TRUNCATION_MARKER } from '../constants'

import { cutToSavedTextLimit } from './cutToSavedTextLimit'
import { maskLearnerSecretText } from './maskLearnerSecretText'

/** Picks a truncation suffix that does not introduce an unmasked active secret when appended after masking. */
export function secretSafeTruncationSuffix(
  maskText: (text: string) => string,
): string {
  if (
    maskText(REPLAY_DEBUG_TRUNCATION_MARKER) === REPLAY_DEBUG_TRUNCATION_MARKER
  )
    return REPLAY_DEBUG_TRUNCATION_MARKER
  if (maskText('…') === '…') return '…'
  return ''
}

/**
 * Cuts an already-masked string to `limitChars` using `suffix`, falling back to an empty suffix whenever joining `prefix + suffix` synthesizes an active learner secret across the seam.
 * @param masked - Text already masked by `maskText`.
 * @param limitChars - Maximum UTF-16 code units allowed.
 * @param suffix - Preferred secret-safe truncation suffix.
 * @param maskText - Masking function used to detect seam synthesis.
 * @returns A bounded string free of unmasked active secrets.
 * @example cutMaskedTextSafely('abcxyz', 4, '…', (text) => text.replaceAll('abc…', '[masked]')) // => 'abcx'
 */
export function cutMaskedTextSafely(
  masked: string,
  limitChars: number,
  suffix: string,
  maskText: (text: string) => string,
): string {
  const bounded = cutToSavedTextLimit(masked, limitChars, suffix)
  const safe =
    suffix.length > 0 && maskText(bounded) !== bounded
      ? cutToSavedTextLimit(masked, limitChars, '')
      : bounded
  if (safe === '' && masked.length > 0 && limitChars >= REDACTION_MASK.length)
    return REDACTION_MASK
  return safe
}

/**
 * Masks learner secrets in a text and then cuts the masked result to the saved schema character bound using a secret-safe truncation suffix.
 * Why it exists: replacing a short secret with `[masked]` can lengthen valid text past its saved schema limit, cutting before masking can leave an unmasked secret fragment, and appending `'… [truncated]'` unconditionally would re-introduce short secrets such as `'run'` or `'a'` or synthesize a boundary secret such as `'abc…'`. Called whenever newly masked prose, failure reasons, URLs or debugger text enter a saved archive or recording context.
 * @param text - The original unmasked text.
 * @param secrets - The active learner secrets.
 * @param limitChars - The maximum number of UTF-16 code units allowed by the target schema field.
 * @returns The masked text cut cleanly to at most `limitChars` characters without splitting `[masked]`, splitting a UTF-16 surrogate pair, or re-introducing an active secret.
 * @example
 * formatMaskedBoundedText('secret word', new Set(['secret']), 64) // => '[masked] word'
 * formatMaskedBoundedText('a'.repeat(50), new Set(), 20).length // => 20
 */
export function formatMaskedBoundedText(
  text: string,
  secrets: ReadonlySet<string>,
  limitChars: number,
): string {
  if (secrets.size === 0) return cutToSavedTextLimit(text, limitChars)
  const maskText = (value: string): string =>
    maskLearnerSecretText(value, secrets)
  const masked = maskText(text)
  const suffix = secretSafeTruncationSuffix(maskText)
  return cutMaskedTextSafely(masked, limitChars, suffix, maskText)
}
