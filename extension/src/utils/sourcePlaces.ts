/** Finds the first token, or line, that begins at or after a place. @example tokenFrom([0, 4, 6], 5) // => 2 */
export function tokenFrom(starts: readonly number[], place: number): number {
  let low = 0
  let high = starts.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (starts[middle]! < place) low = middle + 1
    else high = middle
  }
  return low
}

/** Finds which line holds a place, counted from zero. @example lineAt([0, 4], 5) // => 1 */
export function lineAt(lineStarts: readonly number[], place: number): number {
  const next = tokenFrom(lineStarts, place + 1)
  return next - 1
}
