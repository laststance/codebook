import { WIKI_DEFINITION_VALUE_LINE_LIMIT } from '../constants'

import { codeOnlyLines } from './codeOnlyLines'
import { codeUnitOfLine } from './codeUnitOfLine'
import { declarationViewOf } from './declarationView'
import { declaredNamesOf } from './declaredNamesOf'
import { declaresPriorityTerm } from './declaresPriorityTerm'
import { escapeRegExp } from './escapeRegExp'

/** A source as the search for definitions reads it: its lines, the lines as the declaration rules read them, and the lines without comments and texts. */
export type DeclarationSource = {
  path: string
  lines: readonly string[]
  ruleLines: readonly string[]
  codeLines: readonly string[]
}

/** The lines a definition brings into an excerpt. */
export type DefinitionLines = {
  lines: number[]
  /** Those of them that define the name: the declaration with the attributes or decorators above it and what follows, not the comment above it. */
  neededLines: number[]
  /** Whether it is a function, a method or a class, which brings its whole body. */
  isUnit: boolean
}

/** Prepares a source for the search for definitions. Called once per source by {@link definitionsOfQuotedNames}. @example declarationSourceOf({ path: 'a.swift', lines: ['static let rows = 5'] }).ruleLines // => ['let rows = 5'] */
export function declarationSourceOf(source: {
  path: string
  lines: readonly string[]
}): DeclarationSource {
  return {
    path: source.path,
    lines: source.lines,
    ruleLines: declarationViewOf(source.lines, source.path),
    codeLines: codeOnlyLines(source.lines, source.path),
  }
}

/** Counts a line's leading blanks. @example indentationOf('  a') // => 2 */
export function indentationOf(line: string): number {
  return line.length - line.trimStart().length
}

/** Builds the pattern of a name that stands alone, in its own case. Called by {@link declarationLinesOf} and {@link lexicalPlaceOf}. @example wholeName('ROWS').test('MAX_ROWS') // => false */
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
  source: DeclarationSource,
  name: string,
): number[] {
  const pattern = wholeName(name)
  return source.ruleLines.flatMap((line, index) =>
    line.includes(name) &&
    pattern.test(source.codeLines[index]!) &&
    declaresPriorityTerm(line, [name])
      ? [index]
      : [],
  )
}

/** Tells whether a line is a comment or one of its lines. Called by {@link valueLinesOf}. @example isCommentLine('  // rows') // => true */
function isCommentLine(source: DeclarationSource, index: number): boolean {
  const line = source.lines[index]
  return (
    line !== undefined &&
    line.trim() !== '' &&
    source.codeLines[index]!.trim() === ''
  )
}

/** Tells whether a line is an attribute or a decorator of what follows: `#[cfg(feature = "fast")]`, `@Input()`. Called by {@link valueLinesOf}. @example isAttributeLine(source, 3) // => true */
function isAttributeLine(source: DeclarationSource, index: number): boolean {
  return /^\s*(?:#\[.*\]|@[\w.]+(?:\(.*\))?)\s*$/.test(
    source.codeLines[index] ?? '',
  )
}

/** Finds the last line of a value: the one that closes its brackets, or the declaration's own. Called by {@link valueLinesOf}. @example lastValueLineOf(source, 0) // => 2 for `[`, `  1,`, `]` */
function lastValueLineOf(source: DeclarationSource, first: number): number {
  let depth = 0
  const limit = Math.min(
    source.codeLines.length,
    first + WIKI_DEFINITION_VALUE_LINE_LIMIT,
  )
  for (let index = first; index < limit; index++) {
    const code = source.codeLines[index]!
    depth += (code.match(/[([{]/g) ?? []).length
    depth -= (code.match(/[)\]}]/g) ?? []).length
    // A line that ends with an operator goes on.
    if (depth <= 0 && !/[=+\-*/|&?:,(]\s*$/.test(code)) return index
  }
  return limit - 1
}

/** Gives the lines of a value: its declaration, then as much of the attributes and the comment above it as {@link WIKI_DEFINITION_VALUE_LINE_LIMIT} leaves, its nearest lines first. Called by {@link definitionLinesOf}. @example valueLinesOf(source, 20) // => [19, 20] */
function valueLinesOf(
  source: DeclarationSource,
  declaration: number,
): number[] {
  const last = lastValueLineOf(source, declaration)
  let first = declaration
  while (
    last - first + 1 < WIKI_DEFINITION_VALUE_LINE_LIMIT &&
    (isCommentLine(source, first - 1) || isAttributeLine(source, first - 1))
  )
    first -= 1
  return Array.from({ length: last - first + 1 }, (_, offset) => first + offset)
}

/**
 * Gives the lines a definition brings: a function, method or class whole with its comment, within the limit of one code unit; anything else, and a function too long for that, its declaration and the comment above it.
 * Called by {@link definitionsOfQuotedNames} for each definition it found.
 * @param source - The source that holds the definition.
 * @param declaration - The zero-based line that declares the name.
 * @returns The lines in order, and whether they are a whole unit.
 * @example definitionLinesOf(source, 20) // => { lines: [19, 20], neededLines: [20], isUnit: false } for a constant under its comment
 */
export function definitionLinesOf(
  source: DeclarationSource,
  declaration: number,
): DefinitionLines {
  const isUnit = declaredNamesOf([source.ruleLines[declaration]!]).length > 0
  const unit = isUnit
    ? codeUnitOfLine(source.ruleLines, declaration, source.path)
    : undefined
  const lines = unit ?? valueLinesOf(source, declaration)
  return {
    lines,
    neededLines: lines.filter(
      (line) => line >= declaration || source.codeLines[line]!.trim() !== '',
    ),
    isUnit,
  }
}
