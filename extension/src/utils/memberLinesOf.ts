import type { ZeroBasedLine } from '../domainTypes'

import {
  declarationLinesOf,
  indentationOf,
  type DeclarationSource,
} from './definitionLinesOf'
import { escapeRegExp } from './escapeRegExp'
import { linesAround } from './linesAround'

/** A line of an owner's body with the text of it that stands directly in the body. */
type BodyLine = { line: ZeroBasedLine; code: string }

/** The head of a type; the head of a function, a loop or a condition can hold one of these words too. */
const TYPE_HEAD =
  /^(?!\s*(?:def|fun|func|fn|function|for|if|while|guard|switch|return)\b).*\b(?:class|struct|enum|actor|extension|impl|trait|protocol|interface|object|record)\b/

/** Sources whose bodies have no braces. */
const INDENTED_BODIES = /\.(?:pyi?|rb)$/i

/** Reads one line of a body from the depth of braces it begins at. Called by {@link directBodyOf}. @returns The depth after it, what of it stands directly in the body, and whether it closes the body. @example readBodyLine('  ROWS: 5 }', 1) // => { depth: 0, direct: '  ROWS: 5 ', isClosed: true } */
function readBodyLine(
  code: string,
  depthBefore: number,
): { depth: number; direct: string; isClosed: boolean } {
  let depth = depthBefore
  let direct = ''
  for (const character of code) {
    // A brace that closes something before the owner opens no body and ends none.
    if (character === '}' && depth > 0) {
      depth -= 1
      if (depth === 0) return { depth, direct, isClosed: true }
    }
    if (depth === 1) direct += character
    if (character === '{') depth += 1
  }
  return { depth, direct, isClosed: false }
}

/**
 * Lists the lines of an owner's own body with the text of each that stands directly in it: not in a method or an object inside, and not after the body's end.
 * Called by {@link memberLinesOf}.
 * @param source - The source as {@link declarationSourceOf} reads it.
 * @param ownerLine - The line that declares the owner.
 * @returns The lines; none for a declaration without a body.
 * @example directBodyOf(source, 0) // => [{ line: 1, code: '  ROWS: 5,' }] for `const Limits = {`, `  ROWS: 5,`, `}`
 */
function directBodyOf(
  source: DeclarationSource,
  ownerLine: number,
): BodyLine[] {
  const body: BodyLine[] = []
  let depth = 0
  for (let line = ownerLine; line < source.codeLines.length; line++) {
    const read = readBodyLine(source.codeLines[line]!, depth)
    depth = read.depth
    if (read.direct.trim()) body.push({ line, code: read.direct })
    if (read.isClosed) return body
    // The statement ended before it opened a body.
    if (depth === 0 && !goesOnToBody(source, line)) return []
  }
  // A body that never closes is no body whose end is known.
  return []
}

/** Lists the lines that stand directly in the body of an owner whose language shows a body by its indentation. Called by {@link memberLinesOf} for Python and Ruby. @example indentedBodyOf(source, 0) // => [{ line: 1, code: '    ROWS = 5' }] for `class Limits:`, `    ROWS = 5` */
function indentedBodyOf(
  source: DeclarationSource,
  ownerLine: number,
): BodyLine[] {
  const ownerIndentation = indentationOf(source.lines[ownerLine]!)
  const body: BodyLine[] = []
  let bodyIndentation: number | undefined
  for (let line = ownerLine + 1; line < source.codeLines.length; line++) {
    const code = source.codeLines[line]!
    // Blank lines and comments stand at any depth.
    if (!code.trim()) continue
    const indentation = indentationOf(source.lines[line]!)
    if (indentation <= ownerIndentation) break
    bodyIndentation ??= indentation
    if (indentation === bodyIndentation) body.push({ line, code })
  }
  return body
}

/** Tells whether a declaration without a brace yet goes on to one on the next line. Called by {@link directBodyOf}. */
function goesOnToBody(source: DeclarationSource, line: ZeroBasedLine): boolean {
  const next = source.codeLines[line + 1] ?? ''
  return (
    /[=(,:|&<]\s*$/.test(source.codeLines[line]!) ||
    /^\s*(?:\{|\(|where\b|extends\b|implements\b|:)/.test(next)
  )
}

/** Lists the lines of one body that declare a member: a declaration, or a field such as `ROWS: 5` or `case low = 1`. Called by {@link memberLinesOf} and {@link ownMemberLinesOf}. */
function memberLinesAt(
  source: DeclarationSource,
  ownerLine: number,
  name: string,
): number[] {
  const field = new RegExp(
    `(?:^|[,;])\\s*(?:(?:static|readonly|public|private|protected|final|const|case|let|var|val)\\s+)*${escapeRegExp(name)}\\s*[?!]?\\s*(?:[:=,(<]|$)`,
  )
  const declared = new Set(declarationLinesOf(source, name))
  const bodyOf = INDENTED_BODIES.test(source.path)
    ? indentedBodyOf
    : directBodyOf
  return bodyOf(source, ownerLine)
    .filter(
      ({ line, code }) =>
        code.includes(name) && (declared.has(line) || field.test(code)),
    )
    .map(({ line }) => line)
}

/**
 * Lists the lines that declare a member of a type, an enum or an object of constants: a declaration, or a field such as `ROWS: 5` or `case low = 1`, directly in the body of the owner.
 * Called by {@link definitionsOfQuotedNames} for a name written after its owner (`ActingRule.notchMargin`). A line of the same name behind the owner's end, or inside one of its methods, is another name.
 * @param source - The source as {@link declarationSourceOf} reads it.
 * @param owner - The name before the dot.
 * @param name - The name after it.
 * @returns The zero-based lines, in every body of the owner the source holds; an empty list when there is none.
 * @example memberLinesOf(declarationSourceOf({ path: 'a.ts', lines: ['const Limits = {', '  ROWS: 5,', '}'] }), 'Limits', 'ROWS') // => [1]
 */
export function memberLinesOf(
  source: DeclarationSource,
  owner: string,
  name: string,
): number[] {
  return declarationLinesOf(source, owner).flatMap((ownerLine) =>
    memberLinesAt(source, ownerLine, name),
  )
}

/**
 * Lists the lines that declare a member of the type a line stands in, for a name after `this`, `self` or `Self`.
 * Called by {@link definitionsOfQuotedNames}. A declaration of the same name outside that type is another name.
 * @param source - The source as {@link declarationSourceOf} reads it.
 * @param name - The member.
 * @param useLine - The zero-based line that uses it.
 * @returns The zero-based lines in the body of the nearest type around the line; an empty list without one.
 * @example ownMemberLinesOf(source, 'ROWS', 3) // => [1] for `show(this.ROWS)` in a class with `ROWS = 5`
 */
export function ownMemberLinesOf(
  source: DeclarationSource,
  name: string,
  useLine: number,
): number[] {
  for (const { line, isHead } of linesAround(source, useLine))
    if (isHead && TYPE_HEAD.test(source.codeLines[line]!))
      return memberLinesAt(source, line, name)
  return []
}
