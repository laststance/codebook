import { scanSwiftBlocks } from './scanSwiftBlocks'

/**
 * Gives the last line that is run straight after a line of a Swift source: before the next `{ … }` that begins beside it, and before the block around it ends.
 *
 * Why it exists: the compiler leaves no code for a constant (`let side = 258`), so the debugger waits on a later line. Up to this line that is the same moment of the same test; behind it stands other code, such as the first line of a nested function.
 * Called by {@link planSwiftTestExecution} for the first statement of the declared test.
 *
 * @param text - The source.
 * @param line - The line, counted from 1.
 * @returns The line; `undefined` when nothing after the line is sure to run next.
 * @example lastLineBeforeNextSwiftBlock('run("P1") {\n  let a = 1\n  b(a)\n  c { d() }\n}', 2) // => 3
 */
export function lastLineBeforeNextSwiftBlock(
  text: string,
  line: number,
): number | undefined {
  const lineAt = (offset: number): number =>
    text.slice(0, offset).split('\n').length
  const { blocks, isBalanced } = scanSwiftBlocks(text)
  if (!isBalanced) return undefined
  const around = blocks.findLast(
    ({ open, close }) => lineAt(open) < line && lineAt(close - 1) > line,
  )
  if (!around) return undefined
  // A block begins where its function is named or its call opens, which can stand lines above its brace.
  const nextStart = blocks
    .filter(({ parent }) => parent === around)
    .map(({ open, call, list, functionName }) =>
      lineAt(Math.min(open, call, list ?? open, functionName ?? open)),
    )
    .find((start) => start >= line)
  const last = (nextStart ?? lineAt(around.close - 1)) - 1
  return last > line ? last : undefined
}
