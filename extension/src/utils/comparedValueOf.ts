import type { MaskedSource } from './maskedSource'
import type { ValueTokens } from './secretValueTokensOf'
import { tokenTextOf } from './sourceTokens'

/** Tells whether a name is only asked for its type: `typeof user.token === 'string'`. Called by {@link comparedValueOf}. */
function isAskedForItsType(
  { text, tokens }: MaskedSource,
  nameToken: number,
): boolean {
  let index = nameToken - 1
  while (
    tokenTextOf(text, tokens, index) === '.' &&
    tokens.kinds[index - 1] === 'word'
  )
    index -= 2
  return tokenTextOf(text, tokens, index) === 'typeof'
}

/** Tells whether an operand ends before a token: at the end of a condition, a list or a line. Called by {@link comparedValueOf}. */
function endsOperand(
  { text, tokens }: MaskedSource,
  first: number,
  index: number,
): boolean {
  if (/^(?:close|comma|semicolon)$/.test(tokens.kinds[index]!)) return true
  const token = tokenTextOf(text, tokens, index)
  const isJoint = /^[&|?:]$/.test(token) || /^(?:and|or)$/.test(token)
  const beginsLine =
    index > first &&
    text.slice(tokens.ends[index - 1], tokens.starts[index]).includes('\n')
  // `a?.b` reads a member.
  return (isJoint && text[tokens.ends[index]!] !== '.') || beginsLine
}

/**
 * Finds what a name is compared with: `password === 'admin123'` tells the password as an assignment does.
 * Called by {@link codeSecretRangesOf} for each name of a secret in code.
 * @param source - The source.
 * @param nameToken - The token the name ends with.
 * @returns The tokens of the other operand; `undefined` when nothing is compared, or only the type is.
 * @example comparedValueOf(source, 2) // => { first: 6, end: 7 } for `if (password === 'admin123')`
 */
export function comparedValueOf(
  source: MaskedSource,
  nameToken: number,
): ValueTokens | undefined {
  const { text, tokens } = source
  const sign = /^\s*[=!]==?(?!=)/.exec(
    text.slice(tokens.ends[nameToken], tokens.ends[nameToken + 3]),
  )
  if (!sign || isAskedForItsType(source, nameToken)) return undefined
  const signEnd = tokens.ends[nameToken]! + sign[0].length
  let first = nameToken + 1
  while (tokens.starts[first]! < signEnd) first++
  let end = first
  while (end < tokens.kinds.length && !endsOperand(source, first, end)) {
    source.walk.left -= 1
    if (source.walk.left < 0) return { first, end: tokens.kinds.length }
    const pair = tokens.kinds[end] === 'open' ? tokens.pairs[end]! : end
    if (pair === -1) return { first, end: tokens.kinds.length }
    end = pair + 1
  }
  return { first, end }
}
