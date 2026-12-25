/** One comparison of a form field's live `value`, as an attribute selector on `value` wrote it. */
interface LiveValueTest {
  operator: string
  expected: string
  ignoresCase: boolean
  /** `true` for a test written inside `:not(…)`. */
  isNegated: boolean
}

/** One comma-separated part of a condition's selector: what `querySelectorAll` reads, and the value tests the page compares with the fields it finds. */
export interface LiveSelectorBranch {
  selector: string
  values: LiveValueTest[]
  /** `true` when `checked` or `selected` was rewritten to the control's live state in this part. */
  readsState: boolean
}

/** The inputs that have a checked state, for {@link liveStateSelector}. */
const CHECKABLE_INPUT = 'input:is([type=checkbox],[type=radio])'
/** One attribute selector such as `[value="Buy milk" i]`: its name, operator, double-quoted, single-quoted or bare text, and case flag. */
const ATTRIBUTE_SELECTOR =
  /^\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"'\]\\]+))\s*([iIsS])?\s*)?\]/
/** The start of a `:not(` pseudo-class. */
const NOT_OPENING = /^:not\(\s*/i
/** One CSS escape: a hex code point with its optional space, or one escaped character. */
const CSS_ESCAPE = /\\(?:([\da-f]{1,6})\s?|(.))/gi

/** An attribute selector read at one place of a selector. */
interface AttributeSelector {
  text: string
  name: string
  operator?: string
  expected: string
  ignoresCase: boolean
}

/**
 * Reads the attribute selector a text starts with.
 * Called by {@link livePropertySelector} at every `[`.
 * @param text - The rest of the selector, from the `[` on.
 * @returns The attribute selector; `undefined` for a form Codebook does not read (a namespace, an unclosed bracket).
 * @example attributeSelectorAt('[value="a"].x')?.expected // => 'a'
 */
function attributeSelectorAt(text: string): AttributeSelector | undefined {
  const match = ATTRIBUTE_SELECTOR.exec(text)
  if (!match) return undefined
  const [whole, name, operator, doubleQuoted, singleQuoted, bare, flag] = match
  const raw = doubleQuoted ?? singleQuoted ?? bare ?? ''
  return {
    text: whole,
    name: name!.toLowerCase(),
    ...(operator === undefined ? {} : { operator }),
    expected: raw.replace(CSS_ESCAPE, (_, hex?: string, character?: string) =>
      hex === undefined
        ? (character ?? '')
        : String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)),
    ),
    ignoresCase: flag?.toLowerCase() === 'i',
  }
}

/**
 * Rewrites an attribute selector on `checked` or `selected` so that a checkbox, radio button or option is judged by its live state; every other element, a text field included, keeps the attribute's own reading.
 * Called by {@link livePropertySelector}.
 * @param attribute - The attribute selector.
 * @returns The rewritten selector; the selector as it was written for another attribute or a text that names no state.
 * @example liveStateSelector({ text: '[checked]', name: 'checked', expected: '', ignoresCase: false }) // => ':is(input:is([type=checkbox],[type=radio]):checked,[checked]:not(input:is([type=checkbox],[type=radio])))'
 */
function liveStateSelector(attribute: AttributeSelector): string {
  const { name, operator, expected, text } = attribute
  if (name !== 'checked' && name !== 'selected') return text
  const element = name === 'checked' ? CHECKABLE_INPUT : 'option'
  const isExact = operator === undefined || operator === '='
  const isOn = ['', name, 'true'].includes(expected.toLowerCase())
  // Any other comparison (an operator such as ^=, a text such as "yes") has no certain live meaning.
  if (!isExact || (!isOn && expected.toLowerCase() !== 'false')) return text
  return `:is(${element}${isOn ? ':checked' : ':not(:checked)'},${text}:not(${element}))`
}

/**
 * Finds where a quoted string ends.
 * @param text - The selector.
 * @param start - The place of the opening quote.
 * @returns The place after the closing quote, or the text's end for an unclosed one.
 * @example quoteEnd('"a\\"b"c', 0) // => 6
 */
function quoteEnd(text: string, start: number): number {
  for (let at = start + 1; at < text.length; at++) {
    if (text[at] === '\\') at++
    else if (text[at] === text[start]) return at + 1
  }
  return text.length
}

/** A piece of a selector: its text, whether it lies inside parentheses, and the attribute selector it is. */
interface SelectorPiece {
  text: string
  depth: number
  attribute?: AttributeSelector
}

/**
 * Cuts a selector into its attribute selectors, quoted strings, escapes and single characters, each with its parenthesis depth.
 * Called by {@link livePropertySelector}.
 * @param selector - The declared selector.
 * @returns The pieces, whose texts joined give the selector.
 * @example selectorPieces('p[a]').map((piece) => piece.text) // => ['p', '[a]']
 */
function selectorPieces(selector: string): SelectorPiece[] {
  const pieces: SelectorPiece[] = []
  let depth = 0
  for (let at = 0; at < selector.length;) {
    const piece = pieceAt(selector, at)
    if (piece.text === ')') depth--
    pieces.push({ ...piece, depth })
    if (piece.text === '(') depth++
    at += piece.text.length
  }
  return pieces
}

/**
 * Reads the piece at one place of a selector, for {@link selectorPieces}.
 * @param selector - The declared selector.
 * @param at - The place.
 * @returns An attribute selector with what it says, a whole quoted string, an escape, or one character.
 * @example pieceAt('a[b]', 1).text // => '[b]'
 */
function pieceAt(selector: string, at: number): Omit<SelectorPiece, 'depth'> {
  const character = selector[at]!
  if (character === '[') {
    const attribute = attributeSelectorAt(selector.slice(at))
    if (attribute) return { text: attribute.text, attribute }
  }
  if (character === '"' || character === "'")
    return { text: selector.slice(at, quoteEnd(selector, at)) }
  return { text: selector.slice(at, at + (character === '\\' ? 2 : 1)) }
}

/** Says whether a piece ends a compound selector at the top level: white space or one of `>`, `+`, `~`. @example isCombinator({ text: '>', depth: 0 }) // => true */
function isCombinator(piece: SelectorPiece): boolean {
  return piece.depth === 0 && /^[\s>+~]$/.test(piece.text)
}

/**
 * Takes the comparisons of `value` out of the last compound of one selector part, the one that names the condition's own element.
 * Called by {@link livePropertySelector} for each comma-separated part.
 * @param pieces - The part's pieces, trimmed.
 * @returns The part's selector without those comparisons, and the comparisons.
 * @example branchOf(selectorPieces('form input[value="a"]')) // => { selector: 'form input', values: [{ operator: '=', expected: 'a', … }] }
 */
function branchOf(pieces: SelectorPiece[]): LiveSelectorBranch {
  const compoundStart = pieces.findLastIndex(isCombinator) + 1
  const kept = pieces.map((piece) =>
    piece.attribute ? liveStateSelector(piece.attribute) : piece.text,
  )
  const values: LiveValueTest[] = []
  const take = (attribute: AttributeSelector, isNegated: boolean): void => {
    values.push({
      operator: attribute.operator!,
      expected: attribute.expected,
      ignoresCase: attribute.ignoresCase,
      isNegated,
    })
  }
  for (let at = compoundStart; at < pieces.length; at++) {
    const { attribute, depth } = pieces[at]!
    // A bare [value] asks whether the attribute exists, which the live value does not answer.
    if (attribute?.name !== 'value' || attribute.operator === undefined)
      continue
    if (depth === 0) {
      take(attribute, false)
      kept[at] = ''
      continue
    }
    const notRange = depth === 1 ? soleNotRange(pieces, at) : undefined
    // A comparison inside :has(), :is() or a longer :not() is about another reading: it stays as written.
    if (!notRange) continue
    take(attribute, true)
    kept.fill('', notRange.start, notRange.end + 1)
  }
  const readsState = pieces.some(
    ({ attribute }) =>
      attribute !== undefined &&
      liveStateSelector(attribute) !== attribute.text,
  )
  const compound = kept.slice(compoundStart).join('')
  return {
    selector: `${kept.slice(0, compoundStart).join('')}${compound || '*'}`,
    values,
    readsState,
  }
}

/**
 * Finds the `:not(…)` that holds nothing but the attribute selector at a place.
 * Called by {@link branchOf}.
 * @param pieces - The selector part's pieces.
 * @param at - The place of the attribute selector, one parenthesis deep.
 * @returns The places of the first and last piece of the `:not(…)`; `undefined` when the parentheses hold more, or belong to another pseudo-class.
 * @example soleNotRange(selectorPieces(':not([value=""])'), 5) // => { start: 0, end: 6 }
 */
function soleNotRange(
  pieces: readonly SelectorPiece[],
  at: number,
): { start: number; end: number } | undefined {
  const isBlank = (piece?: SelectorPiece): boolean => piece?.text.trim() === ''
  let start = at - 1
  while (isBlank(pieces[start])) start--
  let end = at + 1
  while (isBlank(pieces[end])) end++
  start -= ':not'.length
  const opening = pieces
    .slice(Math.max(start, 0), at)
    .map((piece) => piece.text)
    .join('')
  return start >= 0 && pieces[end]?.text === ')' && NOT_OPENING.test(opening)
    ? { start, end }
    : undefined
}

/**
 * Splits a condition's selector so that a comparison of `value`, `checked` or `selected` is judged by the field's live state, not by the HTML attribute, which does not change when the learner or the app types, ticks or chooses.
 *
 * Why it exists: `input[value="Buy milk"]` never matches after the text was typed, so an `after` condition written that way could never hold and ended the run (Cycle 0204). `checked` and `selected` are rewritten wherever they stand; a comparison of `value` is taken out only where it describes the condition's own element, because CSS cannot ask for a live value. Called by {@link configuredDomExpression}.
 *
 * @param selector - The declared selector.
 * @returns
 * - `undefined` when the selector names no such state: the page reads it as written
 * - otherwise its comma-separated parts, each with the value comparisons the page makes itself
 * @example
 * livePropertySelector('#new[value="Buy milk"]') // => [{ selector: '#new', values: [{ operator: '=', expected: 'Buy milk', ignoresCase: false, isNegated: false }], readsState: false }]
 * livePropertySelector('li [checked]') // => [{ selector: 'li :is(input:is([type=checkbox],[type=radio]):checked,[checked]:not(input:is([type=checkbox],[type=radio])))', values: [], readsState: true }]
 * livePropertySelector('#new') // => undefined
 */
export function livePropertySelector(
  selector: string,
): LiveSelectorBranch[] | undefined {
  const parts: SelectorPiece[][] = [[]]
  for (const piece of selectorPieces(selector.trim())) {
    if (piece.depth === 0 && piece.text === ',') parts.push([])
    else parts.at(-1)!.push(piece)
  }
  const branches = parts.map((part) => branchOf(trimmedPieces(part)))
  return branches.some(({ values, readsState }) => readsState || values.length)
    ? branches
    : undefined
}

/** Drops the white space around a selector part, which would read as a combinator. @example trimmedPieces(selectorPieces(' p ')).length // => 1 */
function trimmedPieces(pieces: readonly SelectorPiece[]): SelectorPiece[] {
  const isText = (piece: SelectorPiece): boolean => piece.text.trim() !== ''
  return pieces.slice(
    Math.max(pieces.findIndex(isText), 0),
    pieces.findLastIndex(isText) + 1,
  )
}
