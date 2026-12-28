/**
 * Collects a text that comes in pieces and keeps its first and its last characters.
 *
 * Why it exists: what a failing program writes can be long, and its reason stands at either end.
 * Called by {@link listWithTestRunner} for what a test runner writes to its error output.
 *
 * @param endChars - The characters kept from each end.
 * @returns `add`, which takes the next piece, and `read`, which gives the text; between the ends of a longer one stands how much is missing.
 * @example
 * const text = createTextEnds(3)
 * text.add('abcdef')
 * text.add('ghi')
 * text.read() // => 'abc\n[… 3 characters left out …]\nghi'
 */
export function createTextEnds(endChars: number): {
  add: (piece: string) => void
  read: () => string
} {
  let start = ''
  let end = ''
  let length = 0
  return {
    add(piece): void {
      const room = endChars - start.length
      length += piece.length
      start += piece.slice(0, room)
      end = (end + piece.slice(room)).slice(-endChars)
    },
    read(): string {
      const missing = length - start.length - end.length
      return missing > 0
        ? `${start}\n[… ${missing} characters left out …]\n${end}`
        : start + end
    },
  }
}
