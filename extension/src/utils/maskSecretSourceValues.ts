import { REDACTION_MASK } from '../constants'

import { codeSecretRangesOf } from './codeSecretRangesOf'
import { knownSecretRangesOf } from './knownSecretRangesOf'
import {
  languageOf,
  lineStartsOf,
  maskedSourceOf,
  type MaskedSource,
  type TextRange,
} from './maskedSource'
import { phpValueStartOf } from './phpValueStartOf'
import { secretLineRangesOf } from './secretLineRangesOf'
import { secretNamesIn } from './secretNamesIn'
import { secretValueStartOf, type ValueStart } from './secretValueStartOf'
import { lineAt } from './sourcePlaces'
import { yamlSecretRangesOf } from './yamlSecretRangesOf'

/** Code in which `#` begins a comment, scripts without an extension among it. */
const HASH_COMMENT_PATH = /(?:\.(?:py|rb|php)|(?:^|\/)[^./]+)$/i
/** Settings whose values can stand on the lines below their name. */
const YAML_PATH = /\.ya?ml$/i

/** The mask of a hidden part, with the line ends the part held, so every line keeps its number. @example hiddenText('a\nb') // => '[masked]\n' */
function hiddenText(hidden: string): string {
  return `${REDACTION_MASK}${hidden.replace(/[^\n]/g, '')}`
}

/** Joins ranges that overlap, in order. Called by {@link secretRangesOf}. @example joinedRanges([{ start: 4, end: 9 }, { start: 0, end: 5 }]) // => [{ start: 0, end: 9 }] */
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

/** Replaces parts of a text, in order and apart, by {@link REDACTION_MASK}. Called by {@link maskSecretSourceValues}. @example maskRanges("a = 'b'", [{ start: 4, end: 7 }]) // => 'a = [masked]' */
function maskRanges(text: string, ranges: readonly TextRange[]): string {
  const pieces: string[] = []
  let copiedUpTo = 0
  for (const { start, end } of ranges) {
    pieces.push(
      text.slice(copiedUpTo, start),
      hiddenText(text.slice(start, end)),
    )
    copiedUpTo = end
  }
  pieces.push(text.slice(copiedUpTo))
  return pieces.join('')
}

/** Makes the test whether a comment, a text or words between tags hold a name together with its value, for names in the order of the source: nothing there is code. Called by {@link valuesOnOtherLinesOf}. */
function createWrittenTest({
  written,
}: MaskedSource): (name: TextRange, value: ValueStart | undefined) => boolean {
  let index = 0
  return (name, value) => {
    while ((written[index]?.end ?? Infinity) <= name.start) index++
    const region = written[index]
    // The value of a key in quotes (`"apiKey": …`) begins after its quotes, so it is code.
    return (
      region !== undefined &&
      region.start <= name.start &&
      (value?.start ?? name.end) < region.end
    )
  }
}

/** Lists the values that the structure of code, JSON or TOML gives to a name of a secret on other lines than its own, as far as it can be read: the line of the name itself is hidden by {@link secretLineRangesOf}. Called by {@link maskSecretSourceValues}. */
function valuesOnOtherLinesOf(
  source: MaskedSource,
  names: readonly TextRange[],
): TextRange[] {
  const { text, lineStarts } = source
  const isWritten = createWrittenTest(source)
  const codeRangesOf = codeSecretRangesOf(source)
  return names.flatMap((name) => {
    const value =
      (source.isPhp ? phpValueStartOf(source, name) : undefined) ??
      secretValueStartOf(text, name.end)
    if (isWritten(name, value)) return []
    const line = lineAt(lineStarts, name.start)
    const lineEnd = (lineStarts[line + 1] ?? text.length + 1) - 1
    return codeRangesOf(name, value).filter(
      ({ start, end }) => start < lineStarts[line]! || end > lineEnd,
    )
  })
}

/**
 * Finds what {@link maskSecretSourceValues} hides of a source, so a figure of the Wiki can also refuse words that repeat a value of it ({@link createHiddenTextCheck}).
 * Called by {@link maskSecretSourceValues} and by the figures' reading of a source ({@link readFigureSource}).
 * @param lines - The source's lines.
 * @param path - Its path, whose extension says how values are written.
 * @returns The hidden parts of the lines joined by line feeds, in order; none overlaps another.
 * @example secretRangesOf(["login(token, 'abc', 5)"], 'src/a.ts') // => [{ start: 13, end: 22 }]
 */
export function secretRangesOf(
  lines: readonly string[],
  path: string,
): TextRange[] {
  const text = lines.join('\n')
  const names = secretNamesIn(text, path)
  const known = knownSecretRangesOf(text)
  // Only a source that names a secret is read further.
  if (!names.length) return joinedRanges(known)
  const language = languageOf(path, lines[0] ?? '')
  const onNamedLines = secretLineRangesOf(text, lineStartsOf(text), names, {
    isCode: language === 'names' || language === 'opaque',
    hasHashComments: HASH_COMMENT_PATH.test(path),
  })
  if (YAML_PATH.test(path))
    return joinedRanges([
      ...known,
      ...onNamedLines,
      ...yamlSecretRangesOf(text, names),
    ])
  const onOtherLines =
    language === 'writing'
      ? []
      : valuesOnOtherLinesOf(maskedSourceOf(text, path, language), names)
  return joinedRanges([...known, ...onNamedLines, ...onOtherLines])
}

/**
 * Hides the secrets of a source before a Wiki question reads it. On a line that names a secret ({@link isSecretName}) everything from the first quote mark or digit is hidden, and in settings, scripts, comments and documents everything behind the name ({@link secretLineRangesOf}). Keys of a known shape under any name ({@link knownSecretRangesOf}) are hidden everywhere. Line numbers stay.
 *
 * Why by the line: which literal a name is given to can be written in more ways than any search knows, and each round of review found another one. A line holds nearly all of them, and the rule can be said in a sentence.
 * A value on another line than its name can still be sent; one the structure of code gives to the name is hidden there too, without a promise.
 * Every range is found in the text as it was read, and all are masked at once: a search in a text that is masked in part misses what the mask broke.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for every source, right after it was read and checked, so what is hidden here reaches neither the model nor the page, whichever step picks the lines.
 *
 * @param lines - The source's lines.
 * @param path - Its path, whose extension says how values are written.
 * @param ranges - What is hidden of it, for a caller that has found it already ({@link secretRangesOf}).
 * @returns As many lines, each at its own index.
 * @example
 * ```ts
 * maskSecretSourceValues(["login(token, 'abc', 5)"], 'src/a.ts')  // => ['login(token, [masked]']
 * maskSecretSourceValues(['const token = await read()'], 'a.ts')  // => ['const token = await read()']
 * maskSecretSourceValues(['TOKEN=abc'], 'run.sh')                 // => ['TOKEN[masked]']
 * ```
 */
export function maskSecretSourceValues(
  lines: readonly string[],
  path: string,
  ranges: readonly TextRange[] = secretRangesOf(lines, path),
): string[] {
  return maskRanges(lines.join('\n'), ranges).split('\n')
}
