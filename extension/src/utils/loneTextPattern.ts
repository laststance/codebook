import { escapeRegExp } from './escapeRegExp'

/**
 * Makes the pattern that finds a text where no letter or digit of any script stands beside it.
 *
 * Why it exists: a password of a few characters lies inside many words, and only the places where it stands alone are the password. Called by {@link OwnedNodeServerRun} for a short typed password.
 * @param text - The text to find, taken literally.
 * @returns A global pattern for `replace`.
 * @example 'cat(abc) abcdef'.replace(loneTextPattern('abc'), '[masked]') // => 'cat([masked]) abcdef'
 */
export function loneTextPattern(text: string): RegExp {
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(text)}(?![\\p{L}\\p{N}])`,
    'gu',
  )
}
