import { isSecretName } from './isSecretName'
import type { TextRange } from './maskedSource'

/** Any word {@link isSecretName} can find at the end of a name; every other part of a source is passed over without a look at its names. */
const SECRET_WORD =
  /pass|pwd|jwt|sid|secret|token|authorization|cookie|credential|session|key/gi
const NAME_CHARACTER = /[\w$-]/
const DOTTED_NAME_CHARACTER = /[\w$.-]/
/** The longest quoted key that is judged whole. */
const QUOTED_NAME_LIMIT_CHARS = 80
/** Two words in writing that name a key: `api key`. `private key` is left out, which TypeScript writes for a field named `key`. */
const NAMED_KEY =
  /(?:api|signing|encryption|master|client|auth|session|access|secret)[ \t]$/i

/** Names joined by dots (`api.key`), and whether they name a secret together. */
type DottedName = TextRange & { isSecret: boolean }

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
function dottedNameAt(text: string, at: number): DottedName {
  const run = runAround(text, at, DOTTED_NAME_CHARACTER)
  return { ...run, isSecret: isSecretName(text.slice(run.start, run.end)) }
}

/** Finds the name of a secret a word is a part of: by itself, with the words before its dots, as a whole key in quotes, or as two words of writing. Called by {@link secretNamesIn}. @param run - The word with what is written against it. */
function nameAt(
  text: string,
  run: TextRange,
  dotted: DottedName,
): TextRange | undefined {
  const isSecret = ({ start, end }: TextRange): boolean =>
    isSecretName(text.slice(start, end))
  if (isSecret(run)) return run
  if (dotted.isSecret) return { start: dotted.start, end: dotted.end }
  const quoted = quotedAround(text, run)
  if (quoted && isSecret(quoted)) return quoted
  const wordBefore = NAMED_KEY.exec(
    text.slice(Math.max(0, run.start - 12), run.start),
  )
  return wordBefore && /^keys?$/i.test(text.slice(run.start, run.end))
    ? { start: run.start - wordBefore[0].length, end: run.end }
    : undefined
}

/**
 * Lists the names of secrets a text holds, wherever they stand: in code, in quotes, in a comment.
 * Called by {@link maskSecretSourceValues} for each source; a line that holds one is hidden by the rule of its language.
 * @param text - The whole source.
 * @returns The names in order; none overlaps another.
 * @example secretNamesIn('{ "api.key": 1, sortKey: 2 }') // => [{ start: 3, end: 10 }]
 */
export function secretNamesIn(text: string): TextRange[] {
  const names: TextRange[] = []
  let readUpTo = 0
  let dotted: DottedName | undefined
  for (const { index } of text.matchAll(SECRET_WORD)) {
    if (index < readUpTo) continue
    const run = runAround(text, index, NAME_CHARACTER)
    if (!dotted || dotted.end <= index) dotted = dottedNameAt(text, index)
    const name = nameAt(text, run, dotted)
    readUpTo = name?.end ?? run.end
    if (name) names.push(name)
  }
  return names
}
