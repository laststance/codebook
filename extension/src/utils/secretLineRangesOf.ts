import type { TextRange } from './maskedSource'
import { lineAt } from './sourcePlaces'

/** A quote mark or a digit: what every literal of every language begins with. */
const QUOTE_OR_DIGIT = /["'`\d]/
/** Where a comment begins on a line of code. */
const COMMENT_SIGN = /\/\/|\/\*|<!--|^\s*\*(?![^\s/])/
/** The same where `#` begins one too. */
const HASH_COMMENT_SIGN = /\/\/|\/\*|<!--|^\s*\*(?![^\s/])|(?<![^\s;])#/

/** How a file is read: whether its bare words are names, and whether `#` begins a comment. */
type SecretLineForm = { isCode: boolean; hasHashComments: boolean }

/** Finds where a line of code stops being names and operators: at the first quote mark or digit, and in a comment behind the name. Called by {@link secretLineRangesOf}. @example hiddenFromInCode('login(token, "a")', 11, false) // => 13 */
function hiddenFromInCode(
  line: string,
  nameEnd: number,
  hasHashComments: boolean,
): number {
  const literal = line.search(QUOTE_OR_DIGIT)
  const comment = line.search(
    hasHashComments ? HASH_COMMENT_SIGN : COMMENT_SIGN,
  )
  return Math.min(
    literal === -1 ? line.length : literal,
    comment === -1 ? line.length : Math.max(comment, nameEnd),
  )
}

/** Finds where a line of settings, commands or writing is hidden from: behind the name, or at the first quote mark or digit before that. The quote mark right before the name (`"token": …`) hides nothing. Called by {@link secretLineRangesOf}. @example hiddenFromInWriting('"token": 5', { start: 1, end: 6 }) // => 6 */
function hiddenFromInWriting(line: string, name: TextRange): number {
  const first = line.search(QUOTE_OR_DIGIT)
  if (first !== -1 && first < name.start - 1) return first
  const inName = line.slice(name.start, name.end).search(QUOTE_OR_DIGIT)
  return inName === -1 ? name.end : name.start + inName
}

/**
 * Lists what is hidden of the lines that name a secret: everything from the first quote mark or digit to the end of the line, and in settings, scripts, comments and documents everything behind the name.
 *
 * Why no reading of the literals: what a quote, a comment or a bracket means differs by language, and every reader of them let some value out. Before the first quote mark or digit stand only names and operators, so a signature stays whole.
 * Called by {@link maskSecretSourceValues} for every source that names a secret.
 *
 * @param text - The source.
 * @param lineStarts - Where each line begins.
 * @param names - The names of secrets in it, in order.
 * @param form - How the file is read.
 * @returns One range for each line that hides something, up to the end of the line.
 * @example secretLineRangesOf("login(token, 'a')", [0], [{ start: 6, end: 11 }], { isCode: true, hasHashComments: false }) // => [{ start: 13, end: 17 }]
 */
export function secretLineRangesOf(
  text: string,
  lineStarts: readonly number[],
  names: readonly TextRange[],
  { isCode, hasHashComments }: SecretLineForm,
): TextRange[] {
  const ranges: TextRange[] = []
  let readUpTo = -1
  for (const name of names) {
    // The first name of a line hides what stands behind the others too.
    if (name.start <= readUpTo) continue
    const lineIndex = lineAt(lineStarts, name.start)
    const start = lineStarts[lineIndex]!
    const end = (lineStarts[lineIndex + 1] ?? text.length + 1) - 1
    readUpTo = end
    const line = text.slice(start, end)
    const inLine = { start: name.start - start, end: name.end - start }
    const from = isCode
      ? hiddenFromInCode(line, inLine.end, hasHashComments)
      : hiddenFromInWriting(line, inLine)
    const hidden = line.slice(from)
    const blanks = hidden.length - hidden.trimStart().length
    ranges.push({ start: start + from + blanks, end })
  }
  return ranges
}
