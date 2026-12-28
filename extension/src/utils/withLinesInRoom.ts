import {
  WIKI_BLOCK_ROOM_SHARE,
  WIKI_CUT_FILE_ROOM_SHARE,
  WIKI_CONTEXT_LINE_MAX_CHARS,
} from '../constants'

import { blocksAroundLine, blockSourceOf } from './blocksAroundLine'
import { matchingLinesOf } from './matchingLinesOf'

/** A chosen source with the lines that are sent of it whatever room there is: those the last answer cites, or those the model asked for. */
type ChosenSource = {
  path: string
  lines: readonly string[]
  selectedLines: number[]
  identifiers?: readonly string[]
  role?: 'asked' | 'definition' | 'context'
}

/** The bytes of the number before a line and of the escaped line end behind it, at most. */
const LINE_FRAME_BYTES = 9

/** Counts the bytes an excerpt takes for one line. Called by {@link bytesOfLines} and {@link createChosenLines}. @example bytesOfLine('const a = 1') // => 22 */
function bytesOfLine(line: string): number {
  return (
    Buffer.byteLength(
      JSON.stringify(line.slice(0, WIKI_CONTEXT_LINE_MAX_CHARS)),
    ) + LINE_FRAME_BYTES
  )
}

/** Counts the bytes an excerpt takes for some lines of a source. Called by {@link withLinesInRoom} and {@link definitionsOfQuotedNames}. @example bytesOfLines(['const a = 1'], [0]) // => 22 */
export function bytesOfLines(
  lines: readonly string[],
  chosen: Iterable<number>,
): number {
  let bytes = 0
  for (const line of chosen) bytes += bytesOfLine(lines[line]!)
  return bytes
}

/** Lists the lines around some chosen ones, nearest first and evenly around each, every line once. Called by {@link linesWithinRoom}. @example [...linesAround([1], 4)] // => [0, 2, 3] */
function* linesAround(
  chosen: readonly number[],
  lineCount: number,
): Generator<number> {
  const seen = new Set(chosen)
  for (let distance = 1; distance < lineCount; distance++)
    for (const line of chosen.flatMap((at) => [at - distance, at + distance]))
      if (line >= 0 && line < lineCount && !seen.has(line)) {
        seen.add(line)
        yield line
      }
}

/** The lines chosen of a source so far, and the room left for more. */
type ChosenLines = {
  chosen: Set<number>
  roomBytes: () => number
  /** Adds the lines of a part that are not chosen yet, when they take at most so many bytes. */
  add: (first: number, last: number, mostBytes: number) => boolean
}

/** Starts the choice of a source's lines with those that are sent in any case. Called by {@link linesWithinRoom}. @example createChosenLines(['a', 'b'], [0], 100).add(1, 1, 50) // => true */
function createChosenLines(
  lines: readonly string[],
  selectedLines: readonly number[],
  limitBytes: number,
): ChosenLines {
  const lineBytes = lines.map(bytesOfLine)
  const chosen = new Set(selectedLines)
  let room = limitBytes
  for (const line of chosen) room -= lineBytes[line]!
  return {
    chosen,
    roomBytes: () => room,
    add: (first, last, mostBytes) => {
      const added: number[] = []
      let bytes = 0
      for (let line = first; line <= last; line++) {
        if (chosen.has(line)) continue
        bytes += lineBytes[line]!
        // A block of a long file is given up as soon as it is too large.
        if (bytes > mostBytes) return false
        added.push(line)
      }
      for (const line of added) chosen.add(line)
      room -= bytes
      return true
    },
  }
}

/**
 * Adds, around each line the question asks for, the largest block of code that takes no more than its share of the room left ({@link blocksAroundLine}): the declarations of named things first, then the best match first.
 *
 * Why a share: a file's outermost block is often the whole file, and the best match alone would take the room of every other one.
 * Called by {@link linesWithinRoom}.
 * @example addMatchingBlocks({ path: 'a.py', lines, selectedLines: [], identifiers: ['load'] }, [], chosenLines) // adds `def load` with its body
 */
function addMatchingBlocks(
  source: ChosenSource,
  terms: readonly string[],
  { add, roomBytes }: ChosenLines,
): void {
  const blockSource = blockSourceOf(source.lines, source.path)
  const inBlock = new Set<number>()
  const { declaring, holding } = matchingLinesOf(source, terms)
  for (const line of [...declaring, ...source.selectedLines, ...holding]) {
    // The block of a better match holds this one already.
    if (inBlock.has(line)) continue
    // From the outermost block inwards, the first that fits is the largest one.
    const block = blocksAroundLine(blockSource, line).findLast(
      ({ first, last }) =>
        add(first, last, roomBytes() / WIKI_BLOCK_ROOM_SHARE),
    )
    if (block)
      for (let held = block.first; held <= block.last; held++) inBlock.add(held)
    else if (!add(line, line, roomBytes())) return
  }
}

/**
 * Chooses the lines of a source that does not fit whole: the blocks around the lines the question asks for ({@link addMatchingBlocks}), then the lines around all of them.
 * Called by {@link withLinesInRoom}.
 * @param source - The source.
 * @param terms - The question's words.
 * @param limitBytes - The most bytes its lines take, those that are sent in any case included.
 * @returns The lines in order.
 * @example linesWithinRoom({ path: 'a.py', lines, selectedLines: [], identifiers: ['load'] }, [], 4_096) // => the lines of `def load` first
 */
function linesWithinRoom(
  source: ChosenSource,
  terms: readonly string[],
  limitBytes: number,
): number[] {
  const { lines, selectedLines } = source
  const chosenLines = createChosenLines(lines, selectedLines, limitBytes)
  addMatchingBlocks(source, terms, chosenLines)
  const { chosen, add, roomBytes } = chosenLines
  // A source nothing matches in is shown from its beginning.
  if (!chosen.size) add(0, 0, roomBytes())
  for (const line of linesAround([...chosen], lines.length))
    if (!add(line, line, roomBytes())) break
  return [...chosen].sort((first, second) => first - second)
}

/** The room a file needs at least to say something, as a part of the whole room. Read by {@link leastBytesOf}. */
const LEAST_ROOM_SHARE = 32

/** The room that the files of a group which are not sent whole need at least: a small part each, or all of a smaller file. Called by {@link withLinesInRoom}. @example leastBytesOf([large, small], new Map([[large, [0, 1]]]), 65_536) // => 90, all of the small one */
function leastBytesOf<Source extends ChosenSource>(
  group: readonly Source[],
  whole: ReadonlyMap<Source, readonly number[]>,
  limitBytes: number,
): number {
  return group
    .filter((source) => !whole.has(source))
    .reduce(
      (sum, { lines }) =>
        sum +
        Math.min(
          bytesOfLines(lines, [...lines.keys()]),
          limitBytes / LEAST_ROOM_SHARE,
        ),
      0,
    )
}

/**
 * Gives the chosen sources of a question as many of their lines as there is room for: each whole when it fits, else the blocks of code around the lines that match ({@link linesWithinRoom}). What only fills up (`context`) gets the room the others leave.
 *
 * Why: an answer said that "omitted lines" kept it from the point, of a file that had been small enough to send whole.
 * Called by {@link answerDeepWikiQuestionWithPrompt} once the files are chosen, before the definitions are looked for, and again with what the model asked to read.
 *
 * @param selected - The chosen sources, best first.
 * @param terms - The question's words, in lower case.
 * @param limitBytes - The most bytes all lines take together.
 * @returns The sources in their order, each with its lines; one that no line had room of is left out, and the model may ask for it.
 * @example withLinesInRoom([{ path: 'a.ts', lines, selectedLines: [] }], ['rows'], 65_536)[0].selectedLines.length // => 117, all of them
 */
export function withLinesInRoom<Source extends ChosenSource>(
  selected: readonly Source[],
  terms: readonly string[],
  limitBytes: number,
): Source[] {
  /** The bytes of the lines a source brings in any case, which are taken off the room first. */
  const ownBytes = new Map(
    selected.map((source) => [
      source,
      bytesOfLines(source.lines, source.selectedLines),
    ]),
  )
  let room = limitBytes
  for (const bytes of ownBytes.values()) room -= bytes
  const linesOf = new Map<Source, number[]>()
  for (const isContext of [false, true]) {
    const group = selected.filter(
      ({ role }) => (role === 'context') === isContext,
    )
    // A whole file answers without a gap, so files that fit whole come first; one alone takes at most three quarters of the room.
    let leftOut = 0
    for (const source of group) {
      const every = [...source.lines.keys()]
      const bytes = bytesOfLines(source.lines, every) - ownBytes.get(source)!
      // A better match that does not fit whole keeps room for its lines, or the files after it would push it out.
      const kept = leftOut * (limitBytes / WIKI_CUT_FILE_ROOM_SHARE)
      if (bytes > Math.min(room - kept, (limitBytes * 3) / 4)) {
        leftOut++
        continue
      }
      room -= bytes
      linesOf.set(source, every)
    }
    // Where the whole files leave next to nothing for the others, the last of them is cut as well; the best match stays whole.
    const whole = group.filter((source) => linesOf.has(source))
    while (
      whole.length > 1 &&
      room < leastBytesOf(group, linesOf, limitBytes)
    ) {
      const source = whole.pop()!
      room += bytesOfLines(source.lines, linesOf.get(source)!)
      room -= ownBytes.get(source)!
      linesOf.delete(source)
    }
    const cut = group.filter((source) => !linesOf.has(source))
    for (const [index, source] of cut.entries()) {
      const own = ownBytes.get(source)!
      const share = Math.max(0, room) / (cut.length - index)
      const lines = linesWithinRoom(source, terms, own + share)
      room -= bytesOfLines(source.lines, lines) - own
      linesOf.set(source, lines)
    }
  }
  return selected
    .map((source) => ({ ...source, selectedLines: linesOf.get(source)! }))
    .filter(({ selectedLines }) => selectedLines.length > 0)
}
