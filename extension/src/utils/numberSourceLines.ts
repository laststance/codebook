import type { OneBasedLine } from '../domainTypes'

/**
 * Writes a source text with each line after its one-based number and a tab, so an agent takes the line of a citation or a stop from Codebook's answer instead of counting lines; called by {@link StudyService.source} for `codebook_source` and by {@link readRepositoryResource} for a book's cited source.
 * Lines are split as `lineCount` and every citation check split them (CRLF, CR and LF each end one line), so the numbers are the ones Codebook checks; the numbered copy is computed for the answer and never stored.
 * @param text - The exact source text.
 * @param firstLine - The first line to give, from 1.
 * @param lastLine - The last one; without it, all to the end.
 * @returns
 * - One line per line of `text`, each `<number>\t<line>`, joined with LF
 * - A blank line as its number and the tab alone
 * - A text that ends with a line end gets one last numbered empty line, as `lineCount` counts it
 * @example
 * numberSourceLines('const a = 1\n\nexport const b = a') // => '1\tconst a = 1\n2\t\n3\texport const b = a'
 * numberSourceLines('a\r\n') // => '1\ta\n2\t'
 * numberSourceLines('a\nb\nc', 2, 2) // => '2\tb'
 */
export function numberSourceLines(
  text: string,
  firstLine = 1,
  lastLine?: OneBasedLine,
): string {
  return text
    .split(/\r\n|\r|\n/)
    .slice(firstLine - 1, lastLine)
    .map((line, index) => `${firstLine + index}\t${line}`)
    .join('\n')
}
