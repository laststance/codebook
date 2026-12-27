import type { OneBasedLine } from '../domainTypes'

import { lineOfToken, type TokenizedSource } from './functionBodiesOf'
import { tokenTextOf } from './sourceTokens'
import { JAVASCRIPT_PATH } from './textRegionsOf'

/** What a source decides by: a condition, a choice among several cases, a choice in an expression, or a failure that is caught. */
type DecisionKind = 'condition' | 'choice' | 'either' | 'failure'
/** One place where a source decides what happens next. */
export type SourceDecision = {
  /** The line it begins on, counted from 1. */
  line: OneBasedLine
  /** The last line of its condition; of a choice in braces the line that ends its cases. */
  endLine: OneBasedLine
  kind: DecisionKind
  /** Whether several conditions decide together. */
  hasParts: boolean
}

/** Every language of a Wiki. */
const ANY_PATH = /^/
/** The words that begin a decision, with the languages that have them; elsewhere `match` or `when` is the name of a function. */
const DECIDING_WORDS: ReadonlyMap<string, { kind: DecisionKind; in: RegExp }> =
  new Map([
    ['if', { kind: 'condition', in: ANY_PATH }],
    ['while', { kind: 'condition', in: ANY_PATH }],
    ['elif', { kind: 'condition', in: /(?:\.(?:py|sh)|(?:^|\/)[^./]+)$/i }],
    ['guard', { kind: 'condition', in: /\.swift$/i }],
    ['unless', { kind: 'condition', in: /\.rb$/i }],
    ['until', { kind: 'condition', in: /(?:\.(?:rb|sh)|(?:^|\/)[^./]+)$/i }],
    ['switch', { kind: 'choice', in: ANY_PATH }],
    ['match', { kind: 'choice', in: /\.(?:rs|py|scala|php)$/i }],
    ['when', { kind: 'choice', in: /\.kts?$/i }],
    ['select', { kind: 'choice', in: /\.go$/i }],
    ['case', { kind: 'choice', in: /(?:\.(?:rb|sh)|(?:^|\/)[^./]+)$/i }],
    ['catch', { kind: 'failure', in: ANY_PATH }],
    ['except', { kind: 'failure', in: /\.py$/i }],
    ['rescue', { kind: 'failure', in: /\.rb$/i }],
  ])
/** Languages that write a condition without brackets around it. */
const BARE_CONDITION_PATH = /(?:\.(?:swift|rs|go|py|rb|sh)|(?:^|\/)[^./]+)$/i
/** Languages whose blocks open with no brace, so the next one belongs to something else. */
const NO_BRACE_PATH = /(?:\.(?:py|rb|sh)|(?:^|\/)[^./]+)$/i
/** Languages with `condition ? one : other`, beside those of {@link JAVASCRIPT_PATH}. */
const EITHER_PATH = /\.(?:java|cs|c|cc|cpp|h|hpp|php|swift)$/i
/** The most tokens that are read on for the brace behind a condition, and back for the start of an expression, so a long line is read once. */
const SEARCH_MAX_TOKENS = 100
/** What joins the parts of a condition. */
const PART_SIGN = /&&|\|\||\band\b|\bor\b/

/** The brace that opens behind a condition without brackets. Called by {@link endTokenOf}. @returns Its token; the word itself where none stands near. */
function braceBehind({ text, tokens }: TokenizedSource, index: number): number {
  const near = tokens.parents.slice(index + 1, index + SEARCH_MAX_TOKENS)
  const found = near.findIndex(
    (parent, at) =>
      parent === tokens.parents[index] &&
      tokenTextOf(text, tokens, index + 1 + at) === '{',
  )
  return found === -1 ? index : index + 1 + found
}

/** The bracket a token pairs with, or the token itself. Called by {@link endTokenOf}. */
const pairOr = (
  { tokens }: TokenizedSource,
  index: number,
  otherwise: number,
): number => Math.max(otherwise, tokens.pairs[index] ?? -1)

/** The token a condition ends with: the bracket behind it, or the brace that opens behind one without brackets. Called by {@link endTokenOf}. */
const conditionEndOf = (source: TokenizedSource, index: number): number =>
  tokenTextOf(source.text, source.tokens, index + 1) === '('
    ? pairOr(source, index + 1, index)
    : braceBehind(source, index)

/** The token a decision ends with: the end of its condition, or for a choice the brace behind its cases; the word itself in a language without braces. Called by {@link decisionAt}. */
function endTokenOf(
  source: TokenizedSource,
  index: number,
  kind: DecisionKind,
  path: string,
): number {
  if (NO_BRACE_PATH.test(path)) return index
  if (kind === 'choice')
    return pairOr(source, braceBehind(source, index), index)
  return kind === 'condition' ? conditionEndOf(source, index) : index
}

/** What stands behind a word that is a name: of a field, a parameter or a value that is set. */
const BEHIND_A_NAME: ReadonlySet<string> = new Set([':', '=', ','])

/** Whether a deciding word that stands behind no dot decides here: a call or a condition follows, not what a name is followed by. Called by {@link isDecidingWord}. */
const beginsDecision = (
  behind: string,
  kind: DecisionKind,
  path: string,
): boolean =>
  behind === '(' ||
  (!BEHIND_A_NAME.has(behind) &&
    (kind === 'failure' || BARE_CONDITION_PATH.test(path)))

/** Whether a word of {@link DECIDING_WORDS} decides here, and is no name of a member, a field or a call. Called by {@link decidingKindOf}. */
function isDecidingWord(
  { text, tokens }: TokenizedSource,
  index: number,
  kind: DecisionKind,
  path: string,
): boolean {
  const behind = tokenTextOf(text, tokens, index + 1)
  // `promise.catch(` handles a failure; every other word behind a dot names a member.
  if (tokenTextOf(text, tokens, index - 1) === '.')
    return kind === 'failure' && behind === '('
  return beginsDecision(behind, kind, path)
}

/** What begins the expression a question mark stands in. */
const EXPRESSION_START: ReadonlySet<string> = new Set([';', '='])

/** Whether a question mark asks a type (`T extends string ? …`). Called by {@link isEither}. */
function asksAType({ text, tokens }: TokenizedSource, index: number): boolean {
  const first = Math.max(tokens.parents[index]!, index - SEARCH_MAX_TOKENS, 0)
  for (let at = index - 1; at >= first; at--) {
    const word = tokenTextOf(text, tokens, at)
    if (word === 'extends') return true
    if (EXPRESSION_START.has(word)) return false
  }
  return false
}

/** Whether a question mark chooses between two values: white space stands behind it, it is not one of the two of `a ?? b`, and it asks no type. Called by {@link kindAt}. */
function isEither(
  source: TokenizedSource,
  index: number,
  path: string,
): boolean {
  const { text, tokens } = source
  const start = tokens.starts[index]!
  return (
    (JAVASCRIPT_PATH.test(path) || EITHER_PATH.test(path)) &&
    /^[^?]\?\s/.test(text.slice(Math.max(0, start - 1), start + 2)) &&
    !asksAType(source, index)
  )
}

/** The kind of decision a word begins here, if it does. Called by {@link kindAt}. */
function decidingKindOf(
  source: TokenizedSource,
  index: number,
  word: string,
  path: string,
): DecisionKind | undefined {
  const deciding = DECIDING_WORDS.get(word)
  if (!deciding?.in.test(path)) return undefined
  return isDecidingWord(source, index, deciding.kind, path)
    ? deciding.kind
    : undefined
}

/** What a token decides, if it does. Called by {@link decisionAt}. */
function kindAt(
  source: TokenizedSource,
  index: number,
  path: string,
): DecisionKind | undefined {
  const word = tokenTextOf(source.text, source.tokens, index)
  if (word === '?') return isEither(source, index, path) ? 'either' : undefined
  if (source.tokens.kinds[index] !== 'word') return undefined
  return decidingKindOf(source, index, word, path)
}

/** The text of a condition: to its end, or to the end of its line where nothing shows one. Called by {@link decisionAt}. */
function conditionTextOf(
  { text, tokens }: TokenizedSource,
  index: number,
  end: number,
): string {
  const start = tokens.starts[index]!
  if (end > index) return text.slice(start, tokens.ends[end])
  return text.slice(start).split('\n', 1)[0]!
}

/** The decision that begins at a token, if one does. Called by {@link sourceDecisionsOf}. */
function decisionAt(
  source: TokenizedSource,
  index: number,
  path: string,
): SourceDecision[] {
  const kind = kindAt(source, index, path)
  if (!kind) return []
  const end = endTokenOf(source, index, kind, path)
  return [
    {
      line: lineOfToken(source, index),
      endLine: lineOfToken(source, end),
      kind,
      hasParts:
        kind === 'condition' &&
        PART_SIGN.test(conditionTextOf(source, index, end)),
    },
  ]
}

/**
 * Finds the places where a source decides what happens next: its conditions with all their lines, its choices among cases, and the failures it catches.
 *
 * Why: a chat that writes a page from a list of first lines leaves out the condition in the middle of a function; the publisher's second look names these places, so the chat reads them in the source.
 * How: with the tokens of the source, so a word in a text or a comment decides nothing. It names where to look and never says what a condition means.
 * Called by {@link readFigureSource} when the second look asks for it.
 *
 * @param source - The source with its tokens.
 * @param path - Its path, whose extension names the language.
 * @returns The places in the order of the source.
 * @example
 * sourceDecisionsOf(tokenized(['if (a && b) run()']), 'src/a.ts')
 * // => [{ line: 1, endLine: 1, kind: 'condition', hasParts: true }]
 */
export function sourceDecisionsOf(
  source: TokenizedSource,
  path: string,
): SourceDecision[] {
  return source.tokens.kinds.flatMap((_kind, index) =>
    decisionAt(source, index, path),
  )
}
