import type { OneBasedLine } from '../domainTypes'

import { isComponentSourcePath } from './componentScriptLines'
import { templateOf } from './markupElementsOf'
import type { ScriptSyntax } from './scriptSyntaxOf'

/** A line of a script that is only a comment, also one in the braces of an element. */
const COMMENT_LINE = /^\s*\/\/.*$/gm
const BRACED_COMMENT = /\{\s*\/\*[^]*?\*\/\s*\}/g

/** Lists which lines of a text hold anything. Called by {@link createDrawnCheck}. @example filledLinesOf('a\n \nb') // => [true, false, true] */
const filledLinesOf = (text: string): boolean[] =>
  text.split('\n').map((line) => line.trim() !== '')

/**
 * Makes the check whether an element of a page stands on lines of a file: in the template of a component, or in an element a script writes.
 *
 * Why: a UI → Code Map says that a line draws a spot of the screen. A comment, a rule of a style and a line of a script stand in the same file and draw nothing.
 * Called by {@link readFigureSource} for the lines an area cites.
 *
 * @param text - The whole file.
 * @param path - Its path.
 * @param elements - The elements its scripts write.
 * @returns The check of a stretch of lines, both counted from 1.
 * @example
 * createDrawnCheck('<style>\nb {}\n</style>\n<b>One</b>', 'src/Row.svelte', [])(2, 2) // => false
 * createDrawnCheck('<style>\nb {}\n</style>\n<b>One</b>', 'src/Row.svelte', [])(4, 4) // => true
 */
export function createDrawnCheck(
  text: string,
  path: string,
  elements: ScriptSyntax['elements'],
): (first: number, last: number) => boolean {
  const inTemplate = isComponentSourcePath(path)
    ? filledLinesOf(templateOf(text, path))
    : []
  const inScript = filledLinesOf(
    text
      .replace(BRACED_COMMENT, (comment) => comment.replace(/[^\n]/g, ' '))
      .replace(COMMENT_LINE, ''),
  )
  const isDrawn = (line: OneBasedLine): boolean =>
    inTemplate[line - 1] === true ||
    (inScript[line - 1] === true &&
      elements.some(
        (element) => element.line <= line && line <= element.endLine,
      ))
  return (first, last) =>
    Array.from({ length: last - first + 1 }, (_line, at) => first + at).some(
      isDrawn,
    )
}
