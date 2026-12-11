import {
  REDACTION_MASK,
  REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  REPLAY_DEBUG_TRUNCATION_MARKER,
} from '../constants'

/** UTF-16 high-surrogate range, used to avoid cutting between a surrogate pair. */
const HIGH_SURROGATE_MIN = 0xd800
const HIGH_SURROGATE_MAX = 0xdbff

/** Single-character ellipsis fallback when the allowed budget is shorter than {@link REPLAY_DEBUG_TRUNCATION_MARKER}. */
const SHORT_TRUNCATION_FALLBACK = '…'

/** Trims `keptLength` back so the cut never splits a `[masked]` token or a UTF-16 surrogate pair. */
function safeCutBoundary(text: string, initialLength: number): number {
  let keptLength = initialLength
  // The last mask that starts inside the kept part; if it reaches past the cut, the cut keeps none of it.
  if (keptLength > 0) {
    const maskStart = text.lastIndexOf(REDACTION_MASK, keptLength - 1)
    if (maskStart >= 0 && maskStart + REDACTION_MASK.length > keptLength)
      keptLength = maskStart
  }
  // Never end the kept prefix on an unpaired UTF-16 high surrogate.
  if (keptLength > 0) {
    const lastCodeUnit = text.charCodeAt(keptLength - 1)
    if (
      lastCodeUnit >= HIGH_SURROGATE_MIN &&
      lastCodeUnit <= HIGH_SURROGATE_MAX
    )
      keptLength -= 1
  }
  return keptLength
}

/**
 * Cuts a masked text to the length a saved schema field accepts, ending it with `truncationSuffix` (default {@link REPLAY_DEBUG_TRUNCATION_MARKER}) when the budget fits it.
 * Why: masking can lengthen a text (`code=x` reads `code=[masked]`), so a saved text that fit before may not after; cutting after masking avoids leaving an unmasked fragment, and guarding short budgets, masks, UTF-16 surrogate pairs, and secret-colliding suffixes avoids growing the string, splitting markers, or re-introducing an active secret. Called by {@link captureReplayDebugSnapshot}, {@link maskSavedDebugSnapshot}, {@link formatMaskedBoundedText}, {@link maskLearningSummaryText} and {@link withSavedImageReasons}.
 * @param text - A text already masked.
 * @param limitChars - The most characters the result may have; a caller that wraps the text in a sentence passes what is left of the saved limit.
 * @param truncationSuffix - Optional suffix to append when truncating; pass `''` when both the full marker and `'…'` collide with an active learner secret.
 * @returns `text` itself when it fits; `''` when `limitChars <= 0`; a secret-safe short fallback when `limitChars <= truncationSuffix.length`; otherwise its beginning plus `truncationSuffix`, at most `limitChars` characters without splitting {@link REDACTION_MASK} or a UTF-16 surrogate pair.
 * @example
 * cutToSavedTextLimit('short') // => 'short'
 * cutToSavedTextLimit('x'.repeat(5_000)).length // => 4_096
 * cutToSavedTextLimit('abcdefghij', 1) // => '…'
 * cutToSavedTextLimit(`${'x'.repeat(4_080)}[masked]${'y'.repeat(20)}`) // => `${'x'.repeat(4_080)}… [truncated]`
 */
export function cutToSavedTextLimit(
  text: string,
  limitChars: number = REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  truncationSuffix: string = REPLAY_DEBUG_TRUNCATION_MARKER,
): string {
  if (limitChars <= 0) return ''
  if (text.length <= limitChars) return text
  if (truncationSuffix.length > 0 && limitChars <= truncationSuffix.length) {
    const fallback =
      truncationSuffix === REPLAY_DEBUG_TRUNCATION_MARKER
        ? SHORT_TRUNCATION_FALLBACK
        : truncationSuffix
    return fallback.slice(0, limitChars)
  }
  const keptLength = safeCutBoundary(text, limitChars - truncationSuffix.length)
  return `${text.slice(0, keptLength)}${truncationSuffix}`
}
