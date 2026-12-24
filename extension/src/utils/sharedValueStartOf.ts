import type { MaskedSource } from './maskedSource'
import type { ValueStart } from './secretValueStartOf'
import { tokenTextOf } from './sourceTokens'

/** Tells whether a brace holds the names of a pattern (`({ token, retries = 3 }) =>`) and no statements. Called by {@link standsInStatement}. */
function opensPattern({ text, tokens }: MaskedSource, brace: number): boolean {
  return /^(?:[(,[]|const|let|var)$/.test(tokenTextOf(text, tokens, brace - 1))
}

/**
 * Tells whether a token stands where `token, user = …` gives several names their values: in a statement. In the brackets of a call, of parameters or of a pattern the sign gives a default to the last name alone. What a bracket that never closes holds cannot be read, so it counts as a statement.
 * Called by {@link sharedValueStartOf} for a name and by {@link codeSecretRangesOf} for a list of names.
 * @param source - The source.
 * @param token - The place of the name, or of the list's opening bracket, in the token list.
 * @returns `true` in a statement.
 * @example standsInStatement(source, 0) // => true for `token` of `token, user = read()`
 */
export function standsInStatement(
  source: MaskedSource,
  token: number,
): boolean {
  const { text, tokens } = source
  const bracket = tokens.parents[token] ?? -1
  if (bracket === -1 || tokens.pairs[bracket] === -1) return true
  return (
    tokenTextOf(text, tokens, bracket) === '{' && !opensPattern(source, bracket)
  )
}

/** Tells whether the names beside a name get their values with the same sign: they stand in a statement, or the sign is `:=`, which makes new names and is no parameter's. Called by {@link sharedValueStartOf}. */
function sharesValue(
  source: MaskedSource,
  nameToken: number,
  { start }: ValueStart,
): boolean {
  return (
    standsInStatement(source, nameToken) ||
    source.text.slice(start - 2, start) === ':='
  )
}

/**
 * Decides which value the sign after a name gives it when other names stand beside it: in a statement (`token, user = …`) the value of all of them, else its own alone, as with the default of a parameter. What the sign behind a list of names gives them is found by the list.
 *
 * Why by the bracket: `token, retries = 3` is written the same in a statement and in the parameters of a function, and only the first gives the token a value.
 * Called by {@link codeSecretRangesOf} for each name of a secret in code.
 *
 * @param source - The source.
 * @param nameToken - The name's place in the token list.
 * @param value - Where a value seems to begin.
 * @returns The value's start, with `isTuple` when it holds one value for each name; `undefined` for a name this sign gives none.
 * @example sharedValueStartOf(source, 3, value) // => undefined for `token` of `function send(token, retries = 3)`
 */
export function sharedValueStartOf(
  source: MaskedSource,
  nameToken: number,
  value: ValueStart,
): ValueStart | undefined {
  const isShared = sharesValue(source, nameToken, value)
  if (value.isTuple) return isShared ? value : undefined
  const hasNamesBefore =
    value.sign !== 'colon' && source.tokens.kinds[nameToken - 1] === 'comma'
  return hasNamesBefore && isShared ? { ...value, isTuple: true } : value
}
