import { lineAt } from './sourcePlaces'
import { sourceTokensOf, tokenTextOf, type SourceTokens } from './sourceTokens'
import { textRegionsOf } from './textRegionsOf'

/** A script as it ran, with its tokens. */
type RanText = { script: string; tokens: SourceTokens }
/** A piece of a script, from its first token to its last. */
type TokenRange = { first: number; last: number }

/** The words before a `(…)` whose `{` opens a part of the function around it, not a function. */
const CONTROL_WORD = /^(?:if|for|await|while|switch|with|catch)$/
/** The words that begin a list of declarations. */
const DECLARATION = /^(?:let|const|var)$/
/** The words that declare a name for their block alone; `var` declares one for the whole function. */
const BLOCK_DECLARATION = /^(?:let|const|class)$/
/** What ends the value of an arrow function: a sign, or without a semicolon a word that no value holds. */
const VALUE_END =
  /^(?:[;,]|let|const|var|if|for|while|do|switch|try|return|throw|break|continue)$/

/** Gives the text of a token. @example wordAt(text, 0) // => 'const' */
const wordAt = ({ script, tokens }: RanText, token: number): string =>
  tokenTextOf(script, tokens, token)

/** Reads the name at a place, also one inside a template's `${…}`, where the whole template is one token. Called by {@link placesDeclaredAround}. @example nameAt('f(title2)', 2) // => 'title2' */
function nameAt(script: string, offset: number): string {
  const name = /[\w$]+/y
  name.lastIndex = offset
  return name.exec(script)?.[0] ?? ''
}

/** Finds the bracket that belongs to another; -1 when there is none. @example pairOf(text, 4) // => 9 */
const pairOf = ({ tokens }: RanText, bracket: number): number =>
  tokens.pairs[bracket] ?? -1

/** Tells whether a piece of the script holds a token. @example holds({ first: 2, last: 7 }, 7) // => true */
const holds = ({ first, last }: TokenRange, token: number): boolean =>
  token >= first && token <= last

/** Finds the next token that is no comment, forward or backward. @example besideToken(tokens, 3, 1) // => 4 */
function besideToken(
  { kinds }: SourceTokens,
  token: number,
  step: 1 | -1,
): number {
  let next = token + step
  while (kinds[next] === 'comment') next += step
  return next
}

/** Lists the brackets a token stands in, from the innermost outward. @example bracketsAround(tokens, 7) // => [5, 1] */
function bracketsAround({ parents }: SourceTokens, token: number): number[] {
  const brackets: number[] = []
  for (
    let bracket = parents[token] ?? -1;
    bracket !== -1;
    bracket = parents[bracket] ?? -1
  )
    brackets.push(bracket)
  return brackets
}

/** Tells whether a word is an object's member, as `for` in `Symbol.for(key)`. @example isMemberAt(text, 2) // => true for `catch` in `work.catch(tell)` */
const isMemberAt = (text: RanText, token: number): boolean =>
  wordAt(text, besideToken(text.tokens, token, -1)) === '.'

/** Gives the word of a statement (`if`, `for`, `catch`) that a `(` belongs to; an empty text for a call, also of a method of that name. @example controlWordOf(text, bracket) // => 'catch' for `catch (error)`, '' for `promise.catch(work)` */
function controlWordOf(text: RanText, bracket: number): string {
  const before = besideToken(text.tokens, bracket, -1)
  const word = wordAt(text, before)
  return CONTROL_WORD.test(word) && !isMemberAt(text, before) ? word : ''
}

/** Finds the last token of a body without braces: the first one beside it that ends it, or the bracket around it. Called by {@link endOfBody}. @example endWithoutBraces(text, body, (token) => wordAt(text, token) === ';') // => 9 */
function endWithoutBraces(
  text: RanText,
  body: number,
  isEnd: (token: number) => boolean,
): number {
  const { kinds, parents } = text.tokens
  const level = parents[body] ?? -1
  const close = pairOf(text, level)
  const end = close === -1 ? kinds.length - 1 : close
  let token = body
  while (token < end && !(parents[token] === level && isEnd(token))) token++
  return token
}

/** Finds the last token of a body that begins behind a token, with or without braces. Called by {@link arrowFunctionAt} and {@link scopeOf}. @example endOfBody(text, arrow, isEnd) // => the `}` of `(a) => { … }` */
function endOfBody(
  text: RanText,
  behind: number,
  isEnd: (token: number) => boolean,
): number {
  const body = besideToken(text.tokens, behind, 1)
  return wordAt(text, body) === '{'
    ? pairOf(text, body)
    : endWithoutBraces(text, body, isEnd)
}

/** Gives an arrow function with its parameters. Called by {@link functionAt}. @example arrowFunctionAt(text, arrow) // => { first: 2, last: 9 } for `(a) => a.id;` */
function arrowFunctionAt(text: RanText, arrow: number): TokenRange {
  const before = besideToken(text.tokens, arrow, -1)
  return {
    first: wordAt(text, before) === ')' ? pairOf(text, before) : before,
    last: endOfBody(
      text,
      arrow,
      (token) =>
        VALUE_END.test(wordAt(text, token)) && !isMemberAt(text, token),
    ),
  }
}

/** Gives the function whose opening brace a token is, with its parameters; `undefined` for the brace of a block, an object or a class. Called by {@link functionAt}. @example bracedFunctionAt(text, brace) // => from the `(` to the `}` of `function f(a) { … }` */
function bracedFunctionAt(
  text: RanText,
  brace: number,
): TokenRange | undefined {
  const before = besideToken(text.tokens, brace, -1)
  const last = pairOf(text, brace)
  // A `var` of a class's static block ends with that block, as one of a function does.
  if (wordAt(text, before) === 'static') return { first: brace, last }
  if (wordAt(text, before) !== ')') return undefined
  const first = pairOf(text, before)
  return controlWordOf(text, first) === '' ? { first, last } : undefined
}

/** Gives the function whose arrow or opening brace a token is; `undefined` for any other token. Called by {@link otherFunctionTokens}. @example functionAt(text, arrow) // => { first: 2, last: 9 } */
function functionAt(text: RanText, token: number): TokenRange | undefined {
  const word = wordAt(text, token)
  if (word === '=>') return arrowFunctionAt(text, token)
  return word === '{' ? bracedFunctionAt(text, token) : undefined
}

/** Marks the tokens of every function that does not hold the pause; all their variables end with them. Called by {@link placesDeclaredAround}. @example otherFunctionTokens(text, 9)[3] // => true for `a` in `f((a) => a); g()` paused at `g` */
function otherFunctionTokens(text: RanText, paused: number): boolean[] {
  const { kinds } = text.tokens
  // How many such functions begin less those that ended before each token, so that a function is not walked once for each one around it.
  const steps = new Array<number>(kinds.length + 1).fill(0)
  for (let token = 0; token < kinds.length; token++) {
    const range = functionAt(text, token)
    // A bracket without its pair tells nothing.
    if (!range || range.first < 0 || range.last < range.first) continue
    if (holds(range, paused)) continue
    steps[range.first]! += 1
    steps[range.last + 1]! -= 1
  }
  let open = 0
  return kinds.map((_kind, token) => (open += steps[token]!) > 0)
}

/** Tells whether a bracket holds names a statement declares or assigns: `const { title } = note`, `for (const [id] of ids)`. @example isPattern(text, brace) // => true for the brace of `const { title } = note` */
function isPattern(text: RanText, bracket: number): boolean {
  const close = pairOf(text, bracket)
  if (close === -1) return false
  const next = besideToken(text.tokens, close, 1)
  const word = wordAt(text, next)
  if (word === '=') return wordAt(text, next + 1) !== '='
  return /^(?:of|in)$/.test(word)
}

/** Finds what stands behind the word that declares a name: of patterns in one another the outermost, or the name itself. Called by {@link blockOfDeclaration}. @example declaredAt(text, name) // => the first `{` of `const { a: { b: name } } = c` */
function declaredAt(text: RanText, name: number): number {
  const around = bracketsAround(text.tokens, name)
  const head = around.findIndex((bracket) => wordAt(text, bracket) === '(')
  const patterns = head === -1 ? around : around.slice(0, head)
  return patterns.findLast((bracket) => isPattern(text, bracket)) ?? name
}

/**
 * Finds the bracket with which a name ends that is declared at a token.
 * Called by {@link endedNamesOf} for each word.
 * @param text - The script.
 * @param token - The word.
 * @param listWords - The word that began the current list of declarations in each bracket.
 * @returns The bracket of a `let`, a `const`, a `class` or the value of a `catch`; -1 for a `var`, a function and every place that declares nothing or does not tell.
 * @example blockOfDeclaration(text, name, new Map()) // => the first `{` of `{ const { a: name } = b }`
 */
function blockOfDeclaration(
  text: RanText,
  token: number,
  listWords: ReadonlyMap<number, string>,
): number {
  const { tokens } = text
  const head = bracketsAround(tokens, token).find(
    (bracket) => wordAt(text, bracket) === '(',
  )
  if (head !== undefined && controlWordOf(text, head) === 'catch') return head
  const declared = declaredAt(text, token)
  const before = besideToken(tokens, declared, -1)
  const level = tokens.parents[declared]!
  const word =
    tokens.kinds[before] === 'comma'
      ? listWords.get(level)
      : wordAt(text, before)
  return BLOCK_DECLARATION.test(word ?? '') ? level : -1
}

/** Gives the piece of the script in which the names of a bracket live: the bracket, and behind the head of a loop or a `catch` its body. Called by {@link endedNamesOf}. @example scopeOf(text, head) // => from the `(` to the `}` of `for (const a of b) { … }` */
function scopeOf(text: RanText, bracket: number): TokenRange {
  const close = pairOf(text, bracket)
  if (close === -1 || controlWordOf(text, bracket) === '')
    return { first: bracket, last: close }
  // `for (…) if (a) b(); else c();` goes on behind its first semicolon.
  const isEnd = (token: number): boolean =>
    wordAt(text, token) === ';' &&
    !/^(?:else|while)$/.test(wordAt(text, besideToken(text.tokens, token, 1)))
  return { first: bracket, last: endOfBody(text, close, isEnd) }
}

/** Keeps for each bracket the word that began its current list of declarations. Called by {@link endedNamesOf} at every token. @example noteListWord(text, token, listWords) // `const` for the bracket of `const a = 1, b = 2` until its `;` */
function noteListWord(
  text: RanText,
  token: number,
  listWords: Map<number, string>,
): void {
  const word = wordAt(text, token)
  const level = text.tokens.parents[token]!
  if (word === ';') listWords.delete(level)
  if (DECLARATION.test(word)) listWords.set(level, word)
}

/** Lists the names that ended with a block, a loop or a `catch` that does not hold the pause, each with where it lived. Called by {@link placesDeclaredAround}. @example endedNamesOf(text, 20, isOfOtherFunction).get('title2') // => [{ first: 4, last: 11 }] */
function endedNamesOf(
  text: RanText,
  paused: number,
  isOfOtherFunction: readonly boolean[],
): ReadonlyMap<string, readonly TokenRange[]> {
  const ended = new Map<string, TokenRange[]>()
  const listWords = new Map<number, string>()
  for (const [token, kind] of text.tokens.kinds.entries()) {
    noteListWord(text, token, listWords)
    if (kind !== 'word' || isOfOtherFunction[token]) continue
    const block = blockOfDeclaration(text, token, listWords)
    if (block === -1) continue
    const scope = scopeOf(text, block)
    // A bracket without its pair tells nothing.
    if (scope.last === -1 || holds(scope, paused)) continue
    const name = wordAt(text, token)
    ended.set(name, [...(ended.get(name) ?? []), scope])
  }
  return ended
}

/**
 * Tells which places of a script can hold a variable that a paused frame sees, by the script's tokens alone.
 *
 * Why it exists: V8 lists a variable of an outer function only when an inner one uses it. When the source map says that some `title2` stands for `title`, only its place tells whether the code at the pause means it, although V8 does not list it, or whether it belongs to another function. Called by {@link renamedVariableReader}.
 * A place is left out on proof only: it lies in a function that does not hold the pause, or in a block, a loop or a `catch` that does not hold the pause and declares the name for itself alone. A `var` lives in the whole function, whichever block, loop or pattern declares it.
 * @param script - The text that ran.
 * @param pausedAt - Where the frame is paused in it.
 * @returns A test of one place: `false` for a variable that ended before the pause or begins behind it, or that is another function's; `true` for every other place, also where the tokens do not tell.
 * @example
 * const isAround = placesDeclaredAround('if (a) { var b2 = 1; let c2 = 2 } g()', 34)
 * [isAround(13), isAround(25)] // => [true, false]
 */
export function placesDeclaredAround(
  script: string,
  pausedAt: number,
): (offset: number) => boolean {
  const tokens = sourceTokensOf(script, textRegionsOf(script, 'ran.js'))
  const text = { script, tokens }
  const paused = lineAt(tokens.starts, pausedAt)
  const isOfOtherFunction = otherFunctionTokens(text, paused)
  const ended = endedNamesOf(text, paused, isOfOtherFunction)
  return (offset) => {
    const token = lineAt(tokens.starts, offset)
    const scopes = ended.get(nameAt(script, offset)) ?? []
    return (
      !isOfOtherFunction[token] && !scopes.some((scope) => holds(scope, token))
    )
  }
}
