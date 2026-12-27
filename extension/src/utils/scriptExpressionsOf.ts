import type { OneBasedLine } from '../domainTypes'

import {
  firstLineOf,
  isNode,
  isScriptPath,
  partOf,
  partsOf,
  wordOf,
  type SyntaxNode,
} from './parsedScriptOf'
import { placedScriptsOf } from './placedScriptsOf'
import { isWrapper } from './scriptNames'

/** A regular expression a script writes. */
export type SourceExpression = {
  /** What stands between its slashes, and the letters behind them. */
  source: string
  flags: string
  /** As it is written, with its slashes or with `RegExp(…)`. */
  written: string
  line: OneBasedLine
  /** Whether it is all there is to the value of a name: `const CODE = /^[a-z]+$/`. Elsewhere something else can decide as well, as in `z.string().min(3).regex(/^[a-z]+$/)`. */
  isWhole: boolean
}

/** The parts of a node that are the value of a name. */
const VALUES: ReadonlySet<string> = new Set([
  'VariableDeclarator init',
  'ObjectProperty value',
  'ClassProperty value',
  'ClassPrivateProperty value',
  'ClassAccessorProperty value',
  'AssignmentExpression right',
  'ExportDefaultDeclaration declaration',
])

/** Reads a regular expression from a node: a literal, or `RegExp` with its text written out. Called by {@link scriptExpressionsOf}. @returns `undefined` for every other node, and for one whose text is calculated. */
function expressionAt(
  node: SyntaxNode,
): Pick<SourceExpression, 'source' | 'flags'> | undefined {
  const pattern = wordOf(node, 'pattern')
  if (node.type === 'RegExpLiteral' && pattern !== undefined)
    return { source: pattern, flags: wordOf(node, 'flags') ?? '' }
  if (!/^(?:New|Call)Expression$/.test(node.type)) return undefined
  if (wordOf(partOf(node, 'callee'), 'name') !== 'RegExp') return undefined
  const given = partsOf(node, 'arguments')
  if (!given.every(({ type }) => type === 'StringLiteral')) return undefined
  const [source, flags = ''] = given.map((text) => wordOf(text, 'value'))
  return source === undefined ? undefined : { source, flags }
}

/**
 * Lists the regular expressions a JavaScript or TypeScript source writes, so the tracks of a Railroad Diagram can be compared with the very one that defines them.
 *
 * Called by {@link readFigureSource} when a figure asks for it.
 * @param lines - The source's lines.
 * @param path - Its path.
 * @returns The expressions in the order of the source, none for another language; `undefined` for a script with a mistake in its syntax.
 * @example
 * scriptExpressionsOf(['const CODE = /^[a-z]+$/i'], 'src/a.ts')
 * // => [{ source: '^[a-z]+$', flags: 'i', written: '/^[a-z]+$/i', line: 1, isWhole: true }]
 */
export function scriptExpressionsOf(
  lines: readonly string[],
  path: string,
): SourceExpression[] | undefined {
  if (!isScriptPath(path)) return []
  const text = lines.join('\n')
  return placedScriptsOf(lines, path)?.flatMap(({ program, placeOf }) => {
    const found: SourceExpression[] = []
    const visit = (node: SyntaxNode, isWhole: boolean): void => {
      const expression = expressionAt(node)
      if (expression) {
        const { start, end } = placeOf(node)
        found.push({
          ...expression,
          written: text.slice(start, end),
          line: firstLineOf(node),
          isWhole,
        })
        return
      }
      for (const [part, value] of Object.entries(node))
        for (const nested of [value].flat())
          if (isNode(nested))
            visit(
              nested,
              VALUES.has(`${node.type} ${part}`) ||
                (isWhole && isWrapper(node)),
            )
    }
    visit(program, false)
    return found
  })
}
