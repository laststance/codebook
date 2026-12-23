import { SWIFT_TEST_NAME_SEARCH_LINES } from '../constants'
import type { SwiftTestConfiguration } from '../swiftTestConfigSchemas'

import { holdsWholeName, isWholeNameAt } from './holdsWholeName'
import {
  scanSwiftBlocks,
  type SwiftBlock,
  type SwiftBlocks,
} from './scanSwiftBlocks'

/** How the text before a block names a test: `own` as the test's name (the first string of its call, or the function it is the body of), `mention` anywhere else. */
type NameUse = 'own' | 'mention'

/** The blocks of one test file, asked for a name. */
class NamedSwiftBlocks {
  private readonly closesByParent = new Map<SwiftBlock | undefined, number[]>()

  constructor(
    private readonly text: string,
    private readonly name: string,
    private readonly scan: SwiftBlocks,
  ) {
    for (const { parent, close } of scan.blocks)
      this.closesByParent.set(parent, [
        ...(this.closesByParent.get(parent) ?? []),
        close,
      ])
  }

  /**
   * Says how the text before a block uses the name. That text begins after the block that closed last beside it, so nothing of an earlier test is in it.
   * @param block - The block.
   * @param from - Nothing before this offset is read.
   * @returns The use, or `undefined` for none.
   */
  useBefore(block: SwiftBlock, from = 0): NameUse | undefined {
    const { open, call, parent } = block
    const closes = this.closesByParent.get(parent) ?? []
    const start = Math.max(
      from,
      parent ? parent.open + 1 : 0,
      ...closes.filter((close) => close <= call),
    )
    if (start >= open) return undefined
    const statement = Math.max(start, this.text.lastIndexOf('\n', call) + 1)
    if (this.isOwnName(statement, open)) return 'own'
    return holdsWholeName(this.text.slice(start, open), this.name)
      ? 'mention'
      : undefined
  }

  /** Whether the statement that opens a block names it: `check("P7", …) {`, `("P7", {` or `func testPrice() {`. */
  private isOwnName(statement: number, open: number): boolean {
    const title = this.scan.strings.find(
      ({ start, end }) => start >= statement && end <= open,
    )
    if (
      title &&
      isWholeNameAt(this.text.slice(0, title.end), this.name, title.start)
    )
      return true
    const declared = /\bfunc\s+/.exec(this.text.slice(statement, open))
    return (
      declared !== null &&
      isWholeNameAt(
        this.text,
        this.name,
        statement + declared.index + declared[0].length,
      )
    )
  }

  /**
   * Finds another test the name can mean: one whose own name it is, or, when it is only mentioned before `mentioned`, any other block it is mentioned before.
   * @param around - The blocks the declared line stands in.
   * @param mentioned - The one of them the name is mentioned before.
   * @returns The line where the other one begins.
   */
  lineOfOther(
    around: ReadonlySet<SwiftBlock>,
    mentioned?: SwiftBlock,
  ): number | undefined {
    const others = this.scan.blocks.filter((block) => !around.has(block))
    const other =
      others.find((block) => this.useBefore(block) === 'own') ??
      others.find(
        (block) =>
          mentioned !== undefined &&
          (block.open < mentioned.open || block.open > mentioned.close) &&
          this.useBefore(block) !== undefined,
      )
    return other && this.text.slice(0, other.open).split('\n').length
  }
}

/** The blocks a line stands in, the innermost first, after those that open on the line itself. */
function blocksOfLine(
  blocks: readonly SwiftBlock[],
  line: { statement: number; end: number },
): SwiftBlock[] {
  const opened = blocks.filter(
    ({ open }) => open >= line.statement && open < line.end,
  )
  const around = blocks.filter(
    ({ open, close }) => open < line.statement && close > line.statement,
  )
  return [...opened, ...around.toReversed()]
}

/**
 * Says why a declared name is not the name of the test that holds the declared line.
 *
 * Why it exists: the run waits at the line and quotes the output that holds the name. A name of the test before it would show one test's values under another test's name.
 * The name must stand in the text that opens a block around the line. As that test's own name (`check("P7", …) {`, `func testPrice() {`) it is taken; a mention (a comment, a part of a title) only while no other test of the file uses the name.
 * Called by {@link planSwiftTestExecution} before the learner is asked.
 *
 * @param text - The test file's text.
 * @param test - The declared name and line.
 * @returns A sentence for the chat, or `undefined` when the name is the test's.
 * @example swiftTestNameProblem('run("P1") {\n  a()\n}\nrun("P2") {\n  b()\n}', { testName: 'P1', testLine: 5 }) // => '"P1" is the name of the test at line 1, not of the one that holds line 5.'
 */
export function swiftTestNameProblem(
  text: string,
  { testName, testLine }: Pick<SwiftTestConfiguration, 'testName' | 'testLine'>,
): string | undefined {
  const lines = text.split('\n')
  const offsetOf = (line: number): number =>
    lines.slice(0, line - 1).reduce((sum, { length }) => sum + length + 1, 0)
  const lineText = lines[testLine - 1]
  if (lineText === undefined) return `The file ends before line ${testLine}.`
  const scan = scanSwiftBlocks(text)
  if (!scan.isBalanced)
    return 'Codebook could not find where the tests of the file begin and end, because its brackets do not match.'
  const start = offsetOf(testLine)
  const line = {
    statement: start + lineText.length - lineText.trimStart().length,
    end: start + lineText.length,
  }
  const named = new NamedSwiftBlocks(text, testName, scan)
  const around = blocksOfLine(scan.blocks, line)
  const from = offsetOf(Math.max(1, testLine - SWIFT_TEST_NAME_SEARCH_LINES))
  const uses = around.map((block) => ({
    block,
    use: named.useBefore(block, from),
  }))
  if (uses.some(({ use }) => use === 'own')) return undefined
  const mention =
    uses.find(({ use }) => use === 'mention')?.block ??
    // The first statement itself may name the test: `let id = "P7"`.
    (holdsWholeName(lineText, testName) ? around[0] : undefined)
  const other = named.lineOfOther(new Set(around), mention)
  if (mention)
    return other === undefined
      ? undefined
      : `"${testName}" also stands before the test at line ${other}, so it does not say which test you mean; use the name that only the test at line ${testLine} has.`
  return other === undefined
    ? `"${testName}" does not name the test that holds line ${testLine}: it must stand where that test begins, at most ${SWIFT_TEST_NAME_SEARCH_LINES} lines above the line.`
    : `"${testName}" is the name of the test at line ${other}, not of the one that holds line ${testLine}.`
}
