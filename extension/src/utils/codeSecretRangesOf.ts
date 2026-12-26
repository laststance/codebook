import { comparedValueOf } from './comparedValueOf'
import { givenValueStartOf } from './givenValueStartOf'
import { loopHeadEndOf } from './loopHeadEndOf'
import type { MaskedSource, TextRange } from './maskedSource'
import type { ValueStart } from './secretValueStartOf'
import { secretValueTokensOf, type ValueTokens } from './secretValueTokensOf'
import { sharedValueStartOf, standsInStatement } from './sharedValueStartOf'
import { lineAt, tokenFrom } from './sourcePlaces'
import { tokenTextOf } from './sourceTokens'

/** Finds the first token behind the parameters of a function that a word begins (`function`, `func`, `fn`). Called by {@link bodyOf}. @returns `undefined` for another expression. @example afterParametersOf(source, 0) // => 4 for `function run(a) {` */
function afterParametersOf(
  { text, tokens }: MaskedSource,
  first: number,
): number | undefined {
  const textOf = (index: number): string => tokenTextOf(text, tokens, index)
  let next = textOf(first) === 'async' ? first + 1 : first
  if (!/^(?:function|func|fn)$/.test(textOf(next))) return undefined
  next += 1
  if (textOf(next) === '*') next++
  if (tokens.kinds[next] === 'word') next++
  return textOf(next) === '(' && tokens.pairs[next] !== -1
    ? tokens.pairs[next]! + 1
    : undefined
}

/** The functions of React that answer the function they are given, so a name given to one names code. `useMemo` is none: it answers what its function returns, which can be the secret. */
const FUNCTION_KEEPING_CALL = /^(?:memo|forwardRef|useCallback)$/
/** The most calls around one function that are looked through: `memo(forwardRef(…))`. */
const KEEPING_CALLS_MAX = 2
/** The most tokens of the types a call is given (`forwardRef<HTMLInputElement, Props>(`). */
const CALL_TYPES_MAX_TOKENS = 60

/** Finds the name of the call whose brackets open at a token, behind the types it is given. Called by {@link keptFunctionOf}. @returns The name, with `.` before one that belongs to anything but `React`. @example calleeOf(source, 4) // => 'memo' for `React.memo<Props>(` */
function calleeOf({ text, tokens }: MaskedSource, open: number): string {
  const textOf = (index: number): string => tokenTextOf(text, tokens, index)
  let callee = open - 1
  let typeLists = 0
  while (open - callee < CALL_TYPES_MAX_TOKENS) {
    if (textOf(callee) === '>') typeLists++
    if (typeLists === 0) break
    if (textOf(callee) === '<') typeLists--
    callee--
  }
  const isMember = textOf(callee - 1) === '.' && textOf(callee - 2) !== 'React'
  return `${isMember ? '.' : ''}${textOf(callee)}`
}

/** Whether a stretch of tokens is one argument of a call. What it walks counts against the source as in {@link secretValueTokensOf}. Called by {@link keptFunctionOf}. @example isOneArgument(source, 2, 5) // => false for `a, b` */
function isOneArgument(
  { tokens, walk }: MaskedSource,
  first: number,
  end: number,
): boolean {
  for (let at = first; at < end; at = Math.max(at, tokens.pairs[at]!) + 1) {
    walk.left -= 1
    if (tokens.kinds[at] === 'comma' || walk.left < 0) return false
  }
  return first < end
}

/** Finds the function a value hands to a call that keeps it ({@link FUNCTION_KEEPING_CALL}), when nothing beside that function could be the secret. Called by {@link bodyOf}. @returns The function's tokens; `undefined` for any other value. @example keptFunctionOf(source, { first: 0, end: 9 }) // => { first: 2, end: 8 } for `memo(() => { run() })` */
function keptFunctionOf(
  source: MaskedSource,
  { first, end }: ValueTokens,
): ValueTokens | undefined {
  const { text, tokens, unclear } = source
  const open = tokens.pairs[end - 1] ?? -1
  if (open <= first || !FUNCTION_KEEPING_CALL.test(calleeOf(source, open)))
    return undefined
  let last = tokens.kinds[end - 2] === 'comma' ? end - 2 : end - 1
  // What a callback depends on stands behind it in a list.
  const list = tokens.pairs[last - 1] ?? -1
  if (list > open && text[tokens.starts[list]!] === '[') last = list - 1
  const isClear =
    unclear[open] === unclear[first] && unclear[last] === unclear[end]
  return isClear && isOneArgument(source, open + 1, last)
    ? { first: open + 1, end: last }
    : undefined
}

/** Finds the body in braces of a function a value is, or ends with: code, whose own names say what is secret in it. Called by {@link hiddenPartOf}. @returns The body's opening brace; `undefined` for a value that ends with no such body. */
function bodyOf(source: MaskedSource, value: ValueTokens): number | undefined {
  let { first, end } = value
  for (let calls = 0; calls < KEEPING_CALLS_MAX; calls++)
    ({ first, end } = keptFunctionOf(source, { first, end }) ?? { first, end })
  const { text, tokens } = source
  const brace = tokens.pairs[end - 1] ?? -1
  if (brace < first || tokenTextOf(text, tokens, brace) !== '{')
    return undefined
  if (tokenTextOf(text, tokens, brace - 1) === '=>') return brace
  // Behind the parameters of `function` stands at most a type of plain words; other braces hold an object.
  let next = afterParametersOf(source, first)
  while (next !== undefined && next < brace && tokens.kinds[next] !== 'open')
    next++
  return next === brace ? brace : undefined
}

/**
 * Decides what to hide of an expression: all of it, unless its structure shows that no part of it can be the secret.
 * Shown are an expression of names alone (`await getToken()`), whose value stands elsewhere, and the body of a function. What cannot be read as an expression is hidden whole.
 * Called by {@link codeSecretRangesOf} for each value of a name.
 */
function hiddenPartOf(
  source: MaskedSource,
  value: ValueTokens,
): TextRange | undefined {
  const { tokens, unclear } = source
  const { first } = value
  const end = bodyOf(source, value) ?? value.end
  if (end <= first || unclear[end] === unclear[first]) return undefined
  return { start: tokens.starts[first]!, end: tokens.ends[end - 1]! }
}

/** Words that begin a statement whose first colon ends its head: what follows is code. */
const LABEL_HEAD = /^(?:case|class|def|elif|except|for|if|match|while|with)$/

/** Tells whether the colon after a name is the one that ends the head of a `case` or of a Python block. A colon inside brackets, or a later one, gives a value. Called by {@link ownValueOf}. */
function isLabel(source: MaskedSource, name: TextRange): boolean {
  const { text, tokens, lineStarts, isPython } = source
  const { kinds, starts, ends, pairs } = tokens
  const nameToken = tokenFrom(starts, name.start)
  let index = tokenFrom(starts, lineStarts[lineAt(lineStarts, name.start)]!)
  // `} case 'token':` stands after the end of another branch.
  if (kinds[index] === 'close') index++
  const head = text.slice(starts[index], ends[index])
  if (!LABEL_HEAD.test(head) || (head !== 'case' && !isPython)) return false
  while (index < nameToken) {
    const pair = kinds[index] === 'open' ? pairs[index]! : index
    // The name stands inside this bracket.
    if (pair === -1 || pair >= nameToken) return false
    if (text[starts[index]!] === ':') return false
    index = pair + 1
  }
  return true
}

/** Finds the value the sign right behind a name gives it. Called by {@link codeSecretRangesOf}. */
function ownValueOf(
  source: MaskedSource,
  name: TextRange,
  value: ValueStart,
): ValueTokens | undefined {
  if (value.sign === 'colon' && isLabel(source, name)) return undefined
  const nameToken = tokenFrom(source.tokens.starts, name.start)
  const own = sharedValueStartOf(source, nameToken, value)
  return own && secretValueTokensOf(source, name, own)
}

/** Finds the value given to what stands from one token to another: a list of names, or a name in a loop. Called by {@link codeSecretRangesOf}. */
function givenValueOf(
  source: MaskedSource,
  first: number,
  last: number,
): ValueTokens | undefined {
  const start = givenValueStartOf(source, first, last)
  if (start === undefined) return undefined
  const { starts, ends } = source.tokens
  const isInStatement = standsInStatement(source, first)
  const tokens = secretValueTokensOf(
    source,
    { start: starts[first]!, end: ends[last]! },
    { start, sign: 'equals', isTuple: isInStatement },
  )
  const isLoop = /^(?:of|in)$/.test(
    tokenTextOf(source.text, source.tokens, last + 1),
  )
  return isLoop && isInStatement
    ? { first: tokens.first, end: loopHeadEndOf(source, tokens) }
    : tokens
}

/** Lists the brackets around a token that were not asked for before, from the inside out. A bracket is looked at once, however many names it holds. Called by {@link codeSecretRangesOf}. */
function* newBracketsAround(
  { tokens: { parents } }: MaskedSource,
  token: number,
  known: Set<number>,
): Generator<number> {
  for (
    let bracket = parents[token] ?? -1;
    bracket !== -1 && !known.has(bracket);
    bracket = parents[bracket]!
  ) {
    known.add(bracket)
    yield bracket
  }
}

/**
 * Makes the search for what code tells about a name of a secret, by every way it can: the sign behind the name, a loop, a comparison, and the sign behind each list the name stands in (`const { auth: [user, token] } = …`).
 *
 * Why every way and every name by itself: a search that let one name's value decide where it went on passed over the default of the next one (`{ token, password = 'x' }`). A range too many hides more; it never uncovers another.
 * Called by {@link maskSecretSourceValues} once per source; the result is called for each name of a secret in code.
 *
 * @param source - The source.
 * @returns The search: it takes a name, and where the value behind it begins when a sign follows, and gives the ranges to hide, which can overlap.
 * @example codeSecretRangesOf(source)({ start: 6, end: 13 }, { start: 15, sign: 'equals', isTuple: false }) // => [{ start: 16, end: 19 }] for `const API_KEY = 'x'`
 */
export function codeSecretRangesOf(
  source: MaskedSource,
): (name: TextRange, value: ValueStart | undefined) => TextRange[] {
  const { starts, pairs } = source.tokens
  const knownBrackets = new Set<number>()
  return (name, value) => {
    const first = tokenFrom(starts, name.start)
    const last = tokenFrom(starts, name.end) - 1
    // A name inside a text (`headers['x-token']`) is no token, but its brackets are.
    const isToken = last >= first
    const lists = Array.from(
      newBracketsAround(source, first, knownBrackets),
      (bracket) =>
        pairs[bracket] === -1
          ? undefined
          : givenValueOf(source, bracket, pairs[bracket]!),
    )
    return [
      value && ownValueOf(source, name, value),
      isToken ? givenValueOf(source, first, last) : undefined,
      isToken ? comparedValueOf(source, last) : undefined,
      ...lists,
    ].flatMap((tokens) => (tokens && hiddenPartOf(source, tokens)) ?? [])
  }
}
