import type { MaskedSource } from './maskedSource'
import { tokenTextOf } from './sourceTokens'

/** The most tokens of a type between a list of names and its sign: `[user, token]: readonly [string, string] = …`. */
const TYPE_TOKEN_LIMIT = 64
/** The most names before one in the head of a loop: `for user, token in …`. */
const LOOP_NAME_LIMIT = 16

/** Tells whether a token is the sign `=`, and no part of `==`. Called by {@link assignmentStartOf}. */
function isAssignment({ text, tokens }: MaskedSource, index: number): boolean {
  if (tokenTextOf(text, tokens, index) !== '=') return false
  const next = text[tokens.ends[index]!]
  return next !== '=' && next !== '~'
}

/** Goes past one token of a type, or a bracket with all it holds. Called by {@link assignmentStartOf}. @returns The next token; `undefined` for what no type holds, and for the braces of a body behind parameters. */
function afterTypeToken(
  { text, tokens }: MaskedSource,
  index: number,
  isAfterParameters: boolean,
): number | undefined {
  const { kinds, pairs } = tokens
  const token = tokenTextOf(text, tokens, index)
  if (kinds[index] === 'open') {
    const isBody = token === '{' && isAfterParameters
    return isBody || pairs[index] === -1 ? undefined : pairs[index]! + 1
  }
  const isOfType = kinds[index] === 'word' || kinds[index] === 'sign'
  return isOfType && token !== '=>' ? index + 1 : undefined
}

/** Finds the value a sign behind a list of names gives them, on the line the list ends on: `] = …`, `} := …`, `): (String, String) = …`. Called by {@link givenValueStartOf}. @returns `undefined` when no sign follows, as behind the parameters of a function. */
function assignmentStartOf(
  source: MaskedSource,
  close: number,
): number | undefined {
  const { text, tokens } = source
  if (isAssignment(source, close + 1)) return tokens.ends[close + 1]
  if (tokenTextOf(text, tokens, close + 1) !== ':') return undefined
  const isAfterParameters = tokenTextOf(text, tokens, close) === ')'
  let index: number | undefined = close + 2
  for (let walked = 0; walked < TYPE_TOKEN_LIMIT; walked++) {
    const isOnTheLine = !text
      .slice(tokens.ends[index - 1], tokens.starts[index])
      .includes('\n')
    if (!isOnTheLine) return undefined
    if (isAssignment(source, index)) return tokens.ends[index]
    index = afterTypeToken(source, index, isAfterParameters)
    if (index === undefined) return undefined
  }
  return undefined
}

/** Tells whether what begins at a token is a target of a loop: `for token in`, `for (const [user, token] of`. A closure of Swift (`{ token in … }`) is none. Called by {@link givenValueStartOf}. */
function isLoopTarget({ text, tokens }: MaskedSource, first: number): boolean {
  const { kinds, pairs } = tokens
  let index = first - 1
  for (
    let names = 0;
    kinds[index] === 'comma' && names < LOOP_NAME_LIMIT;
    names++
  )
    index = (kinds[index - 1] === 'close' ? pairs[index - 1]! : index - 1) - 1
  return /^(?:for|const|let|var|mut)$/.test(tokenTextOf(text, tokens, index))
}

/**
 * Finds the value that is given to a name, or to every name of a list, by what follows it: the sign behind the list or the values of a loop. The sign right behind a single name is found by {@link secretValueStartOf}.
 * Called by {@link codeSecretRangesOf} for each name of a secret and for each bracket around one.
 * @param source - The source.
 * @param first - The token the name or the list begins with.
 * @param last - The token it ends with.
 * @returns The place after the sign; `undefined` when nothing is given.
 * @example givenValueStartOf(source, 1, 5) // => the place after `=` for `(user, token)` of `let (user, token) = read()`
 */
export function givenValueStartOf(
  source: MaskedSource,
  first: number,
  last: number,
): number | undefined {
  const { text, tokens } = source
  if (/^(?:of|in)$/.test(tokenTextOf(text, tokens, last + 1)))
    return isLoopTarget(source, first) ? tokens.ends[last + 1] : undefined
  return tokens.kinds[last] === 'close'
    ? assignmentStartOf(source, last)
    : undefined
}
