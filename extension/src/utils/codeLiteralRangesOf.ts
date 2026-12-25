import type { MaskedSource, TextRange } from './maskedSource'
import { opensBlock } from './opensBlock'
import { lineAt, tokenFrom } from './sourcePlaces'
import { tokenTextOf } from './sourceTokens'

/** Signs that carry a statement over the end of a line when they stand last on it. */
const CARRIES_ON_LAST = /^(?:[=+\-|&^%.?\\]|=>)$/
const CARRYING_WORD =
  /^(?:and|as|await|extends|in|instanceof|is|new|not|of|or|return|satisfies|throw|typeof|void|yield)$/
/** Signs that go on with the statement of the line before when they stand first on a line. */
const CARRIES_ON_FIRST = /^[=+\-|&.?:]$/
/** Letters right before a quote that belong to the text: `b"…"`, and words a compressed script writes against it. */
const TEXT_PREFIX =
  /(?<![\w$])(?:[rRbBuUfFcCL]{1,2}|u8|return|case|in|of|typeof|else|throw|await|yield|import|from|default|void|and|or|not|if|elif)$/

/** The search in one source. */
type LiteralSearch = {
  source: MaskedSource
  /** The names of secrets, in order. */
  names: readonly TextRange[]
  nameStarts: readonly number[]
  ranges: TextRange[]
  /** Lines and brackets that were looked at, so none is looked at twice. */
  knownLines: Set<number>
  knownBrackets: Set<number>
}

/** Gives where a line begins and ends. Called by {@link hideLine}. @example lineRangeOf(source, 0) // => { start: 0, end: 12 } */
function lineRangeOf(
  { text, lineStarts }: MaskedSource,
  line: number,
): TextRange {
  const next = lineStarts[line + 1]
  return {
    start: lineStarts[line]!,
    end: next === undefined ? text.length : next - 1,
  }
}

/** Counts the names of secrets between two places. Called by {@link isNameItself}. */
function namesBetween(
  { nameStarts }: LiteralSearch,
  { start, end }: TextRange,
): number {
  return tokenFrom(nameStarts, end) - tokenFrom(nameStarts, start)
}

/** Tells whether a text in quotes is a key, by what stands beside it: `{ 'x-token': … }`, `headers['x-token']`, `case 'token':`. The only element of a list (`['x-token']`) is none. Called by {@link isNameItself}. */
function isKeyToken({ text, tokens }: MaskedSource, index: number): boolean {
  const before = tokenTextOf(text, tokens, index - 1)
  const after = tokenTextOf(text, tokens, index + 1)
  if (after === ':') return /^(?:|[{,]|case)$/.test(before)
  const isAccess =
    tokens.kinds[index - 2] === 'word' || tokens.kinds[index - 2] === 'close'
  return after === ']' && before === '[' && isAccess
}

/** Tells whether a text in quotes is the name of the secret and no value: it holds the name alone, and is a key or the only name on its line. Called by {@link hideToken}. */
function isNameItself(search: LiteralSearch, index: number): boolean {
  const { source, names, nameStarts } = search
  const { tokens } = source
  const start = tokens.starts[index]!
  const end = tokens.ends[index]!
  const name = names[tokenFrom(nameStarts, start)]
  if (!name || name.start !== start + 1 || name.end !== end - 1) return false
  if (isKeyToken(source, index)) return true
  const line = lineRangeOf(source, lineAt(source.lineStarts, start))
  return namesBetween(search, line) === 1
}

/** Hides what a comment writes as values on one line: numbers, and everything from the first quote on, since nothing there says where a text ends. An apostrophe inside a word is no quote. Called by {@link hideComment} and {@link hideHeldPart}. */
function hideWriting(
  { source: { text }, ranges }: LiteralSearch,
  { start, end }: TextRange,
): void {
  const part = text.slice(start, end)
  const quote = part.search(/["`“]|(?<!\w)'|'(?!\w)/)
  if (quote >= 0) ranges.push({ start: start + quote, end })
  for (const { index, 0: number } of part.matchAll(/(?<!\w)\d[\w.,:]*/g))
    ranges.push({ start: start + index, end: start + index + number.length })
}

/** Hides what a comment writes as values, line by line. Called by {@link hideToken}. */
function hideComment(search: LiteralSearch, { start, end }: TextRange): void {
  const { lineStarts } = search.source
  const lastLine = lineAt(lineStarts, end)
  for (let line = lineAt(lineStarts, start); line <= lastLine; line++) {
    const range = lineRangeOf(search.source, line)
    hideWriting(search, {
      start: Math.max(start, range.start),
      end: Math.min(end, range.end),
    })
  }
}

/** Tells whether the quote a text begins with may be the end of another one or an apostrophe, so where texts begin and end on this line is not certain. Called by {@link hideToken}. */
function isDoubtfulText(text: string, start: number): boolean {
  return (
    /["']/.test(text[start]!) &&
    /\w/.test(text[start - 1] ?? '') &&
    !TEXT_PREFIX.test(text.slice(Math.max(0, start - 8), start))
  )
}

/** Tells whether a quote that opens no text is the sign of a Rust lifetime. Called by {@link hideToken}. */
const isLifetime = (text: string, at: number): boolean =>
  /^'[A-Za-z_]\w*(?!')/.test(text.slice(at, at + 40))

/** Hides a token when it is a literal, up to the end of the line when it is not certain where it ends; of a comment the values it writes. Called by {@link hideLine} and {@link hideInBracket}. */
function hideToken(search: LiteralSearch, index: number): void {
  const { source, ranges } = search
  const { text, tokens, lineStarts } = source
  const kind = tokens.kinds[index]!
  const start = tokens.starts[index]!
  const end = tokens.ends[index]!
  if (kind === 'number') ranges.push({ start, end })
  if (kind === 'comment') hideComment(search, { start, end })
  if (kind !== 'opaque') return
  const lineEnd = lineRangeOf(source, lineAt(lineStarts, start)).end
  // A sign of one character is a literal only as a quote that never closes.
  if (end - start === 1) {
    if (/["'`]/.test(text[start]!) && !isLifetime(text, start))
      ranges.push({ start, end: lineEnd })
    return
  }
  if (isDoubtfulText(text, start))
    ranges.push({ start, end: Math.max(end, lineEnd) })
  else if (!isNameItself(search, index)) ranges.push({ start, end })
}

/** Hides every literal between a bracket and the one that closes it, except in blocks of statements, whose lines are judged by themselves. A bracket that never closes hides the rest of the source. Called by {@link hideLine}. */
function hideInBracket(search: LiteralSearch, open: number): void {
  const { source, ranges, knownBrackets } = search
  const { text, tokens } = source
  const close = tokens.pairs[open]!
  if (close === -1) {
    ranges.push({ start: tokens.starts[open]!, end: text.length })
    return
  }
  for (let index = open; index < close; index++) {
    if (tokens.kinds[index] !== 'open') {
      hideToken(search, index)
      continue
    }
    const isDone = knownBrackets.has(index) || opensBlock(source, index)
    knownBrackets.add(index)
    if (isDone && tokens.pairs[index] !== -1) index = tokens.pairs[index]!
  }
}

/** Tells whether the statement of a line goes on with the next token, so the values on that line belong to it. Called by {@link nextLineOf}. */
function goesOn(
  { text, tokens, isPython }: MaskedSource,
  first: number,
  last: number,
): boolean {
  if (last < first || last + 1 >= tokens.kinds.length) return false
  const lastText = tokenTextOf(text, tokens, last)
  if (CARRIES_ON_LAST.test(lastText) || CARRYING_WORD.test(lastText))
    return true
  // `apiKey:` leads to its value; `case token:` and a head of Python end with it.
  const isLabel =
    isPython || /^(?:case|default)$/.test(tokenTextOf(text, tokens, first))
  if (lastText === ':' && !isLabel) return true
  return CARRIES_ON_FIRST.test(tokenTextOf(text, tokens, last + 1))
}

/** Hides the part of a line that a text or a comment from a line above holds. Called by {@link hideLine}. */
function hideHeldPart(
  search: LiteralSearch,
  holder: number,
  line: TextRange,
): void {
  const { tokens } = search.source
  const end = Math.min(tokens.ends[holder] ?? 0, line.end)
  if (end <= line.start) return
  const part = { start: line.start, end }
  if (tokens.kinds[holder] === 'comment') hideWriting(search, part)
  else search.ranges.push(part)
}

/** Hides the words between two tags from the first quote on: an apostrophe there opens no text. Called by {@link hideLine}. */
function hideQuotedWords(
  { source, ranges }: LiteralSearch,
  line: TextRange,
): void {
  if (!source.hasMarkup) return
  const { text, written, writtenStarts } = source
  for (
    let index = Math.max(0, tokenFrom(writtenStarts, line.start) - 1);
    index < written.length && writtenStarts[index]! < line.end;
    index++
  ) {
    const from = Math.max(written[index]!.start, line.start)
    const to = Math.min(written[index]!.end, line.end)
    // A text in quotes begins with its quote and is a token of its own; words that hold a quote are in doubt.
    const quote = from < to ? text.slice(from, to).search(/["'`]/) : -1
    if (quote > 0) ranges.push({ start: from + quote, end: line.end })
  }
}

/** Finds the line a statement goes on with after one line. Called by {@link codeLiteralRangesOf}. @returns `undefined` when the statement ends there. */
function nextLineOf(
  source: MaskedSource,
  first: number,
  last: number,
): number | undefined {
  const { tokens, lineStarts } = source
  let end = last
  while (end >= first && tokens.kinds[end] === 'comment') end--
  return goesOn(source, first, end)
    ? lineAt(lineStarts, tokens.starts[end + 1]!)
    : undefined
}

/** Hides the literals of one line and of every bracket that opens on it and goes on. Called by {@link codeLiteralRangesOf}. @returns The line its statement goes on with, if it does. */
function hideLine(search: LiteralSearch, line: number): number | undefined {
  const { source, knownBrackets } = search
  const { tokens } = source
  const range = lineRangeOf(source, line)
  const first = tokenFrom(tokens.starts, range.start)
  const last = tokenFrom(tokens.starts, range.end) - 1
  hideHeldPart(search, first - 1, range)
  hideQuotedWords(search, range)
  for (let index = first; index <= last; index++) {
    hideToken(search, index)
    const close = tokens.kinds[index] === 'open' ? tokens.pairs[index]! : index
    const isOver = close !== -1 && close <= last
    if (isOver || knownBrackets.has(index)) continue
    if (!opensBlock(source, index)) hideInBracket(search, index)
  }
  return nextLineOf(source, first, last)
}

/**
 * Lists what the line rule hides of code: on a line that names a secret every literal, wherever the name and the literal stand, and every literal of a text, a bracket or a statement that begins on such a line and goes on.
 *
 * Why by the line and not by the value: which literal a name is given to can be written in more ways than a search can know, and a line holds nearly all of them.
 * Called by {@link maskSecretSourceValues} for every language that is code.
 *
 * @param source - The source.
 * @param names - The names of secrets in it, in order.
 * @returns The ranges, which can overlap. A text that is the name itself stays.
 * @example codeLiteralRangesOf(source, names) // => the range of `'x'` for `login(token, 'x')`
 */
export function codeLiteralRangesOf(
  source: MaskedSource,
  names: readonly TextRange[],
): TextRange[] {
  const search: LiteralSearch = {
    source,
    names,
    nameStarts: names.map(({ start }) => start),
    ranges: [],
    knownLines: new Set(),
    knownBrackets: new Set(),
  }
  for (const { start } of names) {
    let line: number | undefined = lineAt(source.lineStarts, start)
    while (line !== undefined && !search.knownLines.has(line)) {
      search.knownLines.add(line)
      line = hideLine(search, line)
    }
  }
  return search.ranges
}
