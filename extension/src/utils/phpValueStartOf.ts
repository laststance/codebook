import type { MaskedSource, TextRange } from './maskedSource'
import { closedNameEndOf, type ValueStart } from './secretValueStartOf'
import { tokenFrom } from './sourcePlaces'
import { tokenTextOf } from './sourceTokens'

/** The sign between the key of an array and its value; in other languages it begins the body of a function. */
const KEY_SIGN = /\s*=>/y
/** Calls whose arguments are a list of names, none of which is the value of the one before it. */
const TAKES_NAMES = /^(?:array|list|compact|only|except|isset)$/i

/** Finds the value that a call gives to the name in quotes before it: `define('API_KEY', 'x')`, `env('APP_KEY', 'x')`, `$request->headers->set('Authorization', 'x')`. Called by {@link phpValueStartOf}. @returns The place behind the comma. */
function nextArgumentOf(
  { text, tokens }: MaskedSource,
  name: TextRange,
): number | undefined {
  const { kinds, starts, ends, parents } = tokens
  const quoted = tokenFrom(starts, name.start) - 1
  const isWholeText =
    starts[quoted] === name.start - 1 && ends[quoted] === name.end + 1
  if (!isWholeText || kinds[quoted + 1] !== 'comma') return undefined
  const bracket = parents[quoted]!
  const isGiven =
    tokenTextOf(text, tokens, bracket) === '(' &&
    kinds[bracket - 1] === 'word' &&
    !TAKES_NAMES.test(tokenTextOf(text, tokens, bracket - 1))
  return isGiven ? ends[quoted + 1] : undefined
}

/**
 * Finds where the value of a name begins in the two ways that PHP alone writes: behind the `=>` of an array, and as the next argument of a call that takes a name and its value.
 *
 * Why it exists: {@link secretValueStartOf} passes over `=>`, which begins a function's body in JavaScript, and a value on the next line would be shown (`'password' =>` and the password below it).
 * Called by {@link maskSecretSourceValues} for each name of a secret in a PHP file, before {@link secretValueStartOf}.
 *
 * @param source - The PHP source.
 * @param name - The name of a secret in it.
 * @returns `undefined` when the name gets its value in no such way.
 * @example phpValueStartOf(source, { start: 2, end: 10 }) // => { start: 14, sign: 'equals', isTuple: false } for `['password' => 'x']`
 */
export function phpValueStartOf(
  source: MaskedSource,
  name: TextRange,
): ValueStart | undefined {
  KEY_SIGN.lastIndex = closedNameEndOf(source.text, name.end)
  const start = KEY_SIGN.test(source.text)
    ? KEY_SIGN.lastIndex
    : nextArgumentOf(source, name)
  return start === undefined
    ? undefined
    : { start, sign: 'equals', isTuple: false }
}
