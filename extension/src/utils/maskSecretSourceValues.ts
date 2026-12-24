import { REDACTION_MASK } from '../constants'

import { codeSecretRangesOf } from './codeSecretRangesOf'
import { isSecretName } from './isSecretName'
import {
  maskedSourceOf,
  type MaskedSource,
  type TextRange,
} from './maskedSource'
import { PRIVATE_KEY_BLOCK, redactSecretText } from './redactSecretText'
import { secretValueStartOf, type ValueStart } from './secretValueStartOf'
import { lineAt, tokenFrom } from './sourcePlaces'
import type { TextRegion } from './textRegionsOf'

/** Any word {@link isSecretName} can find at the end of a name; every other part of a source is passed over without a look at its names. */
const SECRET_WORD =
  /pass|pwd|jwt|sid|secret|token|authorization|cookie|credential|session|key/gi
const NAME_CHARACTER = /[\w$-]/

/** Finds the whole name a word stands in. @example nameAround('my_api_key = 1', 7) // => { start: 0, end: 10 } */
function nameAround(text: string, at: number): TextRange {
  let start = at
  while (start > 0 && NAME_CHARACTER.test(text[start - 1]!)) start--
  let end = at
  while (end < text.length && NAME_CHARACTER.test(text[end]!)) end++
  return { start, end }
}

/** Finds the end of the line that holds a place. Called by {@link writtenValueOf}. @example lineEndAt(source, 0) // => 1 for `a`, `b` */
function lineEndAt({ text, lineStarts }: MaskedSource, place: number): number {
  const nextStart = lineStarts[lineAt(lineStarts, place) + 1]
  return nextStart === undefined ? text.length : nextStart - 1
}

/** Finds the end of a value in shell code: the first blank, or sign that ends a command, outside its quotes and brackets. Called by {@link shellValueOf}. */
function shellValueEndOf(source: MaskedSource, start: number): number {
  const { text, tokens } = source
  const { kinds, starts, ends, pairs } = tokens
  let end = start
  for (
    let index = tokenFrom(starts, start);
    index < kinds.length && starts[index] === end;
    index++
  ) {
    if (/^[;&|<>)]$/.test(text.slice(starts[index], ends[index]))) return end
    if (kinds[index] === 'open') {
      // A bracket that never closes takes the rest with it.
      if (pairs[index] === -1) return text.length
      index = pairs[index]!
    }
    end = ends[index]!
  }
  return end
}

/** Decides what to hide of a value in shell code: all of it, unless it only names a variable (`$1`, `"${TOKEN}"`). A value that is not attached to its name is no assignment and is read as written text. Called by {@link secretRangesIn}. */
function shellValueOf(source: MaskedSource, start: number): TextRange[] {
  const end = shellValueEndOf(source, start)
  const written = source.text.slice(start, end)
  const isVariable = /^(["']?)(?:\$(?:\w+|\{\w+\}|[@*#?!-]))?\1$/.test(written)
  return isVariable ? [] : [{ start, end }]
}

/** What can stand behind the sign of a name in a text without being a value: closing signs, and the place a value is put in (`token=${token}`). */
const NO_WRITTEN_VALUE =
  /^(?:\$\{[^{}]*\}|\\\([^()]*\)|\{[\w.]*\}|%[a-z]|\$\w+)?[\s"'`,;.)\]}*/\\-]*$/

/** Finds where a comment or a text ends without its closing signs, which stay so the source keeps its shape. Called by {@link writtenRangesOf}. @example writtenLimitOf("'a'", { start: 0, end: 3, kind: 'text' }) // => 2 */
function writtenLimitOf(text: string, { end }: TextRegion): number {
  const closing = /(?:\*\/|["'`]{1,3}#*|\/[a-z]*)$/.exec(
    text.slice(Math.max(0, end - 12), end),
  )
  return end - (closing?.[0].length ?? 0)
}

/**
 * Decides what to hide of a value that a comment, a text, a document or the words between two tags write: everything up to the end of the line, as nothing there says where a value ends.
 * Called by {@link writtenRangesOf} for a name outside code.
 * @param source - The source.
 * @param start - Where the value begins.
 * @param limit - Where the comment, the text or the document ends, without its closing sign.
 */
function writtenValueOf(
  source: MaskedSource,
  start: number,
  limit: number,
): TextRange[] {
  const end = Math.max(start, Math.min(limit, lineEndAt(source, start)))
  const written = source.text.slice(start, end)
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
    else joined.push({ ...range })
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

/** A name of a secret, and where the value begins that the sign behind it gives it, if one does. */
type NamedSecret = { name: TextRange; value: ValueStart | undefined }

/** What stands behind a name that is given a value without a sign of its own: the end of a list, more names, a loop or a comparison. */
const MAY_BE_GIVEN = /[\s"'`]*(?:[,)\]}]|(?:of|in)\b|[=!]=)/y

/** Lists the names of secrets a text may tell the value of. Called by {@link secretRangesIn}. @example secretsNamedIn("const API_KEY = 'x'")[0]?.name // => { start: 6, end: 13 } */
function secretsNamedIn(text: string): NamedSecret[] {
  const secrets: NamedSecret[] = []
  let readUpTo = 0
  for (const { index } of text.matchAll(SECRET_WORD)) {
    if (index < readUpTo) continue
    const name = nameAround(text, index)
    readUpTo = name.end
    if (!isSecretName(text.slice(name.start, name.end))) continue
    const value = secretValueStartOf(text, name.end)
    MAY_BE_GIVEN.lastIndex = name.end
    if (value || MAY_BE_GIVEN.test(text)) secrets.push({ name, value })
  }
  return secrets
}

/** Decides what to hide of the value behind a name where nothing is code: in a comment, a text, the words between tags or a document, and in a script for a value that is not attached to its name. Called by {@link secretRangesIn}. @returns `undefined` for a name in code. */
function writtenRangesOf(
  source: MaskedSource,
  value: ValueStart | undefined,
  region: TextRegion | undefined,
): TextRange[] | undefined {
  const { text, language } = source
  const isWritten =
    region !== undefined ||
    language === 'prose' ||
    (language === 'shell' && value?.sign !== 'attached')
  if (!isWritten) return undefined
  const limit = region ? writtenLimitOf(text, region) : text.length
  return value ? writtenValueOf(source, value.start, limit) : []
}

/** Finds, for names in the order of the source, the comment, text or words between tags that hold a name together with its value. Called by {@link secretRangesIn}. */
function createHolderFinder(
  written: readonly TextRegion[],
): (secret: NamedSecret) => TextRegion | undefined {
  let index = 0
  return ({ name, value }) => {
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

/** Lists what to hide of a source: each name of a secret is judged by itself, and what any of them hides is hidden. Called by {@link maskSecretSourceValues}. @example secretRangesIn("const API_KEY = 'x'", 'a.ts') // => [{ start: 16, end: 19 }] */
function secretRangesIn(text: string, path: string): TextRange[] {
  const secrets = secretsNamedIn(text)
  // Only a source that may tell a secret is read further.
  if (!secrets.length) return []
  const source = maskedSourceOf(text, path)
  const holderOf = createHolderFinder(source.written)
  const codeRangesOf = codeSecretRangesOf(source)
  return secrets.flatMap((secret) => {
    const { name, value } = secret
    const written = writtenRangesOf(source, value, holderOf(secret))
    if (written) return written
    return source.language === 'shell' && value
      ? shellValueOf(source, value.start)
      : codeRangesOf(name, value)
  })
}

/**
 * Hides the secrets of a source before a Wiki question reads it: the values of constants, settings and attributes named for a secret ({@link isSecretName}), keys of a known shape under any name ({@link redactSecretText}) and private keys. Names and line numbers stay.
 *
 * Why it decides by structure: a question sends source lines to the editor's model, and a list of the forms a value can have is never complete. A value is hidden up to the end of its own expression unless its structure shows that no part of it can be the secret, and what cannot be read is hidden whole. Each name is judged by itself and what any of them hides is hidden, so a wrong range hides more and never uncovers another.
 * Not found are values that no sign gives to a name: an argument (`login('…')`), a branch of `switch`, a value that stands before the name it is compared with.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for every source, right after it was read and checked, so what is hidden here reaches neither the model nor the page, whichever step picks the lines.
 *
 * @param lines - The source's lines.
 * @param path - Its path, whose extension says how values are written.
 * @returns As many lines, each at its own index.
 * @example
 * ```ts
 * maskSecretSourceValues(["const API_KEY = 'abc'"], 'src/a.ts')   // => ['const API_KEY = [masked]']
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
