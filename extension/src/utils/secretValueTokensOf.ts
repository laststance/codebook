import type { MaskedSource, TextRange } from './maskedSource'
import type { ValueStart } from './secretValueStartOf'
import { skipBlanks } from './skipBlanks'
import { lineAt, tokenFrom } from './sourcePlaces'
import { tokenTextOf } from './sourceTokens'

/** A value of a name in code: its tokens from the first to the one before `end`. */
export type ValueTokens = { first: number; end: number }

/** Signs and words that carry an expression over the end of a line, when they stand last on it or first on the next. */
const CARRYING_SIGN = /^(?:[.?:&|+\-*/%^<>\\=]|=>)$/
const CARRYING_LAST_WORD =
  /^(?:and|as|await|by|else|extends|in|instanceof|is|new|not|of|or|return|satisfies|then|typeof|void|yield)$/
const CARRYING_FIRST_WORD =
  /^(?:and|as|by|catch|else|in|instanceof|is|or|orelse|satisfies|then)$/

/** Counts the blanks a line begins with, for the line that holds a place. Called by {@link goesOnOverLine}. @example indentationAt(source, 4) // => 2 for `a`, `  b` */
function indentationAt(
  { text, lineStarts }: MaskedSource,
  place: number,
): number {
  const start = lineStarts[lineAt(lineStarts, place)]!
  return skipBlanks(text, start) - start
}

/** Tells whether a value goes on with the token that begins a new line: it is indented deeper than the name's line, or an operator stands on either side of the line's end. What is unclear goes on. Called by {@link expressionEndOf}. */
function goesOnOverLine(
  source: MaskedSource,
  last: number,
  next: number,
  nameStart: number,
): boolean {
  const { text, tokens, isPython } = source
  const isDeeper =
    indentationAt(source, tokens.starts[next]!) >
    indentationAt(source, nameStart)
  if (isDeeper) return true
  const lastText = tokenTextOf(text, tokens, last)
  const nextText = tokenTextOf(text, tokens, next)
  if (CARRYING_SIGN.test(lastText) || CARRYING_LAST_WORD.test(lastText))
    return true
  // In Python a line goes on only inside brackets, after a backslash or after an operator.
  if (isPython) return false
  return (
    CARRYING_SIGN.test(nextText) ||
    CARRYING_FIRST_WORD.test(nextText) ||
    /^[([`]/.test(nextText)
  )
}

/** Tells whether a token opens a list of types (`<` right after a name) or closes one (`>`, but not that of an arrow). A comparison written without blanks opens one too, and its value then ends later, never earlier. Called by {@link expressionEndOf} and by {@link codeSecretRangesOf} for the function handed to a call. @example typeListStepAt(source, 1) // => 1 for `Record<string, string>` */
export function typeListStepAt(
  { text, tokens }: MaskedSource,
  index: number,
): -1 | 0 | 1 {
  if (tokens.kinds[index] !== 'sign') return 0
  const start = tokens.starts[index]!
  const before = text[start - 1] ?? ''
  if (text[start] === '<' && /[\w$]/.test(before)) return 1
  return tokens.ends[index] === start + 1 &&
    text[start] === '>' &&
    before !== '-'
    ? -1
    : 0
}

/** How far {@link expressionEndOf} has read an expression. */
type ExpressionWalk = {
  first: number
  /** The place after the last token that belongs to the expression. */
  end: number
  /** The token that is looked at. */
  index: number
  nameStart: number
  /** Whether a comma goes on with the expression: between several values, or in a list of types. */
  isList: boolean
}

/** Tells whether an expression ends before the token that is looked at. Called by {@link expressionEndOf}. */
function endsBefore(source: MaskedSource, walk: ExpressionWalk): boolean {
  const { kinds, starts, ends } = source.tokens
  const { first, end, index, nameStart, isList } = walk
  const kind = kinds[index]
  if (kind === 'close' || kind === 'semicolon') return true
  if (kind === 'comma' && !isList) return true
  // A comment decides nothing: what follows it does.
  if (kind === 'comment' || end === first) return false
  const beginsLine = source.text
    .slice(ends[end - 1], starts[index])
    .includes('\n')
  return beginsLine && !goesOnOverLine(source, end - 1, index, nameStart)
}

/**
 * Finds the end of the expression that begins at a token: the separator or closing bracket after it outside its own brackets, or the end of its last line. A bracket that never closes takes the rest of the source with it.
 * Called by {@link secretValueTokensOf}.
 * @returns The place after the expression's last token in the token list.
 */
function expressionEndOf(
  source: MaskedSource,
  first: number,
  nameStart: number,
  isTuple: boolean,
): number {
  const { kinds, pairs } = source.tokens
  const walk = { first, end: first, index: first, nameStart, isList: isTuple }
  // How many type lists are open: a comma in `Record<string, string>` ends no value.
  let typeLists = 0
  while (walk.index < kinds.length && !endsBefore(source, walk)) {
    source.walk.left -= 1
    // A source that was walked too often is hidden from here on, as one that cannot be read.
    if (source.walk.left < 0) return kinds.length
    const { index } = walk
    const isOpening = kinds[index] === 'open'
    if (isOpening && pairs[index] === -1) return kinds.length
    typeLists = Math.max(0, typeLists + typeListStepAt(source, index))
    walk.isList = isTuple || typeLists > 0
    walk.index = (isOpening ? pairs[index]! : index) + 1
    // A comment after the last token belongs to the value only when the value goes on behind it.
    if (kinds[index] !== 'comment') walk.end = walk.index
  }
  return walk.end
}

/** Finds the end of an attribute's value, which is one text, one word or one pair of braces, unless an operator goes on with it. Called by {@link secretValueTokensOf}. @returns `undefined` for a value that is no attribute's. */
function attributeEndOf(
  { text, tokens, hasMarkup }: MaskedSource,
  first: number,
): number | undefined {
  const { kinds, starts, pairs } = tokens
  if (!hasMarkup || first >= kinds.length) return undefined
  const end = kinds[first] === 'open' ? pairs[first]! + 1 : first + 1
  // An opening bracket without its pair is no attribute.
  if (end === 0) return undefined
  const next = text[starts[end] ?? text.length] ?? ''
  return /[+|?&.([]/.test(next) ? undefined : end
}

/**
 * Finds the tokens of a value written in code: one text, word or pair of braces for an attribute, else the whole expression.
 * Called by {@link maskSecretSourceValues} for each name of a secret in code.
 * @param source - The source.
 * @param name - The name.
 * @param value - Where its value begins.
 * @returns The value's tokens; none (`end` at `first`) when nothing stands there.
 * @example secretValueTokensOf(source, { start: 0, end: 5 }, { start: 7, sign: 'equals', isTuple: false }) // => { first: 2, end: 5 }
 */
export function secretValueTokensOf(
  source: MaskedSource,
  name: TextRange,
  value: ValueStart,
): ValueTokens {
  const first = tokenFrom(source.tokens.starts, value.start)
  const attributeEnd =
    value.sign === 'attached' ? attributeEndOf(source, first) : undefined
  return {
    first,
    end:
      attributeEnd ?? expressionEndOf(source, first, name.start, value.isTuple),
  }
}
