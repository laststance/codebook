import {
  EXTENSION_OBSERVED_VALUE_LIMIT_CHARS,
  REDACTION_MASK,
} from '../constants'
import type { ChromeExtensionObservedRead } from '../runtime'

import { isSecretName } from './isSecretName'
import { maskFactString } from './maskFactString'
import { redactSecretText } from './redactSecretText'
import { hidePrivateRoots, type CauseRoots } from './sanitizeCause'
import { isNoValue } from './saysNoValue'

/** Gives a text without what nobody may read. */
type TextRule = (text: string) => string

/**
 * Masks one JSON value for the report: a member under a secret-like key is replaced whole unless it holds nothing ({@link isNoValue}), and every string loses credential shapes (a Cookie-shaped or Authorization-shaped string whole, the secret values of a URL query, {@link maskFactString}) and private roots.
 * @param value - Any JSON value read from the extension.
 * @param roots - The private roots a text must not show.
 * @param maskKnown - Hides the values that the learner typed.
 * @returns The value with the same shape.
 * @example maskNode({ apiKey: 'k', note: 'x' }, {}, (text) => text) // => { apiKey: '[masked]', note: 'x' }
 */
function maskNode(
  value: unknown,
  roots: CauseRoots,
  maskKnown: TextRule,
): unknown {
  if (typeof value === 'string')
    return hidePrivateRoots(maskFactString(maskKnown(value)), roots)
  // A typed value of digits can be stored as a number.
  if (typeof value === 'number')
    return maskKnown(String(value)) === String(value) ? value : REDACTION_MASK
  if (Array.isArray(value))
    return value.map((item) => maskNode(item, roots, maskKnown))
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, member]) => [
        // A key can hold a typed value as well, a name for example.
        maskKnown(key),
        isSecretName(key) && !isNoValue(member)
          ? REDACTION_MASK
          : maskNode(member, roots, maskKnown),
      ]),
    )
  return value
}

/**
 * Turns a raw observation read into what the run resource reports (CR9, ER23): masked, root-hidden and cut at {@link EXTENSION_OBSERVED_VALUE_LIMIT_CHARS} characters with `truncated: true`.
 * Called by the run for the baseline and the after read, after `changed` was decided on the unmasked values.
 * @param read - The raw read.
 * @param roots - The private roots a text must not show.
 * @param isSecretValue - The read is the value of an observed storage key with a secret-like name (`password`, `token`, ...): the whole value is replaced, as a member under such a key is, unless it holds nothing.
 * @param maskKnown - Hides the values that the learner typed for the run; before the cut, which could leave a part of one.
 * @returns A value (a cut one reads as its JSON or text prefix), `missing`, or `unavailable` with its masked cause.
 * @example
 * maskExtensionObservedRead({ value: { token: 'abc', n: 1 } }, {}) // => { value: { token: '[masked]', n: 1 } }
 * maskExtensionObservedRead({ value: 'hunter2' }, {}, true) // => { value: '[masked]' }
 */
export function maskExtensionObservedRead(
  read: ExtensionObservedRawRead,
  roots: CauseRoots,
  isSecretValue = false,
  maskKnown: TextRule = (text) => text,
): ChromeExtensionObservedRead {
  if ('missing' in read) return { missing: true }
  if ('unavailable' in read)
    return {
      unavailable: true,
      cause: hidePrivateRoots(redactSecretText(maskKnown(read.cause)), roots),
    }
  // The observed key itself names a secret: its value is never shown, whatever its shape.
  if (isSecretValue && !isNoValue(read.value)) return { value: REDACTION_MASK }
  const masked = maskNode(read.value, roots, maskKnown)
  const text = typeof masked === 'string' ? masked : JSON.stringify(masked)
  // A value that fits keeps its own shape; a longer one reads as its first characters.
  if (text === undefined || text.length <= EXTENSION_OBSERVED_VALUE_LIMIT_CHARS)
    return { value: masked }
  return {
    value: text.slice(0, EXTENSION_OBSERVED_VALUE_LIMIT_CHARS),
    truncated: true,
  }
}

/** One unmasked read of the declared observation, as the reader returns it. */
export type ExtensionObservedRawRead =
  { value: unknown } | { missing: true } | { unavailable: true; cause: string }
