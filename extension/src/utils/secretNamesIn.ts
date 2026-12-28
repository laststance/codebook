import type { TextRange } from './maskedSource'
import {
  secretNameStrength,
  type SecretNameStrength,
} from './secretNameStrength'

/** A name of a secret in a text, with how surely it is one. */
export type SecretNameRange = TextRange & { strength: SecretNameStrength }

/** Any word {@link secretNameStrength} can find in a name; every other part of a source is passed over without a look at its names. */
const SECRET_WORD =
  /pass|pwd|jwt|sid|secret|token|auth|cookie|credential|session|key/gi
const NAME_CHARACTER = /[\w$-]/
const DOTTED_NAME_CHARACTER = /[\w$.-]/
/** The longest quoted key that is judged whole. */
const QUOTED_NAME_LIMIT_CHARS = 80
/** Two words in writing that name a key: `api key`. `private key` is left out, which TypeScript writes for a field named `key`. */
const NAMED_KEY =
  /(?:api|signing|encryption|master|client|auth|session|access|secret)[ \t]$/i

/** Names joined by dots (`api.key`), and how surely they name a secret together. */
type DottedName = TextRange & { strength: SecretNameStrength | undefined }
/** Whether a name says for certain that it holds a secret. */
const isSure = (name: DottedName): name is SecretNameRange =>
  name.strength === 'certain' || name.strength === 'each'

/** Finds the run of characters a place stands in. Called by {@link secretNamesIn} and {@link dottedNameAt}. @example runAround('my_api_key = 1', 7, /\w/) // => { start: 0, end: 10 } */
function runAround(text: string, at: number, characters: RegExp): TextRange {
  let start = at
  while (start > 0 && characters.test(text[start - 1]!)) start--
  let end = at
  while (end < text.length && characters.test(text[end]!)) end++
  return { start, end }
}

/** Finds the text between the quotes around a run, when nothing but a short key stands there: `signing key` of `"signing key"`. Called by {@link nameAt}. */
function quotedAround(text: string, run: TextRange): TextRange | undefined {
  const from = Math.max(0, run.start - QUOTED_NAME_LIMIT_CHARS)
  const before = /["'`]([\w$ .:/-]*)$/.exec(text.slice(from, run.start))
  const after = /^([\w$ .:/-]*)["'`]/.exec(
    text.slice(run.end, run.end + QUOTED_NAME_LIMIT_CHARS),
  )
  return before && after
    ? { start: run.start - before[1]!.length, end: run.end + after[1]!.length }
    : undefined
}

/** Judges the names joined by dots around a place as one. Called by {@link secretNamesIn} once for all the words of such a run, which can be as long as the source. */
function dottedNameAt(text: string, at: number, path: string): DottedName {
  const run = runAround(text, at, DOTTED_NAME_CHARACTER)
  return {
    ...run,
    strength: secretNameStrength(text.slice(run.start, run.end), path),
  }
}

/** Finds two words of writing that name a key together: `api key`. Called by {@link nameAt}. */
function twoWordKeyAt(
  text: string,
  { start, end }: TextRange,
): SecretNameRange | undefined {
  const before = NAMED_KEY.exec(text.slice(Math.max(0, start - 12), start))
  return before && /^keys?$/i.test(text.slice(start, end))
    ? { start: start - before[0].length, end, strength: 'certain' }
    : undefined
}

/** Finds the name of a secret a word is a part of: by itself, with the words before its dots, as a whole key in quotes, or as two words of writing. Called by {@link secretNamesIn}. @param run - The word with what is written against it. */
function nameAt(
  text: string,
  run: TextRange,
  dotted: DottedName,
  path: string,
): SecretNameRange | undefined {
  const named = (range: TextRange): DottedName => ({
    ...range,
    strength: secretNameStrength(text.slice(range.start, range.end), path),
  })
  const word = named(run)
  if (isSure(word)) return word
  if (isSure(dotted)) return dotted
  const quoted = quotedAround(text, run)
  const key = quoted && named(quoted)
  if (key && isSure(key)) return key
  const { strength } = word
  return twoWordKeyAt(text, run) ?? (strength && { ...run, strength })
}

/**
 * Lists the names of secrets a text holds, wherever they stand: in code, in quotes, in a comment.
 * Called by {@link secretRangesOf} for the names that stand in settings, comments and documents.
 * @param text - The whole source.
 * @param path - Its path: a PHP file has names of its own ({@link secretNameStrength}), which other languages use for public values (`appKey` of a push service).
 * @returns The names in order, each with how surely it is one; none overlaps another.
 * @example secretNamesIn('{ "api.key": 1, sortOrder: 2 }', 'a.json') // => [{ start: 3, end: 10, strength: 'certain' }]
 */
export function secretNamesIn(text: string, path = ''): SecretNameRange[] {
  const names: SecretNameRange[] = []
  let readUpTo = 0
  let dotted: DottedName | undefined
  for (const { index } of text.matchAll(SECRET_WORD)) {
    if (index < readUpTo) continue
    const run = runAround(text, index, NAME_CHARACTER)
    if (!dotted || dotted.end <= index) dotted = dottedNameAt(text, index, path)
    const name = nameAt(text, run, dotted, path)
    readUpTo = name?.end ?? run.end
    if (name) names.push(name)
  }
  return names
}
