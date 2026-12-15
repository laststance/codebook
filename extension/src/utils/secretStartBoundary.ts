/**
 * A terminal escape sequence whose last character can be a letter or a digit: a control sequence (`ESC [`, or U+009B, then parameters, intermediates and a final character, as in a color code `ESC[32m`) or a two-part escape (`ESC`, intermediates, a final character, as in `ESC(B`). An operating system command or another control string ends in BEL, `ESC \` or U+009C, which no token rule takes for part of a word, so it needs no entry here.
 * Unbounded on purpose: inside a lookbehind each position reads back only over the run of sequence characters right before it, and a run is read by the one position after its final character, so the scan stays linear in the text however long a parameter list is.
 */
const SEQUENCE_ENDING_IN_LETTER =
  '(?:\\u001b\\[|\\u009b)[0-?]*[ -/]*[@-~]|\\u001b[ -/]*[0-~]'

/**
 * Gives the left boundary of a secret's start as a regular-expression source: no character of the given class right before it, or the end of a terminal escape sequence right before it.
 * Why: a test that prints a token in color writes `ESC[32m` right before it, and the `m` that ends the color code would otherwise read as a letter of the same word, so neither the stream nor whole-text masking would see the token. The terminal keeps its colors, so the sequences stay in the text and the boundary must read them. Called once per pattern when {@link redactSecretText} and {@link createOutputRedactor} build their token rules, so both read the same boundary.
 * @param precedingClass - The character class (a regular-expression source such as `[A-Za-z0-9]`) that must not come right before the start.
 * @returns A non-capturing source, so the capture groups of the pattern it starts keep their numbers.
 * @example
 * new RegExp(`${secretStartBoundary('[A-Za-z0-9]')}ghp_`).test('\u001b[32mghp_') // => true
 * new RegExp(`${secretStartBoundary('[A-Za-z0-9]')}ghp_`).test('xghp_') // => false
 */
export function secretStartBoundary(precedingClass: string): string {
  return `(?:(?<!${precedingClass})|(?<=${SEQUENCE_ENDING_IN_LETTER}))`
}
