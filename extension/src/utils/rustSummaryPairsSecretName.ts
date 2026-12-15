import { isQuotedSecretName } from './isQuotedSecretName'

/** The closing bracket of each opening one a Rust summary groups its elements with: a tuple `(…)`, a sequence or `lldb-dap`'s own summary `{…}`, an array `[…]`. */
const CLOSING_BRACKETS: Readonly<Record<string, string>> = {
  '(': ')',
  '[': ']',
  '{': '}',
}

/** A Rust char literal at the scan's position (sticky): `'a'`, `'\''`, `'\n'`, `'\u{1F600}'`. An apostrophe that opens none (a lifetime `'_` in a type name) is plain text. */
const RUST_CHAR_LITERAL =
  /'(?:[^'\\\n]|\\(?:u\{[0-9A-Fa-f]{1,6}\}|x[0-9A-Fa-f]{2}|[^\n]))'/uy

/** The characters a positional element starts after: a group's opening bracket or the comma before it. */
const ELEMENT_OPENERS: ReadonlySet<string> = new Set(['(', '[', '{', ','])

/** The bare key `lldb-dap` writes before a tuple field in its own summary (`0:`, `__0:`, or `=` in LLDB's default format), which gives a position and no meaning. */
const BARE_POSITION_KEY = /^(?:__)?\d+$/

/** What the scan knows about one bracket group of a summary, or the summary's top level. */
type SummaryGroup = {
  /** The bracket that closes the group; empty for the top level, which closes at the end. */
  closing: string
  /** How many elements before the current one held anything. */
  elements: number
  /** Whether the current element holds anything yet. */
  hasContent: boolean
  /** Whether one of the group's own elements is a quoted secret name. */
  holdsSecretName: boolean
}

/**
 * Tells whether a closed group pairs a secret name with another element.
 * @param group - The group as the scan left it.
 * @returns `true` when one of its own elements is a quoted secret name and it has two or more elements that hold anything.
 * @example groupPairsSecretName({ closing: ')', elements: 1, hasContent: true, holdsSecretName: true }) // => true
 */
function groupPairsSecretName(group: SummaryGroup): boolean {
  const elements = group.elements + (group.hasContent ? 1 : 0)
  return group.holdsSecretName && elements >= 2
}

/**
 * Tells whether the text ending at `keyEnd` is a bare bracketed index (`[0]`, not `a[0]`).
 * @param summary - The summary.
 * @param keyEnd - The index right after `]`.
 * @returns `true` when `[digits]` ends at `keyEnd` with no word character right before `[`.
 * @example hasBracketIndexBefore('{[0]:"password"}', 4) // => true
 */
function hasBracketIndexBefore(summary: string, keyEnd: number): boolean {
  let digitsStart = keyEnd - 1
  while (digitsStart > 0 && /\d/.test(summary.charAt(digitsStart - 1)))
    digitsStart--
  const openBracket = digitsStart - 1
  // Only a bare `[digits]` is positional; `a[0]` belongs to a named member.
  return (
    digitsStart < keyEnd - 1 &&
    openBracket >= 0 &&
    summary.charAt(openBracket) === '[' &&
    (openBracket === 0 || !/\w/.test(summary.charAt(openBracket - 1)))
  )
}

/**
 * Tells whether the `:` or `=` at `separatorIndex` follows a positional field key (`0`, `__0`, `[0]`) rather than a named struct field (`name`, `key`).
 * @param summary - The summary.
 * @param separatorIndex - The index of `:` or `=`.
 * @returns `true` when the key before the separator is a position key.
 * @example hasPositionKeyBefore('{0 = "password"}', 3) // => true
 */
function hasPositionKeyBefore(
  summary: string,
  separatorIndex: number,
): boolean {
  let keyEnd = separatorIndex
  while (keyEnd > 0 && /\s/.test(summary.charAt(keyEnd - 1))) keyEnd--
  if (keyEnd === 0) return false
  if (summary.charAt(keyEnd - 1) === ']')
    return hasBracketIndexBefore(summary, keyEnd)
  let keyStart = keyEnd
  while (keyStart > 0 && /\w/.test(summary.charAt(keyStart - 1))) keyStart--
  return BARE_POSITION_KEY.test(summary.slice(keyStart, keyEnd))
}

/**
 * Tells whether a quoted text that opens at `quoteIndex` is a positional element: the first character before it, after blanks, opens a group or follows the element before it, or is the `:` or `=` after a tuple field's position key (`0:"password"`, `0 = "password"`, `[0]:"password"`); the summary's start counts too. A struct field's value (`name:"password"`) gives its meaning by its name, which the member rules read.
 * @param summary - The summary.
 * @param quoteIndex - The index of the opening quote.
 * @returns Whether the quoted text stands in a position of its group.
 * @example
 * isPositionalElement('("password", 1)', 1) // => true
 * isPositionalElement('{name:"password"}', 6) // => false
 */
function isPositionalElement(summary: string, quoteIndex: number): boolean {
  let before = quoteIndex - 1
  while (before >= 0 && /\s/.test(summary.charAt(before))) before--
  if (before < 0 || ELEMENT_OPENERS.has(summary.charAt(before))) return true
  const separator = summary.charAt(before)
  return (
    (separator === ':' || separator === '=') &&
    hasPositionKeyBefore(summary, before)
  )
}

/**
 * Finds where a quoted text of a summary ends: a string at its closing `"` (a backslash escapes the next character), running to the end when cut; a char literal at its closing `'`.
 * @param summary - The summary.
 * @param quoteIndex - The index of the opening quote.
 * @returns The index past the quoted text, or `undefined` for an apostrophe that opens no char literal.
 * @example
 * endOfQuotedText('("a\\"b", 1)', 1) // => 7
 * endOfQuotedText("Cow<'_, str>", 4) // => undefined
 */
function endOfQuotedText(
  summary: string,
  quoteIndex: number,
): number | undefined {
  if (summary.charAt(quoteIndex) === "'") {
    RUST_CHAR_LITERAL.lastIndex = quoteIndex
    return RUST_CHAR_LITERAL.test(summary)
      ? RUST_CHAR_LITERAL.lastIndex
      : undefined
  }
  for (let index = quoteIndex + 1; index < summary.length; index++) {
    if (summary.charAt(index) === '\\') index++
    else if (summary.charAt(index) === '"') return index + 1
  }
  return summary.length
}

/**
 * Reads one character of a summary into the group it stands in, opening or closing a group at a bracket.
 * @param summary - The summary.
 * @param index - The character's index.
 * @param groups - The open groups, the top level first; changed in place.
 * @returns The index of the next character to read, or `'pairs'` when the group this character closes pairs a secret name with another element.
 * @example readCharacter('("password", 1)', 0, [topLevel]) // => 1, with the tuple's group opened
 */
function readCharacter(
  summary: string,
  index: number,
  groups: SummaryGroup[],
): number | 'pairs' {
  const character = summary.charAt(index)
  const group = groups.at(-1)!
  const closing = CLOSING_BRACKETS[character]
  if (character === '"' || character === "'")
    return readQuotedText(summary, index, group)
  if (closing !== undefined) {
    group.hasContent = true
    groups.push({
      closing,
      elements: 0,
      hasContent: false,
      holdsSecretName: false,
    })
  } else if (character === group.closing) {
    groups.pop()
    if (groupPairsSecretName(group)) return 'pairs'
  } else if (character === ',') endElement(group)
  else if (!/\s/.test(character)) group.hasContent = true
  return index + 1
}

/**
 * Ends the current element of a group at a comma; an element that held nothing (a trailing comma) is not counted.
 * @param group - The group; changed in place.
 * @example endElement(group) // a group whose element held `"password"` now counts one element
 */
function endElement(group: SummaryGroup): void {
  if (group.hasContent) group.elements++
  group.hasContent = false
}

/**
 * Reads one quoted text of a summary into its group: a positional quoted secret name marks the group, and any quoted text is content of the current element.
 * @param summary - The summary.
 * @param quoteIndex - The index of the opening quote.
 * @param group - The group the text stands in; changed in place.
 * @returns The index past the quoted text, or past the apostrophe when it opens no char literal.
 * @example readQuotedText('("password", 1)', 1, tupleGroup) // => 11, with the group marked as holding a secret name
 */
function readQuotedText(
  summary: string,
  quoteIndex: number,
  group: SummaryGroup,
): number {
  group.hasContent = true
  const end = endOfQuotedText(summary, quoteIndex)
  if (end === undefined) return quoteIndex + 1
  if (
    isPositionalElement(summary, quoteIndex) &&
    isQuotedSecretName(summary.slice(quoteIndex, end))
  )
    group.holdsSecretName = true
  return end
}

/**
 * Tells whether a Rust value's summary pairs a quoted secret name with another element of the same tuple, sequence or bracket group: `("password", "hunter2")`, `("api_key", 42, true)`, `{("password", "hunter2")}`, `{creds:("password", "hunter2")}`, `lldb-dap`'s own `{0:"password", 1:"hunter2"}`, `{"password", "hunter2"}`.
 * Why: a summary is the debugger's text, and which element of a pair is the secret's value its positions alone do not say, so such a summary is masked whole: a harmless pair (`("password", 8)`) is masked too. A struct field's value (`name:"password"`) is left to the member rules, which mask a `value` beside it ({@link redactInspectedValue}); a name inside a one-element wrapper (`Some("password")`) pairs with nothing in its own group. Called by {@link rustDisplayOf}, which the stop's facts and its saved snapshot both use. The scan reads each character once and evaluates a group still open at the end (a cut summary) as if it closed there.
 * @param summary - The debugger's value of a Rust variable.
 * @returns `true` when some group's own elements include a positional quoted secret name ({@link isQuotedSecretName}) and at least one other element.
 * @example
 * rustSummaryPairsSecretName('("password", "hunter2")') // => true
 * rustSummaryPairsSecretName('Some("password")') // => false
 * rustSummaryPairsSecretName('{name:"password", value:"hunter2"}') // => false
 */
export function rustSummaryPairsSecretName(summary: string): boolean {
  const groups: SummaryGroup[] = [
    { closing: '', elements: 0, hasContent: false, holdsSecretName: false },
  ]
  let index = 0
  while (index < summary.length) {
    const next = readCharacter(summary, index, groups)
    if (next === 'pairs') return true
    index = next
  }
  return groups.some(groupPairsSecretName)
}
