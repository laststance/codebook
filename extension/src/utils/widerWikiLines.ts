import {
  WIKI_CONTEXT_LINE_MAX_CHARS,
  WIKI_CONTEXT_WIDER_LINE_LIMIT,
} from '../constants'

/** A chosen source with the lines chosen of it. */
type ChosenSource = {
  lines: readonly string[]
  selectedLines: number[]
  role?: 'asked' | 'definition' | 'context'
}

/** The bytes of the number before a line and of the escaped line end behind it, at most. */
const LINE_FRAME_BYTES = 9

/** Counts the bytes an excerpt takes for one line. Called by {@link withWiderLines} and {@link grownLines}. @example lineBytesOf('const a = 1') // => 22 */
function lineBytesOf(line: string): number {
  return (
    Buffer.byteLength(
      JSON.stringify(line.slice(0, WIKI_CONTEXT_LINE_MAX_CHARS)),
    ) + LINE_FRAME_BYTES
  )
}

/** Lists the lines around some chosen ones, nearest first and evenly around each, every line once. Called by {@link grownLines}. @example [...linesAround([1], 4)] // => [0, 2, 3] */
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

/** Adds the lines around the chosen ones of a source while they fit. Called by {@link withWiderLines} for a source that does not fit whole. @returns The lines in order, and the bytes the new ones take. @example grownLines(['a', 'b', 'c', 'd'], [0], 26).lines // => [0, 1, 2] */
function grownLines(
  lines: readonly string[],
  chosen: readonly number[],
  roomBytes: number,
): { lines: number[]; bytes: number } {
  const grown = [...chosen]
  let bytes = 0
  for (const line of linesAround(chosen, lines.length)) {
    const more = lineBytesOf(lines[line]!)
    if (bytes + more > roomBytes) break
    if (grown.length >= WIKI_CONTEXT_WIDER_LINE_LIMIT) break
    grown.push(line)
    bytes += more
  }
  return { lines: grown.sort((first, second) => first - second), bytes }
}

/**
 * Gives the chosen sources of a question as many of their lines as there is room for: each whole when it fits, else more lines around the chosen ones.
 *
 * Why: a question got at most 80 lines of a file, so of a file of 117 lines the answer said that "omitted lines" kept it from the point, and of a function of 350 lines it knew the condition and not what follows from it.
 * Called by {@link answerDeepWikiQuestionWithPrompt} once the files and their first lines are chosen, before the definitions are looked for.
 *
 * @param selected - The chosen sources, best first; what only fills up (`context`) gets its lines last.
 * @param limitBytes - The most bytes all lines take together, those already chosen included.
 * @returns The sources in their order; one that got no further line is the same object.
 * @example withWiderLines([{ lines, selectedLines: [20] }], 65_536)[0].selectedLines.length // => 117
 */
export function withWiderLines<Source extends ChosenSource>(
  selected: readonly Source[],
  limitBytes: number,
): Source[] {
  const chosenBytes = selected.map(({ lines, selectedLines }) =>
    selectedLines.reduce((sum, line) => sum + lineBytesOf(lines[line]!), 0),
  )
  let room = limitBytes - chosenBytes.reduce((sum, bytes) => sum + bytes, 0)
  const wider = new Map<Source, number[]>()
  const ordered = [
    ...selected.filter(({ role }) => role !== 'context'),
    ...selected.filter(({ role }) => role === 'context'),
  ]
  // A whole file answers without a gap, so files that fit whole come first; one alone takes at most three quarters of the room.
  for (const source of ordered) {
    const { lines, selectedLines } = source
    const bytes =
      lines.reduce((sum, line) => sum + lineBytesOf(line), 0) -
      chosenBytes[selected.indexOf(source)]!
    if (bytes > Math.min(room, (limitBytes * 3) / 4)) continue
    room -= bytes
    if (selectedLines.length < lines.length)
      wider.set(source, [...lines.keys()])
  }
  const cut = ordered.filter(
    (source) =>
      !wider.has(source) && source.selectedLines.length < source.lines.length,
  )
  for (const [index, source] of cut.entries()) {
    const grown = grownLines(
      source.lines,
      source.selectedLines,
      room / (cut.length - index),
    )
    room -= grown.bytes
    wider.set(source, grown.lines)
  }
  return selected.map((source) => {
    const selectedLines = wider.get(source)
    return selectedLines ? { ...source, selectedLines } : source
  })
}
