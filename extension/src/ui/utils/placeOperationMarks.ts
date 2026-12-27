/** An operation of a page's replay, as far as its place above the timeline depends on it. */
interface PlacedOperation {
  index: number
  /** When its input was sent; absent for one that never was, which stands at the row's end. */
  atMs?: number
  state: string
}

/** How much room the marks take, from {@link STUDY_UI_OPTIONS}. */
interface OperationMarkRoom {
  /** The least distance of two marks of one line. */
  stackPx: number
  /** What a cross or a question mark adds. */
  symbolWidthPx: number
  /** What the word of a failed mark adds; 0 while a narrow pane hides it. */
  labelWidthPx: number
  /** How many lines of marks stand above the timeline at most. */
  maxLines: number
}

/** One mark of the row: an operation, or several that find no line of their own. */
export interface OperationMarkPlace<Operation> {
  operations: Operation[]
  x: number
  line: number
  /** Whether a failed mark has room for its word beside its cross. */
  hasWord: boolean
}

/**
 * Places the operation marks of a page's replay above its timeline: by time on the row's width, each on the first line where it clears the mark before it. A failed mark gives up its word before it gives up its line. Where every line is taken, the marks are gathered behind the one that stood there last, so that many quick operations never push the controls out of the low strip.
 * Called by the Study pane's page as it draws the row, and self-contained because the page receives it as source text.
 * @param operations - The replay's operations.
 * @param range - The recording's range.
 * @param rowWidthPx - The row's width.
 * @param room - How much room a mark takes, and how many lines there are.
 * @returns The marks with their places, in the order of the row, and how many lines they use.
 * @example placeOperationMarks([{ index: 1, atMs: 0, state: 'done' }], { startMs: 0, endMs: 8_000 }, 400, room).lineCount // => 1
 */
export function placeOperationMarks<Operation extends PlacedOperation>(
  operations: readonly Operation[],
  range: { startMs: number; endMs: number },
  rowWidthPx: number,
  room: OperationMarkRoom,
): { places: OperationMarkPlace<Operation>[]; lineCount: number } {
  type Place = OperationMarkPlace<Operation>
  const durationMs = Math.max(1, range.endMs - range.startMs),
    /** The marks of each line, from left to right. */
    lines: { place: Place; half: number }[][] = [],
    places: Place[] = []
  /** Half of what an operation's own mark takes. */
  const halfOf = ({ state }: Operation, hasWord: boolean): number =>
    (room.stackPx +
      (state === 'done' ? 0 : room.symbolWidthPx) +
      (hasWord ? room.labelWidthPx : 0)) /
    2
  /** Half of a gathering mark: its plus sign, its number, and a cross where one of its operations failed. */
  const halfOfGathered = (gathered: readonly Operation[]): number =>
    (room.stackPx +
      room.symbolWidthPx *
        (gathered.some(({ state }) => state === 'failed') ? 2 : 1)) /
    2
  /** Keeps a mark inside the row, so it never widens the page. */
  const insideRow = (x: number, half: number): number =>
    Math.min(Math.max(x, half), Math.max(half, rowWidthPx - half))
  const momentPx = ({ atMs }: Operation): number =>
    atMs === undefined
      ? rowWidthPx
      : ((atMs - range.startMs) / durationMs) * rowWidthPx
  /** Puts a mark on the first line with room for it. @returns `false` when none has. */
  const takesLine = (operation: Operation, hasWord: boolean): boolean => {
    const half = halfOf(operation, hasWord),
      x = insideRow(momentPx(operation), half),
      free = lines.findIndex((marks) => {
        const end = marks.at(-1)!
        return x - end.place.x >= end.half + half
      }),
      line = free < 0 ? lines.length : free
    if (line >= room.maxLines) return false
    const place = { operations: [operation], x, line, hasWord }
    lines[line] = [...(lines[line] ?? []), { place, half }]
    places.push(place)
    return true
  }
  /** Lets the last mark of the last line stand for more operations. It moves away from the mark before it as it grows; where the row's end leaves no room for that, one mark stands for both. */
  const gather = (operations: readonly Operation[]): void => {
    const marks = lines[room.maxLines - 1]!,
      end = marks.at(-1)!,
      before = marks.at(-2),
      clearFromPx = before ? before.place.x + before.half : 0
    end.place.operations.push(...operations)
    end.place.hasWord = false
    end.half = halfOfGathered(end.place.operations)
    const clearPx = clearFromPx + end.half
    end.place.x = insideRow(Math.max(end.place.x, clearPx), end.half)
    if (!before || end.place.x >= clearPx) return
    marks.pop()
    places.splice(places.indexOf(end.place), 1)
    gather(end.place.operations)
  }
  const inOrder = [...operations].sort(
    (left, right) =>
      momentPx(left) - momentPx(right) || left.index - right.index,
  )
  for (const operation of inOrder) {
    const isPlaced =
      takesLine(operation, operation.state === 'failed') ||
      takesLine(operation, false)
    if (!isPlaced) gather([operation])
  }
  return { places, lineCount: lines.length }
}
