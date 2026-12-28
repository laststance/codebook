import { SWIFT_TEST_NAME_SEARCH_LINES } from '../constants'
import type { OneBasedLine } from '../domainTypes'
import type { SwiftCommandConfiguration } from '../swiftTestConfigSchemas'

import { holdsWholeName, isWholeNameAt } from './holdsWholeName'
import {
  scanSwiftBlocks,
  type SwiftBlock,
  type SwiftBlocks,
  type SwiftString,
} from './scanSwiftBlocks'

/** How the text before a block names a test: `own` as the test's name (the first string of its call, or the function it is the body of), `mention` anywhere else. */
type NameUse = 'own' | 'mention'

/** Where the code of the declared line begins and ends. */
type LineRange = { statement: number; end: number }

/** What a declaration says about its test. */
type DeclaredTest = Pick<SwiftCommandConfiguration, 'testName' | 'testLine'>

/** The blocks of one test file, asked for a name at a line. */
class NamedSwiftBlocks {
  /** The blocks the line stands in, the innermost first, after those that open on the line itself. */
  readonly around: readonly SwiftBlock[]
  /** Every block that can be a test and does not hold the line. */
  private readonly beside: readonly SwiftBlock[]
  /** The nearest block that can be a test and that the line stands in, not one that opens on the line. */
  private readonly nearest: SwiftBlock | undefined
  /** Those of {@link NamedSwiftBlocks.beside} that are no part of the line's own test. */
  private readonly others: readonly SwiftBlock[]
  private readonly closesByParent = new Map<SwiftBlock | undefined, number[]>()

  constructor(
    private readonly text: string,
    private readonly name: string,
    private readonly scan: SwiftBlocks,
    line: LineRange,
  ) {
    for (const { parent, close } of scan.blocks)
      this.closesByParent.set(parent, [
        ...(this.closesByParent.get(parent) ?? []),
        close,
      ])
    this.around = blocksOfLine(scan.blocks, line)
    // The line's own test is the nearest block around it, or a whole test on the one line, which has a title; any other closure on the line is a part of it.
    const own = this.around.find(
      (block) =>
        !block.isControlFlow &&
        (block.open < line.statement || this.titleOf(block) !== undefined),
    )
    this.nearest = this.around.find(
      (block) => !block.isControlFlow && block.open < line.statement,
    )
    this.beside = scan.blocks.filter(
      (block) => !block.isControlFlow && !this.around.includes(block),
    )
    this.others = this.beside.filter((block) => !(own && isInside(block, own)))
  }

  /**
   * Says how the text before a block uses the name. That text begins after the block that closed last beside it, so nothing of an earlier test is in it.
   * @param block - The block.
   * @param from - Nothing before this offset is read.
   * @returns The use, or `undefined` for none.
   */
  useBefore(block: SwiftBlock, from = 0): NameUse | undefined {
    if (this.isOwnName(block, from)) return 'own'
    const { open, call, parent } = block
    const closes = this.closesByParent.get(parent) ?? []
    const start = Math.max(
      from,
      parent ? parent.open + 1 : 0,
      ...closes.filter((close) => close <= call),
    )
    return start < open &&
      holdsWholeName(this.text.slice(start, open), this.name)
      ? 'mention'
      : undefined
  }

  /** Whether a block is a test of this name: `check("P7", …) {`, `("P7", {` or `func testPrice() {`. The body of an `if` or a loop is no test, whatever its condition reads. */
  private isOwnName(block: SwiftBlock, from: number): boolean {
    if (block.isControlFlow) return false
    const title = this.titleOf(block)?.start
    return [block.functionName, title].some(
      (at) =>
        at !== undefined &&
        at >= from &&
        isWholeNameAt(this.text, this.name, at),
    )
  }

  /** Whether a block is the test of the declared line by itself: the line stands in no other block of it, and the declared name is all of its name, not only the beginning of a group's title. */
  isTestOfLine(block: SwiftBlock): boolean {
    const title = this.titleOf(block)
    return (
      block === this.nearest &&
      (title === undefined ||
        this.text.slice(title.start, title.end) === this.name)
    )
  }

  /** The string that titles a block, by the way the block is given: of a function the one before its name on the line (`@Test("…") func`), since one after it is a default value; in a dictionary its own key (`["P1": {`), among arguments the first that is a string; assigned, the first on the line (`tests["P1"] = {`). Any other block has none. */
  private titleOf(block: SwiftBlock): SwiftString | undefined {
    const { open, list, functionName } = block
    if (functionName !== undefined) return this.firstOnLine(functionName)
    const before = this.text.slice(0, open).trimEnd()
    if (list === undefined)
      return before.endsWith('=') ? this.firstOnLine(open) : undefined
    const among = this.scan.strings.filter(
      (string) => string.list === list && string.end <= open,
    )
    if (this.text.charAt(list) !== '[') return among[0]
    // An entry begins after the closure of the one before it, so no earlier key can title this one.
    const earlier = this.scan.blocks.findLast(
      (sibling) => sibling.list === list && sibling.close <= open,
    )
    return among.findLast(({ start }) => start >= (earlier?.close ?? list))
  }

  /** The first string between the start of a line and a place on it. */
  private firstOnLine(place: number): SwiftString | undefined {
    const lineStart = this.text.lastIndexOf('\n', place) + 1
    return this.scan.strings.find(
      ({ start, end }) => start >= lineStart && end <= place,
    )
  }

  /**
   * Finds another test whose own name it is. What stands inside the line's own test belongs to that test, and the body of an `if` or a loop is no test.
   * @param group - Only what stands in this block is searched.
   * @returns The line where that test begins.
   */
  lineOfBearer(group?: SwiftBlock): number | undefined {
    return this.lineOf(
      this.others.find(
        (block) =>
          (!group || isInside(block, group)) && this.useBefore(block) === 'own',
      ),
    )
  }

  /**
   * Finds any test whose own name it is, also one that starts inside the block that holds the line: a runner that only mentions a name is not the test it starts.
   * @returns The line where that test begins.
   */
  lineOfAnyBearer(): number | undefined {
    return this.lineOf(
      this.beside.find((block) => this.useBefore(block) === 'own'),
    )
  }

  /**
   * Finds another test the name is mentioned before.
   * @param mentioned - The block around the line that the name is mentioned before; what stands in it is left out.
   * @returns The line where that test begins.
   */
  lineOfMention(mentioned: SwiftBlock): number | undefined {
    return this.lineOf(
      this.others.find(
        (block) =>
          !isInside(block, mentioned) && this.useBefore(block) !== undefined,
      ),
    )
  }

  private lineOf(block: SwiftBlock | undefined): number | undefined {
    return block && this.text.slice(0, block.open).split('\n').length
  }
}

/** Whether a block stands in another one. */
function isInside(block: SwiftBlock, outer: SwiftBlock): boolean {
  return block.open > outer.open && block.close <= outer.close
}

/** The blocks a line stands in, the innermost first, after those that open on the line itself. */
function blocksOfLine(
  blocks: readonly SwiftBlock[],
  line: LineRange,
): SwiftBlock[] {
  const opened = blocks.filter(
    ({ open }) => open >= line.statement && open < line.end,
  )
  const around = blocks.filter(
    ({ open, close }) => open < line.statement && close > line.statement,
  )
  return [...opened, ...around.toReversed()]
}

/** Says why a name that is only mentioned at a place does not tell which test is meant: another test has it or mentions it too. */
function problemOfMention(
  named: NamedSwiftBlocks,
  place: SwiftBlock,
  { testName, testLine }: DeclaredTest,
  bearer: number | undefined,
): string | undefined {
  const other = bearer ?? named.lineOfMention(place)
  return other === undefined
    ? undefined
    : `"${testName}" also stands before the test at line ${other}, so it does not say which test you mean; use the name that only the test at line ${testLine} has.`
}

/**
 * Says why a declared name is not the name of the test that holds the declared line.
 *
 * Why it exists: the run waits at the line and quotes the output that holds the name. A name of the test before it would show one test's values under another test's name.
 * The name must stand in the text that opens a block around the line. As that test's own name (`check("P7", …) {`, `func testPrice() {`) it is taken; a mention (a comment, a part of a title, another argument, a condition) only while no other test of the file uses the name.
 * Called by {@link planSwiftTestExecution} before the learner is asked.
 *
 * @param text - The test file's text.
 * @param test - The declared name and line.
 * @returns A sentence for the chat, or `undefined` when the name is the test's.
 * @example swiftTestNameProblem('run("P1") {\n  a()\n}\nrun("P2") {\n  b()\n}', { testName: 'P1', testLine: 5 }) // => '"P1" is the name of the test at line 1, not of the one that holds line 5.'
 */
export function swiftTestNameProblem(
  text: string,
  test: DeclaredTest,
): string | undefined {
  const { testName, testLine } = test
  const lines = text.split('\n')
  const offsetOf = (line: OneBasedLine): number =>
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
  const named = new NamedSwiftBlocks(text, testName, scan, line)
  const { around } = named
  const from = offsetOf(Math.max(1, testLine - SWIFT_TEST_NAME_SEARCH_LINES))
  const uses = around.map((block) => ({
    block,
    use: named.useBefore(block, from),
  }))
  const isOthers = (other: number): string =>
    `"${testName}" is the name of the test at line ${other}, not of the one that holds line ${testLine}.`
  const own = uses.find(({ use }) => use === 'own')?.block
  if (own) {
    if (named.isTestOfLine(own)) return undefined
    // A block that opens on the line can be a step of the test, and one further out a group that holds the test.
    const isAround = own.open < line.statement
    const bearer = named.lineOfBearer(isAround ? own : undefined)
    return bearer === undefined ? undefined : isOthers(bearer)
  }
  const place = uses.find(({ use }) => use === 'mention')?.block
  if (place) return problemOfMention(named, place, test, named.lineOfBearer())
  const bearer = named.lineOfAnyBearer()
  // The first statement itself may name the test: `let id = "P7"`. A runner's first statement can speak of a test it starts, so then no test inside its block may have the name either.
  if (around[0] && holdsWholeName(lineText, testName))
    return problemOfMention(named, around[0], test, bearer)
  return bearer === undefined
    ? `"${testName}" does not name the test that holds line ${testLine}: it must stand where that test begins, at most ${SWIFT_TEST_NAME_SEARCH_LINES} lines above the line.`
    : isOthers(bearer)
}
