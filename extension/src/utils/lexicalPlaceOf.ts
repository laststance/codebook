import {
  declarationLinesOf,
  wholeName,
  type DeclarationSource,
} from './definitionLinesOf'
import { escapeRegExp } from './escapeRegExp'
import { linesAround } from './linesAround'

/** The head of a block that takes no names: a condition or an answer. */
const CONDITION_HEAD =
  /^\s*(?:\}\s*)?(?:else\b\s*)?(?:if|guard|while|switch|return|else)\b/
/** The head of a block that can take names: a function in any language, a loop, a `catch`. */
const BINDING_HEAD =
  /=>|\b(?:function|func|fun|fn|def|for|catch|init|constructor|lambda)\b|^[^=]*\([^]*\{\s*$/

/** Tells whether a head only reads a name: what a loop goes through (`for (const row of rows)`), or the default of a parameter (`(other = rows)`). Called by {@link bindsName}. @example readsName('for row in rows {', 'rows') // => true */
function readsName(code: string, name: string): boolean {
  return new RegExp(
    `(?:\\b(?:of|in)\\b[^{]*|=\\s*)(?<![\\w$.])${escapeRegExp(name)}(?![\\w$])(?!\\s*=>)`,
  ).test(code)
}

/** Tells whether a line binds a name in another way than a declaration does: as a parameter, a variable of a loop, or alone on its line in a list of parameters. Called by {@link lexicalPlaceOf}. @example bindsName('function show(rows) {', 'rows', false) // => true */
function bindsName(code: string, name: string, isInList: boolean): boolean {
  if (isInList)
    // One parameter to a line: `rows,`, `rows: number,`, `rows = 5,`.
    return new RegExp(
      `^\\s*(?:\\.{3}|[*&])?${escapeRegExp(name)}\\s*(?:[,?:=]|$)`,
    ).test(code)
  return (
    wholeName(name).test(code) &&
    !CONDITION_HEAD.test(code) &&
    BINDING_HEAD.test(code) &&
    !readsName(code, name)
  )
}

/** Tells whether a line's own arrow function binds a name: `items.map((rows) => …)`. Called by {@link lexicalPlaceOf}. @example bindsInOwnArrow('map((rows) => rows)', 'rows') // => true */
function bindsInOwnArrow(code: string, name: string): boolean {
  const heads = code.split('=>').slice(0, -1)
  const lastWords = new RegExp(
    `(?:[(,{[]\\s*(?:\\.{3})?${escapeRegExp(name)}\\s*[^(]*\\)|(?<![\\w$.])${escapeRegExp(name)})\\s*$`,
  )
  return heads.some((head) => lastWords.test(head))
}

/**
 * Finds the declaration a name means at the line that uses it, by the blocks the line stands in: from the line upwards, first beside it, then beside each block around it.
 *
 * Why not the last declaration above: a name of another function's body is not the one this line reads, and a wrong value is worse than none.
 * Called by {@link definitionsOfQuotedNames} for a name that stands without an owner.
 * @param source - The source as {@link declarationSourceOf} reads it.
 * @param name - The name.
 * @param useLine - The zero-based line that uses it.
 * @returns The zero-based line of the declaration; `parameter` when the line or a block around it binds the name without a declaration; `none` when nothing above does.
 * @example lexicalPlaceOf(source, 'rows', 4) // => 2 for the `const rows = 5` of the same function
 */
export function lexicalPlaceOf(
  source: DeclarationSource,
  name: string,
  useLine: number,
): number | 'parameter' | 'none' {
  const { codeLines } = source
  const declared = new Set(declarationLinesOf(source, name))
  if (declared.has(useLine)) return useLine
  if (bindsInOwnArrow(codeLines[useLine]!, name)) return 'parameter'
  for (const { line, isHead, isInList } of linesAround(source, useLine)) {
    if (!isInList && declared.has(line)) return line
    if (isHead && bindsName(codeLines[line]!, name, isInList))
      return 'parameter'
  }
  return 'none'
}
