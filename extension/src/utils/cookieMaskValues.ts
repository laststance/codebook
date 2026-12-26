import {
  NODE_SERVER_CARRIED_TOKEN_MIN_CHARS,
  NODE_SERVER_COOKIE_MASK_DIGIT_MIN_CHARS,
  NODE_SERVER_COOKIE_MASK_MIN_CHARS,
} from '../constants'

import { unquoteCookieValue } from './unquoteCookieValue'

/**
 * Tells whether a cookie value candidate is long enough, or letter-and-digit-bearing enough, to be masked.
 *
 * Called by {@link cookieMaskValues} for each candidate form.
 *
 * @param form - A candidate form of a cookie value.
 * @returns True at {@link NODE_SERVER_COOKIE_MASK_MIN_CHARS} characters, or at {@link NODE_SERVER_COOKIE_MASK_DIGIT_MIN_CHARS} characters with both an ASCII letter and an ASCII digit.
 * @example
 * isMaskable('k3J9xQ2mV8aZ') // => true
 * isMaskable('abcdefghij') // => false
 * isMaskable('20261106') // => false
 */
function isMaskable(form: string): boolean {
  if (form.length >= NODE_SERVER_COOKIE_MASK_MIN_CHARS) return true
  // A pure-digit value (a date, a port list) is no session secret; a letter and a digit together never occur in a protocol word.
  return (
    form.length >= NODE_SERVER_COOKIE_MASK_DIGIT_MIN_CHARS &&
    /\d/.test(form) &&
    /[A-Za-z]/.test(form)
  )
}

/**
 * Lists the forms in which a server may echo a cookie value: as it was set, without quotes, URL-decoded, without the `s:` of a signed one, and the two parts of a signed one.
 * Called by {@link cookieMaskValues} and {@link wordLikeCookieValues}.
 * @param quotedValue - The value as the header set it.
 * @returns The forms, some of them equal.
 * @example echoedFormsOf('s%3Asid.sig') // => ['s%3Asid.sig', 's:sid.sig', 'sid.sig', 'sid', 'sig']
 */
function echoedFormsOf(quotedValue: string): string[] {
  const forms = [quotedValue]
  // A quoted cookie value (`sid="abc"`) is echoed with or without its quotes; the unquoted form is the one decoded and split.
  const value = unquoteCookieValue(quotedValue)
  if (value !== quotedValue) forms.push(value)
  // The decoded form (the value itself when the escape is malformed) is the one that gets split.
  let decoded = value
  try {
    decoded = decodeURIComponent(value)
    forms.push(decoded)
  } catch {
    // A malformed escape has no decoded form.
  }
  const unprefixed = decoded.startsWith('s:') ? decoded.slice(2) : decoded
  forms.push(unprefixed)
  // A signed value: payload and signature are each worth masking.
  const dot = unprefixed.lastIndexOf('.')
  if (dot !== -1)
    forms.push(unprefixed.slice(0, dot), unprefixed.slice(dot + 1))
  return forms
}

/** Lists the distinct forms that pass a test, longest first; equal lengths keep the order they were seen in. */
function distinctForms(
  values: readonly string[],
  accepts: (form: string) => boolean,
): string[] {
  const forms = new Set(values.flatMap(echoedFormsOf).filter(accepts))
  return [...forms].sort((a, b) => b.length - a.length)
}

/**
 * Lists the texts that stand for each session cookie value, for masking in published output.
 *
 * Why it exists: a signed cookie (express-session `s%3Asid.sig`, Better Auth `token.signature`) is echoed by servers in decoded or split forms, and each form must be hidden.
 * Called by the node-server run when it builds the masking set from the session cookies' seen values.
 * Candidates: the value, its URL-decoded form, and the parts split at the last `.` (after decoding, with a leading `s:` removed), each kept when it has at least {@link NODE_SERVER_COOKIE_MASK_MIN_CHARS} characters, or at least {@link NODE_SERVER_COOKIE_MASK_DIGIT_MIN_CHARS} characters and both an ASCII letter and an ASCII digit (no protocol word contains a digit; shorter, all-letter or all-digit values such as `system`, `failed` and `20261106` are no session secret). A value in double quotes is also masked without its quotes.
 *
 * @param values - The cookie values.
 * @returns The distinct candidates, longest first.
 * @example
 * cookieMaskValues(['s%3Asid1234567890abcdef.sigABCDEFGHIJKLMNOP'])
 * // => ['s%3Asid1234567890abcdef.sigABCDEFGHIJKLMNOP', 's:sid1234567890abcdef.sigABCDEFGHIJKLMNOP', 'sid1234567890abcdef.sigABCDEFGHIJKLMNOP', 'sid1234567890abcdef', 'sigABCDEFGHIJKLMNOP']
 */
export function cookieMaskValues(values: readonly string[]): string[] {
  return distinctForms(values, isMaskable)
}

/**
 * Lists the short cookie values that could be an ordinary word or number: 8 to 15 characters without a letter and a digit together (`quietriver`, `90417253`).
 *
 * Why it exists: a cart or a guest is often named by such a value, and a request that carries it shows it wherever the server echoes it; but `accepted` or `20261106` in the mask of the whole window would hide Codebook's own words, so {@link cookieMaskValues} leaves them out and the node-server run masks them in what it shows and saves itself. A shorter value is not masked at all.
 * @param values - The cookie values.
 * @returns The distinct candidates, longest first.
 * @example wordLikeCookieValues(['quietriver', 'dark', 'k3J9xQ2mV8aZ']) // => ['quietriver']
 */
export function wordLikeCookieValues(values: readonly string[]): string[] {
  return distinctForms(
    values,
    (form) =>
      form.length >= NODE_SERVER_CARRIED_TOKEN_MIN_CHARS && !isMaskable(form),
  )
}
