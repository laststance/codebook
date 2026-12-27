import type { OneBasedColumn, OneBasedLine } from '../domainTypes'
import type { TokenizedSource } from '../utils/functionBodiesOf'
import { tokenFrom } from '../utils/sourcePlaces'
import { tokenTextOf } from '../utils/sourceTokens'

/** A place of a source, both counted from 1. */
export type SourcePlace = { line: OneBasedLine; column: OneBasedColumn }
/** The token that begins at a place, and the braces around it, outermost first; each by its token. */
type Surroundings = { token: number; braces: readonly number[] }

/** The words of JavaScript that declare the name behind them for their block, `catch` through its bracket; `var` declares it for the function. */
const DECLARING_WORDS: ReadonlySet<string> = new Set(
  'const let using function class enum catch'.split(' '),
)
/** What stands before a name inside a pattern: `const { id, at: [first, ...rest] } = row`. */
const PATTERN_SIGNS: ReadonlySet<string> = new Set([...'({[,:.'])

/** Lists the braces a token stands in, outermost first; `undefined` when one of them has no partner. Called by {@link surroundingsOf}. @example bracesAround(source, 14) // => [5, 11] in the body of a loop */
function bracesAround(
  { text, tokens }: TokenizedSource,
  token: number,
): number[] | undefined {
  const braces: number[] = []
  for (
    let holder = tokens.parents[token]!;
    holder !== -1;
    holder = tokens.parents[holder]!
  ) {
    if (tokenTextOf(text, tokens, holder) !== '{') continue
    if (tokens.pairs[holder] === -1) return undefined
    braces.unshift(holder)
  }
  return braces
}
/**
 * Finds what stands at a place and around it. Called by {@link isBoundAroundBoth} and {@link isInOneFunction}.
 * @returns `undefined` where the text does not tell: no code stands there, the place lies in a text, or a brace around it has no partner.
 * @example surroundingsOf(source, { line: 4, column: 5 })?.braces.length // => 2 in the body of a loop
 */
export function surroundingsOf(
  source: TokenizedSource,
  { line, column }: SourcePlace,
): Surroundings | undefined {
  const { tokens, lineStarts } = source
  const lineStart = lineStarts[line - 1]
  if (lineStart === undefined) return undefined
  const place = lineStart + column - 1
  const token = tokenFrom(tokens.starts, place)
  const start = tokens.starts[token]
  if (start === undefined) return undefined
  // A debugger that tells no column stands at the line's begin, and behind a `}` there a statement of the block outside can follow.
  if (start > place && tokens.kinds[token] === 'close') return undefined
  const isInText =
    tokens.kinds[token - 1] === 'opaque' && tokens.ends[token - 1]! > place
  const braces = isInText ? undefined : bracesAround(source, token)
  return braces && { token, braces }
}

/** Says whether a name behind a comma goes on a list of declarations: `let first = 1, second = 2`. Called by {@link declaringHolderOf}. @example goesOnDeclaring(source, 7) // => true */
function goesOnDeclaring(
  { text, tokens }: TokenizedSource,
  name: number,
): boolean {
  const holder = tokens.parents[name]!
  for (let index = name - 1; index > holder; index--) {
    if (tokens.parents[index] !== holder) continue
    if (tokens.kinds[index] === 'semicolon') return false
    if (DECLARING_WORDS.has(tokenTextOf(text, tokens, index))) return true
  }
  return false
}
/**
 * Finds the bracket that holds the declaration of a name: the brace of the block, or the bracket of the head of a loop or a `catch`. In doubt a name is a declared one.
 * Called by {@link declaringHoldersOf}.
 * @returns `undefined` for a name that is read or set; `-1` for a declaration that stands in no bracket.
 * @example declaringHolderOf(source, 14) // => 9, the brace before `const { total } = order`
 */
function declaringHolderOf(
  source: TokenizedSource,
  name: number,
): number | undefined {
  const { text, tokens } = source
  for (let index = name; index !== -1; index = tokens.parents[index]!) {
    const before = tokenTextOf(text, tokens, index - 1)
    // The bracket of a `catch` holds the name itself.
    if (before === 'catch') return index
    const isDeclared =
      DECLARING_WORDS.has(before) ||
      (before === ',' && goesOnDeclaring(source, index))
    if (isDeclared) return tokens.parents[index]
    // Behind any other sign a value is read: `= total`, `wait(total)`.
    if (!PATTERN_SIGNS.has(before)) return undefined
  }
  return undefined
}
/** Lists the brackets between two tokens that hold a declaration of a name. Called by {@link isBoundAroundBoth}. @example declaringHoldersOf(source, 'i', 0, 90) // => Set { 12, 40 } for two loops with `let i` */
function declaringHoldersOf(
  source: TokenizedSource,
  name: string,
  from: number,
  to: number,
): Set<number> {
  const holders = new Set<number>()
  for (let index = from; index < to; index++) {
    if (tokenTextOf(source.text, source.tokens, index) !== name) continue
    const holder = declaringHolderOf(source, index)
    if (holder !== undefined) holders.add(holder)
  }
  return holders
}
/** Says whether the code of a source holds a name at all: a built file can name a variable otherwise than its source does. Called by {@link isBoundAroundBoth}. @example holdsName(source, 'total') // => true */
const holdsName = ({ text, tokens }: TokenizedSource, name: string): boolean =>
  tokens.kinds.some((_kind, index) => tokenTextOf(text, tokens, index) === name)

/**
 * Says whether the text of a source proves that a name is bound around both of two places, and not in a block that holds one of them alone.
 *
 * Why: a debugger names a block by its function alone, so the bodies of two loops look alike in a recording; its source tells them apart. The answer is no wherever the text does not show it.
 * Called by {@link createVariableCheck} for two stops of one function.
 *
 * @param source - The text both stops ran in, with its tokens; none of them is a comment.
 * @param places - The two places, in any order.
 * @param name - The variable as the source writes it.
 * @param known - `isSameScope` when the recording shows the variable in a scope of the same depth and name at both, so that no block between hides it; `isJavaScript` when the declarations of the text can be read.
 * @returns
 * - `true` when both places stand in the same blocks, or when none of the blocks around one of them alone declares the name
 * - `false` otherwise
 * @example isBoundAroundBoth(source, [{ line: 4, column: 5 }, { line: 9, column: 5 }], 'i', { isSameScope: true, isJavaScript: true }) // => true for two lines of one loop body
 */
export function isBoundAroundBoth(
  source: TokenizedSource,
  places: readonly [SourcePlace, SourcePlace],
  name: string,
  known: { isSameScope: boolean; isJavaScript: boolean },
): boolean {
  const one = surroundingsOf(source, places[0])
  const other = surroundingsOf(source, places[1])
  if (!one || !other) return false
  const parting = one.braces.findIndex(
    (brace, index) => brace !== other.braces[index],
  )
  const shared = parting === -1 ? one.braces.length : parting
  const { text, tokens } = source
  const around = one.braces[shared - 1]
  const holders = declaringHoldersOf(
    source,
    name,
    (around ?? -1) + 1,
    around === undefined ? tokens.kinds.length : tokens.pairs[around]!,
  )
  const last = Math.max(one.token, other.token)
  // A loop without braces is a block that no brace shows: `for (let i = 0; i < 2; i++) wait(i)`.
  const isBareLoop = (holder: number): boolean =>
    holder < last &&
    tokenTextOf(text, tokens, holder) === '(' &&
    tokenTextOf(text, tokens, tokens.pairs[holder]! + 1) !== '{'
  if ([...holders].some(isBareLoop)) return false
  const isInside =
    shared === one.braces.length || shared === other.braces.length
  if (known.isSameScope && isInside) return true
  // A block declares a name inside its braces or in the bracket right before them.
  const isDeclaredApart = [one, other].some(({ braces }) =>
    braces
      .slice(shared)
      .some(
        (brace) =>
          holders.has(brace) || holders.has(tokens.pairs[brace - 1] ?? -1),
      ),
  )
  return known.isJavaScript && !isDeclaredApart && holdsName(source, name)
}
