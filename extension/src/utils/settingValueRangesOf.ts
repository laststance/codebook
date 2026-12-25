import { literalsOfWriting } from './literalsOfWriting'
import type { TextRange } from './maskedSource'
import { lineAt, tokenFrom } from './sourcePlaces'
import type { TextRegion } from './textRegionsOf'

/** How a file of settings or commands writes a value. */
export type SettingForm = {
  /** Whether a value needs no quotes, so everything behind the first sign of a line is one. */
  hasBareValues: boolean
  /** Whether deeper lines belong to the key above them. */
  isIndented: boolean
  /** Whether a blank separates a name from its value, `$(` opens a command and a pipe goes on with it. */
  isShell: boolean
}

/** A file of settings or commands while its secrets are looked for. */
type SettingSource = {
  text: string
  form: SettingForm
  /** Its comments and texts, in order. */
  regions: readonly TextRegion[]
  regionStarts: readonly number[]
}

/** Where a value is read: a quote that is open, and how many brackets are. */
type ValueState = { quote: string; depth: number }

/** What can stand behind a name without telling anything: closing signs and the words that end the head of a block. */
const NOTHING_TOLD = /^[\s"'`)\]};,{([]*(?:then|do|in)?[\s{;]*$/
const HEREDOC = /(?<!<)<<(?!<)[-~]?\s*(["'\\]?)([A-Za-z_]\w*)\1/

/** Finds the end of the line a place stands on. Called by the parts of {@link settingValueRangesOf}. @example lineEndAfter('a\nb', 0) // => 1 */
function lineEndAfter(text: string, from: number): number {
  const end = text.indexOf('\n', from)
  return end === -1 ? text.length : end
}

/** Tells which quote opens at a place: one of three signs, or one of one sign that begins a word. An apostrophe inside a word opens none. Called by {@link stepOver}. */
function quoteAt(text: string, at: number, { isShell }: SettingForm): string {
  const sign = text[at]!
  if (!/["'`]/.test(sign)) return ''
  if (text.startsWith(sign.repeat(3), at) && !isShell) return sign.repeat(3)
  return isShell || !/\w/.test(text[at - 1] ?? '') ? sign : ''
}

/** Tells whether a brace opens a group of commands (`save() {`), whose lines are judged by themselves. Called by {@link bracketStepAt}. */
const opensCommands = (text: string, at: number): boolean =>
  text[at] === '{' &&
  /(?:^|[)\s;&|])$/.test(text.slice(Math.max(0, at - 1), at))

/** Tells whether a sign opens a bracket of a value, or closes one. In a shell only a list, a command and a variable are values. Called by {@link stepOver}. */
function bracketStepAt(
  text: string,
  at: number,
  { isShell }: SettingForm,
): -1 | 0 | 1 {
  const sign = text[at]!
  if (/[)\]}]/.test(sign)) return isShell && sign === ']' ? 0 : -1
  if (!/[([{]/.test(sign)) return 0
  if (!isShell) return 1
  return sign === '[' || opensCommands(text, at) ? 0 : 1
}

/** Reads one sign of a value. Called by {@link valueEndOf}. @returns The place after it. */
function stepOver(
  text: string,
  at: number,
  state: ValueState,
  form: SettingForm,
): number {
  const sign = text[at]!
  // A single quote of a shell knows no escape.
  if (sign === '\\' && !(form.isShell && state.quote === "'")) return at + 2
  if (state.quote) {
    if (!text.startsWith(state.quote, at)) return at + 1
    const { length } = state.quote
    state.quote = ''
    return at + length
  }
  const quote = quoteAt(text, at, form)
  if (quote) {
    state.quote = quote
    return at + quote.length
  }
  // What a comment writes opens nothing.
  if (sign === '#' && /\s/.test(text[at - 1] ?? ' '))
    return lineEndAfter(text, at)
  state.depth = Math.max(0, state.depth + bracketStepAt(text, at, form))
  return at + 1
}

/** Finds the end of a text between two marks (`<<EOF … EOF`) that begins on a line. Called by {@link valueEndOf}. @returns `undefined` when the line begins none; the end of the source when the second mark is missing. */
function heredocEndOf(text: string, line: TextRange): number | undefined {
  const mark = HEREDOC.exec(text.slice(line.start, line.end))?.[2]
  if (mark === undefined) return undefined
  const end = new RegExp(`\\n[ \\t]*${mark}[ \\t]*(?=\\n|$)`).exec(
    text.slice(line.end),
  )
  return end ? line.end + end.index + end[0].length : text.length
}

/** Decides at the end of a line whether a value goes on: in an open quote or bracket, behind a pipe, or in a text between two marks. Called by {@link valueEndOf}. @returns Where to read on, and whether the value ends there; `undefined` when it ended with the line. */
function goOnOverLine(
  text: string,
  line: TextRange,
  { quote, depth }: ValueState,
  { isShell }: SettingForm,
): { at: number; isOver: boolean } | undefined {
  const heredocEnd = isShell ? heredocEndOf(text, line) : undefined
  if (heredocEnd !== undefined) return { at: heredocEnd, isOver: depth === 0 }
  const lastSigns = text.slice(Math.max(line.start, line.end - 3), line.end)
  const isPiped = isShell && /[|&]\s*$/.test(lastSigns)
  return quote || depth || isPiped
    ? { at: line.end + 1, isOver: false }
    : undefined
}

/** Finds the end of a value: the end of its line, or of the quote, the bracket, the text between marks or the continued lines that begin on it. One that never closes goes to the end of the source. Called by {@link certainEndOf}. */
function valueEndOf(
  text: string,
  start: number,
  line: TextRange,
  form: SettingForm,
  quote: string,
): number {
  const state: ValueState = { quote, depth: 0 }
  let at = start
  let lineStart = Math.min(line.start, start)
  while (at < text.length) {
    if (text[at] !== '\n') {
      at = stepOver(text, at, state, form)
      continue
    }
    const next = goOnOverLine(text, { start: lineStart, end: at }, state, form)
    if (!next) return at
    if (next.isOver) return next.at
    at = next.at
    lineStart = at
  }
  return text.length
}

/** Counts the blanks a line begins with. Called by {@link nestedEndOf}. */
const indentationOfLine = (line: string): number =>
  line.length - line.trimStart().length

/** Goes on over the lines that belong to a key by their indentation: deeper ones, and the items of a list right below it. Called by {@link hiddenSettingOf}. */
function nestedEndOf(text: string, line: TextRange, end: number): number {
  const own = indentationOfLine(text.slice(line.start, line.end))
  let last = end
  for (
    let start = end + 1;
    start < text.length;
    start = lineEndAfter(text, start) + 1
  ) {
    const next = text.slice(start, lineEndAfter(text, start))
    if (!next.trim()) continue
    const depth = indentationOfLine(next)
    const isItem = depth === own && /^\s*-\s/.test(next)
    if (depth <= own && !isItem) break
    last = start + next.length
  }
  return last
}

/** Finds where the value of a line begins: behind the first separator after the name, or behind the first sign of the line when the name stands in the value. Called by {@link hiddenSettingOf}. */
function valueStartOf(
  text: string,
  line: TextRange,
  name: TextRange,
  form: SettingForm,
): number | undefined {
  const separator = form.isShell ? /[\s=:,]|$/ : /[=:]/
  const behind = separator.exec(text.slice(name.end, line.end))
  const isInValue = form.hasBareValues
    ? /[=:]/.exec(text.slice(line.start, name.start))
    : null
  if (isInValue) return line.start + isInValue.index + 1
  return behind ? name.end + behind.index + behind[0].length : undefined
}

/** Finds the comment or the text that holds a place. Called by {@link hiddenSettingOf}. */
function regionAt(
  { regions, regionStarts }: SettingSource,
  place: number,
): TextRegion | undefined {
  const region = regions[tokenFrom(regionStarts, place) - 1]
  return region && region.end > place ? region : undefined
}

/** Finds the end of a value with the text that is open where it begins. Which one that is is read from the whole file; for one from a line above, which can be wrong, the longer reading holds. Called by {@link hiddenSettingOf}. */
function certainEndOf(
  source: SettingSource,
  line: TextRange,
  start: number,
): number {
  const { text, form } = source
  const open = regionAt(source, start)
  const quote = open
    ? (/^\$?(["'`])/.exec(text.slice(open.start))?.[1] ?? '')
    : ''
  const end = valueEndOf(text, start, line, form, quote)
  return quote && open!.start < line.start
    ? Math.max(end, valueEndOf(text, start, line, form, ''))
    : end
}

/** Hides the value of one line that names a secret. Called by {@link settingValueRangesOf}. @returns The hidden range, up to where the value goes on; `undefined` when the line gives none. */
function hiddenSettingOf(
  source: SettingSource,
  line: TextRange,
  name: TextRange,
): TextRange | undefined {
  const { text, form } = source
  const start = valueStartOf(text, line, name, form)
  if (start === undefined) return undefined
  const isComment =
    /^\s*#/.test(text.slice(line.start, name.start)) ||
    regionAt(source, name.start)?.kind === 'comment'
  // What a comment writes ends with its line.
  if (isComment) return { start, end: line.end }
  const isEmpty = !text.slice(start, line.end).trim()
  // `"token":` alone on its line leads to the value on the next one.
  const isBelow = isEmpty && !form.isShell && !form.isIndented
  const from = Math.min(isBelow ? line.end + 1 : start, text.length)
  const end = certainEndOf(source, line, from)
  return { start, end: form.isIndented ? nestedEndOf(text, line, end) : end }
}

/** Takes the blanks off both ends of a range. Called by {@link settingValueRangesOf}. */
function trimmedRange(text: string, { start, end }: TextRange): TextRange {
  const part = text.slice(start, end)
  return {
    start: start + part.length - part.trimStart().length,
    end: end - (part.length - part.trimEnd().length),
  }
}

/**
 * Lists what the line rule hides of settings and commands: on a line that names a secret everything behind the first separator after the name, to the end of the value, and every text in quotes and number before it.
 *
 * Why not by the values: these files write a value without quotes, in more ways than each of their parsers shares, and the whole rest of the line is hidden instead.
 * Called by {@link maskSecretSourceValues} for JSON, TOML, YAML, `.env`, `.ini`, shell scripts and Dockerfiles.
 *
 * @param text - The source.
 * @param lineStarts - Where each line begins.
 * @param names - The names of secrets in it, in order.
 * @param form - How the file writes a value.
 * @param regions - Its comments and texts, in order.
 * @returns The ranges, which can overlap.
 * @example settingValueRangesOf('TOKEN=a b', [0], [{ start: 0, end: 5 }], form, []) // => [{ start: 6, end: 9 }]
 */
export function settingValueRangesOf(
  text: string,
  lineStarts: readonly number[],
  names: readonly TextRange[],
  form: SettingForm,
  regions: readonly TextRegion[],
): TextRange[] {
  const ranges: TextRange[] = []
  const source: SettingSource = {
    text,
    form,
    regions,
    regionStarts: regions.map(({ start }) => start),
  }
  let readUpTo = 0
  for (const name of names) {
    // What stands in a hidden value is hidden with it.
    if (name.start < readUpTo) continue
    const lineStart = lineStarts[lineAt(lineStarts, name.start)]!
    const line = {
      start: Math.max(lineStart, readUpTo),
      end: lineEndAfter(text, name.start),
    }
    const isName = ({ start, end }: TextRange): boolean =>
      start === name.start - 1 && end === name.end + 1
    for (const range of literalsOfWriting(text, line))
      if (!isName(range)) ranges.push(range)
    const hidden = hiddenSettingOf(source, line, name)
    readUpTo = Math.max(line.end, hidden?.end ?? 0)
    if (hidden && !NOTHING_TOLD.test(text.slice(hidden.start, hidden.end)))
      ranges.push(trimmedRange(text, hidden))
  }
  return ranges
}
