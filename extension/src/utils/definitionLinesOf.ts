import {
  blocksAroundLine,
  blockSourceOf,
  type BlockSource,
} from './blocksAroundLine'
import { codeOnlyLines } from './codeOnlyLines'
import { declarationOnLine } from './declarationOnLine'
import { escapeRegExp } from './escapeRegExp'

/** A source as the search for definitions reads it: its lines, the lines without comments and texts, and its blocks of code. */
export type DeclarationSource = {
  path: string
  lines: readonly string[]
  codeLines: readonly string[]
  /** Reads the blocks once, when the first definition of the source is quoted. */
  blocks: () => BlockSource
}

/** The lines a definition brings into an excerpt. */
export type DefinitionLines = {
  lines: number[]
  /** Those of them that define the name: the declaration with the attributes or decorators above it and what follows, not the comment above it. */
  neededLines: number[]
  /** Whether it is a function, a method or a type, not a value, whose own names are followed. */
  isUnit: boolean
}

/** Prepares a source for the search for definitions. Called once per source by {@link definitionsOfQuotedNames}. @example declarationSourceOf({ path: 'a.py', lines: ['rows = 5 # few'] }).codeLines // => ['rows = 5 '] */
export function declarationSourceOf({
  path,
  lines,
}: {
  path: string
  lines: readonly string[]
}): DeclarationSource {
  let blocks: BlockSource | undefined
  return {
    path,
    lines,
    codeLines: codeOnlyLines(lines, path),
    blocks: () => (blocks ??= blockSourceOf(lines, path)),
  }
}

/** Counts a line's leading blanks. @example indentationOf('  a') // => 2 */
export function indentationOf(line: string): number {
  return line.length - line.trimStart().length
}

/** Builds the pattern of a name that stands alone, in its own case. Called by {@link lexicalPlaceOf}. @example wholeName('ROWS').test('MAX_ROWS') // => false */
export function wholeName(name: string): RegExp {
  return new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`)
}

/**
 * Lists the lines of a source that declare a name, in its own case; a comment or a text that quotes a declaration is none.
 * Called by {@link definitionsOfQuotedNames} for the modules a source imports and for every source, and by the searches in one source below.
 * @param source - The source as {@link declarationSourceOf} reads it.
 * @param name - The name as the code writes it.
 * @returns The zero-based lines, in order.
 * @example declarationLinesOf(declarationSourceOf({ path: 'a.ts', lines: ['const ROWS = 5', 'show(ROWS)'] }), 'ROWS') // => [0]
 */
export function declarationLinesOf(
  { path, codeLines }: DeclarationSource,
  name: string,
): number[] {
  return codeLines.flatMap((code, index) =>
    // Most lines do not hold the name, so none of them is read further.
    code.includes(name) &&
    declarationOnLine(code, path, codeLines[index + 1])?.name === name
      ? [index]
      : [],
  )
}

/**
 * Gives the lines a definition brings: the declaration with its body, its attributes and the comment above it ({@link blocksAroundLine}).
 * Called by {@link definitionsOfQuotedNames} for each definition it found.
 * @param source - The source that holds the definition.
 * @param declaration - The zero-based line that declares the name.
 * @returns The lines in order, and whether they are a function, a method or a type.
 * @example definitionLinesOf(source, 20) // => { lines: [19, 20], neededLines: [20], isUnit: false } for a constant under its comment
 */
export function definitionLinesOf(
  source: DeclarationSource,
  declaration: number,
): DefinitionLines {
  const { path, codeLines } = source
  const blocks = source.blocks()
  const { first, last } = blocksAroundLine(blocks, declaration)[0] ?? {
    first: declaration,
    last: declaration,
  }
  const lines = Array.from({ length: last - first + 1 }, (_, at) => first + at)
  return {
    lines,
    neededLines: lines.filter(
      (line) => line >= declaration || !blocks.commentLines.has(line),
    ),
    isUnit: Boolean(
      declarationOnLine(
        codeLines[declaration]!,
        path,
        codeLines[declaration + 1],
      )?.isUnit,
    ),
  }
}
