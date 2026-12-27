import { isDeepStrictEqual } from 'node:util'

import type { SourcePlace } from '../domainTypes'
import type {
  functionBodiesOf,
  TokenizedSource,
} from '../utils/functionBodiesOf'
import { lineAt } from '../utils/sourcePlaces'
import { tokenTextOf } from '../utils/sourceTokens'

import { surroundingsOf } from './isBoundAroundBoth'

/** A source with what its braces open. */
export type ReadSource = TokenizedSource & {
  braces: ReturnType<typeof functionBodiesOf>
}

/** Says whether a statement ends behind a token of a block: its line ends there, and neither side goes on over it. Called by {@link endsPart}. @example endsStatement(source, 4) // => true where the next line begins with a name */
function endsStatement(
  { tokens, lineStarts }: TokenizedSource,
  last: number,
): boolean {
  const [line = 0, nextLine = 0] = [last, last + 1].map((token) =>
    lineAt(lineStarts, tokens.starts[token] ?? 0),
  )
  const goesOn = [last, last + 1].some((token) =>
    ['sign', 'comma'].includes(tokens.kinds[token] ?? ''),
  )
  return line < nextLine && !goesOn
}
/** Says whether an expression cannot go on over a token: a comma, a semicolon or, outside of brackets, the end of a statement. Called by {@link arrowBefore}. @example endsPart(source, 4, false) // => true for the comma in `run(a, b)` */
const endsPart = (
  source: TokenizedSource,
  token: number,
  isInBraces: boolean,
): boolean =>
  ['comma', 'semicolon'].includes(source.tokens.kinds[token]!) ||
  (isInBraces && endsStatement(source, token))
/** Finds the arrow of a function without braces that a token stands behind, in the same brackets and before the last comma or statement. Called by {@link plainArrowsAround}. @example arrowBefore(source, 9) // => 7 for the body of `(row) => row.id` */
function arrowBefore(
  source: TokenizedSource,
  token: number,
): number | undefined {
  const { text, tokens } = source
  const wordAt = (index: number): string => tokenTextOf(text, tokens, index)
  const holder = tokens.parents[token]!
  const first = holder + 1
  // The top of a file stands in no bracket, as if braces were around it.
  const isInBraces = ['', '{'].includes(wordAt(holder))
  let at = token
  while (at > first && !endsPart(source, at - 1, isInBraces)) {
    // Brackets that closed before are passed whole.
    const opener = tokens.pairs[at - 1]!
    at = opener === -1 ? at - 1 : Math.max(first, opener)
    // Behind an arrow with braces stands a body, which tells itself.
    if (wordAt(at) === '=>' && wordAt(at + 1) !== '{') return at
  }
  return undefined
}
/** Lists the functions without braces a token stands in, `(row) => row.id`, by their arrows: no brace tells them. Called by {@link isInOneFunction}. @example plainArrowsAround(source, 9) // => [7] */
function plainArrowsAround(source: TokenizedSource, token: number): number[] {
  const arrows: number[] = []
  for (let at = token; at !== -1; at = source.tokens.parents[at]!) {
    const arrow = arrowBefore(source, at)
    if (arrow !== undefined) arrows.push(arrow)
  }
  return arrows
}

/**
 * Says whether the text of a source proves that two places stand in one function, so that a local of one is a local of the other.
 *
 * Why: two functions of one name in one file have one name in the debugger, and scopes of the same names; only the executed text tells them apart. The answer is no wherever it does not show it.
 * Called by {@link createVariableCheck}.
 *
 * @param source - The text both stops ran in; none of its tokens is a comment.
 * @param places - The two places, in any order.
 * @returns
 * - `true` when only blocks, objects and types part them, and the same functions without braces stand around both
 * - `false` when the body of a function parts them, or a brace nobody can read
 * @example isInOneFunction(source, [{ line: 2, column: 3 }, { line: 9, column: 3 }]) // => false for the bodies of two `poll`
 */
export function isInOneFunction(
  source: ReadSource,
  places: readonly [SourcePlace, SourcePlace],
): boolean {
  const one = surroundingsOf(source, places[0])
  const other = surroundingsOf(source, places[1])
  if (!one || !other) return false
  const { bodies, unread } = source.braces
  const isParting = (brace: number): boolean =>
    bodies.has(brace) || unread.has(brace)
  const isApart =
    one.braces.some(
      (brace) => !other.braces.includes(brace) && isParting(brace),
    ) ||
    other.braces.some(
      (brace) => !one.braces.includes(brace) && isParting(brace),
    )
  return (
    !isApart &&
    isDeepStrictEqual(
      plainArrowsAround(source, one.token),
      plainArrowsAround(source, other.token),
    )
  )
}
