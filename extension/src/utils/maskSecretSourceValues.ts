import { REDACTION_MASK } from '../constants'

import { codeLiteralRangesOf } from './codeLiteralRangesOf'
import { codeSecretRangesOf } from './codeSecretRangesOf'
import { fencedSourcesOf } from './fencedSourcesOf'
import { literalsOfWriting } from './literalsOfWriting'
import {
  languageOf,
  lineStartsOf,
  maskedSourceOf,
  type MaskedSource,
  type TextRange,
  type ValueLanguage,
} from './maskedSource'
import { PRIVATE_KEY_BLOCK, redactSecretText } from './redactSecretText'
import { secretNamesIn } from './secretNamesIn'
import { secretValueStartOf, type ValueStart } from './secretValueStartOf'
import { settingValueRangesOf, type SettingForm } from './settingValueRangesOf'
import { lineAt } from './sourcePlaces'
import { textRegionsOf, type TextRegion } from './textRegionsOf'

/** How settings and commands write a value, and a path whose comments and texts are written the same way. */
const SETTING_FORMS: Readonly<
  Partial<Record<ValueLanguage, SettingForm & { readAs: string }>>
> = {
  data: {
    hasBareValues: false,
    isIndented: false,
    isShell: false,
    readAs: '',
  },
  settings: {
    hasBareValues: true,
    isIndented: true,
    isShell: false,
    readAs: 'settings.toml',
  },
  shell: {
    hasBareValues: true,
    isIndented: false,
    isShell: true,
    readAs: 'script.sh',
  },
}

/** What can stand behind the sign of a name in a text without being a value: closing signs, and the place a value is put in (`token=${token}`). */
const NO_WRITTEN_VALUE =
  /^(?:\$\{[^{}]*\}|\\\([^()]*\)|\{[\w.]*\}|%[a-z]|\$\w+)?[\s"'`,;.)\]}*/\\-]*$/

/** Finds the end of the line that holds a place. Called by {@link writtenValueOf} and {@link proseRangesIn}. @example lineEndAt('a\nb', [0, 2], 0) // => 1 */
function lineEndAt(
  text: string,
  lineStarts: readonly number[],
  place: number,
): number {
  const nextStart = lineStarts[lineAt(lineStarts, place) + 1]
  return nextStart === undefined ? text.length : nextStart - 1
}

/** Finds where a comment or a text ends without its closing signs, which stay so the source keeps its shape. Called by {@link givenValueRangesIn}. @example writtenLimitOf("'a'", { start: 0, end: 3, kind: 'text' }) // => 2 */
function writtenLimitOf(text: string, { end }: TextRegion): number {
  const closing = /(?:\*\/|["'`]{1,3}#*|\/[a-z]*)$/.exec(
    text.slice(Math.max(0, end - 12), end),
  )
  return end - (closing?.[0].length ?? 0)
}

/**
 * Decides what to hide of a value that a comment, a text, a document or the words between two tags write: everything up to the end of the line, as nothing there says where a value ends.
 * Called by {@link givenValueRangesIn} and {@link proseRangesIn} for a name outside code.
 * @param text - The source.
 * @param start - Where the value begins.
 * @param limit - Where the line, the comment or the text ends, without its closing sign.
 */
function writtenValueOf(
  text: string,
  start: number,
  limit: number,
): TextRange[] {
  const end = Math.max(start, limit)
  const written = text.slice(start, end)
  if (NO_WRITTEN_VALUE.test(written)) return []
  const blanks = written.length - written.trimStart().length
  return [{ start: start + blanks, end: start + written.trimEnd().length }]
}

/** The mask of a hidden part, with the line ends the part held, so every line keeps its number. @example hiddenText('a\nb') // => '[masked]\n' */
function hiddenText(hidden: string): string {
  return `${REDACTION_MASK}${hidden.replace(/[^\n]/g, '')}`
}

/** Joins ranges that overlap, in order. Called by {@link maskRanges}. @example joinedRanges([{ start: 4, end: 9 }, { start: 0, end: 5 }]) // => [{ start: 0, end: 9 }] */
function joinedRanges(ranges: readonly TextRange[]): TextRange[] {
  const joined: TextRange[] = []
  for (const range of ranges.toSorted(
    (first, second) => first.start - second.start,
  )) {
    const last = joined.at(-1)
    if (last && range.start < last.end) last.end = Math.max(last.end, range.end)
    else if (range.end > range.start) joined.push({ ...range })
  }
  return joined
}

/** Replaces parts of a text by {@link REDACTION_MASK}; parts that overlap are one. @example maskRanges("a = 'b'", [{ start: 4, end: 7 }]) // => 'a = [masked]' */
function maskRanges(text: string, ranges: readonly TextRange[]): string {
  const pieces: string[] = []
  let copiedUpTo = 0
  for (const { start, end } of joinedRanges(ranges)) {
    pieces.push(
      text.slice(copiedUpTo, start),
      hiddenText(text.slice(start, end)),
    )
    copiedUpTo = end
  }
  pieces.push(text.slice(copiedUpTo))
  return pieces.join('')
}

/** Finds, for names in the order of the source, the comment, text or words between tags that hold a name together with its value. Called by {@link givenValueRangesIn}. */
function createHolderFinder({
  written,
}: MaskedSource): (
  name: TextRange,
  value: ValueStart | undefined,
) => TextRegion | undefined {
  let index = 0
  return (name, value) => {
    while ((written[index]?.end ?? Infinity) <= name.start) index++
    const region = written[index]
    // The value of a key in quotes (`"apiKey": …`) begins after its quotes, so it is code.
    return region &&
      region.start <= name.start &&
      (value?.start ?? name.end) < region.end
      ? region
      : undefined
  }
}

/** Lists the values the structure of a source gives to its names of secrets, wherever they stand: also on other lines than the name. Called by {@link secretRangesIn} for code, JSON and TOML. */
function givenValueRangesIn(
  source: MaskedSource,
  names: readonly TextRange[],
): TextRange[] {
  const { text, lineStarts } = source
  const holderOf = createHolderFinder(source)
  const codeRangesOf = codeSecretRangesOf(source)
  return names.flatMap((name) => {
    const value = secretValueStartOf(text, name.end)
    const holder = holderOf(name, value)
    if (!holder) return codeRangesOf(name, value)
    if (!value) return []
    const lineEnd = lineEndAt(text, lineStarts, value.start)
    return writtenValueOf(
      text,
      value.start,
      Math.min(lineEnd, writtenLimitOf(text, holder)),
    )
  })
}

/** Lists what to hide on one line of a document: the texts in quotes, the numbers and what stands behind the sign of a name. Called by {@link proseRangesIn}. @param names - The names of secrets on the line, in order. */
function proseLineRangesOf(
  text: string,
  line: TextRange,
  names: readonly TextRange[],
): TextRange[] {
  const endOfName = new Map(names.map(({ start, end }) => [start, end]))
  // A name in quotes stays when it is the only one of its line, or has its value behind it.
  const isName = ({ start, end }: TextRange): boolean =>
    endOfName.get(start + 1) === end - 1 &&
    (names.length === 1 || /^\s*[:=]/.test(text.slice(end, line.end)))
  const literals = literalsOfWriting(text, line).filter(
    (range) => !isName(range),
  )
  // The first value goes to the end of the line, and all others with it.
  for (const { end } of names) {
    const value = secretValueStartOf(text, end)
    if (value && value.start <= line.end)
      return [...literals, ...writtenValueOf(text, value.start, line.end)]
  }
  return literals
}

/** Lists what to hide of a document: its lines that name a secret, and its blocks of code by the rule of their own language. Called by {@link secretRangesIn}. */
function proseRangesIn(text: string, names: readonly TextRange[]): TextRange[] {
  const lineStarts = lineStartsOf(text)
  const namesByLine = new Map<number, TextRange[]>()
  for (const name of names) {
    const line = lineAt(lineStarts, name.start)
    const known = namesByLine.get(line)
    if (known) known.push(name)
    else namesByLine.set(line, [name])
  }
  const lines = [...namesByLine].flatMap(([line, namesOfLine]) => {
    const start = lineStarts[line]!
    const end = lineEndAt(text, lineStarts, start)
    return proseLineRangesOf(text, { start, end }, namesOfLine)
  })
  const blocks = fencedSourcesOf(text).flatMap(({ start, end, path }) =>
    secretRangesIn(text.slice(start, end), path).map((range) => ({
      start: start + range.start,
      end: start + range.end,
    })),
  )
  return [...lines, ...blocks]
}

/** Lists what to hide of a source by the rule of its language. Called by {@link maskSecretSourceValues}, and by {@link proseRangesIn} for a block of code. @example secretRangesIn("const API_KEY = 'x'", 'a.ts') // => [{ start: 16, end: 19 }] */
function secretRangesIn(text: string, path: string): TextRange[] {
  const names = secretNamesIn(text)
  // Only a source that names a secret is read further.
  if (!names.length) return []
  const language = languageOf(path, text.slice(0, 200).split('\n')[0] ?? '')
  if (language === 'prose') return proseRangesIn(text, names)
  const form = SETTING_FORMS[language]
  const settings = form
    ? settingValueRangesOf(
        text,
        lineStartsOf(text),
        names,
        form,
        textRegionsOf(text, form.readAs || path),
      )
    : []
  // Commands and settings without quotes have no structure a search could read.
  if (form && language !== 'data') return settings
  const source = maskedSourceOf(text, path, language)
  return [
    ...(form ? settings : codeLiteralRangesOf(source, names)),
    ...givenValueRangesIn(source, names),
  ]
}

/**
 * Hides the secrets of a source before a Wiki question reads it. On a line that names a secret ({@link isSecretName}) every literal is hidden, and in settings and commands everything behind the name; a literal, a bracket or a statement that begins there and goes on is hidden to its end. Keys of a known shape under any name ({@link redactSecretText}) and private keys are hidden everywhere. Names and line numbers stay.
 *
 * Why by the line: which literal a name is given to can be written in more ways than any search knows, and each round of review found another one. A line holds nearly all of them, and the rule can be said in a sentence and tested over every language.
 * Not hidden is a value that stands on another line than its name, unless its statement, bracket or assignment leads to it.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for every source, right after it was read and checked, so what is hidden here reaches neither the model nor the page, whichever step picks the lines.
 *
 * @param lines - The source's lines.
 * @param path - Its path, whose extension says how values are written.
 * @returns As many lines, each at its own index.
 * @example
 * ```ts
 * maskSecretSourceValues(["login(token, 'abc', 5)"], 'src/a.ts')  // => ['login(token, [masked], [masked])']
 * maskSecretSourceValues(['const token = await read()'], 'a.ts')  // => ['const token = await read()']
 * ```
 */
export function maskSecretSourceValues(
  lines: readonly string[],
  path: string,
): string[] {
  const text = lines.join('\n').replace(PRIVATE_KEY_BLOCK, hiddenText)
  return redactSecretText(maskRanges(text, secretRangesIn(text, path))).split(
    '\n',
  )
}
