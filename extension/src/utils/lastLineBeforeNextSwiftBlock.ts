import type { OneBasedLine } from '../domainTypes'

import { scanSwiftBlocks } from './scanSwiftBlocks'

/** Where a line of a text begins, and where its first sign that is no blank stands. */
function statementAt(text: string, line: OneBasedLine): number {
  let start = 0
  for (let passed = 1; passed < line; passed += 1) {
    const end = text.indexOf('\n', start)
    if (end === -1) return text.length
    start = end + 1
  }
  return start + text.slice(start).search(/\S|$/)
}

/**
 * Gives the last line that is run straight after a line of a Swift source: before the next `{ … }` that begins beside it, and before the block around it ends.
 *
 * Why it exists: the compiler leaves no code for a constant (`let side = 258`), so the debugger waits on a later line. Up to this line that is the same moment of the same test; behind it stands other code, such as the first line of a nested function or, after a test of one line, its runner's next statement.
 * Called by {@link planSwiftTestExecution} for the first statement of the declared test.
 *
 * @param text - The source.
 * @param line - The line, counted from 1.
 * @returns The line; `undefined` when nothing after the line is sure to run next.
 * @example lastLineBeforeNextSwiftBlock('run("P1") {\n  let a = 1\n  b(a)\n  c { d() }\n}', 2) // => 3
 */
export function lastLineBeforeNextSwiftBlock(
  text: string,
  line: OneBasedLine,
): number | undefined {
  const statement = statementAt(text, line)
  const { blocks, isBalanced } = scanSwiftBlocks(text)
  // Blocks come in the order they open, so the last one around the statement is the innermost.
  const around = blocks.findLast(
    ({ open, close }) => open < statement && close > statement,
  )
  if (!isBalanced || !around) return undefined
  // A block begins where its function is named or its call opens, which can stand lines above its brace.
  const ends = blocks
    .filter(({ parent, open }) => parent === around && open >= statement)
    .map(({ open, call, list, functionName }) =>
      Math.min(open, call, list ?? open, functionName ?? open),
    )
  const next = Math.min(around.close - 1, ...ends)
  // A block that begins or ends on the line itself leaves no line behind it.
  const linesBetween = text.slice(statement, next).split('\n').length - 1
  return linesBetween > 1 ? line + linesBetween - 1 : undefined
}
