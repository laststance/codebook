import { isPlainlyNoSecret } from './isPlainlyNoSecret'
import { looksLikeCredential } from './looksLikeCredential'
import type { TextRange } from './maskedSource'
import type { SecretNameRange } from './secretNamesIn'
import type { SecretNameStrength } from './secretNameStrength'

/**
 * How a text gives values without the quote marks of code:
 * - `settings`: one on each line, up to its end (`password = two words # note`)
 * - `directives`: a word behind a sign or a blank (`ENV TOKEN abc`, `password abc`)
 * - `commands`: a word behind `=` or an option (`TOKEN=abc ./run --password abc`)
 * - `prose`: in a comment, a message or a document, where most of what follows a name is a sentence
 */
export type WritingForm = 'settings' | 'directives' | 'commands' | 'prose'
/** A name of a secret with how the text around it is written, and where that text ends. */
export type WrittenName = SecretNameRange & {
  form: WritingForm
  textEnd: number
}

/** What stands between a name and its value: the end of the name's own quote marks, then a sign or blanks. */
const GIVING =
  /["'`\])]*(?:[ \t]*(?:=>|:=|=(?![=>])|:(?!:))[ \t]*|[ \t]+(?:(?:is|was|\|)[ \t]+)?)/y
/** The same in XML, whose value stands between two tags: `<password>`, `<key>TOKEN</key><string>`. */
const TAG_GIVING = /(?:<\/key>\s*<string)?>/y
/** A value in quote marks, on one line. */
const QUOTED = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/y
/** What is filled in later is one piece, whatever stands in its brackets; more characters than these belong to no placeholder. */
const FILLED_IN = String.raw`\$?\{\{?[^}\n]{0,200}\}\}?|\$\([^)\n]{0,200}\)|<[^/>\n][^>\n]{0,200}>|\[[\w ]{0,200}\]`
/** Where a value without quote marks ends. */
const BARE: Readonly<Record<WritingForm, RegExp>> = {
  settings: new RegExp(
    String.raw`(?:${FILLED_IN}|(?!\s+(?:[#;]|//)|(?<=\s)[#;])[^\n<])+`,
    'y',
  ),
  directives: new RegExp(String.raw`(?:${FILLED_IN}|[^\s;<>"'])+`, 'y'),
  commands: new RegExp(String.raw`(?:${FILLED_IN}|[^\s;|&<>"'\x60)\]}])+`, 'y'),
  prose: new RegExp(String.raw`(?:${FILLED_IN}|[^\s;|&<>"'\x60)\]},\\])+`, 'y'),
}
/** The default of a variable of a shell: `${TOKEN:-abc}`. */
const SHELL_DEFAULT = /:?[-=]([^}\n]{1,2000})\}/y
/** What ends a sentence behind a value. */
const SENTENCE_END = /[.!?:…]+$/
/** A word with a digit, or a sign inside it, which a sentence seldom holds: `ab#1-c`, `hunter2`. */
const LIKE_KEY =
  /^(?=.*\p{L})(?:(?=.*\d)|(?=.*[\p{L}\d][#$!%^+=~@][\p{L}\d]))[^\s()[\]{}<>*\\/]{5,}$/u
/** A word that goes on with a sentence about an option: `the --token option is read first`. */
const SENTENCE_WORD =
  /^(?:a|and|are|argument|as|can|could|flag|for|has|if|in|instead|is|must|not|of|on|options?|or|parameter|should|that|the|to|was|when|will|with)\b/i
/** A value of so many characters is read once, whatever names it holds: a line can be as long as a megabyte. */
const LONG_VALUE_CHARS = 1_000
/** How far before a name its place is looked at. */
const NAME_LINE_CHARS = 200

/** The place of a value, and what stands between its quote marks, when it has any. */
type PlacedValue = TextRange & { text: string; isQuoted: boolean }
/** A value with whether a sign before it tells that it is one. */
type WrittenValue = Omit<PlacedValue, 'isQuoted'> & { isTold: boolean }

/** Reads a sticky pattern at a place. Called by {@link valueBehind}. @example matchAt(/b/y, 'ab', 1)?.[0] // => 'b' */
function matchAt(
  pattern: RegExp,
  text: string,
  at: number,
): RegExpExecArray | null {
  pattern.lastIndex = at
  return pattern.exec(text)
}

/** Whether nothing follows a value but the end of its line or its text, or another name with a value, so it is no word of a sentence. Called by {@link isToldInProse}. @example endsAfter('token: plum, id: 5', 11) // => true */
const endsAfter = (text: string, end: number): boolean =>
  /^[ \t]*(?:$|[\n;"'`)\]}<\\]|\*\/|-->|#|\/\/|,\s*["']?[\w-]+["']?\s*[:=])/.test(
    text.slice(end, end + 60),
  )

/** Whether the sign before a value in prose tells that it is one, whatever it looks like. Called by {@link isTelling}. */
function isToldInProse(
  text: string,
  giving: string,
  { end, isQuoted, text: written }: PlacedValue,
): boolean {
  // What a call answers in the code of a comment is written nowhere.
  if (!isQuoted && written.includes('(')) return false
  // `token = plum` in a comment is as often code, whose bare words are names.
  if (giving.endsWith('=') && !/\s/.test(giving)) return true
  if (/[=:]|\b(?:is|was)\b/.test(giving) && isQuoted) return true
  return /:[ \t]+$/.test(giving) && endsAfter(text, end)
}

/** Whether a sign or an option tells that a value follows, so also a plain word is one. Called by {@link valueBehind}. */
function isTelling(
  text: string,
  { start, end, form }: WrittenName,
  giving: string,
  value: PlacedValue,
): boolean {
  // An option of a command: `--password plum`.
  if (/^\s+$/.test(giving) && /^--?\w/.test(text.slice(start, end)))
    return (
      form !== 'prose' ||
      !SENTENCE_WORD.test(text.slice(end, end + 20).trimStart())
    )
  if (form === 'prose') return isToldInProse(text, giving, value)
  return form === 'directives' || /[:=>]/.test(giving)
}

/** Reads the default a shell gives a variable: `plum` of `${TOKEN:-plum}`. Called by {@link valueBehind}. */
function shellDefaultOf(
  text: string,
  name: WrittenName,
): WrittenValue | undefined {
  if (!/\$\{$/.test(text.slice(Math.max(0, name.start - 2), name.start)))
    return undefined
  const found = matchAt(SHELL_DEFAULT, text, name.end)
  if (!found) return undefined
  const end = name.end + found[0].length - 1
  return { start: end - found[1]!.length, end, text: found[1]!, isTold: true }
}

/** Whether nothing gives a name a value where it stands: `$TOKEN` in a command is read there, and inside the braces of a template stands code. Called by {@link valueBehind}. */
function isOnlyRead(text: string, { start, form }: WrittenName): boolean {
  const before = text.slice(Math.max(0, start - NAME_LINE_CHARS), start)
  if (form === 'commands') return /[${]$/.test(before)
  return form === 'prose' && /\$\{[^{}]*$/.test(before)
}

/** Reads what stands between a name and its value. Called by {@link valueBehind}. @returns An empty text for a name that gives none. */
const givingBehind = (text: string, { end, form }: WrittenName): string => {
  const tag = form === 'settings' ? matchAt(TAG_GIVING, text, end) : null
  return (tag ?? matchAt(GIVING, text, end))?.[0] ?? ''
}

/** Reads a value in quote marks, or without them up to where its form ends one. Called by {@link valueBehind}. @returns `undefined` for none. */
function valueAt(
  text: string,
  start: number,
  form: WritingForm,
): PlacedValue | undefined {
  const quoted = matchAt(QUOTED, text, start)
  if (quoted) {
    const [whole, , content = ''] = quoted
    return { start, end: start + whole.length, text: content, isQuoted: true }
  }
  const bare = matchAt(BARE[form], text, start)?.[0]
  if (bare === undefined) return undefined
  const written =
    form === 'prose' ? bare.replace(SENTENCE_END, '') : bare.trimEnd()
  return { start, end: start + written.length, text: written, isQuoted: false }
}

/** Reads the value behind a name. Called by {@link writtenSecretRangesOf}. @returns `undefined` when nothing gives it one. */
function valueBehind(
  text: string,
  name: WrittenName,
): WrittenValue | undefined {
  const fallback = shellDefaultOf(text, name)
  if (fallback || isOnlyRead(text, name)) return fallback
  const giving = givingBehind(text, name)
  if (giving === '') return undefined
  const value = valueAt(text, name.end + giving.length, name.form)
  return value && { ...value, isTold: isTelling(text, name, giving, value) }
}

/** Whether a name is only the verb of a sentence or of a report: `pass: 3`. Called by {@link isSecretValue}. */
const isVerb = (text: string, { start, end, form }: WrittenName): boolean =>
  form !== 'settings' && /^\W*pass$/i.test(text.slice(start, end))

/** Whether a value is hidden. Called by {@link writtenSecretRangesOf}. */
function isSecretValue(
  { text, isTold }: WrittenValue,
  strength: SecretNameStrength,
  name: string,
): boolean {
  if (looksLikeCredential(text)) return true
  if (strength === 'likely' || isPlainlyNoSecret(text, name)) return false
  return isTold || LIKE_KEY.test(text)
}

/**
 * Lists the secrets that a text gives without the quote marks of code: in settings, in commands, in a document, in a comment and inside a text of code (`'user=admin password=plum'`).
 *
 * Why by the name and its sign: here a bare word can be the value itself. A sentence that only speaks of a secret stays whole; a word behind `=`, `:` or an option is its value, and behind a blank only one that looks like a key.
 * Called by {@link secretRangesOf} with the names that stand in such a part.
 *
 * @param text - The whole source.
 * @param names - The names of secrets in it that stand in writing.
 * @returns The values with their quote marks.
 * @example writtenSecretRangesOf('TOKEN=plum ./run', [{ start: 0, end: 5, strength: 'certain', form: 'commands', textEnd: 16 }]) // => [{ start: 6, end: 10 }]
 */
export function writtenSecretRangesOf(
  text: string,
  names: readonly WrittenName[],
): TextRange[] {
  const found: TextRange[] = []
  let readUpTo = 0
  for (const name of names) {
    // A name inside a value that was read belongs to it.
    if (name.start < readUpTo) continue
    const value = valueBehind(text, name)
    if (!value || value.end > name.textEnd) continue
    const strength = isVerb(text, name) ? 'likely' : name.strength
    const isHidden = isSecretValue(
      value,
      strength,
      text.slice(name.start, name.end),
    )
    if (isHidden) found.push({ start: value.start, end: value.end })
    if (isHidden || value.text.length > LONG_VALUE_CHARS) readUpTo = value.end
  }
  return found
}
