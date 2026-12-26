import { comparedValueOf } from './comparedValueOf'
import { createReactWrapperTest } from './createReactWrapperTest'
import { givenValueStartOf } from './givenValueStartOf'
import { loopHeadEndOf } from './loopHeadEndOf'
import type { MaskedSource, TextRange } from './maskedSource'
import type { ValueStart } from './secretValueStartOf'
import {
  secretValueTokensOf,
  typeListStepAt,
  type ValueTokens,
} from './secretValueTokensOf'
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

/** The most calls around one function that are looked through: `memo(forwardRef(…))`. */
const WRAPPERS_MAX = 2
/** The most tokens of the types a call is given (`forwardRef<HTMLInputElement, Props>(`). */
const CALL_TYPES_MAX_TOKENS = 60
/** The name of a component, which JSX demands to begin with a capital letter; a constant in capitals alone is none. */
const COMPONENT_NAME = /^[A-Z][\w$]*[a-z]/

/** Tells whether a call answers the component it is given ({@link createReactWrapperTest}). */
type WrapperTest = (callee: number) => boolean

/** Finds the name of the call whose brackets open at a token, behind the types it is given. Called by {@link wrappedFunctionOf}. @returns Its token. @example calleeOf(source, 7) // => 2 for the `memo` of `React.memo<Props>(` */
function calleeOf({ text, tokens }: MaskedSource, open: number): number {
  let callee = open - 1
  let typeLists = 0
  while (open - callee < CALL_TYPES_MAX_TOKENS) {
    const word = tokenTextOf(text, tokens, callee)
    if (word === '>') typeLists++
    if (typeLists === 0) break
    if (word === '<') typeLists--
    callee--
  }
  return callee
}

/** Whether a stretch of tokens is one argument of a call; a comma in a list of types separates none. What it walks counts against the source as in {@link secretValueTokensOf}. Called by {@link wrappedFunctionOf}. @example isOneArgument(source, 2, 5) // => false for `a, b` */
function isOneArgument(
  source: MaskedSource,
  first: number,
  end: number,
): boolean {
  const { kinds, pairs } = source.tokens
  let typeLists = 0
  for (let at = first; at < end; at = Math.max(at, pairs[at]!) + 1) {
    source.walk.left -= 1
    typeLists = Math.max(0, typeLists + typeListStepAt(source, at))
    if (kinds[at] === 'comma' && !typeLists) return false
    if (source.walk.left < 0) return false
  }
  return first < end && typeLists === 0
}

/** Finds the function a value hands to `memo` or `forwardRef` of React, when nothing beside that function could be the secret. Called by {@link unwrappedValueOf}. @returns The function's tokens; `undefined` for any other value. @example wrappedFunctionOf(source, { first: 0, end: 9 }, isWrapper) // => { first: 2, end: 8 } for `memo(() => { run() })` */
function wrappedFunctionOf(
  source: MaskedSource,
  { first, end }: ValueTokens,
  isWrapper: WrapperTest,
): ValueTokens | undefined {
  const { tokens, unclear } = source
  const open = tokens.pairs[end - 1] ?? -1
  if (open <= first || unclear[open] !== unclear[first]) return undefined
  if (!isWrapper(calleeOf(source, open))) return undefined
  const last = tokens.kinds[end - 2] === 'comma' ? end - 2 : end - 1
  return isOneArgument(source, open + 1, last)
    ? { first: open + 1, end: last }
    : undefined
}

/** Takes the calls that keep a component off a value, as many as {@link WRAPPERS_MAX}. Called by {@link bodyOf}. @returns The tokens of what is left: the function, or the value itself. @example unwrappedValueOf(source, { first: 0, end: 12 }, isWrapper) // => { first: 4, end: 10 } for `memo(forwardRef(() => { run() }))` */
function unwrappedValueOf(
  source: MaskedSource,
  value: ValueTokens,
  isWrapper: WrapperTest,
): ValueTokens {
  let unwrapped = value
  for (let calls = 0; calls < WRAPPERS_MAX; calls++)
    unwrapped = wrappedFunctionOf(source, unwrapped, isWrapper) ?? unwrapped
  return unwrapped
}

/** Finds the body in braces of a function a value is, or ends with: code, whose own names say what is secret in it. Called by {@link hiddenPartOf}. @param isWrapper - For the value of a component's name, the test for the calls around its function. @returns The body's opening brace; `undefined` for a value that ends with no such body. */
function bodyOf(
  source: MaskedSource,
  value: ValueTokens,
  isWrapper: WrapperTest,
): number | undefined {
  const { first, end } = unwrappedValueOf(source, value, isWrapper)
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
  isWrapper: WrapperTest,
): TextRange | undefined {
  const { tokens, unclear } = source
  const { first } = value
  const end = bodyOf(source, value, isWrapper) ?? value.end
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

/** Whether a token declares a component: `const ExtensionToken = …`. Called by {@link codeSecretRangesOf}, because only then a call around a function gives no value. @example isComponentAt(source, 1) // => true for `const ApiToken`, false for `const apiToken` and `const API_TOKEN` */
const isComponentAt = (
  { text, tokens }: MaskedSource,
  index: number,
): boolean =>
  COMPONENT_NAME.test(tokenTextOf(text, tokens, index)) &&
  /^(?:const|let|var)$/.test(tokenTextOf(text, tokens, index - 1))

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
  const isReactWrapper = createReactWrapperTest(source)
  return (name, value) => {
    const first = tokenFrom(starts, name.start)
    const last = tokenFrom(starts, name.end) - 1
    // A name inside a text (`headers['x-token']`) is no token, but its brackets are.
    const isToken = last >= first
    const isWrapper: WrapperTest =
      first === last && isComponentAt(source, first)
        ? isReactWrapper
        : () => false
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
    ].flatMap(
      (tokens) => (tokens && hiddenPartOf(source, tokens, isWrapper)) ?? [],
    )
  }
}
