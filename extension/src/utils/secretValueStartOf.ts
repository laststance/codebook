import { skipBlanks } from './skipBlanks'

/** Where the value after a name begins, and how it is given: `name=value` (`attached`), `name = value`, or `name: value`. */
export type ValueStart = {
  start: number
  sign: 'attached' | 'equals' | 'colon'
  /** Several names seem to get their values at once (`token, user = …`), so a comma does not end them; {@link sharedValueStartOf} tells it from the default of a parameter by the bracket the name stands in. */
  isTuple: boolean
}

/** The signs that give a name its value: `:`, `:=`, `=` and every assignment that also computes (`??=`, `+=`), on this line or the next; not `==`, `=>` and `::`. */
const VALUE_SIGN =
  /\s*(?:(?:\|\||&&|\?\?|<<|>>>?|[-+*/%&|^.~])?=(?![=>~])|:=)|:(?![:=])/y
/** More names that get their values with the same sign: `, user` of `token, user = …`. */
const MORE_NAMES =
  /(?:[ \t]{0,9},\s{0,99}[*&]?[\w$.]{1,99}(?:[ \t]{0,9}:[ \t]{0,9}[\w$.]{1,99})?){1,16}\s{0,99}[)\]}]?[ \t]{0,9}(?:=(?![=>~])|:=)/y

/** Reads the {@link VALUE_SIGN} at a place and leaves its end in the pattern's `lastIndex`. Called by {@link secretValueStartOf}. */
function valueSignAt(text: string, at: number): string | undefined {
  VALUE_SIGN.lastIndex = at
  return VALUE_SIGN.exec(text)?.[0]
}

/** Finds the end of a name with the signs that close it: the quotes of a key and the bracket of an index. Called by {@link secretValueStartOf} and {@link phpValueStartOf}. @example closedNameEndOf("'x-api-key'] = 1", 10) // => 13 */
export function closedNameEndOf(text: string, nameEnd: number): number {
  let at = nameEnd
  // The key of a JSON text inside a text ends with an escaped quote.
  while (/[\\"'`]/.test(text[at] ?? '')) at++
  at = skipBlanks(text, at)
  return text[at] === ']' ? skipBlanks(text, at + 1) : at
}

/** Reads the sign behind the bracket of a list the name ends: `=` of `(user, token) = …`. A colon there gives the type a function returns. Called by {@link secretValueStartOf}. */
function tupleSignAt(text: string, at: number): string | undefined {
  if (text[at] !== ')') return undefined
  const sign = valueSignAt(text, skipBlanks(text, at + 1))
  return sign === ':' ? undefined : sign
}

/**
 * Finds where the value after a name begins: past the name's closing quotes, a bracket, `?` or `!`, and one of the {@link VALUE_SIGN}s.
 * Called by {@link maskSecretSourceValues} for each name of a secret.
 * @param text - The source.
 * @param nameEnd - The place after the name.
 * @returns `undefined` for a name that is only used (`token === x`, `Token::new`, `sign(token)`).
 * @example secretValueStartOf("apiKey: 'x'", 6) // => { start: 7, sign: 'colon', isTuple: false }
 */
export function secretValueStartOf(
  text: string,
  nameEnd: number,
): ValueStart | undefined {
  MORE_NAMES.lastIndex = nameEnd
  if (MORE_NAMES.test(text))
    return { start: MORE_NAMES.lastIndex, sign: 'equals', isTuple: true }
  const at = closedNameEndOf(text, nameEnd)
  const optional = /[?!]/.test(text[at] ?? '') ? skipBlanks(text, at + 1) : at
  const sign =
    valueSignAt(text, at) ??
    valueSignAt(text, optional) ??
    tupleSignAt(text, at)
  if (sign === undefined) return undefined
  const start = VALUE_SIGN.lastIndex
  if (sign === ':') return { start, sign: 'colon', isTuple: false }
  const isAttached = sign === '=' && at === nameEnd
  return { start, sign: isAttached ? 'attached' : 'equals', isTuple: false }
}
