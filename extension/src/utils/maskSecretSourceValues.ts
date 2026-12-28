import { REDACTION_MASK } from '../constants'

import { givenSecretRangesOf } from './givenSecretRangesOf'
import { knownSecretRangesOf } from './knownSecretRangesOf'
import {
  lineStartsOf,
  withWordsBetweenTags,
  type TextRange,
} from './maskedSource'
import { secretNamesIn, type SecretNameRange } from './secretNamesIn'
import { lineAt } from './sourcePlaces'
import { textRegionsOf, type NonCodeRegion } from './textRegionsOf'
import {
  writtenSecretRangesOf,
  type WritingForm,
  type WrittenName,
} from './writtenSecretRangesOf'
import { yamlSecretRangesOf } from './yamlSecretRangesOf'

/** Settings whose values can stand on the lines below their name. */
const YAML_PATH = /\.ya?ml$/i
/** How a file without quote marks around its values gives them; every other one is code with writing in its comments and texts. */
const FORMS: readonly [path: RegExp, form: WritingForm][] = [
  [/\.(?:ini|cfg|cnf|properties|env|xml|plist)$|(?:^|\/)\.env/i, 'settings'],
  [
    /\.conf$|(?:^|\/)(?:Dockerfile|Containerfile|Caddyfile)[^/]*$/i,
    'directives',
  ],
  [/\.(?:mdx?|rst|adoc|txt)$/i, 'prose'],
  [/\.(?:sh|bash|zsh|fish|ya?ml)$|(?:^|\/)[^./]+$/i, 'commands'],
]
/** A line that is a comment in any settings file. */
const COMMENT_LINE = /^\s*(?:[#;!]|\/\/|<!--)/
/** Whatever can name a secret; a source without it is read no further. */
const MAY_NAME_SECRET =
  /pass|pwd|jwt|sid|secret|token|auth|cookie|credential|session|key|identified/i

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

/** Reads the names of a file that holds no code: all of them stand in its own form, those of a comment in prose. Called by {@link writtenNamesOf}. */
function namesOfSettings(
  text: string,
  form: WritingForm,
  names: readonly SecretNameRange[],
): WrittenName[] {
  const lineStarts = lineStartsOf(text)
  return names.map((name) => {
    const lineStart = lineStarts[lineAt(lineStarts, name.start)]!
    const isComment = COMMENT_LINE.test(text.slice(lineStart, name.start))
    return { ...name, form: isComment ? 'prose' : form, textEnd: text.length }
  })
}

/** Tells for each name of a secret that stands in writing how the text around it is written; a name of the code itself is left out. Called by {@link secretRangesOf}. */
function writtenNamesOf(
  text: string,
  form: WritingForm | undefined,
  names: readonly SecretNameRange[],
  regions: readonly NonCodeRegion[],
): WrittenName[] {
  if (form && form !== 'commands') return namesOfSettings(text, form, names)
  let index = 0
  return names.flatMap((name): WrittenName[] => {
    while ((regions[index]?.end ?? Infinity) <= name.start) index++
    const region = regions[index]
    if (!region || region.start > name.start)
      return form ? [{ ...name, form, textEnd: text.length }] : []
    const isPattern = region.kind === 'regex'
    return isPattern ? [] : [{ ...name, form: 'prose', textEnd: region.end }]
  })
}

/**
 * Finds what {@link maskSecretSourceValues} hides of a source, so a figure of the Wiki can also refuse words that repeat a value of it ({@link createHiddenTextCheck}).
 * Called by {@link maskSecretSourceValues} and by the figures' reading of a source ({@link readFigureSource}).
 * @param lines - The source's lines.
 * @param path - Its path, whose extension says how values are written.
 * @returns The hidden parts of the lines joined by line feeds, in order; none overlaps another.
 * @example secretRangesOf(["login('ann', password = 'plum')"], 'src/a.ts') // => [{ start: 24, end: 30 }]
 */
export function secretRangesOf(
  lines: readonly string[],
  path: string,
): TextRange[] {
  const text = lines.join('\n')
  const known = knownSecretRangesOf(text)
  if (!MAY_NAME_SECRET.test(text)) return joinedRanges(known)
  const textRegions = textRegionsOf(text, path)
  const regions = withWordsBetweenTags(text, path, textRegions)
  const names = secretNamesIn(text, path)
  const form = FORMS.find(([known]) => known.test(path))?.[1]
  const written = writtenNamesOf(text, form, names, regions)
  const inCode = (): TextRange[] =>
    form === 'prose' || form === 'directives'
      ? []
      : givenSecretRangesOf(text, path, textRegions)
  return joinedRanges([
    ...known,
    ...writtenSecretRangesOf(text, written),
    ...(YAML_PATH.test(path) ? yamlSecretRangesOf(text, names) : inCode()),
  ])
}

/**
 * Hides the secrets of a source before a Wiki question reads it or a figure shows it: the written values that could themselves be a credential, and nothing around them.
 *
 * Why by the value and not by the line: the code about a sign-in, a session or a token is what a learner asks about, and a line that names a secret nearly never holds one. Names, calls, types, paths, messages and comments are shown.
 * Every range is found in the text as it was read, and all are masked at once: a search in a text that is masked in part misses what the mask broke.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for every source, right after it was read and checked, so what is hidden here reaches neither the model nor the page, whichever step picks the lines.
 *
 * @param lines - The source's lines.
 * @param path - Its path, whose extension says how values are written.
 * @param ranges - What is hidden of it, for a caller that has found it already ({@link secretRangesOf}).
 * @returns As many lines, each at its own index.
 * @example
 * ```ts
 * maskSecretSourceValues(["const password = 'plum' // old"], 'src/a.ts') // => ['const password = [masked] // old']
 * maskSecretSourceValues(["form.get('password')"], 'src/a.ts')           // => ["form.get('password')"]
 * maskSecretSourceValues(['TOKEN=plum ./run'], 'run.sh')                 // => ['TOKEN=[masked] ./run']
 * ```
 */
export function maskSecretSourceValues(
  lines: readonly string[],
  path: string,
  ranges: readonly TextRange[] = secretRangesOf(lines, path),
): string[] {
  return maskRanges(lines.join('\n'), ranges).split('\n')
}
