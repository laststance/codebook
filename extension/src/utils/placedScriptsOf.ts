import {
  extractComponentScriptBlocks,
  type ComponentScriptBlock,
} from './componentScriptLines'
import { lineStartsOf, type TextRange } from './maskedSource'
import { isScriptPath, parsedScriptOf, type SyntaxNode } from './parsedScriptOf'

/** A script of a file, with the way from a node back to the characters it was read from. */
export type PlacedScript = {
  program: SyntaxNode
  /** Where a node stands in the file's lines joined by line feeds. */
  placeOf: (node: SyntaxNode) => TextRange
}

/** The number a node carries under a name; 0 where the parser gives none. Called by {@link placedScript}. */
const numberOf = (node: SyntaxNode, name: 'start' | 'end'): number => {
  const place = node[name]
  return typeof place === 'number' ? place : 0
}

/** Parses one script of a file. Called by {@link placedScriptsOf}. @param starts - Where the lines of the file begin. */
function placedScript(
  { startLine, lines }: ComponentScriptBlock,
  path: string,
  fileLines: readonly string[],
  starts: readonly number[],
): PlacedScript | undefined {
  const program = parsedScriptOf(lines.join('\n'), path, startLine)
  if (!program) return undefined
  // The first line of a component's script can begin behind its tag; every other one is whole.
  const isWhole = lines[0] === fileLines[startLine]
  const shift = isWhole
    ? 0
    : Math.max(0, (fileLines[startLine] ?? '').lastIndexOf(lines[0] ?? ''))
  // The parser counts one line end for each line before the script.
  const before = starts[startLine]! - startLine + shift
  return {
    program,
    placeOf: (node) => ({
      start: before + numberOf(node, 'start'),
      end: before + numberOf(node, 'end'),
    }),
  }
}

/**
 * Parses the scripts of a JavaScript or TypeScript file, or of a component file, and keeps where each node stands, so a figure can show the very characters a node was read from.
 *
 * Called by {@link scriptTypesOf}, {@link scriptLevelsOf} and {@link scriptExpressionsOf}.
 * @param lines - The file's lines.
 * @param path - Its path.
 * @returns The scripts; `undefined` for a file of another language, and for one with a script that cannot be read without a guess.
 * @example
 * const [script] = placedScriptsOf(['type A = B'], 'src/a.ts')!
 * script.placeOf(script.program) // => { start: 0, end: 10 }
 */
export function placedScriptsOf(
  lines: readonly string[],
  path: string,
): PlacedScript[] | undefined {
  if (!isScriptPath(path)) return undefined
  const starts = lineStartsOf(lines.join('\n'))
  const scripts = extractComponentScriptBlocks(lines, path).map((block) =>
    placedScript(block, path, lines, starts),
  )
  return scripts.every((script) => script !== undefined) ? scripts : undefined
}
