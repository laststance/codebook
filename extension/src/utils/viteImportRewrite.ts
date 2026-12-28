import type { OneBasedLine } from '../domainTypes'

/** Line separators that V8 counts as line ends and an editor does not, so line numbers of the page and the file would differ. */
const UNSUPPORTED_LINE_SEPARATORS = /[\u2028\u2029]/

/** The line ends of a module's text. */
const LINE_BREAK = /\r\n|\r|\n/

/**
 * Lists the lines of a plain JavaScript file that do not stand at their place, unchanged, in what Vite's own import analysis made of it.
 *
 * Why it exists: Vite writes served addresses into the imports, unpacks the names of a CommonJS package beside its import, and puts `import.meta.env` and `import.meta.hot` before the first line, all without a source map. Every other line is the same code at the same place in the file and in the page, so a stop can stand there. Called by {@link createViteTransformObserver}, which has proved that nothing but Vite's own plugins stood between the two texts.
 *
 * @param preCode - The module as it entered Vite's import analysis.
 * @param postCode - The module as Vite serves it.
 * @returns
 * - The 1-based lines that Vite rewrote; when it added or removed a line, every line from the first difference on
 * - `undefined` when a line separator makes the two line counts disagree
 * @example
 * linesRewrittenByVite("import './a.js'\nrun()\n", 'import "/src/a.js"\nrun()\n') // => [1]
 */
export function linesRewrittenByVite(
  preCode: string,
  postCode: string,
): OneBasedLine[] | undefined {
  if (
    UNSUPPORTED_LINE_SEPARATORS.test(preCode) ||
    UNSUPPORTED_LINE_SEPARATORS.test(postCode)
  )
    return undefined
  const before = preCode.split(LINE_BREAK)
  const after = postCode.split(LINE_BREAK)
  const firstDifference = before.findIndex(
    (text, index) => text !== after[index],
  )
  // Nothing of the file changed; Vite only added lines behind it.
  if (firstDifference === -1) return []
  const areLinesMoved = before.length !== after.length
  return before.flatMap((text, index) =>
    text !== after[index] || (areLinesMoved && index > firstDifference)
      ? [index + 1]
      : [],
  )
}

/** Tells whether any 1-based line in `changedLines` falls inside `[startLine, endLine]` inclusive. */
export function lineIntersectsRange(
  changedLines: readonly number[],
  startLine: OneBasedLine,
  endLine: OneBasedLine,
): boolean {
  return changedLines.some((line) => line >= startLine && line <= endLine)
}
