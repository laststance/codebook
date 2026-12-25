import { extname } from 'node:path'

import { lineAt } from './sourcePlaces'
import { tokenTextOf, type SourceTokens } from './sourceTokens'

/** A source with its tokens and the places its lines begin at. */
export type TokenizedSource = {
  text: string
  tokens: SourceTokens
  lineStarts: readonly number[]
}
/** A function of a source: the line it begins on, counted from 1, and its name where it has one. */
export type SourceFunction = { firstLine: number; name: string | undefined }

/** The words a function is declared with. */
const FUNCTION_WORDS: ReadonlySet<string> = new Set([
  'function',
  'fn',
  'func',
  'fun',
  'def',
])
/** The words whose braces hold a part of a function, or a type, and no function of their own. */
const BLOCK_WORDS: ReadonlySet<string> = new Set(
  'if else for while do switch case try catch finally with match loop unless until guard class struct enum interface trait impl extension protocol mod namespace union return throw new in of import export'.split(
    ' ',
  ),
)
/** Languages that write a function without a name or parameters right behind the word it is given to (`items.map { … }`). */
const TRAILING_CLOSURE_PATH = /\.(?:swift|kts?|scala)$/i
/** The name an arrow function is given to on its own line. */
const DECLARED_NAME = /\b(?:const|let|var|val)\s+([\w$]+)/

/** The line a token begins on, counted from 1. Called by {@link functionBodiesOf} and the reader of a source's flow ({@link sourceFlowOf}). @example lineOfToken(source, 0) // => 1 */
export const lineOfToken = (
  { tokens, lineStarts }: TokenizedSource,
  index: number,
): number => lineAt(lineStarts, tokens.starts[index] ?? 0) + 1

/**
 * Lists the tokens that stand before a brace in its own statement, from left to right, a pair of brackets as its opening one.
 * Called by {@link functionBodiesOf} for each brace.
 * @param source - The source.
 * @param brace - The brace's token.
 * @returns The tokens; none where the brace begins its statement.
 * @example headOf(source, braceOf('function a(b) {')) // the tokens of `function`, `a` and `(`
 */
function headOf(source: TokenizedSource, brace: number): number[] {
  const { kinds, pairs } = source.tokens
  const head: number[] = []
  let line = lineOfToken(source, brace)
  for (let index = brace - 1; index >= 0; index--) {
    if (kinds[index] === 'comment') continue
    const isPair = kinds[index] === 'close' && pairs[index] !== -1
    // A statement ends where a line, a block, a semicolon or the bracket around the brace does.
    if (
      lineOfToken(source, index) < line ||
      kinds[index] === 'semicolon' ||
      kinds[index] === 'open' ||
      tokenTextOf(source.text, source.tokens, index) === '}'
    )
      break
    if (isPair) index = pairs[index]!
    line = lineOfToken(source, index)
    head.unshift(index)
  }
  return head
}

/** Whether a head ends with the arrow of a function: `=>`, or `->` of Java; in Rust `=>` opens an arm of a match. Called by {@link functionOfHead}. @example endsWithArrow(['(', '=>'], '.ts') // => true */
const endsWithArrow = (words: readonly string[], extension: string): boolean =>
  extension === '.rs'
    ? words.at(-1) === '|'
    : words.at(-1) === '=>' || (words.at(-1) === '>' && words.at(-2) === '-')

/** Finds the name in a head whose brace opens a declared function or a method. Called by {@link functionOfHead}. @returns The name, an empty text for a function without one, and `undefined` for a brace that opens none. @example declaredNameIn(['async', 'load', '(']) // => 'load' */
function declaredNameIn(words: readonly string[]): string | undefined {
  const isName = (word: string | undefined): word is string =>
    word !== undefined && /^[\w$\u0080-\uffff]+$/.test(word)
  const keyword = words.findIndex((word) => FUNCTION_WORDS.has(word))
  if (keyword !== -1) return words.slice(keyword + 1).find(isName) ?? ''
  if (words.some((word) => BLOCK_WORDS.has(word))) return undefined
  // A method: its name, its parameters, its body.
  const parameters = words.indexOf('(')
  if (parameters < 1) return undefined
  const name = words[parameters - 1]
  return isName(name) ? name : ''
}

/** Reads the function a brace opens from the tokens before it. Called by {@link functionBodiesOf} for each brace. @returns The function, or `undefined` for a block, a type or an object. */
function functionOfHead(
  source: TokenizedSource,
  head: readonly number[],
  path: string,
): SourceFunction | undefined {
  const [first] = head
  if (first === undefined) return undefined
  const words = head.map((index) =>
    tokenTextOf(source.text, source.tokens, index),
  )
  const firstLine = lineOfToken(source, first)
  if (endsWithArrow(words, extname(path).toLowerCase())) {
    const line = source.text.slice(
      source.lineStarts[firstLine - 1],
      source.tokens.starts[first],
    )
    return {
      firstLine,
      name: DECLARED_NAME.exec(`${line}${words.join(' ')}`)?.[1],
    }
  }
  const name = declaredNameIn(words)
  if (name !== undefined) return { firstLine, name: name || undefined }
  const isTrailingClosure =
    TRAILING_CLOSURE_PATH.test(path) &&
    !words.some((word) => BLOCK_WORDS.has(word)) &&
    source.tokens.kinds[head.at(-1)!] === 'word'
  return isTrailingClosure ? { firstLine, name: undefined } : undefined
}

/**
 * Finds the braces of a source that open the body of a function, so a reader of its lines knows which of them run in one call.
 *
 * Why by tokens: a bracket in a text, a comment or a regular expression is none, and a brace of an `if`, a type or an object opens no function.
 * Called by {@link sourceFlowOf} once for a source. A brace this does not understand is left out, so the reader says less, never something wrong.
 *
 * @param source - The source with its tokens.
 * @param path - Its path, whose extension names the language.
 * @returns The functions by the token of the brace that opens their body.
 * @example
 * functionBodiesOf(sourceOf('export function work() {\n}'), 'src/a.ts') // => Map { 5 => { firstLine: 1, name: 'work' } }
 */
export function functionBodiesOf(
  source: TokenizedSource,
  path: string,
): Map<number, SourceFunction> {
  const bodies = new Map<number, SourceFunction>()
  for (const [index, pair] of source.tokens.pairs.entries()) {
    const isBrace =
      pair > index && tokenTextOf(source.text, source.tokens, index) === '{'
    const found = isBrace
      ? functionOfHead(source, headOf(source, index), path)
      : undefined
    if (found) bodies.set(index, found)
  }
  return bodies
}
