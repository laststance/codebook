import type { LineOrders, PieceLines } from './lineOrder'
import { scriptLineOrder } from './scriptLineOrder'
import type { SourceFlow } from './sourceFlowOf'
import { textLineOrder } from './textLineOrder'
import { textRegionsOf } from './textRegionsOf'

/** Whether lines hold a comment and nothing else. Called by {@link lineOrderOf}. @example isOnlyComment(['a() // now', '// then'], 'a.ts', { line: 2 }) // => true */
function isOnlyComment(
  lines: readonly string[],
  path: string,
  { line, endLine = line }: PieceLines,
): boolean {
  const text = lines.join('\n')
  const start = lines.slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0)
  const end = lines.slice(0, endLine).join('\n').length
  let rest = text.slice(start, end)
  for (const region of textRegionsOf(text, path).filter(
    ({ kind }) => kind === 'comment',
  )) {
    if (region.end <= start || region.start >= end) continue
    const [from, to] = [
      Math.max(region.start, start) - start,
      Math.min(region.end, end) - start,
    ]
    rest = rest.slice(0, from) + ' '.repeat(to - from) + rest.slice(to)
  }
  return !rest.trim()
}

/**
 * Tells what a source shows about the order of its lines: which may change places, which may not, and which nobody can tell from it.
 *
 * Why: a Parsons Problem tells a learner that an order is right or wrong. JavaScript and TypeScript are read with a parser, which can prove both; of every other language only the words are read, which can prove an order and never its absence.
 * Called by {@link readFigureSource}, once for a file.
 *
 * @param lines - The source's lines.
 * @param path - Its path, whose extension names the language.
 * @param known.flow - How its lines run ({@link sourceFlowOf}).
 * @param known.isHidden - Whether words repeat something Codebook hides: a name in a sentence can.
 * @returns The answers for pieces of the source.
 * @example
 * lineOrderOf(['const a = 1', 'const b = 2'], 'src/a.ts', known).between({ line: 1 }, { line: 2 }) // => { kind: 'free' }
 */
export function lineOrderOf(
  lines: readonly string[],
  path: string,
  known: { flow: SourceFlow; isHidden: (written: string) => boolean },
): LineOrders {
  const script = scriptLineOrder(lines, path)
  const { between, functionsApart } =
    script ?? textLineOrder(lines, path, known.flow)
  return {
    between: (earlier, later) => {
      const order = between(earlier, later)
      return order.kind === 'bound' && known.isHidden(order.because)
        ? {
            kind: 'bound',
            because: `line ${later.line} hangs on line ${earlier.line}`,
          }
        : order
    },
    functionsApart,
    idleIn: (piece) => {
      if (isOnlyComment(lines, path, piece)) return 'a comment'
      return script?.isImport(piece) ? 'an import' : undefined
    },
  }
}
