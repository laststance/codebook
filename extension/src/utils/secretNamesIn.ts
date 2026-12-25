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

/** Finds the run of characters a place stands in. Called by {@link nameAt}. @example runAround('my_api_key = 1', 7, /\w/) // => { start: 0, end: 10 } */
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

/** Finds the name of a secret a word is a part of: by itself, with the words before its dots, as a whole key in quotes, or as two words of writing. Called by {@link secretNamesIn}. */
function nameAt(text: string, at: number): TextRange | undefined {
  const isSecret = ({ start, end }: TextRange): boolean =>
    isSecretName(text.slice(start, end))
  const run = runAround(text, at, NAME_CHARACTER)
  if (isSecret(run)) return run
  const dotted = runAround(text, at, DOTTED_NAME_CHARACTER)
  if (isSecret(dotted)) return dotted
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
  for (const { index } of text.matchAll(SECRET_WORD)) {
    if (index < readUpTo) continue
    const name = nameAt(text, index)
    readUpTo = name?.end ?? runAround(text, index, NAME_CHARACTER).end
    if (name) names.push(name)
  }
  return names
}
